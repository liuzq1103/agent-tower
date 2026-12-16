import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createResumeService } from "../server/tower-resume";
import { DAY, quotaStop, resetTime } from "../server/quota-stop";
import { activeRows } from "../shared/tower-calls";
import { filterActivity, reviewItems } from "../shared/tower-review";
import type { DashboardAgent } from "../shared/agent-tree";

const epoch = Date.parse("2026-12-16T05:00:00Z");
const provider = "better-paseo-antigravity";
const notice = "Cloud Code Assist API error (429): Individual quota reached. Resets in 2h 3m.";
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
  const agents: (DashboardAgent & { lastError?: string })[] = [
    { ...base }, { ...base, id: "two", workspaceId: "second", model: "claude-sonnet" },
    { ...base, id: "three", status: "running" },
  ];
  let time = epoch;
  const clock = () => time;
  const send = vi.fn(async (_id: string) => {});
  const listUsage = vi.fn(async () => ({ providers: [] as unknown[], fetchedAt: new Date(time).toISOString() }));
  type Page = { entries: unknown[]; hasOlder?: boolean; startCursor?: { epoch: string; seq: number }; hasNewer?: boolean };
  const timeline = vi.fn(async (): Promise<Page> => ({ entries: [] }));
  const api = { providers: { listUsage }, agents: {
    list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { nextCursor: null } }),
    ref: (id: string) => ({
      refresh: async () => ({ agent: agents.find(agent => agent.id === id) }),
      timeline: { refetch: timeline },
      send: async () => send(id),
    }),
  } } as unknown as Parameters<ReturnType<typeof createResumeService>["list"]>[0];
  const service = createResumeService(root, clock);
  const selection = { agentId: base.id, token: quotaStop(base)!.token, enabled: true };
  return { service, root, api, agents, selection, send, listUsage, timeline, clock, advance: (seconds = 7500) => { time += seconds * 1000; } };
}

describe("quota stops", () => {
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
      if (JSON.parse(saved)[0]?.state === "unconfirmed") {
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
        return jobs[0]?.state === "unconfirmed" ? null : refresh();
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
