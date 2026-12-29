import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { orderQuotaWindows } from "../shared/quota-layout";
import { subscriptionSources, type TowerSettings } from "../shared/tower-settings";
import type { LinkedSession, TowerQuota, TowerSubscriptions, TowerUsage } from "../shared/tower-usage";
import { mergeSubscriptionQuotas } from "./subscription-merge";

type Paseo = PluginHandlerContext["paseo"];
type NativeUsage = Awaited<ReturnType<Paseo["providers"]["listUsage"]>>;
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];
type MagpieSource = Omit<TowerUsage["magpie"], "sessions"> & { rawSessions: MagpieSession[] };

export interface DataSourceAdapter<T> {
  read(): Promise<T>;
}

const label = (value: string | null | undefined) => {
  const text = value?.trim();
  return text && text.length <= 100 && !/[@\\\p{Cc}]|https?:\/\/|\bsk-[\w-]{8,}/iu.test(text) ? text : null;
};
const identifier = (value: string) => /^[\w.+-]+(?:\/[\w.+-]+)*$/u.test(value) ? label(value) : null;
const amount = (value: number | null | undefined) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const time = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const pct = (value: number | null | undefined) => {
  const valid = amount(value);
  return valid === null ? null : Math.min(100, valid);
};
const remainingPercent = (remaining: number | null | undefined, used: number | null | undefined) => {
  const usedPct = pct(used);
  return pct(remaining) ?? (usedPct === null ? null : 100 - usedPct);
};
const aliasKey = randomBytes(32);
const sessionSeed = randomBytes(16).toString("hex");
const layoutId = (seed: string, provider: string, account?: string | null) =>
  createHmac("sha256", seed).update(JSON.stringify([provider, account?.trim().toLowerCase()])).digest("hex").slice(0, 24);
const fingerprint = (...parts: unknown[]) => createHmac("sha256", aliasKey).update(JSON.stringify(parts)).digest("hex").slice(0, 10);
const accountAlias = (value: string) => `account-${fingerprint(value.trim().toLowerCase())}`;
const emailIn = (value: string) => value.match(/[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0];

export function shortAccount(value: string | null | undefined) {
  const short = value?.trim().split("@", 1)[0];
  return short && /^[\p{L}\p{N} ._+\-]{1,36}$/u.test(short) ? label(short) : null;
}

function providerLabel(text: string | null | undefined) {
  // UsageSource names may embed a private account after a middle dot or in parentheses.
  const name = label(text?.split(/[·(]/, 1)[0]);
  if (/^(?:OpenAI\s+)?(?:ChatGPT|Codex)$/i.test(name ?? "")) return "Codex";
  return name?.replace(/^Better (?:Paseo )?Antigravity$/i, "Antigravity") ?? null;
}

function quotaWindowLabel(name: string | null | undefined) {
  const safe = label(name) ?? "";
  const hours = /^([45])[-\s]*(?:h|hours?|小时)$/i.exec(safe);
  if (hours) return `${hours[1]}h`;
  if (/^(?:24\s*(?:h|hours?|小时)|daily|每日)$/i.test(safe)) return "24h";
  return safe.replace(/(^|[·\s])(?:7[-\s]*(?:d|days?|天)|1[-\s]*(?:w|wk|week|周)|weekly|week|wk|每周|周额度)(?=\s*(?:·\s*disabled)?$)/i,
    (_, prefix: string) => prefix + "7d");
}

export function nativeAdapter(providers: Pick<Paseo["providers"], "listUsage">, seed = sessionSeed, forceRefresh = false): DataSourceAdapter<TowerUsage["native"]> {
  return {
    async read() {
      try {
        const options = forceRefresh ? { requestId: randomUUID(), forceRefresh } : undefined;
        const data = options ? await providers.listUsage(options) : await providers.listUsage();
        const quotas = data.providers.map((provider, index) => normalizeNative(provider, index, data.fetchedAt, seed));
        return { status: quotas.length ? "available" : "unavailable", quotas };
      } catch {
        return { status: "error", quotas: [] };
      }
    },
  };
}

type NativeRow = NativeUsage["providers"][number];
type NativeReading = Pick<NativeRow, "providerId" | "displayName" | "status" | "planLabel" | "fetchedAt"> & {
  windows: Pick<NativeRow["windows"][number], "label" | "remainingPct" | "usedPct" | "resetsAt" | "runsOutAt">[];
  balances?: Pick<NonNullable<NativeRow["balances"]>[number], "label" | "remaining" | "unit">[] | null;
  details?: Pick<NonNullable<NativeRow["details"]>[number], "id" | "value">[] | null;
};

export function normalizeNative(provider: NativeReading, index: number, fetchedAt: string, seed: string): TowerQuota {
  const id = identifier(provider.providerId);
  const wrapped = /^([^()]+)\(([^()]+)\)\s*$/.exec(provider.displayName);
  const composite = wrapped?.[2].includes("·") ? wrapped[2] : provider.displayName;
  const accountDetail = provider.details?.find(({ id }) => /^(?:account|email|username|login)$/i.test(id))?.value;
  const displayAccount = emailIn(provider.displayName) ?? accountDetail
    ?? (composite.includes("·") ? composite.split("·", 2)[1] : wrapped?.[2])?.trim();
  const shownAccount = shortAccount(displayAccount);
  const email = displayAccount ? emailIn(displayAccount) : null;
  return {
    id: `native-${index}`,
    layoutId: layoutId(seed, provider.providerId, email ?? displayAccount),
    provider: id ?? "paseo",
    label: providerLabel(composite) ?? providerLabel(id) ?? "Paseo",
    plan: label(provider.planLabel),
    account: email ? accountAlias(email) : shownAccount ? `account-${fingerprint(provider.providerId, displayAccount)}` : null,
    accountName: shownAccount,
    status: provider.status,
    fetchedAt: time(provider.fetchedAt ?? fetchedAt),
    windows: provider.windows.map((window) => ({
      label: quotaWindowLabel(window.label),
      remainingPct: remainingPercent(window.remainingPct, window.usedPct),
      resetsAt: time(window.resetsAt),
      runsOutAt: time(window.runsOutAt),
      unlimited: false,
    })),
    balances: (provider.balances ?? []).map((balance) => ({
      label: label(balance.label) ?? "",
      remaining: amount(balance.remaining),
      unit: label(balance.unit) ?? "",
    })),
  };
}

const optionalNumber = z.number().nullish();
const optionalText = z.string().nullish();
const balanceValue = z.union([z.number(), z.string()]);
const gatewayBalance = z.union([balanceValue, z.object({
  remaining: balanceValue.nullish(), amount: balanceValue.nullish(), unit: optionalText, currency: optionalText,
})]);
const quotaEntry = z.object({
  provider: z.string(),
  kind: optionalText,
  status: optionalText,
  enabled: z.boolean().nullish(),
  disabled: z.boolean().nullish(),
  name: optionalText,
  plan: optionalText,
  user: optionalText,
  readAt: optionalText,
  error: optionalText,
  windows: z.array(z.object({
    name: optionalText,
    used: z.union([z.number(), z.string()]).nullish(),
    remaining: z.union([z.number(), z.string()]).nullish(),
    resetsAt: optionalText,
    unlimited: z.boolean().optional(),
  })).nullish(),
  balance: gatewayBalance.nullish(),
});
const modelEntry = z.object({ id: z.string(), display_name: optionalText, type: optionalText });
const sessionEntry = z.object({
  id: z.string().min(1).max(256),
  calls: z.number().nonnegative(),
  input: optionalNumber,
  output: optionalNumber,
  cache_read: optionalNumber,
  errors: optionalNumber,
  retried: optionalNumber,
});
type MagpieSession = z.output<typeof sessionEntry>;
const envelope = z.object({ data: z.array(z.unknown()) });
const usageEnvelope = z.object({ sessions: z.array(z.unknown()), sessionCount: optionalNumber });
const hello = z.object({ name: z.string().regex(/^magpie$/i), version: z.string().min(1) });

function readRows<T extends z.ZodType>(rows: unknown[], schema: T): z.output<T>[] {
  return rows.flatMap((row) => {
    const parsed = schema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

function quotaNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "string" && /^\d+(?:\.\d+)?%?$/.test(value.trim())) return Number(value.trim().replace(/%$/, ""));
  return typeof value === "number" ? value : null;
}

// Magpie reports prepaid balances as formatted text (e.g. "¥12.50").
// Never forward arbitrary strings, derive a percentage, or coerce an error to zero.
function parseBalance(value: z.output<typeof gatewayBalance> | null | undefined) {
  if (value == null) return null;
  const raw = typeof value === "object" ? value.remaining ?? value.amount : value;
  let unit = typeof value === "object" ? label(value.currency ?? value.unit) ?? "" : "";
  if (typeof raw === "number") return Number.isFinite(raw) ? { label: "", remaining: raw, unit } : null;
  const match = /^(CNY|RMB|USD|EUR|GBP|JPY|HKD|[¥￥$€£])?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(CNY|RMB|USD|EUR|GBP|JPY|HKD|元)?$/i.exec(raw?.trim() ?? "");
  if (!match || (match[1] && match[3])) return null;
  const remaining = Number(match[2].replaceAll(",", ""));
  unit = (match[1] || match[3])?.toUpperCase() || unit;
  return Number.isFinite(remaining) ? { label: "", remaining, unit } : null;
}

function magpieQuotas(data: unknown, subscriptionsOnly = false, seed = sessionSeed): TowerQuota[] {
  const rows = readRows(envelope.parse(data).data, quotaEntry);
  return rows.flatMap((entry, index): TowerQuota[] => {
    const state = entry.status?.trim().toLowerCase() ?? "";
    if (subscriptionsOnly && (entry.enabled === false || entry.disabled ||
      /^(disabled|inactive|stopped|not_fetched)$/.test(state))) return [];
    const provider = identifier(entry.provider);
    if (!provider) return [];
    const prepaid = entry.kind === "balance";
    const deepseek = /^deepseek$/i.test(provider);
    // Do not start exporting unrelated wallet balances to paired devices.
    if (subscriptionsOnly && entry.kind && !["subscription", "plan"].includes(entry.kind)
      && !(prepaid && deepseek)) return [];
    const account = entry.user ? accountAlias(entry.user) : null;
    const parsed = parseBalance(entry.balance);
    const balance = deepseek && parsed?.unit && !/^(CNY|RMB|USD|EUR|GBP|JPY|HKD|[¥￥$€£元])$/i.test(parsed.unit)
      ? null : parsed;
    const inactive = /^(expired|cancelled|canceled|revoked)$/.test(state);
    const auth = /\b401\b|unauthenticated|invalid_grant|refresh token failed|sign-in required|登录已过期/i.test(entry.error ?? "")
      || /^(unauthorized|auth_error)$/.test(state);
    const failed = auth || !!entry.error || state === "error" || (prepaid && !balance);
    const windows = prepaid ? [] : (entry.windows ?? []).map((window) => ({
      label: quotaWindowLabel(window.name),
      remainingPct: remainingPercent(quotaNumber(window.remaining), quotaNumber(window.used)),
      resetsAt: time(window.resetsAt),
      runsOutAt: null,
      unlimited: window.unlimited === true,
    }));
    const readable = balance || windows.some(w => w.unlimited || w.remainingPct !== null);
    const status = inactive ? "unavailable" : failed ? "error"
      : state === "unavailable" || !readable ? "unavailable" : "available";
    const issue = inactive ? "inactive" : auth ? "signIn" : status === "unavailable" ? "noReading" : undefined;
    return [{
      id: `magpie-${index}`,
      layoutId: layoutId(seed, provider, entry.user),
      provider,
      label: deepseek && (prepaid || balance) ? "DeepSeek API" : providerLabel(entry.name) ?? providerLabel(provider) ?? provider,
      plan: label(entry.plan),
      account,
      accountName: shortAccount(entry.user),
      status,
      ...(issue && { issue }),
      fetchedAt: time(entry.readAt),
      windows: status === "available" ? windows : [],
      balances: status === "available" && balance ? [balance] : [],
    }];
  });
}

function magpieModels(data: unknown): MagpieSource["models"] {
  return readRows(envelope.parse(data).data, modelEntry).flatMap((model) => {
    const id = identifier(model.id);
    return id ? [{ id, label: label(model.display_name) ?? id, group: model.type === "group" }] : [];
  });
}

const noMagpie = (status: "off" | "offline"): MagpieSource => ({ status, quotas: [], models: [], rawSessions: [], sessionCount: null });
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export async function getQuotaJson(url: URL, fetcher: typeof fetch, forceRefresh = false, timeoutMs = 3_000): Promise<unknown> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: { accept: "application/json" },
      ...(forceRefresh && { cache: "no-store" }),
      credentials: "omit",
      redirect: "error",
      signal: abort.signal,
    });
    if (!response.ok || !response.body) {
      abort.abort();
      throw new Error("Quota response unavailable");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BODY_BYTES) throw new Error("Quota response exceeded limit");
        body += decoder.decode(value, { stream: true });
      }
      return JSON.parse(body + decoder.decode()) as unknown;
    } finally {
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

export function magpieJson(port: number, fetcher: typeof fetch, forceRefresh = false) {
  const origin = new URL(`http://127.0.0.1:${port}`);
  return (path: string) => getQuotaJson(new URL(path, origin), fetcher, forceRefresh);
}

const jsonObject = z.record(z.string(), z.unknown());
const asObject = (value: unknown) => {
  const result = jsonObject.safeParse(value);
  return result.success ? result.data : {};
};
const optionalString = (value: unknown) => typeof value === "string" ? value : null;
const numeric = (value: unknown) => typeof value === "string" || typeof value === "number" ? quotaNumber(value) : null;

function normalizeExternalQuotaFeed(payload: unknown, seed: string): TowerQuota[] {
  const root = asObject(payload);
  const rows = Array.isArray(payload) ? payload : [root.data, root.subscriptions, root.providers].find(Array.isArray);
  if (!rows) throw new Error("Quota feed has no subscription list");
  const normalized = rows.map(asObject).filter(row =>
    row.enabled !== false && row.disabled !== true && !row.error &&
    !/^(disabled|inactive|stopped|unavailable|not_fetched|error)$/i.test(optionalString(row.status) ?? "")
  ).map(row => {
    const provider = optionalString(row.provider ?? row.providerId ?? row.sourceId ?? row.id) ?? "external";
    const rawAccount = row.user ?? row.accountName ?? (typeof row.account === "string" ? row.account : asObject(row.account).label);
    const rawWindows = Array.isArray(row.windows) ? row.windows : [];
    const windows = rawWindows.map((item: unknown) => {
      const window = asObject(item);
      return {
        name: optionalString(window.name ?? window.label ?? window.shortLabel),
        used: numeric(window.usedPct ?? window.usedPercent ?? window.used_percent ?? window.used),
        remaining: numeric(window.remainingPct ?? window.remainingPercent ?? window.remaining_percent ?? window.remaining),
        resetsAt: optionalString(window.resetsAt ?? window.resets_at),
        unlimited: window.unlimited === true,
      };
    }).filter((window) => window.unlimited || window.used !== null || window.remaining !== null);
    const balance = asObject(row.balance);
    const remaining = numeric(balance.remaining ?? balance.amount ?? (rawWindows.length === 0 ? row.remaining : null));
    return {
      provider,
      name: optionalString(row.name ?? row.displayName ?? row.vendor ?? row.label) ?? provider,
      plan: optionalString(row.plan ?? row.planLabel ?? row.planName),
      user: optionalString(rawAccount),
      readAt: optionalString(row.readAt ?? row.fetchedAt ?? row.updatedAt ?? row.observedAt),
      windows,
      balance: remaining === null ? null : { remaining, unit: optionalString(balance.unit ?? balance.currency ?? row.unit) },
    };
  }).filter((row) => row.windows.length > 0 || row.balance !== null);
  return magpieQuotas({ data: normalized }, false, seed).map((card, index) => ({ ...card, id: `external-${index}` }));
}

export function createSubscriptionReader(
  fetcher: typeof fetch = fetch,
  cachedNative?: (seed: string) => Promise<TowerSubscriptions["native"]>,
) {
  type Source = TowerSubscriptions["magpie"];
  const off: Source = { status: "off", quotas: [] };
  // Dashboard and widget can poll together. Only share an in-flight request
  // for the same provider context and layout seed. Each caller masks its own result.
  const pending = new WeakMap<Paseo["providers"], {
    seed: string; forced: boolean; reading: Promise<TowerSubscriptions["native"]>;
  }>();
  const readNative = (providers: Paseo["providers"], seed: string, forced: boolean) => {
    const prior = pending.get(providers);
    if (prior?.seed === seed && (prior.forced || !forced)) return prior.reading;
    const reading = nativeAdapter(providers, seed, forced).read();
    pending.set(providers, { seed, forced, reading });
    const clear = () => {
      if (pending.get(providers)?.reading === reading) pending.delete(providers);
    };
    void reading.then(clear, clear);
    return reading;
  };
  const cache = new Map<"magpie" | "external", { key: string; expires: number; refreshing: boolean; reading: Promise<Source> }>();
  const load = async (read: () => Promise<TowerQuota[]>): Promise<Source> => {
    try {
      const quotas = await read();
      return { status: quotas.length ? "available" : "unavailable", quotas };
    } catch {
      return { status: "error", quotas: [] };
    }
  };
  const cached = (source: "magpie" | "external", forceRefresh: boolean, request: { key: string; read: () => Promise<TowerQuota[]> } | null) => {
    if (!request) {
      cache.delete(source);
      return Promise.resolve(off);
    }
    const { key, read } = request;
    const prior = cache.get(source);
    if (prior?.key === key && (prior.refreshing || (!forceRefresh && prior.expires > Date.now()))) return prior.reading;
    const entry = { key, expires: Date.now() + 60_000, refreshing: forceRefresh, reading: load(read) };
    cache.set(source, entry);
    void entry.reading.then((result) => {
      entry.refreshing = false;
      if (result.status === "error" && cache.get(source) === entry) cache.delete(source);
    });
    return entry.reading;
  };
  return async (paseo: Paseo | null, settings: TowerSettings, forceRefresh = false): Promise<TowerSubscriptions> => {
    const mode = settings.quotaSource;
    const seed = settings.quotaLayoutSeed ?? sessionSeed;
    const { paseo: usePaseo, magpie: useMagpie, external: externalUrl } = subscriptionSources(settings);
    const [native, magpie, external] = await Promise.all([
      !usePaseo ? { status: "unavailable" as const, quotas: [] }
        : paseo ? readNative(paseo.providers, seed, forceRefresh)
        : cachedNative?.(seed) ?? { status: "error" as const, quotas: [] },
      cached("magpie", forceRefresh, useMagpie ? {
        key: `${seed}:${settings.magpiePort}`,
        read: async () => magpieQuotas(await magpieJson(settings.magpiePort, fetcher, forceRefresh)("/v1/magpie/quotas?kept=1"), true, seed),
      } : null),
      cached("external", forceRefresh, externalUrl ? {
        key: `${seed}:${externalUrl.href}`,
        read: async () => normalizeExternalQuotaFeed(await getQuotaJson(externalUrl, fetcher, forceRefresh), seed),
      } : null),
    ]);
    const merged = mode === "auto" ? mergeSubscriptionQuotas(native.quotas, magpie.quotas) : { native: native.quotas, magpie: magpie.quotas };
    const prepare = (cards: TowerQuota[]) => cards.map(({ accountName, ...card }) => ({
      ...card,
      ...(settings.showAccountNames && { accountName }),
      windows: orderQuotaWindows(card.windows),
    }));
    return {
      layoutSeed: seed,
      native: { ...native, quotas: prepare(merged.native) },
      magpie: { ...magpie, quotas: prepare(merged.magpie) },
      external: { ...external, quotas: prepare(external.quotas) },
    };
  };
}

export function magpieAdapter(port: number, fetcher: typeof fetch = fetch, includeQuotas = true): DataSourceAdapter<MagpieSource> {
  const readJson = magpieJson(port, fetcher);
  return {
    async read() {
      try {
        hello.parse(await readJson("/api/hello"));
      } catch {
        return noMagpie("offline");
      }
      const [quotas, models, usage] = await Promise.allSettled([
        includeQuotas ? readJson("/v1/magpie/quotas?kept=1").then((data) => magpieQuotas(data)) : Promise.resolve([]),
        readJson("/v1/models").then(magpieModels),
        readJson("/v1/magpie/usage").then((data) => {
          const parsed = usageEnvelope.parse(data);
          return { rawSessions: readRows(parsed.sessions, sessionEntry), sessionCount: amount(parsed.sessionCount) };
        }),
      ]);
      return {
        status: quotas.status === "fulfilled" && models.status === "fulfilled" && usage.status === "fulfilled" ? "ready" : "partial",
        quotas: quotas.status === "fulfilled" ? quotas.value : [],
        models: models.status === "fulfilled" ? models.value : [],
        rawSessions: usage.status === "fulfilled" ? usage.value.rawSessions : [],
        sessionCount: usage.status === "fulfilled" ? usage.value.sessionCount : null,
      };
    },
  };
}

type AgentIdentity = Pick<Agent, "id" | "persistence">;

export function linkSessions(agents: readonly AgentIdentity[], sessions: readonly MagpieSession[]): LinkedSession[] {
  const owners = new Map<string, Set<string>>();
  for (const agent of agents) {
    for (const id of [agent.id, agent.persistence?.sessionId]) {
      if (!id) continue;
      const matches = owners.get(id) ?? new Set<string>();
      matches.add(agent.id);
      owners.set(id, matches);
    }
  }
  const occurrences = new Map<string, number>();
  for (const session of sessions) occurrences.set(session.id, (occurrences.get(session.id) ?? 0) + 1);
  const byAgent = new Map<string, LinkedSession[]>();
  for (const session of sessions) {
    const matches = owners.get(session.id);
    if (matches?.size !== 1 || occurrences.get(session.id) !== 1 || session.calls === 0) continue;
    const [agentId] = matches;
    if (!agentId) continue;
    const entries = byAgent.get(agentId) ?? [];
    entries.push({
      agentId,
      calls: session.calls,
      input: amount(session.input),
      output: amount(session.output),
      cachedInput: amount(session.cache_read),
      errors: amount(session.errors),
      retries: amount(session.retried),
    });
    byAgent.set(agentId, entries);
  }
  return [...byAgent.values()].flatMap((entries) => entries.length === 1 ? entries : []);
}

export function createUsageReader(fetcher: typeof fetch = fetch) {
  let cache: { port: number; until: number; read: Promise<MagpieSource> } | undefined;
  return async (paseo: Paseo, settings: TowerSettings): Promise<TowerUsage> => {
    const native = nativeAdapter(paseo.providers).read();
    if (!settings.magpieEnabled) {
      cache = undefined;
      return { native: await native, magpie: { status: "off", quotas: [], models: [], sessions: [], sessionCount: null } };
    }
    if (!cache || cache.port !== settings.magpiePort || cache.until <= Date.now()) {
      cache = { port: settings.magpiePort, until: Date.now() + 30_000, read: magpieAdapter(settings.magpiePort, fetcher).read() };
    }
    const [providerUsage, source] = await Promise.all([native, cache.read]);
    let sessions: LinkedSession[] = [];
    if (source.rawSessions.length) {
      try {
        const { entries } = await paseo.agents.list();
        sessions = linkSessions(entries.map(({ agent }) => agent), source.rawSessions);
      } catch {
        return { native: providerUsage, magpie: { status: "partial", quotas: source.quotas, models: source.models, sessions, sessionCount: source.sessionCount } };
      }
    }
    return { native: providerUsage, magpie: { status: source.status, quotas: source.quotas, models: source.models, sessions, sessionCount: source.sessionCount } };
  };
}
