import { describe, expect, it, vi } from "vitest";
import { reviewItems, respondOnce, filterActivity, elapsedTurn } from "../shared/tower-review";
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

describe("AgentTower review queue", () => {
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
