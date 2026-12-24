import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { isInFlight, type TowerCall, type TowerCalls } from "../shared/tower-calls";
import { collectPages } from "../shared/tower-pages";
import type { TowerSettings } from "../shared/tower-settings";
import { magpieJson, shortAccount } from "./tower-usage";

type Paseo = PluginHandlerContext["paseo"];
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];
const optionalText = z.string().nullish();
const optionalNumber = z.number().nullish();
const routeSchema = z.object({
  id: z.number(),
  seq: z.number(),
  session: z.string().min(1).max(256),
  time: z.string(),
  provider: optionalText,
  model: optionalText,
  served: optionalText,
  effort: optionalText,
  done: z.boolean(),
  status: optionalNumber,
  ms: optionalNumber,
  contentAt: optionalNumber,
  estTok: optionalNumber,
  tokens: optionalNumber,
  out: optionalNumber,
  order: z.array(z.object({ id: z.string(), provider: optionalText, who: z.unknown().optional() })).optional(),
  tries: z.array(z.object({ id: z.string(), model: optionalText, served: optionalText, effort: optionalText })).optional(),
});
const traceSchema = z.object({ routes: z.array(z.unknown()) });
const publicCode = (value: string | null | undefined) =>
  value && value.length <= 120 && /^[a-z0-9][a-z0-9./_:\-+\[\]]*$/i.test(value) && !/^sk-/i.test(value) ? value : null;
const counter = (n: number | null | undefined) => typeof n === "number" && n >= 0 ? n : null;

export function correlateTrace(payload: unknown, agents: ReadonlyArray<Pick<Agent, "id" | "persistence">>,
  showAccountNames = false): TowerCall[] {
  const owners = new Map<string, string | null>();
  for (const { id, persistence } of agents) {
    for (const key of [id, persistence?.sessionId]) {
      if (!key) continue;
      owners.set(key, !owners.has(key) || owners.get(key) === id ? id : null);
    }
  }
  const latest = new Map<string, TowerCall>();
  const calls = new Map<string, TowerCall>();
  const updates = new Map<number, z.output<typeof routeSchema>>();
  for (const raw of traceSchema.parse(payload).routes) {
    const parsed = routeSchema.safeParse(raw);
    if (!parsed.success) continue;
    const row = parsed.data;
    const prior = updates.get(row.id);
    if (!prior || row.seq > prior.seq || (row.seq === prior.seq && row.done)) updates.set(row.id, row);
  }
  for (const row of updates.values()) {
    const agentId = owners.get(row.session);
    const startedAt = Date.parse(row.time);
    if (!agentId || !Number.isFinite(startedAt)) continue;
    const attempt = row.tries?.at(-1);
    const matches = attempt?.id ? row.order?.filter(candidate => candidate.id === attempt.id) : undefined;
    const destination = matches?.length === 1 ? matches[0] : undefined;
    const provider = publicCode(destination?.provider ?? row.provider);
    if (!provider) continue;
    // Only use Magpie's account field. Key names, key ids and fallback candidates aren't identities.
    const who = destination?.who;
    const accountName = showAccountNames && typeof who === "string" && who !== attempt?.id
      && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who) && !/^(sk-|key-|token-|ghp_|github_pat_)/i.test(who)
      ? shortAccount(who) : null;
    const served = publicCode(row.served) ?? publicCode(attempt?.served);
    const target = !row.done ? publicCode(attempt?.model) : null;
    const call: TowerCall = {
      id: String(row.id),
      agentId,
      provider,
      ...(accountName && { accountName }),
      requestedModel: publicCode(row.model),
      model: served ?? target,
      ...(served || target ? { modelSource: served ? "served" : "target" } : {}),
      effort: publicCode(attempt?.effort ?? row.effort),
      state: row.done ? (row.status != null && row.status >= 200 && row.status < 300 ? "completed" : "failed")
        : (counter(row.contentAt) ?? 0) > 0 || (counter(row.estTok) ?? 0) > 0 ? "answering" : "requesting",
      startedAt,
      completedAt: row.done && row.ms != null && row.ms >= 0 ? startedAt + row.ms : null,
      tokens: row.done ? counter(row.tokens) : null,
      outputTokens: row.done ? counter(row.out) : null,
      estimatedOutput: row.done ? null : counter(row.estTok),
    };
    if (isInFlight(call)) calls.set(call.id, call);
    else if ((latest.get(agentId)?.completedAt ?? latest.get(agentId)?.startedAt ?? 0) <= (call.completedAt ?? call.startedAt)) {
      latest.set(agentId, call);
    }
  }
  return [...calls.values(), ...latest.values()].sort((a, b) => b.startedAt - a.startedAt);
}

export function createCallsReader(fetcher: typeof fetch = fetch) {
  let identity: { expires: number; read: Promise<Agent[]> } | undefined;
  return async (paseo: Paseo, settings: TowerSettings): Promise<TowerCalls> => {
    if (!settings.magpieEnabled) {
      identity = undefined;
      return { status: "off", calls: [] };
    }
    try {
      if (!identity || identity.expires <= Date.now()) {
        const read = collectPages((cursor) => paseo.agents.list({ page: { limit: 100, cursor } }))
          .then((entries) => entries.map(({ agent }) => agent));
        identity = { expires: Date.now() + 8_000, read };
        void read.catch(() => { if (identity?.read === read) identity = undefined; });
      }
      const [trace, agents] = await Promise.all([magpieJson(settings.magpiePort, fetcher)("/v1/magpie/trace"), identity.read]);
      return { status: "available", calls: correlateTrace(trace, agents, settings.showAccountNames) };
    } catch {
      return { status: "unavailable", calls: [] };
    }
  };
}
