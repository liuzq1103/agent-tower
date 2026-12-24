import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { collectPages } from "../shared/tower-pages";
import { defaultResumePrompt, delaySchema, projectRule, promptSchema, resumeListRpc, resumeProjectRpc, resumeSetRpc,
  continueSessionRpc, type RecentSession, type Continuation, type ProjectSelection, type QuotaStop, type ResumeSelection } from "../shared/tower-resume";
import { inactiveSession, DAY, quotaStop, quotaWindows, snapshotKey, stoppedAgent, usageScopeHash } from "./quota-stop";
import { nativeAdapter } from "./tower-usage";

type Paseo = PluginHandlerContext["paseo"];
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];
type Candidate = NonNullable<ReturnType<typeof quotaStop>>;
const jobSchema = z.object({
  agentId: z.string(),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  stableToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  scopeHash: z.string().optional(),
  sessionHash: z.string().optional(),
  idleUpdatedAt: z.string().optional(),
  dueAt: z.number().nullable(),
  resetAt: z.number().nullable().optional(),
  earliestAt: z.number().optional(),
  attemptedAt: z.number().optional(),
  createdAt: z.number(),
  state: z.enum(["scheduled", "unconfirmed", "sent", "skipped"]),
  projectId: z.string().optional(),
  lastUserMessageAt: z.string().optional(),
  delayMinutes: delaySchema.default(0),
  prompt: promptSchema.optional(),
  automatic: z.boolean().default(false),
  revision: z.number().int().nonnegative().default(0),
});
type Job = z.output<typeof jobSchema>;
const storedRule = projectRule.extend({ since: z.number() });
const storeSchema = z.object({ jobs: z.array(jobSchema), rules: z.array(storedRule),
  manual: z.array(z.object({ token: z.string(), at: z.number(), state: z.enum(["unconfirmed", "sent"]) })).optional() });
type Store = z.output<typeof storeSchema>;
const otherReservations = z.object({
  version: z.literal(1),
  jobs: z.array(z.object({ agentId: z.string(), state: z.string(), enabled: z.boolean().default(true) })),
});
const minute = 60000;

async function workspaceProjects(paseo: Paseo) {
  const entries = await collectPages(cursor => paseo.workspaces.list({ page: { limit: 100, cursor } }));
  return new Map(entries.filter(workspace => !workspace.archivingAt).map(workspace => [workspace.id, workspace.projectId]));
}

function dueTime(resetAt: number | null, delayMinutes: number, earliestAt = 0) {
  return resetAt === null ? null : Math.max(earliestAt, resetAt + delayMinutes * minute);
}

function skipJob(job: Job) {
  job.state = "skipped";
  job.prompt = undefined;
  job.revision++;
}

function sameStop(job: Job, stop: Candidate) {
  return job.agentId === stop.agentId && (job.token === stop.token || job.stableToken === stop.stableToken)
    && (!job.scopeHash || !stop.scopeHash || job.scopeHash === stop.scopeHash)
    && (!job.sessionHash || job.sessionHash === stop.sessionHash);
}

// Collection changes the lifecycle, but is not itself evidence of a quota stop.
// Only reconstruct an already scheduled idle snapshot. inspect() must still
// verify the last timeline notice and sameStop() must match its fingerprint.
function forReservation(agent: Agent, job?: Job): Agent {
  if (!job?.sessionHash || !job.stableToken || !job.projectId || !job.idleUpdatedAt ||
      job.idleUpdatedAt !== agent.updatedAt || job.lastUserMessageAt !== agent.lastUserMessageAt ||
      agent.status !== "closed" || !inactiveSession(agent)) return agent;
  return { ...agent, status: "idle" };
}

// A rename or refresh can change the confirmation token without starting a new turn.
function manualTurn(agent: Agent) {
  return createHash("sha256").update(JSON.stringify([agent.id, agent.persistence?.sessionId, agent.lastUserMessageAt])).digest("hex");
}

function recentSession(agent: Agent, projects: Map<string, string>, data: Store, covered: Set<string>, at: number): RecentSession | undefined {
  const projectId = projects.get(agent.workspaceId!);
  const updated = Date.parse(agent.updatedAt);
  if (!projectId || !inactiveSession(agent) || !(updated >= at - 7 * DAY && updated <= at)) return;
  const token = createHash("sha256").update(JSON.stringify([snapshotKey(agent), agent.updatedAt,
    usageScopeHash(agent), projectId, agent.title, agent.attentionReason])).digest("hex");
  const job = data.jobs.find(entry => entry.agentId === agent.id);
  const turn = manualTurn(agent);
  const manual = data.manual?.find(entry => entry.token === turn);
  const state = covered.has(agent.id) ? "external" : job?.state === "scheduled" ? "scheduled"
    : (job?.state === "unconfirmed" || job?.state === "sent") && (!job.lastUserMessageAt || job.lastUserMessageAt === agent.lastUserMessageAt)
      ? job.state : manual?.state ?? "available";
  return { agentId: agent.id, projectId, token, status: agent.status === "closed" ? "closed" : "idle",
    updatedAt: agent.updatedAt, title: agent.title || agent.id,
    model: agent.model || agent.provider, hasError: !!agent.lastError || agent.attentionReason === "error", state,
    reservation: state === "scheduled" && job ? { agentId: job.agentId, token: job.token,
      revision: job.revision, dueAt: job.dueAt } : undefined };
}

function schedule(stop: Candidate, at: number, options: {
  projectId: string; delayMinutes: number; prompt: string; automatic: boolean;
}, previous?: Job): Job {
  const { delayMinutes, prompt, projectId, automatic } = options;
  const prior = previous && sameStop(previous, stop) ? previous : undefined;
  const editing = prior?.state === "scheduled";
  const earliestAt = editing ? prior.earliestAt :
    automatic && previous?.attemptedAt ? previous.attemptedAt + 5 * minute : undefined;
  const reset = editing ? prior.resetAt ?? prior.dueAt : stop.resetAt;
  const resetAt = reset !== null && delayMinutes && (!editing || prior.delayMinutes !== delayMinutes)
    ? Math.max(reset, at) : reset;
  return {
    agentId: stop.agentId, token: prior?.token ?? stop.token, projectId, lastUserMessageAt: stop.lastUserMessageAt,
    stableToken: stop.stableToken, scopeHash: stop.scopeHash ?? prior?.scopeHash, sessionHash: stop.sessionHash,
    idleUpdatedAt: stop.idleUpdatedAt,
    createdAt: editing ? prior.createdAt : at, resetAt, earliestAt, state: "scheduled",
    dueAt: dueTime(resetAt, delayMinutes, earliestAt),
    delayMinutes, automatic, prompt: prompt && prompt !== defaultResumePrompt ? prompt : undefined,
    revision: (prior?.revision ?? 0) + 1,
  };
}

async function readJson(path: string, fallback: unknown) {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

export function createResumeService(root: string, now = Date.now) {
  const folder = join(root, "agent-tower");
  const file = join(folder, "resumes.json");
  const external = join(root, "usage-auto-resume", "jobs.json");
  const cache = new Map<string, { updated: string; at: number; stop: Candidate | null }>();
  let disposed = false;
  let queue = Promise.resolve();
  function serialized<Result>(run: () => Promise<Result>) {
    const next = queue.then(run);
    queue = next.then(() => {}, () => {});
    return next;
  }
  async function reservations() {
    const parsed = otherReservations.parse(await readJson(external, { version: 1, jobs: [] }));
    return new Set(parsed.jobs.map(job => job.agentId));
  }
  async function read() {
    const saved = await readJson(file, []);
    return storeSchema.parse(Array.isArray(saved) ? { jobs: saved, rules: [] } : saved);
  }
  async function save(data: Store) {
    await mkdir(folder, { recursive: true });
    const temp = join(folder, randomUUID() + ".tmp");
    await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
    await rename(temp, file);
  }

  async function inspect(paseo: Paseo, agent: Agent, fresh = false, since?: number) {
    if (!stoppedAgent(agent)) return null;
    const direct = quotaStop(agent);
    if (since === undefined && (direct || agent.status === "error" && agent.lastError)) return direct;
    const previous = cache.get(agent.id);
    const updated = JSON.stringify([agent.updatedAt, snapshotKey(agent), usageScopeHash(agent)]);
    if (!fresh && previous?.updated === updated && now() - previous.at < 60000) return previous.stop;
    const timeline = paseo.agents.ref(agent.id).timeline;
    const tail = await timeline.refetch({ direction: "tail", limit: 8 });
    if (tail.error || tail.hasNewer || tail.gap || tail.staleCursor) throw new Error("Incomplete timeline");
    if (since !== undefined) {
      let page = tail;
      for (let depth = 0; ; depth++) {
        if (page.entries.some(({ timestamp, item }) =>
          item.type === "user_message" && !(Date.parse(timestamp) <= since))) return null;
        if (!page.hasOlder || Date.parse(page.entries[0]?.timestamp ?? "") < since) break;
        const cursor = page.startCursor;
        if (!cursor || depth >= 16) throw new Error("Incomplete timeline");
        page = await timeline.refetch({ direction: "before", cursor, limit: 64 });
        if (page.error || page.gap || page.reset || page.staleCursor || !page.entries.length ||
            page.epoch !== tail.epoch || (page.startCursor && page.startCursor.seq >= cursor.seq)) {
          throw new Error("Incomplete timeline");
        }
      }
    }
    if (agent.status === "error" && agent.lastError) return direct;
    const entry = tail.entries.at(-1);
    const item = entry?.item;
    let stop: Candidate | null = null;
    if (entry && item && (item.type === "error" || item.type === "assistant_message" ||
        (item.type === "notification" && item.level !== "info"))) {
      stop = quotaStop(agent, { type: item.type, timestamp: entry.timestamp,
        message: item.type === "assistant_message" ? item.text : item.message });
    }
    cache.set(agent.id, { updated, at: now(), stop });
    return stop;
  }

  async function current(paseo: Paseo, agentId: string, since?: number, job?: Job) {
    const snapshot = await paseo.agents.ref(agentId).refresh();
    if (!snapshot?.agent) return undefined;
    if (snapshot.agent.id !== agentId) return null;
    const key = snapshotKey(snapshot.agent);
    const stop = await inspect(paseo, forReservation(snapshot.agent, job), true, since);
    return stop && { ...stop, key };
  }

  const allAgents = (paseo: Paseo) => collectPages(cursor => paseo.agents.list({ page: { limit: 100, cursor } }));
  async function candidates(paseo: Paseo, jobs: Job[], projects?: Map<string, string>, snapshots?: Awaited<ReturnType<typeof allAgents>>) {
    const entries = snapshots ?? await allAgents(paseo);
    const recent = entries.filter(({ agent }) => stoppedAgent(agent) &&
      (Date.parse(agent.updatedAt) > now() - DAY || jobs.some(job => job.agentId === agent.id)));
    const ids = new Set(recent.map(({ agent }) => agent.id));
    for (const key of cache.keys()) if (!ids.has(key)) cache.delete(key);
    const stops: Candidate[] = [];
    for (const { agent } of recent) {
      if (projects && !projects.has(agent.workspaceId!)) continue;
      const stop = await inspect(paseo, agent).catch(() => null);
      if (stop) stops.push(stop);
    }
    return stops;
  }

  function list(paseo: Paseo) {
    return serialized(async () => {
      const [data, covered, entries, projects] = await Promise.all([read(), reservations(), allAgents(paseo), workspaceProjects(paseo)]);
      const { jobs, rules } = data;
      const candidatesFound = await candidates(paseo, jobs, undefined, entries);
      const paused = new Set(candidatesFound.map(stop => stop.agentId));
      const recent = entries.flatMap(({ agent }) => paused.has(agent.id) ? [] : recentSession(agent, projects, data, covered, now()) ?? [])
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      const stops: QuotaStop[] = [];
      for (const stop of candidatesFound) {
        const job = jobs.find(job => sameStop(job, stop));
        if (job?.state === "sent" || (!job && stop.stoppedAt < now() - DAY)) continue;
        const { resetAt, stoppedAt, scopeHash, sessionHash, stableToken, idleUpdatedAt, ...identity } = stop;
        const dueAt = job && job.state !== "skipped" ? job.dueAt : resetAt;
        stops.push({ ...identity, token: job?.token ?? stop.token, dueAt, state: covered.has(stop.agentId) ? "external" : job?.state ?? "available",
          revision: job?.revision ?? 0, delayMinutes: job?.delayMinutes, automatic: job?.automatic, prompt: job?.prompt });
      }
      return { stops, recent, rules: rules.map(rule => projectRule.parse(rule)) };
    });
  }

  function continueSession(paseo: Paseo, input: Continuation) {
    return serialized(async () => {
      const handle = paseo.agents.ref(input.agentId);
      const data = await read();
      const verify = async (checkQuota: boolean) => {
        const [projects, covered] = await Promise.all([workspaceProjects(paseo), reservations()]);
        const snapshot = await handle.refresh();
        const item = snapshot?.agent && recentSession(snapshot.agent, projects, data, covered, now());
        if (disposed || !snapshot?.agent || item?.agentId !== input.agentId || item.token !== input.token ||
            item.state !== "available") return;
        // Quota-paused idle sessions have their own scheduling and skip controls.
        if (checkQuota && item.status === "idle" && await inspect(paseo, snapshot.agent, true)) return;
        return manualTurn(snapshot.agent);
      };
      const turn = await verify(true);
      if (!turn) return { state: "stale" as const };
      // Persist the attempt before sending. A lost reply or reload must never cause a retry.
      const attempt = { token: turn, state: "unconfirmed", at: now() } as const;
      const recent = (data.manual ?? []).filter(entry => entry.at >= now() - 7 * DAY);
      await save({ ...data, manual: [...recent, attempt] });
      try {
        if (await verify(false) !== turn || disposed) {
          await save(data);
          return { state: "stale" as const };
        }
        await handle.send(input.prompt, { activeTurnBehavior: "steer", messageId: randomUUID() });
        await save({ ...data, manual: [...recent, { ...attempt, state: "sent" }] });
        return { state: "sent" as const };
      } catch {
        return { state: "unconfirmed" as const };
      }
    });
  }

  function set(paseo: Paseo, selection: ResumeSelection) {
    return serialized(async () => {
      const data = await read();
      const existing = data.jobs.find(job => job.agentId === selection.agentId && job.token === selection.token);
      const skipNewAutomatic = !selection.enabled && selection.revision === 0 &&
        existing?.automatic && existing.revision === 1;
      if (!skipNewAutomatic && selection.revision !== undefined && selection.revision !== (existing?.revision ?? 0)) {
        return { changed: false };
      }
      if (!selection.enabled && existing) {
        if (existing.state !== "scheduled") return { changed: false };
        skipJob(existing);
        await save(data);
        return { changed: true };
      }
      if (existing?.state === "sent" || existing?.state === "unconfirmed" ||
          (existing?.state === "scheduled" && selection.revision === undefined) ||
          (await reservations()).has(selection.agentId)) return { changed: false };
      const stop = await current(paseo, selection.agentId);
      if (!stop || (existing ? !sameStop(existing, stop) : stop.token !== selection.token ||
          stop.stoppedAt < now() - DAY || data.jobs.some(job => sameStop(job, stop)))
          || disposed) return { changed: false };
      const projectId = (await workspaceProjects(paseo)).get(stop.workspaceId);
      if (!projectId || (existing?.projectId && existing.projectId !== projectId)) return { changed: false };
      const rule = data.rules.find(entry => entry.projectId === projectId);
      if (!selection.enabled && !rule?.enabled) return { changed: false };
      const job = schedule(stop, now(), {
        projectId, automatic: existing?.state === "scheduled" && existing.automatic,
        delayMinutes: selection.delayMinutes ?? rule?.delayMinutes ?? 0,
        prompt: selection.prompt ?? rule?.prompt ?? "",
      }, existing);
      if (!selection.enabled) skipJob(job);
      data.jobs = data.jobs.filter(other => other.agentId !== job.agentId);
      data.jobs.push(job);
      await save(data);
      return { changed: true };
    });
  }

  function setProject(paseo: Paseo, selection: ProjectSelection) {
    return serialized(async () => {
      const data = await read();
      const previous = data.rules.find(rule => rule.projectId === selection.projectId);
      if ((previous?.revision ?? 0) !== selection.revision || disposed) return { changed: false };
      const projects = await workspaceProjects(paseo);
      if (![...projects.values()].includes(selection.projectId) && (!previous || selection.enabled)) return { changed: false };
      const rule = { ...projectRule.parse(selection), revision: selection.revision + 1,
        since: previous?.enabled && selection.enabled ? previous.since : now() };
      data.rules = data.rules.filter(entry => entry.projectId !== rule.projectId);
      data.rules.push(rule);
      if (!rule.enabled) {
        for (const job of data.jobs) {
          if (job.projectId !== rule.projectId || !job.automatic || job.state !== "scheduled") continue;
          skipJob(job);
        }
      } else if (!previous?.enabled) {
        const covered = await reservations();
        const active = new Map([...projects].filter(([, projectId]) => projectId === rule.projectId));
        const existing = await candidates(paseo, data.jobs, active);
        for (const item of selection.include) {
          if (covered.has(item.agentId) || data.jobs.some(job => job.agentId === item.agentId && job.token === item.token)) return { changed: false };
          const stop = await current(paseo, item.agentId);
          if (!stop || stop.token !== item.token || data.jobs.some(job => sameStop(job, stop)) ||
              projects.get(stop.workspaceId) !== rule.projectId ||
              stop.stoppedAt < now() - DAY) return { changed: false };
          data.jobs = data.jobs.filter(job => job.agentId !== stop.agentId);
          data.jobs.push(schedule(stop, now(), { ...rule, automatic: true }));
        }
        for (const stop of existing) {
          if (stop.stoppedAt > rule.since || stop.stoppedAt < now() - DAY ||
              data.jobs.some(job => job.agentId === stop.agentId)) continue;
          const job = schedule(stop, now(), { ...rule, automatic: true });
          skipJob(job);
          data.jobs.push(job);
        }
      }
      await save(data);
      return { changed: true };
    });
  }

  async function plan(paseo: Paseo, data: Store, projects: Map<string, string>, covered: Set<string>) {
    const rules = new Map(data.rules.filter(rule => rule.enabled).map(rule => [rule.projectId, rule]));
    if (!rules.size) return;
    const active = new Map([...projects].filter(([, projectId]) => rules.has(projectId)));
    let changed = false;
    for (const stop of await candidates(paseo, data.jobs, active)) {
      const rule = rules.get(active.get(stop.workspaceId)!);
      if (!rule || stop.stoppedAt <= rule.since || stop.stoppedAt < now() - DAY || stop.stoppedAt > now()) continue;
      const previous = data.jobs.find(job => job.agentId === stop.agentId);
      if (previous && (sameStop(previous, stop) ||
          (previous.lastUserMessageAt && Date.parse(previous.lastUserMessageAt) >= Date.parse(stop.lastUserMessageAt)))) continue;
      const job = schedule(stop, now(), { ...rule, automatic: true }, previous);
      if (covered.has(stop.agentId)) skipJob(job);
      data.jobs = data.jobs.filter(other => other.agentId !== job.agentId);
      data.jobs.push(job);
      changed = true;
    }
    if (changed && !disposed) await save(data);
  }

  function tick(paseo: Paseo) {
    return serialized(async () => {
      const data = await read();
      if (disposed || (!data.jobs.length && !data.rules.some(rule => rule.enabled))) return;
      const covered = await reservations();
      const projects = await workspaceProjects(paseo);
      await plan(paseo, data, projects, covered);
      let usage: ReturnType<ReturnType<typeof nativeAdapter>["read"]> | undefined;
      for (const job of [...data.jobs]) {
        if (disposed) return;
        const skip = async () => {
          skipJob(job);
          await save(data);
        };
        if (now() - job.createdAt > 8 * DAY + job.delayMinutes * minute) {
          data.jobs = data.jobs.filter(other => other !== job);
          await save(data);
          continue;
        }
        if (job.state !== "scheduled") continue;
        if (covered.has(job.agentId) || (job.automatic && !data.rules.some(rule => rule.projectId === job.projectId && rule.enabled))) {
          await skip();
          continue;
        }
        const stop = await current(paseo, job.agentId, undefined, job).catch(() => undefined);
        if (stop === undefined) continue;
        if (!stop || !sameStop(job, stop) || (job.projectId && projects.get(stop.workspaceId) !== job.projectId)) {
          await skip();
          continue;
        }
        if (!job.stableToken || (!job.scopeHash && stop.scopeHash) || (!job.sessionHash && stop.sessionHash) ||
            (!job.idleUpdatedAt && stop.idleUpdatedAt)) {
          job.idleUpdatedAt ??= stop.idleUpdatedAt;
          job.stableToken = stop.stableToken;
          job.scopeHash ??= stop.scopeHash;
          job.sessionHash ??= stop.sessionHash;
          await save(data);
        }
        if (job.dueAt && job.dueAt + 15000 > now()) continue;
        usage ??= nativeAdapter(paseo.providers, undefined, true).read();
        const native = await usage;
        if (native.quotas.filter(quota => quota.provider === stop.provider).length > 1) continue;
        const windows = quotaWindows(stop.provider, stop.model, native.quotas);
        const empty = windows.filter(window => window.remainingPct === 0);
        if (empty.length) {
          const reset = Math.max(...empty.map(window => Date.parse(window.resetsAt ?? "")));
          const resetAt = reset > now() ? reset : null;
          if (resetAt !== job.resetAt) {
            job.resetAt = resetAt;
            job.dueAt = dueTime(resetAt, job.delayMinutes, job.earliestAt);
            job.revision++;
            await save(data);
          }
          continue;
        }
        if (stop.resetAt === null || job.dueAt === null) {
          const report = native.quotas.find(quota => quota.provider === stop.provider);
          const fetched = Date.parse(report?.fetchedAt ?? "");
          if (!(fetched > job.createdAt && fetched <= now() && now() - fetched < 300000) ||
            !windows.length || !windows.every(window => (window.remainingPct ?? 0) > 0)) continue;
          if (job.dueAt === null && (job.delayMinutes > 0 || (job.earliestAt ?? 0) > now())) {
            job.resetAt = now();
            job.dueAt = dueTime(job.resetAt, job.delayMinutes, job.earliestAt);
            job.revision++;
            await save(data);
            continue;
          }
        }
        if (disposed) return;
        job.state = "unconfirmed";
        job.attemptedAt = now();
        await save(data);
        const [live, other, currentProjects] = await Promise.all([
          current(paseo, job.agentId, Math.min(job.createdAt, stop.stoppedAt), job).catch(() => undefined),
          reservations().catch(() => undefined),
          workspaceProjects(paseo).catch(() => undefined),
        ]);
        if (disposed) return;
        if (live === undefined || other === undefined || currentProjects === undefined) {
          job.state = "scheduled";
          await save(data);
          continue;
        }
        if (!live || !sameStop(job, live) || other.has(job.agentId) ||
            (job.projectId && currentProjects.get(live.workspaceId) !== job.projectId)) {
          await skip();
          continue;
        }
        const handle = paseo.agents.ref(job.agentId);
        const latest = await handle.refresh().catch(() => undefined);
        if (disposed) return;
        if (!latest?.agent) {
          job.state = "scheduled";
          await save(data);
          continue;
        }
        const agent = latest?.agent;
        const scope = usageScopeHash(agent);
        const expected = job.scopeHash ?? live.scopeHash;
        if (!stoppedAgent(forReservation(agent, job)) || snapshotKey(agent) !== live.key || (expected && scope && expected !== scope)) {
          await skip();
          continue;
        }
        try {
          await handle.send(job.prompt || defaultResumePrompt, { activeTurnBehavior: "steer", messageId: randomUUID() });
        } catch {
          continue;
        }
        job.state = "sent";
        job.prompt = undefined;
        await save(data);
      }
    });
  }

  return { list, set, setProject, continueSession, tick, dispose() { disposed = true; } };
}

export function registerResumes(server: PluginServerContext) {
  const root = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data");
  const service = createResumeService(root);
  let api: Paseo | undefined;
  let busy = false;
  const attach = async (_event: unknown, context: PluginHandlerContext) => { api = context.paseo; };
  type Hooks = { addHook?: (name: "agent.turn.after", handler: typeof attach) => () => void };
  const modern = server as PluginServerContext & Hooks;
  const detach = modern.addHook ? modern.addHook("agent.turn.after", attach) : server.on("agent.turn_ended", attach);
  server.handle(resumeListRpc, async (_input, { paseo }) => {
    api = paseo;
    return service.list(paseo);
  });
  server.handle(resumeSetRpc, async (input, { paseo }) => {
    api = paseo;
    return service.set(paseo, input);
  });
  server.handle(continueSessionRpc, (input, { paseo }) => service.continueSession(paseo, input));
  server.handle(resumeProjectRpc, async (input, { paseo }) => {
    api = paseo;
    return service.setProject(paseo, input);
  });
  const timer = setInterval(async () => {
    if (!api || busy) return;
    busy = true;
    try {
      await service.tick(api);
    } catch {
      console.warn("[agent-tower] Resume verification unavailable");
    } finally {
      busy = false;
    }
  }, 30000);
  return () => {
    clearInterval(timer);
    detach();
    service.dispose();
  };
}
