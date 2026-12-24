import { describe, expect, it } from "vitest";
import { correlateTrace } from "../server/tower-calls";
import type { DashboardAgent } from "../shared/agent-tree";
import { activeRows, activityFlow, callsForAgent, orchestrationGroups, paseoModel, projectColumns } from "../shared/tower-calls";

const at = "2026-12-11T02:00:00Z";
const now = Date.parse(at);
const agent = { id: "agent-1", persistence: { sessionId: "actual-session", provider: "claude" } };
const route = (values: Record<string, unknown> = {}) => ({
  id: 1, seq: 1, time: at, session: "actual-session", provider: "codex", model: "group/example",
  order: [{ id: "key-secret", provider: "zhipu", name: "private@example.com" }],
  tries: [{ id: "key-secret", model: "glm-5.4", effort: "high" }],
  done: false, contentAt: now, estTok: 2200, folder: "sensitive-folder", ...values,
});

describe("live gateway call correlation", () => {
  it("keeps the agent moving between calls without treating a completed request as live", () => {
    const running = { ...agent, status: "running", labels: {}, createdAt: at, provider: "claude" };
    const [done] = correlateTrace({ routes: [route({ done: true, served: "actual", status: 200 })] }, [agent]);
    const [live] = correlateTrace({ routes: [route()] }, [agent]);
    expect(done.modelSource).toBe("served");
    expect(live.modelSource).toBe("target");
    expect(activityFlow(running, [])).toBe("agent");
    expect(activityFlow(running, [done])).toBe("agent");
    expect(activityFlow(running, [live, done])).toBe("gateway");
    expect(activityFlow({ ...running, pendingPermissions: [{}] }, [])).toBe("static");
    expect(activityFlow({ ...running, status: "idle" }, [done])).toBe("static");
  });

  it("uses the provider runtime without Magpie only for the matching session", () => {
    const a = { ...agent, status: "running", labels: {}, createdAt: at, provider: "claude", model: "configured" };
    const runtimeInfo = { provider: "claude", sessionId: agent.persistence.sessionId, model: "runtime" };
    expect(paseoModel({ ...a, runtimeInfo })).toEqual({ model: "runtime", source: "tower.runtimeModel" });
    expect(paseoModel({ ...a, runtimeInfo: { ...runtimeInfo, sessionId: "another" } }).model).toBe("configured");
    expect(paseoModel({ ...a, runtimeInfo: { ...runtimeInfo, provider: "other" } }).model).toBe("configured");
    expect(paseoModel(a).source).toBe("tower.configuredRoute");
  });
  it("pairs only the last attempt with a unique short account and honors privacy", () => {
    const order = [{ id: "first", provider: "codex", who: "wrong@example.com" },
      { id: "second", provider: "claude", who: "team.2@example.org" }];
    const tries = [{ id: "first" }, { id: "second", model: "opus" }];
    const trace = { routes: [route({ order, tries })] };
    const result = correlateTrace(trace, [agent], true);
    expect(result[0]).toMatchObject({ provider: "claude", model: "opus", accountName: "team.2" });
    expect(JSON.stringify(result)).not.toMatch(/wrong|second|@/);
    expect(correlateTrace(trace, [agent], false)[0]).not.toHaveProperty("accountName");
    for (const options of [order.slice(0, 1), [...order, order[1]], [{ id: "second", who: "sk-private@example.com" }],
      [{ id: "second", who: "key-value" }], [{ id: "second", name: "label@example.com" }]]) {
      expect(correlateTrace({ routes: [route({ order: options, tries })] }, [agent], true)[0]).not.toHaveProperty("accountName");
    }
  });

  it("shows the active destination and estimate only for an exact, unique session", () => {
    const result = correlateTrace({ routes: [route(), route({ id: 2, session: "actual" })] }, [agent]);
    expect(result).toMatchObject([{
      id: "1", agentId: "agent-1", provider: "zhipu", model: "glm-5.4", requestedModel: "group/example", effort: "high",
      state: "answering", estimatedOutput: 2200, tokens: null,
    }]);
    expect(JSON.stringify(result)).not.toMatch(/key-secret|sensitive-folder|private@example\.com|actual-session/);
    expect(correlateTrace({ routes: [route()] }, [agent, { ...agent, id: "agent-2" }])).toEqual([]);
  });

  it("preserves the request key across updates and shows measured counts on completion", () => {
    const updates = [route({ seq: 2, done: true, status: 200, ms: 100 }), route()];
    expect(correlateTrace({ routes: updates }, [agent])).toMatchObject([{ state: "completed" }]);
    const request = correlateTrace({ routes: [route({ contentAt: 0, estTok: 0 })] }, [agent])[0]!;
    const complete = correlateTrace({ routes: [route({
      seq: 9, done: true, status: 200, ms: 900, served: "glm-5.4", tokens: 4200, out: 300,
    })] }, [agent])[0]!;
    expect(request.state).toBe("requesting");
    expect(complete).toMatchObject({
      id: request.id, state: "completed", completedAt: now + 900, model: "glm-5.4", tokens: 4200,
      outputTokens: 300, estimatedOutput: null,
    });
    expect(correlateTrace({ routes: [route({ done: true, status: 503 })] }, [agent])[0]?.state).toBe("failed");
  });

  it("keeps overlapping live requests and a recently completed call visible briefly", () => {
    const calls = correlateTrace({ routes: [route(), route({ id: 2, done: true, status: 200, ms: 900 })] }, [agent]);
    const idle: DashboardAgent = { id: agent.id, provider: "claude", labels: {}, createdAt: at, status: "idle" };
    const running = { ...idle, status: "running" };
    expect(callsForAgent(calls, running, now + 1_000).map(({ id }) => id)).toEqual(["1", "2"]);
    expect(callsForAgent(calls, running, now + 20_000).map(({ id }) => id)).toEqual(["1"]);
    expect(callsForAgent(calls, idle, now + 1_000).map(({ id }) => id)).toEqual(["2"]);
    expect(callsForAgent(calls, idle, now + 20_000)).toEqual([]);
  });

  it("hides a stopped project with an errored delegate and stale trace, but keeps real permission waits", () => {
    const root: DashboardAgent = { id: "root", provider: "claude", labels: {}, createdAt: at, status: "idle" };
    const child = { ...root, id: agent.id, parentAgentId: root.id, status: "error", requiresAttention: true, attentionReason: "error" };
    const trace = new Map([[child.id, correlateTrace({ routes: [route(), route({ id: 2, done: true, status: 200, ms: 30 })] }, [agent])]]);
    expect(activeRows([root, child], trace, now + 100)).toEqual([]);
    expect(activeRows([root, { ...child, status: "idle" }], trace, now + 100)).toEqual([]);
    expect(activeRows([root, { ...child, status: "idle", attentionReason: "permission" }], trace, now + 100))
      .toMatchObject([{ parent: root, calls: [] }]);
    const retry = { ...child, status: "running", activeTurn: { turnId: "new", startedAt: new Date(now + 4000).toISOString() } };
    expect(activeRows([root, retry], trace, now + 4100)).toMatchObject([{ agent: retry, calls: [] }]);
  });
});

it("lays out as many project columns as fit, capped at three", () => {
  expect(projectColumns(1, 1700)).toBe(1);
  expect(projectColumns(2, 1000)).toBe(2);
  expect(projectColumns(3, 1100)).toBe(3);
  expect(projectColumns(3, 888)).toBe(3);
  expect(projectColumns(3, 887.5)).toBe(2);
  expect(projectColumns(2, 588)).toBe(2);
  expect(projectColumns(3, 587)).toBe(1);
  expect(projectColumns(0, 1120)).toBe(1);
  expect(projectColumns(3, 0)).toBe(1);
  expect(projectColumns(3, 1600)).toBe(3);
  expect(projectColumns(9, 1600)).toBe(3);
  expect(projectColumns(4, 700)).toBe(2);
});

it("keeps concurrent routes grouped under their real root even when it is idle", () => {
  const root: DashboardAgent = { id: "root", provider: "claude", labels: {}, createdAt: at, status: "idle" };
  const worker: DashboardAgent = { ...root, id: "worker", parentAgentId: root.id, status: "running" };
  const nested: DashboardAgent = { ...worker, id: "nested", parentAgentId: worker.id };
  const other: DashboardAgent = { ...root, id: "other", status: "running" };
  const rows = [{ agent: worker }, { agent: nested }, { agent: other }];
  expect(orchestrationGroups(rows, [root, worker, nested, other])).toEqual([
    { leader: root, rows: rows.slice(0, 2) },
    { leader: other, rows: rows.slice(2) },
  ]);
});
