import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { TowerSettings } from "../shared/tower-settings";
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
const fingerprint = (...parts: unknown[]) => createHmac("sha256", aliasKey).update(JSON.stringify(parts)).digest("hex").slice(0, 10);
const accountAlias = (value: string) => `account-${fingerprint(value.trim().toLowerCase())}`;
const emailIn = (value: string) => value.match(/[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0];

function providerLabel(text: string | null | undefined) {
  // UsageSource names may embed a private account after a middle dot or in parentheses.
  return label(text?.split(/[·(]/, 1)[0]);
}

function quotaWindowLabel(name: string | null | undefined) {
  const safe = label(name) ?? "";
  if (/^5[-\s]*(?:h|hours?|小时)$/i.test(safe)) return "5h";
  if (/^(?:7\s*(?:d|days?|天)|weekly|每周)$/i.test(safe)) return "7d";
  if (/^(?:24\s*(?:h|hours?|小时)|daily|每日)$/i.test(safe)) return "24h";
  return safe;
}

export function nativeAdapter(providers: Pick<Paseo["providers"], "listUsage">): DataSourceAdapter<TowerUsage["native"]> {
  return {
    async read() {
      try {
        const data = await providers.listUsage();
        const quotas = data.providers.map((provider, i) => normalizeNative(provider, i, data.fetchedAt));
        return { status: quotas.length ? "available" : "unavailable", quotas };
      } catch {
        return { status: "error", quotas: [] };
      }
    },
  };
}

function normalizeNative(provider: NativeUsage["providers"][number], index: number, fetchedAt: string): TowerQuota {
  const id = identifier(provider.providerId);
  const email = emailIn(provider.displayName);
  const account = /[·(]/.test(provider.displayName) || provider.displayName.includes("@");
  return {
    id: `native-${index}`,
    provider: id ?? "paseo",
    label: providerLabel(provider.displayName) ?? id ?? "Paseo",
    plan: label(provider.planLabel),
    account: email ? accountAlias(email) : account ? `account-${fingerprint(provider.providerId, provider.displayName)}` : null,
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
      unit: balance.unit,
    })),
  };
}

const optionalNumber = z.number().nullish();
const optionalText = z.string().nullish();
const quotaEntry = z.object({
  provider: z.string(),
  kind: optionalText,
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
  balance: z.object({ remaining: optionalNumber, amount: optionalNumber, unit: optionalText, currency: optionalText }).nullish(),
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

function magpieQuotas(data: unknown, subscriptionsOnly = false): TowerQuota[] {
  const rows = readRows(envelope.parse(data).data, quotaEntry);
  return rows.flatMap((entry, index): TowerQuota[] => {
    if (subscriptionsOnly && entry.kind && !["subscription", "plan"].includes(entry.kind)) return [];
    const provider = identifier(entry.provider);
    if (!provider) return [];
    const account = entry.user ? accountAlias(entry.user) : null;
    const balance = entry.balance;
    return [{
      id: `magpie-${index}`,
      provider,
      label: providerLabel(entry.name) ?? provider,
      plan: label(entry.plan),
      account,
      status: entry.error ? "error" : (entry.windows?.length || balance) ? "available" : "unavailable",
      fetchedAt: time(entry.readAt),
      windows: (entry.windows ?? []).map((window) => ({
        label: quotaWindowLabel(window.name),
        remainingPct: remainingPercent(quotaNumber(window.remaining), quotaNumber(window.used)),
        resetsAt: time(window.resetsAt),
        runsOutAt: null,
        unlimited: window.unlimited === true,
      })),
      balances: balance ? [{
        label: "",
        remaining: amount(balance.remaining) ?? amount(balance.amount),
        unit: label(balance.currency ?? balance.unit) ?? "",
      }] : [],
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

export function magpieJson(port: number, fetcher: typeof fetch) {
  const origin = new URL(`http://127.0.0.1:${port}`);
  return async (path: string): Promise<unknown> => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 3_000);
    try {
      const response = await fetcher(new URL(path, origin), {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "omit",
        redirect: "error",
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        abort.abort();
        throw new Error("Magpie response unavailable");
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
          if (bytes > MAX_BODY_BYTES) throw new Error("Magpie response exceeded limit");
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
  };
}

export function createSubscriptionReader(fetcher: typeof fetch = fetch) {
  let cache: { port: number; until: number; data: Promise<TowerSubscriptions["magpie"]> } | undefined;
  const readGateway = async (port: number): Promise<TowerSubscriptions["magpie"]> => {
    try {
      const quotas = magpieQuotas(await magpieJson(port, fetcher)("/v1/magpie/quotas?kept=1"), true);
      return { status: quotas.length ? "available" : "unavailable", quotas };
    } catch {
      return { status: "error", quotas: [] };
    }
  };
  return async (paseo: Paseo, settings: TowerSettings): Promise<TowerSubscriptions> => {
    const native = nativeAdapter(paseo.providers).read();
    if (!settings.magpieEnabled) {
      cache = undefined;
      return { native: await native, magpie: { status: "off", quotas: [] } };
    }
    if (!cache || cache.port !== settings.magpiePort || cache.until <= Date.now()) {
      cache = { port: settings.magpiePort, until: Date.now() + 60_000, data: readGateway(settings.magpiePort) };
    }
    const [providerUsage, magpie] = await Promise.all([native, cache.data]);
    const merged = mergeSubscriptionQuotas(providerUsage.quotas, magpie.quotas);
    return { native: { ...providerUsage, quotas: merged.native }, magpie: { ...magpie, quotas: merged.magpie } };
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
