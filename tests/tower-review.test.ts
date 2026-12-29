import { describe, expect, it, vi } from "vitest";
import { reviewItems, respondOnce, filterActivity, projectActivity, elapsedTurn, taskReviews, compactReview } from "../shared/tower-review";
import { agentActivity } from "../shared/agent-tree";
import type { DashboardAgent } from "../shared/agent-tree";
import { codexProgress } from "./codex-mcp-fixture";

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
  it("offers only Codex MCP single-use decisions despite persistence options", async () => {
    for (const actions of [codexProgress.actions, [codexProgress.actions[3], codexProgress.actions[0]]]) {
      const current = { ...agent, provider: "codex", pendingPermissions: [{ ...codexProgress, actions }] };
      const row = taskReviews([current]).items.get(agent.id)![0]!;
      expect(row.actionable).toBe(true);
      expect(row.actions).toEqual({ allow: "allow_once", deny: "deny" });
      for (const behavior of ["allow", "deny"] as const) {
        const api = handle(current);
        expect(await respondOnce(api, row, behavior)).toBe("sent");
        expect(api.respondToPermission.mock.calls).toEqual([[{ requestId: "req", response: {
          behavior, selectedActionId: behavior === "allow" ? "allow_once" : "deny",
        } }]]);
      }
    }
  });

  it("keeps input forms, ambiguous actions and mismatched Codex approvals in the session", async () => {
    const { input, actions } = codexProgress;
    const current = { ...agent, provider: "codex", pendingPermissions: [codexProgress] };
    const row = reviewItems(current)[0]!;
    for (const change of [
      { input: { ...input, mode: "url", url: "https://example.com" } },
      { input: { ...input, requestedSchema: { type: "object", properties: { answer: { type: "string" } } } } },
      { input: { ...input, requestedSchema: { type: "object", required: ["answer"] } } },
      { actions: actions.slice(0, 3) }, { actions: actions.slice(1) }, { actions: [] },
      { actions: [...actions, actions[3]] }, { actions: [...actions, { ...actions[3], id: "other" }] },
      { actions: [{ ...actions[0], intent: "implement" }, actions[3]] },
      { actions: [actions[0], { ...actions[3], label: "Always allow" }] },
      { mcp: { server: "other", tool: "progress_show" } }, { name: "paseo.other" },
    ]) {
      const changed = { ...current, pendingPermissions: [{ ...codexProgress, ...change }] };
      expect(reviewItems(changed)[0]?.actionable).toBe(false);
      expect(await respondOnce(handle(changed), row, "allow")).toBe("stale");
    }
  });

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

  it("counts a mirrored AGY command once while preserving notification options and review limits", async () => {
    const withCommand = (line: string, timeout = 120) => ({ ...gravity, pendingPermissions: [{
      ...acp, title: line, input: { ...acp.input, CommandLine: line, NotificationTimeoutSeconds: timeout },
      detail: { type: "shell", command: line },
    }] });
    const line = "Write-Output ".padEnd(8044, "x");
    const current = withCommand(line);
    const row = reviewItems(current)[0]!;
    expect(row.actionable).toBe(true);
    expect(compactReview(row)).toBe(true);
    expect(row.details.startsWith(line)).toBe(true);
    expect(row.details.split(line)).toHaveLength(2);
    expect(row.details).toContain('"NotificationTimeoutSeconds": 120');
    for (const behavior of ["allow", "deny"] as const) {
      const api = handle(current);
      expect(await respondOnce(api, row, behavior)).toBe("sent");
      expect(api.respondToPermission).toHaveBeenCalledWith({ requestId: acp.id,
        response: { behavior, selectedActionId: behavior } });
    }
    expect(await respondOnce(handle(withCommand(line, 121)), row, "allow")).toBe("stale");
    expect(reviewItems(withCommand("x".repeat(12001)))[0]?.actionable).toBe(false);
    expect(reviewItems(withCommand("password=example"))[0]?.actionable).toBe(false);
  });

  it("shows matching working directories once and preserves additional shell details", () => {
    const line = "Write-Output ".padEnd(8044, "x");
    const itemFor = (cwd: string) => reviewItems({ ...gravity, pendingPermissions: [{
      ...acp, input: { CommandLine: line, Cwd: "/work", NotificationTimeoutSeconds: 120 },
      detail: { type: "shell", command: line, cwd, extraOption: "review this" },
    }] })[0]!;
    const row = itemFor("/work");
    expect(row.actionable).toBe(true);
    expect(row.details.startsWith("cwd: /work\n" + line)).toBe(true);
    expect(row.details.split("/work")).toHaveLength(2);
    expect(row.details).toContain("review this");
    expect(itemFor("/elsewhere").actionable).toBe(false);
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
  const working = { agent: { ...agent, pendingPermissions: [], title: "Build" }, calls: [] };
  const worker = { agent: { ...working.agent, id: "child", subagent: true as const, title: "Test" }, calls: [] };
  const projects = [
    { label: "Local", project: { name: "First" }, rows: [working, worker] },
    { label: "Mainserver", project: { name: "Second" }, rows: [working] },
  ];

  it("counts two projects with three active sessions once each and keeps all matching rows", () => {
    for (const filter of ["all", "working"] as const) {
      const { counts, visible } = projectActivity(projects, filter, "");
      expect(counts).toEqual({ all: 2, working: 2, awaiting: 0, limited: 0 });
      expect(visible).toEqual(projects);
      expect(visible).toHaveLength(counts[filter]);
    }
    expect(projectActivity(projects, "awaiting", "").visible).toEqual([]);
    expect(projectActivity([], "all", "").counts).toEqual({ all: 0, working: 0, awaiting: 0, limited: 0 });
  });

  it("counts each mixed project in every matching filter and searches before counting", () => {
    const waiting = { agent: { ...agent, id: "request", title: "Approval" }, calls: [] };
    const mixed = [{ ...projects[0], rows: [working, waiting, worker] }, projects[1]];
    const result = projectActivity(mixed, "awaiting", "");
    expect(result.counts).toEqual({ all: 2, working: 2, awaiting: 1, limited: 0 });
    expect(result.visible).toEqual([{ ...mixed[0], rows: [waiting] }]);
    expect(projectActivity(mixed, "working", "approval")).toEqual({
      counts: { all: 1, working: 0, awaiting: 1, limited: 0 }, visible: [],
    });
    expect(projectActivity(mixed, "all", " MAINserver ").visible).toEqual([projects[1]]);
    expect(projectActivity(mixed, "working", "test").visible[0].rows).toEqual([worker]);
    expect(mixed[0].rows).toHaveLength(3);
  });

  it("distinguishes identically named project cards on two hosts", () => {
    const same = [projects[0], { ...projects[0], label: "Mainserver" }];
    expect(projectActivity(same, "all", "First").counts.all).toBe(2);
    expect(projectActivity(same, "working", "local").counts.working).toBe(1);
  });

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
