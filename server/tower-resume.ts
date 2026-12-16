import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { collectPages } from "../shared/tower-pages";
import { resumeListRpc, resumeSetRpc, type QuotaStop } from "../shared/tower-resume";
import { DAY, quotaStop, quotaWindows, sessionKey, stoppedAgent } from "./quota-stop";
import { nativeAdapter } from "./tower-usage";

type Paseo = PluginHandlerContext["paseo"];
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];
type Candidate = NonNullable<ReturnType<typeof quotaStop>>;
const jobSchema = z.object({
  agentId: z.string(),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  dueAt: z.number().nullable(),
  createdAt: z.number(),
  state: z.enum(["scheduled", "unconfirmed", "sent"]),
});
type Job = z.output<typeof jobSchema>;
const otherReservations = z.object({
  version: z.literal(1),
  jobs: z.array(z.object({ agentId: z.string(), state: z.string(), enabled: z.boolean().default(true) })),
});
const prompt = "Continue the unfinished task interrupted by the usage limit. Check what has already completed, avoid repeating side effects and keep the original instructions and permission requirements.";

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
    return z.array(jobSchema).parse(await readJson(file, []));
  }
  async function save(jobs: Job[]) {
    await mkdir(folder, { recursive: true });
    const temp = join(folder, randomUUID() + ".tmp");
    await writeFile(temp, JSON.stringify(jobs), { mode: 0o600 });
    await rename(temp, file);
  }

  async function inspect(paseo: Paseo, agent: Agent, fresh = false, since?: number) {
    if (!stoppedAgent(agent)) return null;
    const direct = quotaStop(agent);
    if (since === undefined && (direct || agent.status === "error" && agent.lastError)) return direct;
    const previous = cache.get(agent.id);
    if (!fresh && previous?.updated === agent.updatedAt && now() - previous.at < 60000) return previous.stop;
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
    cache.set(agent.id, { updated: agent.updatedAt, at: now(), stop });
    return stop;
  }

  async function current(paseo: Paseo, agentId: string, since?: number) {
    const snapshot = await paseo.agents.ref(agentId).refresh();
    if (snapshot?.agent.id !== agentId) return null;
    const key = sessionKey(snapshot.agent);
    const stop = await inspect(paseo, snapshot.agent, true, since);
    return stop && { ...stop, key };
  }

  function list(paseo: Paseo) {
    return serialized(async () => {
      const jobs = await read();
      const covered = await reservations();
      const entries = await collectPages(cursor => paseo.agents.list({ page: { limit: 100, cursor } }));
      const stops: QuotaStop[] = [];
      const recent = entries.filter(({ agent }) => stoppedAgent(agent) &&
        (Date.parse(agent.updatedAt) > now() - DAY || jobs.some(job => job.agentId === agent.id)));
      const ids = new Set(recent.map(({ agent }) => agent.id));
      for (const key of cache.keys()) if (!ids.has(key)) cache.delete(key);
      for (const { agent } of recent) {
        const stop = await inspect(paseo, agent).catch(() => null);
        if (!stop) continue;
        const job = jobs.find(job => job.agentId === agent.id && job.token === stop.token);
        if (job?.state === "sent" || (!job && stop.stoppedAt < now() - DAY)) continue;
        const { resetAt, stoppedAt, ...identity } = stop;
        const dueAt = job ? job.dueAt : resetAt;
        stops.push({ ...identity, dueAt, state: covered.has(agent.id) ? "external" : job?.state ?? "available" });
      }
      return { stops };
    });
  }

  function set(paseo: Paseo, selection: Pick<QuotaStop, "agentId" | "token"> & { enabled: boolean }) {
    return serialized(async () => {
      const jobs = await read();
      const existing = jobs.find(job => job.agentId === selection.agentId && job.token === selection.token);
      const others = jobs.filter(job => job.agentId !== selection.agentId);
      if (!selection.enabled) {
        if (existing?.state !== "scheduled") return { changed: false };
        await save(others);
        return { changed: true };
      }
      if (existing || (await reservations()).has(selection.agentId)) return { changed: false };
      const stop = await current(paseo, selection.agentId);
      if (!stop || stop.token !== selection.token || stop.stoppedAt < now() - DAY || disposed) return { changed: false };
      await save([...others, { agentId: stop.agentId, token: stop.token, dueAt: stop.resetAt, createdAt: now(), state: "scheduled" }]);
      return { changed: true };
    });
  }

  function tick(paseo: Paseo) {
    return serialized(async () => {
      let jobs = await read();
      if (!jobs.length || disposed) return;
      const covered = await reservations();
      let usage: ReturnType<ReturnType<typeof nativeAdapter>["read"]> | undefined;
      for (const job of [...jobs]) {
        if (disposed) return;
        const remove = async () => {
          jobs = jobs.filter(other => other !== job);
          await save(jobs);
        };
        if (now() - job.createdAt > 8 * DAY || covered.has(job.agentId)) {
          await remove();
          continue;
        }
        if (job.state !== "scheduled") continue;
        const stop = await current(paseo, job.agentId).catch(() => undefined);
        if (stop === undefined) continue;
        if (!stop || job.token !== stop.token) {
          await remove();
          continue;
        }
        if (job.dueAt && job.dueAt + 15000 > now()) continue;
        usage ??= nativeAdapter(paseo.providers, undefined, true).read();
        const native = await usage;
        if (native.quotas.filter(quota => quota.provider === stop.provider).length > 1) continue;
        const windows = quotaWindows(stop.provider, stop.model, native.quotas);
        const empty = windows.filter(window => window.remainingPct === 0);
        if (empty.length) {
          const reset = Math.max(...empty.map(window => Date.parse(window.resetsAt ?? "")));
          if (reset > now() && reset !== job.dueAt) {
            job.dueAt = reset;
            await save(jobs);
          }
          continue;
        }
        if (stop.resetAt === null) {
          const report = native.quotas.find(quota => quota.provider === stop.provider);
          const fetched = Date.parse(report?.fetchedAt ?? "");
          if (!(fetched > job.createdAt && fetched <= now() && now() - fetched < 300000) ||
            !windows.length || !windows.every(window => (window.remainingPct ?? 0) > 0)) continue;
        }
        if (disposed) return;
        job.state = "unconfirmed";
        await save(jobs);
        const [live, other] = await Promise.all([
          current(paseo, job.agentId, Math.min(job.createdAt, stop.stoppedAt)).catch(() => undefined),
          reservations().catch(() => undefined),
        ]);
        if (disposed) return;
        if (live === undefined || other === undefined) {
          job.state = "scheduled";
          await save(jobs);
          continue;
        }
        if (live?.token !== job.token || other.has(job.agentId)) {
          await remove();
          continue;
        }
        const handle = paseo.agents.ref(job.agentId);
        const latest = await handle.refresh().catch(() => undefined);
        if (disposed) return;
        if (latest === undefined) {
          job.state = "scheduled";
          await save(jobs);
          continue;
        }
        const agent = latest?.agent;
        if (!agent || !stoppedAgent(agent) || sessionKey(agent) !== live.key) {
          await remove();
          continue;
        }
        try {
          await handle.send(prompt, { activeTurnBehavior: "steer", messageId: randomUUID() });
        } catch {
          continue;
        }
        job.state = "sent";
        await save(jobs);
      }
    });
  }

  return { list, set, tick, dispose() { disposed = true; } };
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
