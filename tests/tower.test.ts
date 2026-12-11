import { describe, expect, it } from "vitest";
import { agentNode, type AgentNode, type DashboardAgent } from "../shared/agent-tree";
import { clampGraceMinutes, commonTheme, displayTitle, isPlaceholderTitle, projectHasActiveWork, pruneTree, towerActivity, towerForest, trackActive, type TowerActivity } from "../shared/tower";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const MIN = 60_000;
const agent = (id: string, status = "idle", extra: Partial<DashboardAgent> = {}): DashboardAgent => ({ id, provider: "codex", model: "m1", status, labels: {}, createdAt: "2026-01-01T00:00:00Z", ...extra });
const node = (id: string, status = "idle", children: AgentNode[] = [], extra: Partial<DashboardAgent> = {}) => agentNode(agent(id, status, extra), children);

describe("grace state machine", () => {
  it("working and awaiting are active, idle is not", () => {
    expect(towerActivity(agent("a", "running"), undefined, NOW, 5 * MIN)).toBe("working");
    expect(towerActivity(agent("a", "idle", { pendingPermissions: [{}] }), undefined, NOW, 5 * MIN)).toBe("awaiting");
    expect(towerActivity(agent("a", "idle"), undefined, NOW, 5 * MIN)).toBe("idle");
  });
  it("keeps grace within the window and drops it after", () => {
    expect(towerActivity(agent("a"), NOW - 4 * MIN, NOW, 5 * MIN)).toBe("grace");
    expect(towerActivity(agent("a"), NOW - 5 * MIN, NOW, 5 * MIN)).toBe("idle");
  });
  it("tracks active → idle transitions", () => {
    let seen = trackActive(new Map(), [agent("a", "running")], NOW - 30 * MIN);
    seen = trackActive(seen, [agent("a", "idle")], NOW);
    expect(seen.get("a")?.at).toBe(NOW);
    expect(towerActivity(agent("a"), seen.get("a")?.at, NOW, 5 * MIN)).toBe("grace");
    expect(towerActivity(agent("a"), seen.get("a")?.at, NOW + 5 * MIN, 5 * MIN)).toBe("idle");
  });
  it("seeds first sightings from updatedAt and drops vanished agents", () => {
    const seen = trackActive(new Map([["gone", { at: NOW, active: true }]]), [agent("b", "idle", { updatedAt: new Date(NOW - MIN).toISOString() })], NOW);
    expect([...seen]).toEqual([["b", { at: NOW - MIN, active: false }]]);
  });
  it("clamps grace minutes to 5..10", () => {
    expect(clampGraceMinutes(2)).toBe(5);
    expect(clampGraceMinutes(12)).toBe(10);
    expect(clampGraceMinutes("x")).toBe(5);
    expect(clampGraceMinutes(7)).toBe(7);
  });
});

const by = (map: Record<string, TowerActivity>) => (n: AgentNode) => map[n.agent.id] ?? "idle";

it("keeps a project only while it has active work, an awaiting agent, or a working subagent", () => {
  const idle = agent("idle", "idle", { updatedAt: new Date(NOW).toISOString() });
  expect(projectHasActiveWork([])).toBe(false);
  expect(projectHasActiveWork([idle, agent("archived", "running", { archivedAt: idle.updatedAt })])).toBe(false);
  expect(projectHasActiveWork([idle, agent("working", "running")])).toBe(true);
  expect(projectHasActiveWork([idle, agent("waiting", "idle", { pendingPermissions: [{}] })])).toBe(true);
  expect(projectHasActiveWork([idle, agent("child", "running", { subagent: true, parentAgentId: idle.id })])).toBe(true);
});

describe("tree keep-alive and folding", () => {
  const tree = node("root", "idle", [
    node("mid", "idle", [node("leaf", "running"), node("idle1"), node("idle2")]),
    node("idle3"),
  ]);
  it("keeps all ancestors of an active node and folds idle siblings", () => {
    const pruned = pruneTree(tree, by({ leaf: "working" }))!;
    expect(pruned.agent.id).toBe("root");
    expect(pruned.children.map((c) => c.agent.id)).toEqual(["mid"]);
    expect(pruned.folded.map((c) => c.agent.id)).toEqual(["idle3"]);
    const mid = pruned.children[0]!;
    expect(mid.children.map((c) => c.agent.id)).toEqual(["leaf"]);
    expect(mid.folded).toHaveLength(2);
  });
  it("grace nodes keep their branch", () => {
    const pruned = pruneTree(tree, by({ idle3: "grace" }))!;
    expect(pruned.children.map((c) => c.agent.id)).toEqual(["idle3"]);
    expect(pruned.folded.map((c) => c.agent.id)).toEqual(["mid"]);
  });
  it("drops fully idle trees", () => {
    expect(pruneTree(tree, by({}))).toBeNull();
  });
  it("an expanded parent shows its idle children", () => {
    const pruned = pruneTree(tree, by({ leaf: "working" }), new Set(["mid"]))!;
    expect(pruned.children[0]!.children.map((c) => c.agent.id)).toEqual(["leaf", "idle1", "idle2"]);
    expect(pruned.children[0]!.folded).toEqual([]);
    expect(pruned.children[0]!.idleCount).toBe(2);
  });
  it("active filter hides idle solo agents and empty projects", () => {
    const forest = { trees: [tree], solo: [node("s1"), node("s2", "running")] };
    const active = towerForest(forest, "active", by({ s2: "working" }));
    expect(active.trees).toEqual([]);
    expect(active.solo.map((n) => n.agent.id)).toEqual(["s2"]);
    expect(towerForest(forest, "all", by({})).solo).toHaveLength(2);
    expect(towerForest(forest, "idle", by({ s2: "working" })).solo.map((n) => n.agent.id)).toEqual(["s1"]);
  });
});

describe("titles", () => {
  it("detects placeholder titles", () => {
    for (const t of ["", "# 任务", "#任务", "Task", "New agent", "# Task #A1B2", null]) expect(isPlaceholderTitle(t)).toBe(true);
    expect(isPlaceholderTitle("Fix login bug")).toBe(false);
  });
  it("falls back to prompt hint, then children theme, then placeholder", () => {
    const untitled = node("p", "running", [node("c1", "idle", [], { title: "Refactor auth module" }), node("c2", "idle", [], { title: "Test auth module" })], { title: "# 任务" });
    expect(displayTitle(untitled, "一二三四五六七八九十一二三四五六七八九十二十一")).toEqual({ text: "一二三四五六七八九十一二三四五六七八九十…", source: "prompt" });
    expect(displayTitle(untitled)).toEqual({ text: "auth module", source: "children" });
    expect(displayTitle(node("x", "idle", [], { title: "" }))).toEqual({ text: "m1", source: "placeholder" });
    expect(displayTitle(node("y", "idle", [], { title: "Real title" })).source).toBe("native");
  });
  it("omits a theme when there is only one child", () => {
    expect(commonTheme(["only one"])).toBe("");
  });
});
