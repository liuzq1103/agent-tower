import { agentActivity, isHidden, type AgentForest, type AgentNode, type DashboardAgent } from "./agent-tree";

/** working/awaiting are active; grace is a recently active node kept visible; idle is hidden or folded. */
export type TowerActivity = "working" | "awaiting" | "grace" | "idle";
export type TowerFilter = "active" | "all" | "working" | "awaiting" | "idle";
export const TOWER_FILTERS: readonly TowerFilter[] = ["active", "all", "working", "awaiting", "idle"];

export const GRACE_MIN_MINUTES = 5;
export const GRACE_MAX_MINUTES = 10;
export const DEFAULT_GRACE_MINUTES = 5;
export const clampGraceMinutes = (value: unknown): number => {
  const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_GRACE_MINUTES;
  return Math.min(GRACE_MAX_MINUTES, Math.max(GRACE_MIN_MINUTES, Math.round(n)));
};

export type ActivityHistory = ReadonlyMap<string, { active: boolean; at: number }>;

/** Record the end of an observed active period or seed new idle agents from their snapshot. */
export function trackActive(previous: ActivityHistory, agents: readonly DashboardAgent[], now: number): ActivityHistory {
  const next = new Map<string, { active: boolean; at: number }>();
  for (const agent of agents) {
    if (isHidden(agent)) continue;
    const old = previous.get(agent.id);
    const active = agentActivity(agent) !== "idle";
    const at = active === old?.active ? old.at : old ? now : Date.parse(agent.updatedAt ?? "");
    next.set(agent.id, { active, at: Number.isFinite(at) ? Math.min(now, at) : active ? now : -Infinity });
  }
  return next;
}

/** Activity with the grace period: an idle agent last active within `graceMs` is in grace. */
export function towerActivity(agent: DashboardAgent, lastActiveAt: number | undefined, now: number, graceMs: number): TowerActivity {
  if (isHidden(agent)) return "idle";
  const base = agentActivity(agent);
  if (base !== "idle") return base;
  if (lastActiveAt !== undefined && now - lastActiveAt < graceMs) return "grace";
  return "idle";
}

export const isLive = (activity: TowerActivity) => activity !== "idle";

/** A tower node: the upstream node plus its activity and idle children folded behind a `+N idle` capsule. */
export interface TowerNode extends AgentNode {
  tower: TowerActivity;
  children: TowerNode[];
  folded: TowerNode[];
  idleCount: number;
}

/**
 * Keeps every node whose subtree holds an active or grace node (so ancestors keep their links), folds the rest of
 * each parent's idle children into `folded` unless that parent is in `expanded`. Returns null when nothing in the
 * subtree is active. Waiting roster stand-ins count as idle.
 */
export function pruneTree(node: AgentNode, activityOf: (node: AgentNode) => TowerActivity, expanded: ReadonlySet<string> = new Set()): TowerNode | null {
  const self: TowerActivity = node.waiting ? "idle" : activityOf(node);
  const all = node.children.map((child) => ({ child, kept: pruneTree(child, activityOf, expanded) }));
  const kept = all.flatMap(({ kept }) => (kept ? [kept] : []));
  if (!isLive(self) && !kept.length) return null;
  const idle = all.filter(({ kept }) => !kept);
  const open = expanded.has(node.agent.id);
  return {
    ...node,
    tower: self,
    children: open ? all.map(({ kept, child }) => kept ?? wrapTree(child, activityOf)) : kept,
    folded: open ? [] : idle.map(({ child }) => wrapTree(child, activityOf)),
    idleCount: idle.length,
  };
}

function wrapTree(node: AgentNode, activityOf: (node: AgentNode) => TowerActivity): TowerNode {
  return { ...node, tower: node.waiting ? "idle" : activityOf(node), children: node.children.map((child) => wrapTree(child, activityOf)), folded: [], idleCount: 0 };
}

export interface TowerForest {
  trees: TowerNode[];
  solo: TowerNode[];
}

const subtreeHas = (node: TowerNode, activity: Exclude<TowerActivity, "grace">): boolean =>
  (activity === "idle" ? node.tower === "idle" || node.tower === "grace" : node.tower === activity) || node.children.some((child) => subtreeHas(child, activity));

/** "active" (default) prunes to working/awaiting/grace; other filters keep whole trees containing that activity. */
export function towerForest(forest: AgentForest, filter: TowerFilter, activityOf: (node: AgentNode) => TowerActivity, expanded: ReadonlySet<string> = new Set()): TowerForest {
  if (filter === "active") {
    return {
      trees: forest.trees.flatMap((node) => pruneTree(node, activityOf, expanded) ?? []),
      solo: forest.solo.flatMap((node) => pruneTree(node, activityOf, expanded) ?? []),
    };
  }
  const trees = forest.trees.map((node) => wrapTree(node, activityOf));
  const solo = forest.solo.map((node) => wrapTree(node, activityOf));
  if (filter === "all") return { trees, solo };
  return { trees: trees.filter((node) => subtreeHas(node, filter)), solo: solo.filter((node) => subtreeHas(node, filter)) };
}

export function towerCounts(forests: readonly AgentForest[], activityOf: (node: AgentNode) => TowerActivity): Record<TowerFilter, number> {
  const counts = { active: 0, all: 0, working: 0, awaiting: 0, idle: 0 };
  const visit = (node: AgentNode) => {
    if (!node.waiting) {
      const activity = activityOf(node);
      counts.all++;
      counts[activity === "grace" ? "idle" : activity]++;
      if (isLive(activity)) counts.active++;
    }
    node.children.forEach(visit);
  };
  for (const forest of forests) {
    forest.trees.forEach(visit);
    forest.solo.forEach(visit);
  }
  return counts;
}

// ---------- titles ----------

export type TitleSource = "native" | "prompt" | "children" | "placeholder";

/** Titles Paseo or providers give untitled sessions (shown upstream as "# 任务"/"# Task"). */
const PLACEHOLDER = /^\s*(#\s*)?(任务|任務|task|new (agent|task|chat|session)|untitled|agent)?\s*(#[0-9A-F]{4})?\s*$/i;
export const isPlaceholderTitle = (title: string | null | undefined) => !title || PLACEHOLDER.test(title);

/** At most `max` characters of the first line, ellipsised. */
export function clip(text: string, max = 20): string {
  const line = text.trim().split(/\r?\n/, 1)[0]!.replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length > max ? chars.slice(0, max).join("") + "…" : line;
}

/** The words every child title shares, in the first child's order; empty when there is no common theme. */
export function commonTheme(titles: readonly string[]): string {
  const clean = titles.map((t) => t.replace(/#[0-9A-F]{4}$/, "").trim()).filter((t) => t && !isPlaceholderTitle(t));
  if (clean.length < 2) return "";
  const words = (t: string) => t.toLowerCase().split(/[\s/:_\-·,，。]+/).filter((w) => w.length > 1);
  const [first, ...rest] = clean;
  const shared = words(first!).filter((w) => rest.every((t) => words(t).includes(w)));
  return shared.length ? clip(shared.join(" "), 20) : "";
}

/**
 * Display title with its source. Order: native title → first-prompt hint (UI only) → children's common theme → role/kind/model placeholder.
 * Prompt hints are display-only.
 */
export function displayTitle(node: AgentNode, promptHint?: string | null): { text: string; source: TitleSource } {
  const native = node.agent.title ?? "";
  if (!node.waiting && !isPlaceholderTitle(native)) return { text: node.title, source: "native" };
  if (node.waiting) return { text: node.title, source: "native" };
  if (promptHint && promptHint.trim()) return { text: clip(promptHint), source: "prompt" };
  const theme = commonTheme(node.children.map((child) => child.agent.title ?? ""));
  if (theme) return { text: theme, source: "children" };
  return { text: placeholderTitle(node), source: "placeholder" };
}

export function placeholderTitle(node: Pick<AgentNode, "role" | "kind" | "model">): string {
  return node.role || (node.kind !== "agent" ? node.kind : null) || node.model || "untitled";
}

/** Label safe to store in archives: never free text (no native titles, no prompts) — role, kind, model or "untitled". */
export function archiveLabel(node: Pick<AgentNode, "role" | "kind" | "model">): string {
  return placeholderTitle(node);
}
