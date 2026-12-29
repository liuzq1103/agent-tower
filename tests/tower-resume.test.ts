import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createResumeService } from "../server/tower-resume";
import { defaultResumePrompt, continueSessionRpc, resumeListRpc, resumeProjectRpc, resumeSetRpc } from "../shared/tower-resume";
import { DAY, quotaStop, resetTime } from "../server/quota-stop";
import { activeRows } from "../shared/tower-calls";
import { filterActivity, projectActivity, reviewItems } from "../shared/tower-review";
import type { DashboardAgent } from "../shared/agent-tree";

const epoch = Date.parse("2026-12-16T05:00:00Z");
const provider = "better-paseo-antigravity";
const rule = { projectId: "alpha", enabled: true, delayMinutes: 0, prompt: "", revision: 0, include: [] };
const notice = "Cloud Code Assist API error (429): Individual quota reached. Resets in 2h 3m.";
const agyNotice = "\n\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h55m37s.";
const base = {
  id: "one", workspaceId: "first", provider, model: "gemini-pro", labels: {}, status: "error",
  updatedAt: new Date(epoch).toISOString(), createdAt: new Date(epoch - DAY).toISOString(),
  lastUserMessageAt: new Date(epoch - 60000).toISOString(), lastError: notice,
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "tower-resume-"));
  roots.push(root);
  const agents: (DashboardAgent & { lastError?: string; waitingOn?: number })[] = [
    { ...base }, { ...base, id: "two", workspaceId: "second", model: "claude-sonnet" },
    { ...base, id: "three", status: "running" },
  ];
  let time = epoch;
  const clock = () => time;
  const send = vi.fn(async (_id: string) => {});
  const messages: string[] = [];
  const workspaces = [{ id: "first", projectId: "alpha" }, { id: "second", projectId: "beta" },
    { id: "third", projectId: "alpha" }];
  const listUsage = vi.fn(async () => ({ providers: [] as unknown[], fetchedAt: new Date(time).toISOString() }));
  type Page = { entries: unknown[]; hasOlder?: boolean; startCursor?: { epoch: string; seq: number }; hasNewer?: boolean };
  const timeline = vi.fn(async (): Promise<Page> => ({ entries: [] }));
  const api = { workspaces: {
    list: async ({ page }: { page: { cursor?: string } }) => ({
      entries: page.cursor ? workspaces.slice(1) : workspaces.slice(0, 1),
      pageInfo: { nextCursor: page.cursor ? null : "next" },
    }),
  }, providers: { listUsage }, agents: {
    list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { nextCursor: null } }),
    ref: (id: string) => ({
      refresh: async () => ({ agent: agents.find(agent => agent.id === id) }),
      timeline: { refetch: timeline },
      send: async (message: string) => { messages.push(message); await send(id); },
    }),
  } } as unknown as Parameters<ReturnType<typeof createResumeService>["list"]>[0];
  const service = createResumeService(root, clock);
  const selection = { agentId: base.id, token: quotaStop(base)!.token, enabled: true };
  return { service, root, api, agents, workspaces, selection, send, messages, listUsage, timeline, clock,
    advance: (seconds = 7500) => { time += seconds * 1000; } };
}

describe("recent sessions", () => {
  const closed = { status: "closed", persistence: { sessionId: "private-session" }, usageScopeKey: "private-scope" };
  it("only lists recent persistent main sessions and never auto-plans a closed session", async () => {
    const { agents, api, service, advance, send } = await setup();
    await service.setProject(api, rule);
    advance(20);
    agents.splice(0);
    for (const [index, change] of [{}, { updatedAt: new Date(epoch + 1000).toISOString() },
      { parentAgentId: "other" }, { subagent: true }, { archivedAt: "now" }, { background: true },
      { updatedAt: new Date(epoch - DAY * 7).toISOString() }, { persistence: null }, { activeTurn: {} },
      { pendingPermissions: [{}] }, { waitingOn: 1 }, { workspaceId: "missing" }, { lastUserMessageAt: null },
    ].entries()) agents.push(Object.assign({ ...base, ...closed, id: String(index) }, change) as DashboardAgent);
    await service.tick(api);
    const result = resumeListRpc.output.parse(await service.list(api));
    expect(result.stops).toEqual([]);
    expect(result.recent.map(item => item.agentId)).toEqual(["1", "0"]);
    expect(JSON.stringify(result.recent)).not.toContain("private-");
    expect(JSON.stringify(result.recent)).not.toContain(notice);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a reopened idle session visible but requires fresh confirmation", async () => {
    const { agents, api, service, send } = await setup();
    Object.assign(agents[0], closed);
    const before = (await service.list(api)).recent[0];
    agents[0].status = "idle";
    const after = (await service.list(api)).recent[0];
    expect(after).toMatchObject({ agentId: before.agentId, status: "idle", state: "available" });
    expect(await service.continueSession(api, { ...before, prompt: "go" })).toEqual({ state: "stale" });
    expect(await service.continueSession(api, { ...after, prompt: "go" })).toEqual({ state: "sent" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("keeps quota stops out of the idle list and rechecks them before continuing", async () => {
    const { agents, api, service, send, timeline, advance } = await setup();
    Object.assign(agents[0], closed, { status: "idle", lastError: undefined });
    const before = (await service.list(api)).recent[0];
    timeline.mockResolvedValue({ entries: [{ timestamp: base.updatedAt,
      item: { type: "assistant_message", text: agyNotice } }] });
    expect(await service.continueSession(api, { ...before, prompt: "go" })).toEqual({ state: "stale" });
    advance(70);
    const result = await service.list(api);
    expect(result.recent).toEqual([]);
    expect(result.stops[0].agentId).toBe(before.agentId);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([false, true])("deduplicates confirmed manual sends across reloads, including lost replies (%s)", async lost => {
    const { root, agents, api, service, send, messages, clock } = await setup();
    Object.assign(agents[0], closed);
    const item = (await service.list(api)).recent[0];
    expect(continueSessionRpc.input.safeParse({ ...item, prompt: "  " }).success).toBe(false);
    const request = continueSessionRpc.input.parse({ ...item, prompt: " check progress " });
    if (lost) send.mockRejectedValueOnce(new Error("disconnected"));
    const state = lost ? "unconfirmed" : "sent";
    expect(await Promise.all([service.continueSession(api, request), service.continueSession(api, request)]))
      .toEqual([{ state }, { state: "stale" }]);
    service.dispose();
    const next = createResumeService(root, clock);
    expect((await next.list(api)).recent[0].state).toBe(state);
    expect(await next.continueSession(api, request)).toEqual({ state: "stale" });
    agents[0].title = "renamed";
    const renamed = (await next.list(api)).recent[0];
    expect(renamed.state).toBe(state);
    expect(await next.continueSession(api, { ...renamed, prompt: "repeat" })).toEqual({ state: "stale" });
    expect(messages).toEqual(["check progress"]);
    expect(send.mock.calls).toEqual([["one"]]);
    expect(await readFile(join(root, "agent-tower/resumes.json"), "utf8")).not.toContain("check progress");
  });

  it.each([{ status: "running" }, { persistence: { sessionId: "different" } }, { pendingPermissions: [{}] },
    { lastUserMessageAt: "changed" }, { model: "different" }, { workspaceId: "third" }, { archivedAt: "now" }])(
    "rejects a stale confirmation after %j", async change => {
      const { agents, api, service, send } = await setup();
      Object.assign(agents[0], closed);
      const item = (await service.list(api)).recent[0];
      Object.assign(agents[0], change);
      expect(await service.continueSession(api, { ...item, prompt: "go" })).toEqual({ state: "stale" });
      expect(send).not.toHaveBeenCalled();
    });

  it("withdraws the attempt if a permission arrives at the final check", async () => {
    const { agents, api, service, send } = await setup();
    Object.assign(agents[0], closed);
    const item = (await service.list(api)).recent[0];
    const ref = api.agents.ref;
    let count = 0;
    api.agents.ref = ((id: string) => {
      const handle = ref(id);
      const refresh = handle.refresh;
      handle.refresh = async () => {
        if (++count === 2) agents[0].pendingPermissions = [{}];
        return refresh();
      };
      return handle;
    }) as typeof ref;
    expect(await service.continueSession(api, { ...item, prompt: "check" })).toEqual({ state: "stale" });
    expect(send).not.toHaveBeenCalled();
    agents[0].pendingPermissions = [];
    expect((await service.list(api)).recent[0].state).toBe("available");
  });

  it("blocks manual continuation while a reservation is pending and allows cancelling it", async () => {
    const { agents, api, service, send, root } = await setup();
    Object.assign(agents[0], { persistence: closed.persistence });
    await service.set(api, { ...(await service.list(api)).stops[0], enabled: true });
    Object.assign(agents[0], closed);
    const item = (await service.list(api)).recent[0];
    expect(item.state).toBe("scheduled");
    expect(await service.continueSession(api, { ...item, prompt: "go" })).toEqual({ state: "stale" });
    expect(await service.set(api, { ...item.reservation!, enabled: false })).toEqual({ changed: true });
    expect((await service.list(api)).recent[0].state).toBe("available");
    await mkdir(join(root, "usage-auto-resume"));
    await writeFile(join(root, "usage-auto-resume/jobs.json"), JSON.stringify({ version: 1, jobs: [{ agentId: "one", state: "scheduled" }] }));
    expect((await service.list(api)).recent[0].state).toBe("external");
    expect(await service.continueSession(api, { ...item, prompt: "go" })).toEqual({ state: "stale" });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["rewind", "changed session", "missing persistence", "new activity", "permission", "new user", "skip"])(
    "never resumes an invalidated closed reservation after %s", async reason => {
      const { agents, api, service, advance, send, timeline } = await setup();
      const agent = Object.assign(agents[0], { ...closed, status: "idle", lastError: undefined });
      const entry = { timestamp: base.updatedAt, item: { type: "assistant_message", text: agyNotice } };
      timeline.mockResolvedValue({ entries: [entry] });
      const stop = (await service.list(api)).stops[0];
      expect(await service.set(api, { ...stop, enabled: true })).toEqual({ changed: true });
      agent.status = "closed";
      if (reason === "rewind") timeline.mockResolvedValue({ entries: [] });
      if (reason === "changed session") Object.assign(agent, { persistence: { sessionId: "other" } });
      if (reason === "missing persistence") Reflect.deleteProperty(agent, "persistence");
      if (reason === "new activity") agent.updatedAt = new Date(epoch + 1000).toISOString();
      if (reason === "permission") Object.assign(agent, { attentionReason: "permission" });
      if (reason === "new user") timeline.mockResolvedValue({ entries: [
        { timestamp: new Date(epoch + 1000).toISOString(), item: { type: "user_message" } }, entry] });
      if (reason === "skip") await service.set(api, { ...stop, revision: 1, enabled: false });
      advance();
      await service.tick(api);
      expect(send).not.toHaveBeenCalled();
    });
});

describe("project auto-resume", () => {
  it.each([10, 60])("keeps an overnight stop through runtime collection and a reload (delay %i)", async delayMinutes => {
    const { service, api, root, agents, advance, send, clock, timeline } = await setup();
    const agent = Object.assign(agents[0], { status: "running", usageScopeKey: "private-scope",
      persistence: { sessionId: "private-session" } });
    await service.setProject(api, { ...rule, delayMinutes });
    advance(10);
    Object.assign(agent, { status: "idle", lastError: undefined, updatedAt: new Date(clock()).toISOString() });
    const remaining = delayMinutes === 10 ? "2h46m3s" : "2h35m43s";
    timeline.mockResolvedValue({ entries: [{ timestamp: agent.updatedAt,
      item: { type: "assistant_message", text: agyNotice.replace("1h55m37s", remaining) } }] });
    await service.tick(api);
    const stop = (await service.list(api)).stops[0];
    expect(stop.state).toBe("scheduled");
    expect(stop.dueAt).toBe(clock() + ((delayMinutes === 10 ? 9963 : 9343) + delayMinutes * 60) * 1000);
    expect(await readFile(join(root, "agent-tower", "resumes.json"), "utf8")).not.toContain("private-");
    service.dispose();
    const next = createResumeService(root, clock);
    advance(3600);
    Reflect.deleteProperty(agent, "usageScopeKey");
    if (delayMinutes === 60) agent.status = "closed";
    await next.tick(api);
    const listed = await next.list(api);
    if (delayMinutes === 60) {
      expect(listed.recent[0]).toMatchObject({ state: "scheduled", reservation: { dueAt: stop.dueAt, token: stop.token } });
    } else {
      expect(listed.stops[0]).toMatchObject({ state: "scheduled", dueAt: stop.dueAt, token: stop.token });
    }
    advance((stop.dueAt! - clock()) / 1000);
    await next.tick(api);
    expect(send).not.toHaveBeenCalled();
    advance(30);
    if (delayMinutes === 10) agent.usageScopeKey = "private-scope";
    await next.tick(api);
    await next.tick(api);
    expect(send.mock.calls).toEqual([["one"]]);
    expect(await next.set(api, { ...stop, revision: undefined, enabled: true })).toEqual({ changed: false });
  });

  it.each([{ usageScopeKey: "changed" }, { persistence: { sessionId: "changed" } }, { model: "different" }])(
    "blocks a changed identity after collection %j", async change => {
      const { service, agents, api, advance, send } = await setup();
      const agent = Object.assign(agents[0], { usageScopeKey: "original", persistence: { sessionId: "original" } });
      await service.set(api, { ...(await service.list(api)).stops[0], enabled: true });
      Reflect.deleteProperty(agent, "usageScopeKey");
      await service.tick(api);
      Object.assign(agent, change);
      advance();
      await service.tick(api);
      expect(send).not.toHaveBeenCalled();
    });

  it("rechecks a temporarily missing snapshot instead of cancelling", async () => {
    const { service, api, selection, agents, advance, send } = await setup();
    await service.set(api, selection);
    const agent = agents.shift()!;
    await service.tick(api);
    agents.unshift(agent);
    advance();
    await service.tick(api);
    expect(send).toHaveBeenCalledOnce();
  });

  it("upgrades verified old reservations before collection and never revives a skipped one", async () => {
    const { root, service, api, agents, advance, send } = await setup();
    for (const agent of agents) Object.assign(agent, { usageScopeKey: "original" });
    const { stops } = await service.list(api);
    const jobs = stops.map(({ token, agentId, dueAt }, index) => ({
      agentId, token, dueAt, createdAt: epoch, state: index ? "skipped" : "scheduled",
    }));
    await mkdir(join(root, "agent-tower"));
    await writeFile(join(root, "agent-tower/resumes.json"), JSON.stringify(jobs));
    await service.tick(api);
    for (const agent of agents) Reflect.deleteProperty(agent, "usageScopeKey");
    advance();
    await service.tick(api);
    expect(send.mock.calls).toEqual([["one"]]);
  });

  it.each([undefined, "other"])("checks a scope change at the last refresh (%s)", async scope => {
    const { service, api, agents, advance, send } = await setup();
    const agent = Object.assign(agents[0], { usageScopeKey: "original" });
    await service.set(api, { ...(await service.list(api)).stops[0], enabled: true });
    const ref = api.agents.ref;
    let count = 0;
    api.agents.ref = ((id: string) => {
      const handle = ref(id);
      const refresh = handle.refresh;
      handle.refresh = async () => {
        if (++count === 3) Object.assign(agent, { usageScopeKey: scope });
        return refresh();
      };
      return handle;
    }) as typeof ref;
    advance();
    await service.tick(api);
    expect(send).toHaveBeenCalledTimes(scope ? 0 : 1);
  });

  it("resumes new stops across the project's workspaces and repeats for a new turn after reload", async () => {
    const { service, api, root, agents, advance, send, messages, clock } = await setup();
    agents[0].status = "running";
    expect(await service.setProject(api, { ...rule, prompt: "Continue testing", delayMinutes: 10 })).toEqual({ changed: true });
    service.dispose();
    const next = createResumeService(root, clock);
    advance(10);
    agents[2].workspaceId = "third";
    for (const agent of agents) Object.assign(agent, { status: "error", updatedAt: new Date(clock()).toISOString() });
    await next.tick(api);
    const { stops } = await next.list(api);
    expect(stops.map(stop => stop.state)).toEqual(["scheduled", "available", "scheduled"]);
    expect(stops[2]).toMatchObject({ automatic: true, delayMinutes: 10, dueAt: clock() + 7980000 });
    advance();
    await next.tick(api);
    expect(send).not.toHaveBeenCalled();
    advance(500);
    await next.tick(api);
    expect(send.mock.calls).toEqual([["one"], ["three"]]);
    agents[0].lastUserMessageAt = new Date(clock()).toISOString();
    advance(20);
    agents[0].updatedAt = new Date(clock()).toISOString();
    await next.tick(api);
    advance(8000);
    await next.tick(api);
    await next.tick(api);
    expect(send.mock.calls).toEqual([["one"], ["three"], ["one"]]);
    expect(messages).toEqual(Array(3).fill("Continue testing"));
  });

  it("requires explicit inclusion of existing stops and rejects cross-project and stale edits", async () => {
    const { service, api, agents, selection, advance, send } = await setup();
    const { stops } = await service.list(api);
    expect(await service.setProject(api, { ...rule, include: [selection, stops[1]] })).toEqual({ changed: false });
    expect((await service.list(api)).rules).toEqual([]);
    await service.setProject(api, rule);
    expect(await service.setProject(api, { ...rule, enabled: false })).toEqual({ changed: false });
    advance(10);
    agents[0].updatedAt = new Date(epoch + 10000).toISOString();
    await service.tick(api);
    expect((await service.list(api)).stops[0].state).toBe("skipped");
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("skips one paused turn before or after planning, then accepts a manual reservation", async () => {
    const { service, api, selection, agents, advance, send, messages, clock } = await setup();
    await service.setProject(api, { ...rule, include: [selection], prompt: "Project" });
    const stop = (await service.list(api)).stops[0];
    expect(stop.state).toBe("scheduled");
    expect(await service.set(api, { ...stop, enabled: false })).toEqual({ changed: true });
    expect(await service.set(api, { ...stop, enabled: true })).toEqual({ changed: false });
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    agents[0].lastUserMessageAt = agents[0].updatedAt = new Date(clock()).toISOString();
    const next = (await service.list(api)).stops[0];
    expect(await service.set(api, { ...next, enabled: false })).toEqual({ changed: true });
    await service.tick(api);
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    const skipped = (await service.list(api)).stops[0];
    expect(skipped.state).toBe("skipped");
    await service.set(api, { ...skipped, enabled: true, prompt: "Just once" });
    await service.tick(api);
    expect(messages).toEqual(["Just once"]);
  });

  it("accepts a skip clicked while an automatic job was being created, but rejects a stale edit", async () => {
    const { service, api, agents, advance, send, clock } = await setup();
    agents[0].status = "running";
    await service.setProject(api, rule);
    advance(1);
    Object.assign(agents[0], { status: "error", updatedAt: new Date(clock()).toISOString() });
    const pending = (await service.list(api)).stops[0];
    expect(pending.state).toBe("available");
    await service.tick(api);
    expect(await service.set(api, { ...pending, enabled: true, prompt: "stale" })).toEqual({ changed: false });
    expect(await service.set(api, { ...pending, enabled: false })).toEqual({ changed: true });
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    expect((await service.list(api)).stops[0].state).toBe("skipped");
  });

  it("rechecks the project if the workspace moves during quota verification", async () => {
    const { service, api, selection, workspaces, listUsage, advance, send, clock } = await setup();
    await service.setProject(api, { ...rule, include: [selection] });
    listUsage.mockImplementationOnce(async () => {
      workspaces[0].projectId = "beta";
      return { providers: [], fetchedAt: new Date(clock()).toISOString() };
    });
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    expect((await service.list(api)).stops[0].state).toBe("skipped");
  });

  it("disables automatic reservations while preserving manual ones in the same project", async () => {
    const { service, api, selection, agents, advance, send } = await setup();
    Object.assign(agents[2], { status: "error", workspaceId: "third" });
    const { stops } = await service.list(api);
    await service.set(api, { ...stops[2], enabled: true });
    await service.setProject(api, { ...rule, include: [selection] });
    await service.setProject(api, { ...rule, enabled: false, revision: 1 });
    advance();
    await service.tick(api);
    expect(send.mock.calls).toEqual([["three"]]);
    expect((await service.list(api)).stops[0].state).toBe("skipped");
  });

  it("applies changed delays from reset and can restore the default prompt for a single job", async () => {
    const { service, api, selection, messages, advance } = await setup();
    await service.setProject(api, { ...rule, include: [selection], delayMinutes: 30, prompt: "Project" });
    const stop = (await service.list(api)).stops[0];
    expect(stop).toMatchObject({ prompt: "Project", dueAt: epoch + 9180000 });
    await service.set(api, { ...stop, enabled: true, delayMinutes: 10, prompt: "" });
    expect((await service.list(api)).stops[0].dueAt).toBe(epoch + 7980000);
    advance(7980);
    await service.tick(api);
    expect(messages).toEqual([]);
    advance(16);
    await service.tick(api);
    expect(messages).toEqual([defaultResumePrompt]);
  });

  it("does not start an unknown reset delay until a fresh quota report confirms availability", async () => {
    const { service, api, agents, advance, send, listUsage, clock } = await setup();
    agents[0].lastError = "Individual quota reached.";
    const stop = (await service.list(api)).stops[0];
    await service.set(api, { ...stop, enabled: true, delayMinutes: 30 });
    advance();
    await service.tick(api);
    expect((await service.list(api)).stops[0].dueAt).toBeNull();
    listUsage.mockImplementation(async () => ({ fetchedAt: new Date(clock()).toISOString(), providers: [
      { providerId: provider, displayName: "Antigravity", status: "available", windows: [
        { label: "Gemini · 5h", remainingPct: 70 },
      ] },
    ] }));
    await service.tick(api);
    expect((await service.list(api)).stops[0].dueAt).toBe(clock() + 1800000);
    advance(1790);
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    advance(30);
    await service.tick(api);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not loop on immediate quota failures or send after a workspace changes projects", async () => {
    const { service, api, agents, workspaces, advance, send, clock, selection } = await setup();
    await service.setProject(api, { ...rule, include: [selection] });
    advance();
    await service.tick(api);
    agents[0].lastUserMessageAt = agents[0].updatedAt = new Date(clock()).toISOString();
    agents[0].lastError = "Individual quota reached. Resets in 1s.";
    advance(30);
    await service.tick(api);
    expect((await service.list(api)).stops[0].dueAt).toBe(clock() + 270000);
    workspaces[0].projectId = "beta";
    advance(300);
    await service.tick(api);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reads legacy reservations and validates minutes and prompt length at the RPC boundary", async () => {
    const { service, root, api, selection, advance, messages } = await setup();
    for (const delayMinutes of [-1, 0.5, 1441]) {
      expect(resumeProjectRpc.input.safeParse({ ...rule, delayMinutes }).success).toBe(false);
    }
    expect(resumeSetRpc.input.safeParse({ ...selection, prompt: "x".repeat(2001) }).success).toBe(false);
    await mkdir(join(root, "agent-tower"));
    await writeFile(join(root, "agent-tower/resumes.json"), JSON.stringify([
      { ...selection, state: "scheduled", createdAt: epoch, dueAt: epoch + 7380000 },
    ]));
    advance();
    await service.tick(api);
    expect(messages).toEqual([defaultResumePrompt]);
    expect((await service.list(api)).rules).toEqual([]);
  });
});

describe("quota stops", () => {
  it.each([
    ["codex", "gpt-5.4"], ["claude", "claude-sonnet"], ["claude", "group/minimax-first[1m]"],
    ["minimax", "MiniMax-M4"], ["antigravity", "gemini-pro"], [provider, "gemini-pro-orchestrator"],
  ])("resumes %s / %s on an explicit timed usage stop", async (providerId, model) => {
    const { service, api, agents, advance, send } = await setup();
    Object.assign(agents[0], { provider: providerId, model, lastError: "Usage limit reached. Resets in 5h." });
    const stop = (await service.list(api)).stops[0];
    expect(stop).toMatchObject({ agentId: base.id, provider: providerId, model, dueAt: epoch + 18000000 });
    await service.setProject(api, { ...rule, include: [stop] });
    advance(17999);
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    advance(30);
    await service.tick(api);
    expect(send.mock.calls).toEqual([[base.id]]);
  });

  it("does not assume a separate MiniMax report belongs to an untimed Claude routing group", async () => {
    const { service, api, agents, advance, send, listUsage, clock } = await setup();
    Object.assign(agents[0], { provider: "claude", model: "group/minimax-first[1m]", lastError: "Usage limit reached." });
    const stop = (await service.list(api)).stops[0];
    await service.setProject(api, { ...rule, include: [stop] });
    advance();
    listUsage.mockResolvedValue({ fetchedAt: new Date(clock()).toISOString(), providers: [
      { providerId: "minimax", displayName: "MiniMax", status: "available", windows: [{ label: "5h", remainingPct: 90 }] },
    ] });
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    expect((await service.list(api)).stops[0].state).toBe("scheduled");
  });

  it("recognizes a renewable limit with a verifiable time", () => {
    expect(resetTime("Usage limit reached at 2026-12-16T05:00:00Z. Resets in 2 hours.", epoch)).toBe(epoch + 7200000);
    expect(resetTime("Usage limit reached at 2026-12-16T05:00:00Z.", epoch)).toBeNull();
    expect(quotaStop(base)?.resetAt).toBe(epoch + 7380000);
    expect(resetTime("resets in 1d2h5m10s", epoch)).toBe(epoch + DAY + 7510000);
    expect(resetTime("try again at 3:00 PM (Asia/Shanghai)", epoch)).toBe(epoch + 7200000);
    expect(resetTime("resets at 9am (Asia/Shanghai)", epoch)).toBe(epoch + 72000000);
    expect(resetTime("resets in 1 hour 30 minutes", epoch)).toBe(epoch + 5400000);
    expect(resetTime("Retry after 2026-12-17T05:00:00Z", epoch)).toBe(epoch + DAY);
    expect(resetTime("额度已耗尽，1小时30分钟后重置", epoch)).toBe(epoch + 5400000);
  });

  it("excludes unrelated errors, cancelled turns and ordinary answers about quotas", () => {
    for (const lastError of ["429", "quota reached: billing", "usage_limit_reached: context length", "user cancelled: quota reached",
      "insufficient_quota", "payment required", "API unavailable", "too many tokens"]) {
      expect(quotaStop({ ...base, lastError })).toBeNull();
    }
    expect(quotaStop({ ...base, status: "idle" }, { type: "assistant_message", timestamp: base.updatedAt,
      message: "I tested a quota exhausted error. Resets in 1h." })).toBeNull();
    expect(quotaStop({ ...base, status: "idle", attentionReason: "finished" }, { type: "assistant_message", timestamp: base.updatedAt,
      message: "Usage limit reached is the error message our app displays. Retry in 1 minute. All requested tests passed." })).toBeNull();
  });

  it("offers separate opt-in controls, filters paused projects and never makes an approval", async () => {
    const { service, api, agents, send, advance } = await setup();
    const { stops } = await service.list(api);
    expect(stops.map(stop => stop.workspaceId)).toEqual(["first", "second"]);
    const first = { ...agents[0], quotaStop: stops[0] };
    const rows = activeRows([first, agents[1], agents[2]], new Map(), epoch);
    expect(filterActivity(rows, "First", "limited", "")).toEqual([rows[0]]);
    const paused = activeRows([first, { ...agents[1], quotaStop: stops[1] }], new Map(), epoch);
    const section = { label: "Local", project: { name: "First" }, rows: paused };
    const { counts, visible } = projectActivity([section], "limited", "");
    expect(counts).toEqual({ all: 1, working: 0, awaiting: 1, limited: 1 });
    expect(visible[0].rows).toHaveLength(2);
    expect(reviewItems(first)).toEqual([]);
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("requires the entire assistant reply to be a limit notice", () => {
    const stop = (message: string) => quotaStop({ ...base, status: "idle" },
      { type: "assistant_message", timestamp: base.updatedAt, message });
    expect(stop("Usage limit reached. Retry in 1 minute is the exact text I added to the dialog.")).toBeNull();
    expect(stop("Usage limit reached. Resets at 9am (Asia/Shanghai) per our example.")).toBeNull();
    expect(stop("Usage limit reached. Retry in 1 minute.")?.resetAt).toBe(epoch + 60000);
    expect(stop("Usage limit reached. Resets at 9am (Asia/Shanghai)")?.resetAt).toBe(epoch + 72000000);
    expect(stop("Usage limit reached. Retry after 2026-12-17T05:00:00Z")?.resetAt).toBe(epoch + DAY);
  });

  it.each(["Resets", "Retry", "Try again", "Available again", "Renews"])("uses the same reset formats for %s", verb => {
    const stop = (time: string) => quotaStop({ ...base, status: "idle" },
      { type: "assistant_message", timestamp: base.updatedAt, message: `Usage limit reached. ${verb} ${time}` });
    const due = epoch + 7200000;
    for (const time of ["at 3pm (Asia/Shanghai)", "after 15:00 (Asia/Shanghai)", "in 2 hours",
      "at 2026-12-16T07:00:00Z", `at ${due / 1000}`, `${due}`]) {
      expect(stop(time)?.resetAt, time).toBe(due);
    }
  });

  it("waits for the specified retry clock even with a positive report", async () => {
    const { service, api, agents, advance, send, listUsage, clock } = await setup();
    agents[0].lastError = "Usage limit reached. Retry at 9am (Asia/Shanghai)";
    listUsage.mockImplementation(async () => ({ fetchedAt: new Date(clock()).toISOString(), providers: [
      { providerId: provider, displayName: "Antigravity", status: "available", windows: [
        { label: "Gemini · 5h", remainingPct: 70 }, { label: "Gemini · Weekly", remainingPct: 80 },
      ] },
    ] }));
    const stop = (await service.list(api)).stops[0];
    await service.set(api, { ...stop, enabled: true });
    advance(60);
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    expect(listUsage).not.toHaveBeenCalled();
    advance(72000);
    await service.tick(api);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("persists only reservation metadata, survives reload, and sends once to each opted-in original session", async () => {
    const { service, root, api, clock, advance, send } = await setup();
    const { stops } = await service.list(api);
    for (const stop of stops) expect(await service.set(api, { ...stop, enabled: true })).toEqual({ changed: true });
    expect(await readFile(join(root, "agent-tower/resumes.json"), "utf8")).not.toContain(notice);
    service.dispose();
    const next = createResumeService(root, clock);
    await next.tick(api);
    expect(send).not.toHaveBeenCalled();
    advance();
    await Promise.all([next.tick(api), next.tick(api)]);
    expect(send.mock.calls).toEqual([["one"], ["two"]]);
    expect((await next.list(api)).stops).toEqual([]);
    expect(await next.set(api, { ...stops[0], enabled: true })).toEqual({ changed: false });
  });

  it("rejects stale subscriptions, honors cancellation and never resends an uncertain submission", async () => {
    const { service, api, selection, advance, send } = await setup();
    expect(await service.set(api, { ...selection, token: "wrong" })).toEqual({ changed: false });
    await service.set(api, selection);
    await service.set(api, { ...selection, enabled: false });
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    await service.set(api, selection);
    send.mockRejectedValueOnce(new Error("disconnected"));
    await service.tick(api);
    await service.tick(api);
    expect((await service.list(api)).stops[0].state).toBe("unconfirmed");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([{ status: "running" }, { status: "closed" }, { archivedAt: "now" }, { workspaceId: "elsewhere" },
    { model: "other" }, { provider: "other" }, { lastUserMessageAt: new Date(epoch).toISOString() },
    { attentionReason: "permission" }, { pendingPermissions: [{}] }, { parentAgentId: "another" }, { lastError: "canceled" },
    { activeTurn: { turnId: "abc", startedAt: null } }])("cancels if the agent changes %o", async changes => {
    const { service, api, agents, selection, advance, send } = await setup();
    await service.set(api, selection);
    Object.assign(agents[0], changes);
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("defers to Usage Auto Resume even if its reservation appears after scheduling", async () => {
    const { service, root, api, selection, advance, send } = await setup();
    await service.set(api, selection);
    await mkdir(join(root, "usage-auto-resume"));
    await writeFile(join(root, "usage-auto-resume/jobs.json"), JSON.stringify({ version: 1, jobs: [{ agentId: "one", state: "pending" }] }));
    expect((await service.list(api)).stops[0].state).toBe("external");
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([0, 1])("keeps an idle Antigravity quota stop in Active with waitingOn=%i", async waitingOn => {
    const { service, api, agents, timeline, advance, send } = await setup();
    const agent = agents[0] = { ...agents[0], model: "gemini-pro-orchestrator", status: "idle", lastError: undefined, waitingOn };
    timeline.mockResolvedValue({ entries: [{ timestamp: base.updatedAt, item: { type: "assistant_message", text: agyNotice } }] });
    const stop = (await service.list(api)).stops.find(row => row.agentId === agent.id);
    expect(stop).toMatchObject({ state: "available", dueAt: epoch + 6937000 });
    const rows = activeRows([{ ...agent, quotaStop: stop }], new Map(), epoch);
    expect(filterActivity(rows, "First", "limited", "")).toHaveLength(1);
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    expect(await service.set(api, { ...stop!, enabled: true })).toEqual({ changed: true });
    advance(6937);
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    advance(30);
    await service.tick(api);
    await service.tick(api);
    expect(send.mock.calls).toEqual([["one"]]);
  });

  it("does not treat ordinary replies or active background work as a paused Antigravity task", () => {
    const agent = { ...base, status: "idle", lastError: undefined, waitingOn: 1 };
    const tail = { type: "assistant_message", timestamp: base.updatedAt, message: agyNotice };
    for (const message of [agyNotice + " This is an example.", agyNotice.replace("Please upgrade", "Please change"),
      "Waiting for an agent.", "Usage limit reached."]) {
      expect(quotaStop(agent, { ...tail, message })).toBeNull();
    }
    for (const extra of [{ backgroundWork: { runningCount: 1 } }, { backgroundWork: { count: 1 } },
      { waitingOn: ["pending"] }, { provider: "other" }, { activeTurn: { turnId: "live", startedAt: null } },
      { pendingPermissions: [{}] }]) {
      expect(quotaStop({ ...agent, ...extra }, tail)).toBeNull();
    }
  });

  it("recognizes the final ACP notice in idle sessions but drops it after a new prompt", async () => {
    const { service, api, agents, timeline, advance, send } = await setup();
    agents[0].status = "idle";
    timeline.mockResolvedValue({ entries: [{ timestamp: base.updatedAt, item: { type: "assistant_message", text: notice } }] });
    const { stops } = await service.list(api);
    expect(stops[0].agentId).toBe("one");
    await service.set(api, { ...stops[0], enabled: true });
    timeline.mockResolvedValue({ entries: [{ timestamp: base.updatedAt, item: { type: "user_message", text: "stop" } }] });
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("never sends after a newer prompt even when the error snapshot is stale", async () => {
    const { service, api, selection, advance, send, timeline, clock } = await setup();
    await service.set(api, selection);
    advance();
    timeline.mockResolvedValue({ entries: [{ timestamp: new Date(clock()).toISOString(),
      item: { type: "user_message", text: "Stop", clientMessageId: "later" } }] });
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send without a verifiable timeline", async () => {
    const { service, api, selection, advance, send, timeline } = await setup();
    await service.set(api, selection);
    advance();
    timeline.mockRejectedValue(new Error("Offline"));
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["stop", "unchanged", "missing cursor"])("checks earlier pages behind eight notifications (%s)", async scenario => {
    const { service, api, selection, advance, send, timeline, clock } = await setup();
    await service.set(api, selection);
    advance();
    const cursor = { epoch: "first", seq: 42 };
    timeline.mockResolvedValueOnce({
      entries: Array.from({ length: 8 }, () => ({ timestamp: new Date(clock()).toISOString(), item: { type: "notification" } })),
      hasOlder: true, startCursor: scenario === "missing cursor" ? undefined : cursor,
    }).mockResolvedValueOnce({ hasNewer: true, entries: [{
      timestamp: scenario === "stop" ? new Date(clock() - 1000).toISOString() : base.lastUserMessageAt,
      item: { type: "user_message", text: "stop" },
    }] });
    await service.tick(api);
    expect(send).toHaveBeenCalledTimes(scenario === "unchanged" ? 1 : 0);
    if (scenario !== "missing cursor") expect(timeline).toHaveBeenCalledWith(expect.objectContaining({ direction: "before", cursor }));
  });

  it("drops a reservation when a new turn starts during the last timeline check", async () => {
    const { service, api, agents, advance, send, timeline, root } = await setup();
    agents[0].status = "idle";
    timeline.mockImplementation(async () => {
      const saved = await readFile(join(root, "agent-tower/resumes.json"), "utf8").catch(() => "[]");
      if (JSON.parse(saved).jobs?.[0]?.state === "unconfirmed") {
        agents[0] = { ...agents[0], status: "running", activeTurn: { turnId: "new", startedAt: base.updatedAt } };
      }
      return { entries: [{ timestamp: base.updatedAt, item: { type: "assistant_message", text: notice } }] };
    });
    const { stops } = await service.list(api);
    await service.set(api, { ...stops[0], enabled: true });
    advance();
    await service.tick(api);
    expect(agents[0].status).toBe("running");
    expect(send).not.toHaveBeenCalled();
  });

  it("holds a timed resume if the account is ambiguous and both subscriptions are empty", async () => {
    const { service, api, selection, advance, send, listUsage, clock } = await setup();
    await service.set(api, selection);
    advance();
    listUsage.mockResolvedValue({ fetchedAt: new Date(clock()).toISOString(), providers: ["primary", "secondary"].map(displayName =>
      ({ providerId: provider, displayName, status: "available", windows: [
        { label: "Gemini · 5h", remainingPct: 0, resetsAt: new Date(epoch + DAY).toISOString() },
      ] })) });
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("rechecks the original session after reserving the send", async () => {
    const { root, service, api, selection, advance, send } = await setup();
    await service.set(api, selection);
    advance();
    const original = api.agents.ref;
    vi.spyOn(api.agents, "ref").mockImplementation(id => {
      const handle = original(id);
      const refresh = handle.refresh;
      handle.refresh = async () => {
        const jobs = JSON.parse(await readFile(join(root, "agent-tower/resumes.json"), "utf8"));
        return jobs.jobs[0]?.state === "unconfirmed" ? null : refresh();
      };
      return handle;
    });
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
  });

  it("allows an untimed stop to resume only from a new positive quota report", async () => {
    const { service, api, agents, advance, send, listUsage, clock } = await setup();
    agents[0].lastError = "Individual quota reached.";
    const usage = (at: number) => ({ fetchedAt: new Date(at).toISOString(), providers: [
      { providerId: provider, displayName: "Antigravity", status: "available", windows: [
        { label: "Gemini · 5h", remainingPct: 70 }, { label: "Gemini · Weekly", remainingPct: 80 },
      ] },
    ] });
    const { stops } = await service.list(api);
    await service.set(api, { ...stops[0], enabled: true });
    advance(120);
    listUsage.mockResolvedValueOnce(usage(epoch));
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    listUsage.mockResolvedValueOnce(usage(clock()));
    await service.tick(api);
    expect(send).toHaveBeenCalledWith("one");
  });

  it("waits for matching model windows, excluding a different exhausted family", async () => {
    const { service, api, agents, advance, send, listUsage, clock } = await setup();
    agents[0].lastError = "Individual quota reached.";
    const usage = (remainingPct: number) => ({ fetchedAt: new Date(clock()).toISOString(), providers: [
      { providerId: provider, displayName: "Antigravity", status: "available", windows: [
        { label: "Gemini · 5h", remainingPct, resetsAt: new Date(epoch + 3600000).toISOString() },
        { label: "Claude and GPT · Weekly", remainingPct: 0, resetsAt: new Date(epoch + DAY).toISOString() },
      ] },
    ] });
    listUsage.mockImplementation(async () => usage(0));
    const { stops } = await service.list(api);
    await service.set(api, { ...stops[0], enabled: true });
    await service.tick(api);
    expect((await service.list(api)).stops[0].dueAt).toBe(epoch + 3600000);
    advance();
    await service.tick(api);
    expect(send).not.toHaveBeenCalled();
    listUsage.mockImplementation(async () => usage(85));
    await service.tick(api);
    expect(send).toHaveBeenCalledWith("one");
  });
});
