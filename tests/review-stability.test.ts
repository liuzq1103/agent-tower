import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DashboardAgent } from "../shared/agent-tree";
import { applySubagentUpdate, subagentAgents, type ProviderSubagent } from "../shared/subagents";
import { respondOnce, reviewItems, taskReviews } from "../shared/tower-review";

vi.mock("react-native", () => ({
  AccessibilityInfo: { addEventListener: vi.fn(() => ({ remove: vi.fn() })), isReduceMotionEnabled: vi.fn(async () => false) },
  Animated: { Value: vi.fn(), View: "Animated.View", loop: vi.fn(), timing: vi.fn(), sequence: vi.fn(), modulo: vi.fn(), add: vi.fn() },
  Easing: { linear: vi.fn(), out: vi.fn(), cubic: vi.fn(), inOut: vi.fn(), ease: vi.fn() },
  Platform: { OS: "web" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
}));

vi.mock("@getpaseo/plugin/client", () => ({
  defineTranslations: vi.fn((config: unknown) => config),
  usePaseo: vi.fn(),
  useTranslation: vi.fn(() => ({ t: (key: string) => key })),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  Modal: Object.assign(() => null, { Content: () => null }),
  ScrollView: "ScrollView",
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn(),
  useQueryClient: vi.fn(),
}));

import { hasVisibleSubagentChange, sortSubagentAgents } from "../client/AgentDashboard";
import {
  SHIFT_GUARD_MS,
  STALE_HOLD_MS,
  collectReviewEntries,
  didLayoutShift,
  isShiftGuarded,
  nextSlotPruneDelay,
  reconcileReviewSlots,
  resolveModalEntry,
  reviewEntryKey,
  type ReviewEntry,
  type ReviewSlot,
} from "../client/ReviewQueue";
import type { PaseoApi } from "../client/activity-hosts";

function makeAgent(overrides: Partial<DashboardAgent> = {}): DashboardAgent {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    provider: "claude",
    title: "Builder",
    status: "running",
    labels: {},
    createdAt: "2026-12-29T01:00:00Z",
    activeTurn: { turnId: "turn-1", startedAt: "2026-12-29T01:00:00Z" },
    pendingPermissions: [
      {
        id: "req-1",
        provider: "claude",
        kind: "tool",
        name: "Bash",
        input: { command: "npm test" },
      },
    ],
    ...overrides,
  };
}

function makePaseoStub(currentAgent: DashboardAgent | null = null) {
  const respondToPermission = vi.fn(async () => {});
  const refresh = vi.fn(async () => (currentAgent ? { agent: currentAgent } : null));
  const paseo = {
    agents: {
      ref: vi.fn(() => ({ refresh, respondToPermission })),
    },
  } as unknown as PaseoApi;
  return { paseo, refresh, respondToPermission };
}

function makeEntry(
  serverId: string,
  agent: DashboardAgent,
  context = "Project · Builder",
  occurrence = 0,
): ReviewEntry {
  const item = reviewItems(agent)[0]!;
  const stub = makePaseoStub(agent);
  return {
    key: reviewEntryKey(serverId, item, occurrence),
    serverId,
    context,
    item,
    paseo: stub.paseo,
    refresh: vi.fn(),
    openSession: vi.fn(),
  };
}

describe("subagent update stability", () => {
  const baseSubagent: ProviderSubagent = {
    id: "sub-1",
    parentAgentId: "agent-1",
    parentSubagentId: null,
    title: "Explorer",
    description: "Inspect files",
    model: "claude-sonnet",
    status: "running",
    createdAt: "2026-12-29T01:00:00Z",
    updatedAt: "2026-12-29T01:00:05Z",
  };

  it("ignores timeline timestamp-only heartbeats on already-running subagents", () => {
    const initial: Record<string, ProviderSubagent | null> = { "agent-1:sub-1": baseSubagent };
    const afterHeartbeat = applySubagentUpdate(initial, {
      kind: "timeline",
      parentAgentId: "agent-1",
      subagentId: "sub-1",
      timestamp: "2026-12-29T01:00:09Z",
    });
    expect(afterHeartbeat["agent-1:sub-1"]?.updatedAt).toBe("2026-12-29T01:00:09Z");
    expect(hasVisibleSubagentChange(initial, afterHeartbeat)).toBe(false);
  });

  it("detects visible subagent status, title, addition, and removal changes", () => {
    const initial: Record<string, ProviderSubagent | null> = { "agent-1:sub-1": baseSubagent };
    const completed = applySubagentUpdate(initial, {
      kind: "upsert",
      subagent: { ...baseSubagent, status: "completed", updatedAt: "2026-12-29T01:00:12Z" },
    });
    expect(hasVisibleSubagentChange(initial, completed)).toBe(true);

    const added = applySubagentUpdate(initial, {
      kind: "upsert",
      subagent: { ...baseSubagent, id: "sub-2", createdAt: "2026-12-29T01:00:10Z", updatedAt: "2026-12-29T01:00:10Z" },
    });
    expect(hasVisibleSubagentChange(initial, added)).toBe(true);

    const removed = applySubagentUpdate(initial, {
      kind: "remove",
      parentAgentId: "agent-1",
      subagentId: "sub-1",
    });
    expect(hasVisibleSubagentChange(initial, removed)).toBe(true);
  });

  it("sorts subagents deterministically by createdAt then id regardless of merge order", () => {
    const parent = makeAgent({ pendingPermissions: [] });
    const subA: ProviderSubagent = { ...baseSubagent, id: "sub-b", createdAt: "2026-12-29T01:00:02Z" };
    const subB: ProviderSubagent = { ...baseSubagent, id: "sub-a", createdAt: "2026-12-29T01:00:02Z" };
    const subC: ProviderSubagent = { ...baseSubagent, id: "sub-c", createdAt: "2026-12-29T01:00:01Z" };
    const adapted = subagentAgents([subA, subB, subC], [parent]);
    expect(sortSubagentAgents(adapted).map((agent) => agent.id)).toEqual([
      "subagent:agent-1:sub-c",
      "subagent:agent-1:sub-a",
      "subagent:agent-1:sub-b",
    ]);
  });
});

describe("approval queue slot stability and misclick prevention", () => {
  const agentA = makeAgent({ id: "agent-a", title: "Alpha" });
  const agentB = makeAgent({
    id: "agent-b",
    title: "Beta",
    pendingPermissions: [
      { id: "req-2", provider: "claude", kind: "tool", name: "Bash", input: { command: "rm -rf dist" } },
    ],
  });
  const agentC = makeAgent({
    id: "agent-c",
    title: "Gamma",
    pendingPermissions: [
      { id: "req-3", provider: "claude", kind: "tool", name: "Bash", input: { command: "git status" } },
    ],
  });

  it("preserves existing slot order and appends newly arrived requests at the end", () => {
    const a = makeEntry("host-1", agentA, "Proj · Alpha");
    const b = makeEntry("host-1", agentB, "Proj · Beta");
    const c = makeEntry("host-1", agentC, "Proj · Gamma");

    const step1 = reconcileReviewSlots([], [a, b], 1000);
    expect(step1.map((s) => s.key)).toEqual([a.key, b.key]);

    // Even if incoming list prepends C ahead of A and B, A and B stay fixed at indices 0 and 1.
    const step2 = reconcileReviewSlots(step1, [c, a, b], 1100);
    expect(step2.map((s) => s.key)).toEqual([a.key, b.key, c.key]);
    expect(step2.every((s) => s.status === "live")).toBe(true);
  });

  it("retains a non-interactive tombstone slot when an upper request disappears so lower items never jump", () => {
    const a = makeEntry("host-1", agentA, "Proj · Alpha");
    const b = makeEntry("host-1", agentB, "Proj · Beta");

    const initial = reconcileReviewSlots([], [a, b], 1000);
    const afterADisappears = reconcileReviewSlots(initial, [b], 2000);

    // A stays at index 0 as "gone" so B stays at index 1 and does not jump into A's coordinates.
    expect(afterADisappears.map((s) => [s.key, s.status])).toEqual([
      [a.key, "gone"],
      [b.key, "live"],
    ]);
    expect(nextSlotPruneDelay(afterADisappears, 2000)).toBe(STALE_HOLD_MS);

    // Still held before STALE_HOLD_MS elapses.
    const stillHeld = reconcileReviewSlots(afterADisappears, [b], 2000 + STALE_HOLD_MS - 1);
    expect(stillHeld.map((s) => s.key)).toEqual([a.key, b.key]);

    // Pruned once hold window expires and pointer is not frozen.
    const afterHold = reconcileReviewSlots(stillHeld, [b], 2000 + STALE_HOLD_MS);
    expect(afterHold.map((s) => [s.key, s.status])).toEqual([[b.key, "live"]]);
    expect(nextSlotPruneDelay(afterHold, 2000 + STALE_HOLD_MS)).toBeNull();
  });

  it("holds disappeared slots indefinitely while pointer/touch is frozen over the queue", () => {
    const a = makeEntry("host-1", agentA);
    const b = makeEntry("host-1", agentB);
    const initial = reconcileReviewSlots([], [a, b], 1000);

    const frozenGone = reconcileReviewSlots(initial, [b], 2000, { frozen: true });
    const longAfterWhileFrozen = reconcileReviewSlots(frozenGone, [b], 2000 + STALE_HOLD_MS * 5, { frozen: true });
    expect(longAfterWhileFrozen.map((s) => [s.key, s.status])).toEqual([
      [a.key, "gone"],
      [b.key, "live"],
    ]);

    // Also holds the sole item while frozen so nothing collapses underneath an active cursor.
    const soleFrozen = reconcileReviewSlots(initial.slice(0, 1), [], 2000, { frozen: true });
    expect(soleFrozen.map((s) => [s.key, s.status])).toEqual([[a.key, "gone"]]);

    // Releases cleanly once unfrozen.
    const afterUnfreeze = reconcileReviewSlots(longAfterWhileFrozen, [b], 2000 + STALE_HOLD_MS * 5, { frozen: false });
    expect(afterUnfreeze.map((s) => [s.key, s.status])).toEqual([[b.key, "live"]]);
    expect(reconcileReviewSlots(soleFrozen, [], 2000, { frozen: false })).toEqual([]);
  });

  it("prunes a trailing gone slot immediately when unfrozen because nothing below can jump", () => {
    const a = makeEntry("host-1", agentA);
    const b = makeEntry("host-1", agentB);
    const initial: ReviewSlot[] = reconcileReviewSlots([], [a, b], 1000);

    const afterBDisappears = reconcileReviewSlots(initial, [a], 2000, { frozen: false });
    expect(afterBDisappears.map((s) => [s.key, s.status])).toEqual([[a.key, "live"]]);
  });

  it("guards accidental presses right after a container or card layout shift", () => {
    const base = { x: 0, y: 120, width: 360, height: 110 };
    expect(didLayoutShift(null, base)).toBe(false);
    expect(didLayoutShift(base, { ...base, y: 121 })).toBe(false);
    expect(didLayoutShift(base, { ...base, y: 125 })).toBe(true);
    expect(didLayoutShift(base, { ...base, width: 720 })).toBe(true);

    expect(isShiftGuarded(null, 5000)).toBe(false);
    expect(isShiftGuarded(5000, 5000 + SHIFT_GUARD_MS - 1)).toBe(true);
    expect(isShiftGuarded(5000, 5000 + SHIFT_GUARD_MS)).toBe(false);
  });
});

describe("pinned request identity across subagent and host changes", () => {
  it("keeps the same entry key and modal liveness when a subagent flickers back to its parent", () => {
    const parent = makeAgent({
      id: "parent-1",
      title: "Orchestrator",
      pendingPermissions: [
        {
          id: "req-sub",
          provider: "claude",
          kind: "tool",
          name: "Bash",
          input: { command: "npm run typecheck" },
          metadata: { subagentId: "worker-1" },
        },
      ],
    });
    const runningSubagent: DashboardAgent = {
      ...parent,
      id: "subagent:parent-1:worker-1",
      parentAgentId: "parent-1",
      title: "Worker 1",
      subagent: true,
      pendingPermissions: [],
    };
    const stub = makePaseoStub(parent);

    // Step 1: subagent is running -> taskReviews delegates request to subagent row.
    const delegated = taskReviews([parent, runningSubagent]);
    const collected1 = collectReviewEntries(
      [
        {
          serverId: "local",
          label: "Local",
          project: { name: "AgentTower" },
          feed: { paseo: stub.paseo, refresh: vi.fn() },
          rows: delegated.agents.map((agent) => ({ agent })),
          reviews: delegated.items,
        },
      ],
      { multipleHosts: false, agentName: (agent) => agent.title ?? agent.id },
    );
    expect(collected1.entries).toHaveLength(1);
    const pinned = collected1.entries[0]!;
    expect(pinned.context).toBe("AgentTower · Worker 1");

    // Step 2: subagent stops running -> taskReviews falls back to parent row.
    const fallback = taskReviews([parent, { ...runningSubagent, status: "idle" }]);
    const collected2 = collectReviewEntries(
      [
        {
          serverId: "local",
          label: "Local",
          project: { name: "AgentTower" },
          feed: { paseo: stub.paseo, refresh: vi.fn() },
          rows: fallback.agents.map((agent) => ({ agent })),
          reviews: fallback.items,
        },
      ],
      { multipleHosts: false, agentName: (agent) => agent.title ?? agent.id },
    );
    expect(collected2.entries).toHaveLength(1);
    expect(collected2.entries[0]!.key).toBe(pinned.key);

    // Modal remains live and pinned to the exact same request without closing or swapping.
    const resolved = resolveModalEntry(pinned, collected2.entries);
    expect(resolved?.isLive).toBe(true);
    expect(resolved?.entry.item.identity).toBe(pinned.item.identity);
  });

  it("never swaps the open modal to another request when the pinned request disappears or changes", async () => {
    const a = makeEntry("host-1", makeAgent({ id: "agent-a", title: "Alpha" }), "Proj · Alpha");
    const b = makeEntry(
      "host-1",
      makeAgent({
        id: "agent-b",
        title: "Beta",
        pendingPermissions: [
          { id: "req-b", provider: "claude", kind: "tool", name: "Bash", input: { command: "echo B" } },
        ],
      }),
      "Proj · Beta",
    );

    const resolved = resolveModalEntry(a, [b]);
    expect(resolved).toEqual({ entry: a, isLive: false });

    // Even if someone attempted respondOnce against a mutated agent, respondOnce rejects it as stale.
    const mutatedAgent = makeAgent({
      id: "agent-a",
      pendingPermissions: [
        { id: "req-1", provider: "claude", kind: "tool", name: "Bash", input: { command: "rm -rf /" } },
      ],
    });
    const stub = makePaseoStub(mutatedAgent);
    expect(await respondOnce(stub.paseo.agents.ref("agent-a"), a.item, "allow")).toBe("stale");
    expect(stub.respondToPermission).not.toHaveBeenCalled();
  });

  it("isolates identical agent and permission IDs across different hosts in collectReviewEntries", () => {
    const sharedAgent = makeAgent({ id: "same-agent", title: "Runner" });
    const reviews = taskReviews([sharedAgent]).items;
    const localStub = makePaseoStub(sharedAgent);
    const remoteStub = makePaseoStub(sharedAgent);
    const openSession = vi.fn();

    const collected = collectReviewEntries(
      [
        {
          serverId: "host-local",
          label: "Desktop",
          project: { name: "Demo" },
          feed: { paseo: localStub.paseo, refresh: vi.fn() },
          rows: [{ agent: sharedAgent }],
          reviews,
        },
        {
          serverId: "host-remote",
          label: "Server",
          project: { name: "Demo" },
          feed: { paseo: remoteStub.paseo, refresh: vi.fn() },
          rows: [{ agent: sharedAgent }],
          reviews,
        },
      ],
      { multipleHosts: true, agentName: (agent) => agent.title ?? agent.id, openSession },
    );

    expect(collected.entries).toHaveLength(2);
    expect(collected.entries[0]!.key).not.toBe(collected.entries[1]!.key);
    expect(collected.entries[0]!.context).toBe("Desktop · Demo · Runner");
    expect(collected.entries[1]!.context).toBe("Server · Demo · Runner");
    expect(collected.entries[0]!.paseo).toBe(localStub.paseo);
    expect(collected.entries[1]!.paseo).toBe(remoteStub.paseo);

    collected.entries[1]!.openSession?.();
    expect(openSession).toHaveBeenCalledWith("same-agent", "host-remote");
  });
});

describe("review layout and visibility", () => {
  it("places ReviewQueue above the active projects grid and hosts ReviewModal at screen level", () => {
    const screen = readFileSync(resolve(__dirname, "../client/TowerScreen.tsx"), "utf8");
    const reviewQueuePos = screen.indexOf("<ReviewQueue ");
    const gridPos = screen.indexOf("visible.map(");
    expect(reviewQueuePos).toBeGreaterThan(-1);
    expect(gridPos).toBeGreaterThan(reviewQueuePos);
    expect(screen).toContain("showApprovals && <ReviewModal ");
    expect(screen).toContain("showApprovals && <ReviewQueue ");
    expect(screen).toContain("<ReviewInlineNotice ");
  });

  it("keeps ReviewModal bounded with a scrollable body and fixed footer for narrow screens", () => {
    const queue = readFileSync(resolve(__dirname, "../client/ReviewQueue.tsx"), "utf8");
    expect(queue).toContain("scrollable={false}");
    expect(queue).toContain("respondOnce(");
    expect(queue).toContain("resolveModalEntry(");
    expect(queue).toContain("isShiftGuarded(");
    // Nested web Pressables stop hover events from reaching the queue.
    expect(queue).toContain("onPointerEnter=");
    expect(queue).toContain("onPointerLeave=");
  });
});
