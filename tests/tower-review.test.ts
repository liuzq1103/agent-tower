import { describe, expect, it, vi } from "vitest";
import { reviewItems, respondOnce, filterActivity, elapsedTurn, taskReviews, compactReview } from "../shared/tower-review";
import { agentActivity } from "../shared/agent-tree";
import type { DashboardAgent } from "../shared/agent-tree";

const request = {
  id: "read-1", provider: "claude", kind: "tool", name: "Bash", input: { command: "npm test" },
  suggestions: [{ type: "addRules" }],
};
const agent: DashboardAgent = {
  id: "one", provider: "claude", title: "Unit tests", status: "running", labels: {}, createdAt: "",
  workspaceId: "workspace", activeTurn: { turnId: "turn", startedAt: "2026-12-16T02:00:00Z" },
  pendingPermissions: [request],
};
const item = () => reviewItems(agent)[0]!;
const handle = (current: DashboardAgent | null) => ({
  refresh: vi.fn(async () => current && { agent: current }),
  respondToPermission: vi.fn(async () => {}),
});

const command = "Write-Output (47+15)";
const acp = {
  id: "permission:run", provider: "better-paseo-antigravity", kind: "tool", name: "run_command", title: command,
  input: { CommandLine: command, WaitMsBeforeAsync: 500, toolSummary: "Arithmetic" },
  detail: { type: "shell", command },
  actions: [{ id: "deny", label: "Deny", behavior: "deny" }, { id: "allow", label: "Allow", behavior: "allow" }],
};
const gravity = { ...agent, provider: acp.provider, pendingPermissions: [acp] };

describe("AgentTower task reviews", () => {
  it("starts long commands, descriptions and fallback titles in compact mode", () => {
    expect(compactReview(item())).toBe(false);
    expect(compactReview({ ...item(), details: "line\n".repeat(5) })).toBe(true);
    expect(compactReview({ ...item(), description: "a".repeat(200) })).toBe(true);
    expect(compactReview({ name: "a".repeat(201), description: "", details: "" })).toBe(true);
  });
  it("sends the exact Antigravity single-use action and shows the command once", async () => {
    const row = reviewItems(gravity)[0]!;
    expect(row.name).toBe("run_command");
    expect(row.details.split(command)).toHaveLength(2);
    for (const behavior of ["allow", "deny"] as const) {
      const api = handle(gravity);
      expect(await respondOnce(api, row, behavior)).toBe("sent");
      expect(api.respondToPermission).toHaveBeenCalledWith({ requestId: acp.id, response: { behavior, selectedActionId: behavior } });
    }
  });

  it("distinguishes explicit one-time actions from persistent choices and changed options", async () => {
    const actions = [
      { id: "allow_always", label: "Always allow", behavior: "allow" },
      { id: "reject_once", label: "Reject once", behavior: "deny" },
      { id: "allow_once", label: "Allow once", behavior: "allow" },
    ];
    const current = { ...gravity, pendingPermissions: [{ ...acp, actions, input: {} }] };
    const row = reviewItems(current)[0]!;
    expect(row.details).toBe(command);
    const api = handle(current);
    expect(await respondOnce(api, row, "deny")).toBe("sent");
    expect(api.respondToPermission).toHaveBeenCalledWith({ requestId: acp.id, response: { behavior: "deny", selectedActionId: "reject_once" } });
    expect(await respondOnce(handle(gravity), row, "allow")).toBe("stale");
    for (const invalid of [actions.slice(0, 2), [...actions, actions[2]], [...actions, { ...actions[2], id: "yes" }],
      [{ ...acp.actions[1], label: "Always allow" }, acp.actions[0]], [{ ...acp.actions[0], intent: "dismiss" }, acp.actions[1]]]) {
      expect(reviewItems({ ...gravity, pendingPermissions: [{ ...acp, actions: invalid }] })[0]?.actionable).toBe(false);
    }
  });

  it("keeps independent child sessions separate and resolves nested provider requests via their actual owner", async () => {
    const child = { ...agent, id: "two", parentAgentId: agent.id };
    const nested = { ...agent, id: "subagent:one:deep", subagent: true as const, parentAgentId: "subagent:one:worker", pendingPermissions: [] };
    const parent = { ...agent, pendingPermissions: [{ ...request, metadata: { subagentId: "deep" } }] };
    const result = taskReviews([parent, child, nested]);
    expect(result.agents.map(agentActivity)).toEqual(["working", "awaiting", "awaiting"]);
    expect(result.items.has(parent.id)).toBe(false);
    expect(result.items.get(child.id)?.[0]?.agent.id).toBe(child.id);
    const row = result.items.get(nested.id)![0]!;
    expect(row.agent.id).toBe(parent.id);
    expect(await respondOnce(handle(child), row, "allow")).toBe("stale");
    expect(await respondOnce(handle(parent), row, "allow")).toBe("sent");
    expect(taskReviews([parent]).items.get(parent.id)).toHaveLength(1);
    expect(taskReviews([parent, { ...nested, status: "idle" }]).items.get(parent.id)).toHaveLength(1);
    expect(taskReviews([parent, { ...nested, workspaceId: "other" }]).items.get(parent.id)).toHaveLength(1);
    const mixed = { ...parent, pendingPermissions: [...parent.pendingPermissions, { ...request, id: "local" }] };
    const both = taskReviews([mixed, nested]);
    expect(both.items.get(parent.id)?.map(item => item.requestId)).toEqual(["local"]);
    expect(both.items.get(nested.id)?.map(item => item.requestId)).toEqual([request.id]);
    expect(both.agents.map(agentActivity)).toEqual(["awaiting", "awaiting"]);
  });

  it("rejects a changed Antigravity command even with the same tool and action IDs", async () => {
    const updated = { ...acp, input: { ...acp.input, CommandLine: "Write-Output 9" } };
    const api = handle({ ...gravity, pendingPermissions: [updated] });
    expect(await respondOnce(api, reviewItems(gravity)[0]!, "allow")).toBe("stale");
    expect(api.respondToPermission).not.toHaveBeenCalled();
  });

  it("does not authorize a title alone or conflicting command fields", () => {
    for (const changes of [
      { input: {}, detail: { type: "unknown" } },
      { input: { toolSummary: "Check results" }, detail: undefined },
      { detail: { type: "unknown", command: "other command" } },
      { detail: { type: "shell", command: "other command" } },
    ]) {
      const row = reviewItems({ ...gravity, pendingPermissions: [{ ...acp, ...changes }] })[0]!;
      expect(row.actionable).toBe(false);
    }
  });

  it("keeps each tool request distinct and never applies suggested rules", async () => {
    const second = { ...request, id: "read-2" };
    const current = { ...agent, pendingPermissions: [request, second] };
    const rows = reviewItems(current);
    expect(rows.map(row => row.requestId)).toEqual(["read-1", "read-2"]);
    expect(rows[0]?.details).toContain("npm test");
    for (const behavior of ["allow", "deny"] as const) {
      const api = handle(current);
      expect(await respondOnce(api, rows[1]!, behavior)).toBe("sent");
      expect(api.respondToPermission.mock.calls).toEqual([[{ requestId: "read-2", response: { behavior } }]]);
    }
  });

  it("routes non-binary or incomplete prompts to the session", async () => {
    for (const changes of [{ kind: "question" }, { kind: "mode" }, { kind: "plan" }, { kind: "other" },
      { actions: [{ id: "always", behavior: "allow" }] }, { name: "AskUserQuestion" }, { name: "ExitPlanMode" },
      { id: "" }, { input: undefined }, { input: { command: "x".repeat(20000) } }]) {
      const current = { ...agent, pendingPermissions: [{ ...request, ...changes }] };
      const row = reviewItems(current)[0]!;
      expect(row.actionable).toBe(false);
      const api = handle(current);
      expect(await respondOnce(api, row, "allow")).toBe("stale");
      expect(api.respondToPermission).not.toHaveBeenCalled();
    }
    expect(reviewItems({ ...agent, pendingPermissions: [], requiresAttention: true, attentionReason: "permission" })[0]?.actionable).toBe(false);
    expect(reviewItems({ ...agent, subagent: true })).toEqual([]);
    expect(reviewItems({ ...agent, archivedAt: "today" })).toEqual([]);
  });

  it("checks the live agent, turn and exact request again before answering", async () => {
    for (const current of [null, { ...agent, id: "two" }, { ...agent, workspaceId: "other" },
      { ...agent, status: "closed" }, { ...agent, status: "error" }, { ...agent, pendingPermissions: [] },
      { ...agent, activeTurn: { turnId: "next", startedAt: null } },
      { ...agent, pendingPermissions: [request, request] },
      { ...agent, pendingPermissions: [{ ...request, input: { command: "npm run build" } }] },
    ]) {
      const api = handle(current);
      expect(await respondOnce(api, item(), "allow")).toBe("stale");
      expect(api.respondToPermission).not.toHaveBeenCalled();
    }
  });

  it("keeps shell arguments and cwd visible and treats duplicate IDs as ambiguous", () => {
    const shell = { ...request, detail: { type: "shell", command: "npm test", cwd: "/example" } };
    expect(reviewItems({ ...agent, pendingPermissions: [shell] })[0]?.details).toContain("/example");
    expect(reviewItems({ ...agent, pendingPermissions: [request, request] }).some(row => row.actionable)).toBe(false);
  });
  it("does not submit after leaving a screen while a refresh is in flight", async () => {
    const api = handle(agent);
    let mounted = true;
    const result = respondOnce(api, item(), "allow", () => mounted);
    mounted = false;
    expect(await result).toBe("stale");
    expect(api.respondToPermission).not.toHaveBeenCalled();
  });
  it("keeps request arguments and tool identity visible even with a custom title", () => {
    const codex = { ...request, provider: "codex", name: "exec_command", title: "Run tests", input: { cmd: "npm test", workdir: "/sample" } };
    const row = reviewItems({ ...agent, provider: "codex", pendingPermissions: [codex] })[0]!;
    expect(row.actionable).toBe(true);
    expect(row.name).toContain("exec_command");
    expect(row.details).toContain("/sample");
    expect(row.details).toContain("npm test");
  });
  it("leaves sensitive commands and hidden direction changes in the original session", () => {
    for (const command of ["echo test\u202e", "curl -H 'Authorization: Bearer private-example'", "npm login --password=secret"]) {
      const sensitive = { ...request, input: { command, description: command } };
      const row = reviewItems({ ...agent, pendingPermissions: [sensitive] })[0]!;
      expect(row.actionable).toBe(false);
      expect(row.details).toBe("");
      expect(row.description).toBe("");
    }
  });
});

describe("activity controls", () => {
  it("searches projects, agents, and live routes without mixing working and waiting", () => {
    const waiting = { agent, calls: [] };
    const working = { agent: { ...agent, id: "two", pendingPermissions: [], title: "Release" }, calls: [{ model: "MiniMax-M4" }] };
    const rows = [waiting, working];
    expect(filterActivity(rows, "Atlas", "working", " atlas ")).toEqual([working]);
    expect(filterActivity(rows, "Atlas", "awaiting", "UNIT")).toEqual([waiting]);
    expect(filterActivity(rows, "Atlas", "all", "minimax")).toEqual([working]);
    expect(filterActivity(rows, "Atlas", "all", "no match")).toEqual([]);
  });
  it("shows elapsed turn time only for a known, active turn", () => {
    const now = Date.parse("2026-12-16T03:02:03Z");
    expect(elapsedTurn(agent, now)).toBe("1:02:03");
    expect(elapsedTurn({ ...agent, activeTurn: null }, now)).toBeNull();
    expect(elapsedTurn(agent, 0)).toBeNull();
    expect(elapsedTurn({ ...agent, status: "idle", pendingPermissions: [] }, now)).toBeNull();
  });
});
