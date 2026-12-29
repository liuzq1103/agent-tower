import type { PaseoApi } from "./activity-hosts";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { DashboardAgent } from "../shared/agent-tree";
import { respondOnce, type Decision, type ReviewItem } from "../shared/tower-review";
import { useTowerTranslation } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];

export const STALE_HOLD_MS = 1800;
export const SHIFT_GUARD_MS = 400;
export const SHIFT_THRESHOLD_PX = 2;

export type ReviewDecisionState = "ready" | "sending" | "sent" | "stale" | "failed";

export type ReviewEntry = {
  key: string;
  serverId: string;
  context: string;
  item: ReviewItem;
  paseo: PaseoApi;
  refresh: () => void;
  openSession?: () => void;
};

export type ReviewSlot = {
  key: string;
  entry: ReviewEntry;
  status: "live" | "gone";
  goneAt: number | null;
};

export type LayoutBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ReviewSectionInput = {
  serverId: string;
  label: string;
  project: { name: string };
  feed: { paseo: PaseoApi; refresh: () => void };
  rows: readonly { agent: DashboardAgent }[];
  reviews?: ReadonlyMap<string, ReviewItem[]>;
};

export function reviewEntryKey(serverId: string, item: Pick<ReviewItem, "identity">, occurrence = 0): string {
  return JSON.stringify([serverId, item.identity, occurrence]);
}

export function collectReviewEntries(
  sections: readonly ReviewSectionInput[],
  options: {
    multipleHosts: boolean;
    agentName: (agent: DashboardAgent) => string;
    openSession?: (agentId: string, serverId: string) => void;
  },
): { entries: ReviewEntry[]; byTarget: Map<string, ReviewEntry[]> } {
  const entries: ReviewEntry[] = [];
  const byTarget = new Map<string, ReviewEntry[]>();
  const seen = new Map<string, number>();

  for (const section of sections) {
    if (!section.reviews?.size) continue;
    for (const { agent } of section.rows) {
      const items = section.reviews.get(agent.id);
      if (!items?.length) continue;
      const context = [
        options.multipleHosts ? section.label : undefined,
        section.project.name,
        options.agentName(agent),
      ].filter(Boolean).join(" · ");
      const targetKey = JSON.stringify([section.serverId, agent.id]);
      const targetEntries = byTarget.get(targetKey) ?? [];

      for (const item of items) {
        const base = JSON.stringify([section.serverId, item.identity]);
        const occurrence = seen.get(base) ?? 0;
        seen.set(base, occurrence + 1);
        const entry: ReviewEntry = {
          key: reviewEntryKey(section.serverId, item, occurrence),
          serverId: section.serverId,
          context,
          item,
          paseo: section.feed.paseo,
          refresh: section.feed.refresh,
          openSession: options.openSession ? () => options.openSession!(item.agent.id, section.serverId) : undefined,
        };
        entries.push(entry);
        targetEntries.push(entry);
      }

      byTarget.set(targetKey, targetEntries);
    }
  }

  return { entries, byTarget };
}

// Preserve arrival order. While the user is aiming at a button, keep the
// space of any withdrawn requests above it. New requests join at the end.
export function reconcileReviewSlots(
  previous: readonly ReviewSlot[], incoming: readonly ReviewEntry[], now: number,
  { holdMs = STALE_HOLD_MS, frozen = false }: { holdMs?: number; frozen?: boolean } = {},
): ReviewSlot[] {
  const pending = new Map(incoming.map(entry => [entry.key, entry]));
  const live = (entry: ReviewEntry): ReviewSlot => ({ key: entry.key, entry, status: "live", goneAt: null });
  const merged = previous.map((slot): ReviewSlot => {
    const current = pending.get(slot.key);
    if (!current) return { ...slot, status: "gone", goneAt: slot.goneAt ?? now };
    pending.delete(slot.key);
    return live(current);
  });
  for (const entry of pending.values()) merged.push(live(entry));
  if (frozen) return merged;
  const lastLive = merged.findLastIndex(slot => slot.status === "live");
  return merged.filter((slot, i) => slot.goneAt === null || (i < lastLive && now - slot.goneAt < holdMs));
}

export function nextSlotPruneDelay(
  slots: readonly ReviewSlot[],
  now: number,
  holdMs = STALE_HOLD_MS,
): number | null {
  let earliest: number | null = null;
  for (const slot of slots) {
    if (slot.status !== "gone" || slot.goneAt === null) continue;
    const remaining = Math.max(0, holdMs - (now - slot.goneAt));
    if (earliest === null || remaining < earliest) earliest = remaining;
  }
  return earliest;
}

export function didLayoutShift(
  previous: LayoutBox | null,
  next: LayoutBox,
  threshold = SHIFT_THRESHOLD_PX,
): boolean {
  if (!previous) return false;
  return (
    Math.abs(next.y - previous.y) > threshold ||
    Math.abs(next.x - previous.x) > threshold ||
    Math.abs(next.width - previous.width) > threshold
  );
}

export function isShiftGuarded(
  lastShiftAt: number | null,
  now: number,
  guardMs = SHIFT_GUARD_MS,
): boolean {
  return lastShiftAt !== null && now - lastShiftAt < guardMs;
}

/**
 * Pins the review modal to the exact request snapshot the user opened.
 * Never swaps to a different request if the queue mutates in the background.
 */
export function resolveModalEntry(
  pinned: ReviewEntry | null,
  liveEntries: readonly ReviewEntry[],
): { entry: ReviewEntry; isLive: boolean } | null {
  if (!pinned) return null;
  const live = liveEntries.find(
    (candidate) => candidate.key === pinned.key && candidate.item.identity === pinned.item.identity,
  );
  return live ? { entry: live, isLive: true } : { entry: pinned, isLive: false };
}

export type ReviewDecisionController = {
  stateOf: (key: string) => ReviewDecisionState;
  decide: (entry: ReviewEntry, decision: Decision) => Promise<void>;
};

export function useReviewDecisions(liveKeys: ReadonlySet<string>): ReviewDecisionController {
  const [states, setStates] = useState<Record<string, ReviewDecisionState>>({});
  const locked = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const currentKeys = useRef<ReadonlySet<string> | null>(liveKeys);

  useLayoutEffect(() => {
    currentKeys.current = liveKeys;
    return () => { currentKeys.current = null; };
  }, [liveKeys]);
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);

  // Keys contain the full reviewed request. Drop them as soon as the host
  // removes it, including after a decision completed during a refresh.
  useEffect(() => {
    const retired = Object.keys(states).filter(key => !liveKeys.has(key) && states[key] !== "sending");
    if (!retired.length) return;
    for (const key of retired) {
      clearTimeout(timers.current.get(key));
      timers.current.delete(key);
      locked.current.delete(key);
    }
    setStates(current => {
      const next = { ...current };
      for (const key of retired) delete next[key];
      return next;
    });
  }, [liveKeys, states]);

  const decide = useCallback(async (entry: ReviewEntry, decision: Decision) => {
    const { key } = entry;
    const pending = () => currentKeys.current?.has(key) === true;
    if (!entry.item.actionable || !pending() || locked.current.has(key)) return;
    const update = (state: ReviewDecisionState) => {
      if (currentKeys.current) setStates(previous => ({ ...previous, [key]: state }));
    };
    locked.current.add(key);
    update("sending");
    try {
      const handle = entry.paseo.agents.ref(entry.item.agent.id);
      const outcome = await respondOnce(handle, entry.item, decision, pending);
      update(outcome);
      if (outcome === "sent" && pending()) {
        timers.current.set(key, setTimeout(() => {
          timers.current.delete(key);
          if (pending()) {
            update("failed");
            entry.refresh();
          }
        }, 5000));
      }
    } catch {
      update("failed");
    } finally {
      entry.refresh();
    }
  }, []);
  return { stateOf: key => states[key] ?? "ready", decide };
}

const feedbackKeys = {
  sending: "tower.sending", sent: "tower.sent", stale: "tower.staleRequest", failed: "tower.unconfirmed",
} as const;

type ActionProps = {
  entry: ReviewEntry;
  colors: Colors;
  decisions: ReviewDecisionController;
  isLive: boolean;
  guard?: () => boolean;
  onInspect?: (entry: ReviewEntry) => void;
  close?: () => void;
};

// Feedback replaces the controls in the same row, never above the buttons.
function ReviewActions({ entry, colors, decisions, isLive, guard, onInspect, close }: ActionProps) {
  const { t } = useTowerTranslation();
  const { item } = entry;
  const state = decisions.stateOf(entry.key);
  const feedback = state !== "ready" ? feedbackKeys[state] : !isLive ? "tower.staleRequest"
    : !item.actionable ? "tower.sessionRequired" : undefined;
  const button = { minHeight: 42, justifyContent: "center" as const, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8 };
  const label = { color: colors.accent, fontSize: 13, fontWeight: "600" as const };
  const context = [entry.context, item.name].filter(Boolean).join(" · ");
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center",
      justifyContent: close ? "flex-end" : "flex-start", minHeight: 42 }}>
      {feedback && <Text accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 100, fontSize: 12,
        color: state === "failed" ? colors.statusDanger : !isLive ? colors.statusWarning : colors.foregroundMuted }}>
        {t(feedback)}
      </Text>}
      {close && <Pressable accessibilityRole="button" onPress={close} style={{ ...button, backgroundColor: colors.surface2 }}>
        <Text style={{ ...label, color: colors.foreground }}>{t("tower.close")}</Text>
      </Pressable>}
      {!feedback && (["allow", "deny"] as const).map(decision => {
        const allow = decision === "allow";
        const title = t(allow ? "tower.allowOnce" : "tower.deny");
        return (
          <Pressable key={decision} accessibilityRole="button" accessibilityLabel={title + " · " + context}
            onPress={() => { if (!guard?.()) void decisions.decide(entry, decision); }}
            style={{ ...button, backgroundColor: allow ? colors.accent : colors.surface2 }}>
            <Text style={{ ...label, color: allow ? colors.accentForeground : colors.statusDanger }}>{title}</Text>
          </Pressable>
        );
      })}
      {isLive && onInspect && state === "ready" && item.actionable && (
        <Pressable accessibilityRole="button" accessibilityLabel={t("tower.reviewDetails") + " · " + context}
          onPress={() => onInspect(entry)} style={{ ...button, backgroundColor: colors.surface1 }}>
          <Text style={label}>{t("tower.reviewDetails")}</Text>
        </Pressable>
      )}
      {(close || isLive) && (!item.actionable || !isLive || state === "stale" || state === "failed") && entry.openSession && (
        <Pressable accessibilityRole="button" accessibilityLabel={t("tower.openSession") + " · " + context}
          onPress={() => { close?.(); entry.openSession?.(); }} style={{ ...button, backgroundColor: colors.surface2 }}>
          <Text style={label}>{t("tower.openSession")} ↗</Text>
        </Pressable>
      )}
    </View>
  );
}

function useShiftGuard() {
  const box = useRef<LayoutBox | null>(null);
  const shiftedAt = useRef<number | null>(null);
  const measure = useCallback(({ nativeEvent: { layout } }: { nativeEvent: { layout: LayoutBox } }) => {
    if (didLayoutShift(box.current, layout)) shiftedAt.current = Date.now();
    box.current = layout;
  }, []);
  return { measure, box, guarded: () => isShiftGuarded(shiftedAt.current, Date.now()) };
}

type QueueProps = {
  entries: readonly ReviewEntry[];
  colors: Colors;
  compact?: boolean;
  decisions: ReviewDecisionController;
  onInspect: (entry: ReviewEntry) => void;
};

function RequestSlotCard({ slot, colors, decisions, onInspect, queueGuard }: Omit<QueueProps, "entries"> & {
  slot: ReviewSlot; queueGuard: () => boolean;
}) {
  const { t } = useTowerTranslation();
  const { entry } = slot;
  const { item } = entry;
  const live = slot.status === "live";
  const layout = useShiftGuard();
  // A minimum height still lets a wrapped status push later requests down.
  // Keep the exact measured rectangle until the slot is safe to release.
  const height = live && decisions.stateOf(entry.key) === "ready" ? undefined : layout.box.current?.height;
  return (
    <View onLayout={layout.measure} style={{ height, overflow: "hidden", borderRadius: 10, borderWidth: 1,
      borderColor: colors.border, backgroundColor: colors.surface0, padding: 11, gap: 6 }}>
      {live ? <>
        <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: "600", color: colors.accent }}>{entry.context}</Text>
        <Text numberOfLines={1} style={{ fontSize: 13, color: colors.foreground, fontWeight: "700" }}>
          {item.name || t("tower.awaitingLabel")}
        </Text>
        {!!item.description && <Text numberOfLines={2} style={{ fontSize: 12, color: colors.foregroundMuted }}>
          {item.description}
        </Text>}
        {item.actionable && <View style={{ padding: 8, backgroundColor: colors.surface1, borderRadius: 6 }}>
          <Text selectable numberOfLines={4} style={{ fontSize: 12, lineHeight: 18, color: colors.foreground }}>{item.details}</Text>
        </View>}
      </> : null}
      <ReviewActions entry={entry} colors={colors} decisions={decisions} isLive={live} onInspect={onInspect}
        guard={() => queueGuard() || layout.guarded()} />
    </View>
  );
}

export function ReviewQueue({ entries, colors, compact, decisions, onInspect }: QueueProps) {
  const { t } = useTowerTranslation();
  const [hovered, setHovered] = useState(false);
  const [touching, setTouching] = useState(false);
  const frozen = hovered || touching;
  const previous = useRef<ReviewSlot[]>([]);
  const [, tick] = useState(0);
  const layout = useShiftGuard();
  const slots = reconcileReviewSlots(previous.current, entries, Date.now(), { frozen });
  // Render the new liveness synchronously. A withdrawn button cannot linger
  // for a frame while waiting for a state update.
  useLayoutEffect(() => { previous.current = slots; }, [slots]);
  useEffect(() => {
    if (frozen) return;
    const delay = nextSlotPruneDelay(slots, Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => tick(value => value + 1), delay + 1);
    return () => clearTimeout(timer);
  }, [slots, frozen]);

  if (!slots.length) return null;
  return (
    // Nested Pressables contain hover events on the web. Pointer boundaries
    // on a View also cover the moment the cursor enters an action button.
    <View onPointerEnter={event => { if (event.nativeEvent.pointerType !== "touch") setHovered(true); }}
      onPointerLeave={() => setHovered(false)} onPointerCancel={() => setHovered(false)}
      onLayout={layout.measure} style={{ padding: compact ? 10 : 12, borderRadius: 12, borderWidth: 1,
        borderColor: colors.statusWarning, backgroundColor: colors.surface1 }}>
      <View onTouchStart={() => setTouching(true)} onTouchEnd={() => setTouching(false)}
        onTouchCancel={() => setTouching(false)} style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <View style={{ backgroundColor: colors.statusWarning, width: 4, height: 16, borderRadius: 2 }} />
          <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 13, fontWeight: "700" }}>{t("tower.reviewQueue")}</Text>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.statusWarning, fontWeight: "700", fontSize: 13 }}>{entries.length}</Text>
        </View>
        {slots.map(slot => <RequestSlotCard key={slot.key} slot={slot} colors={colors}
          decisions={decisions} onInspect={onInspect} queueGuard={layout.guarded} />)}
      </View>
    </View>
  );
}

// Moving project rows only open a request. Decisions stay in stable surfaces.
export function ReviewInlineNotice({ entries, colors, onInspect }: Pick<QueueProps, "entries" | "colors" | "onInspect">) {
  const { t } = useTowerTranslation();
  if (!entries.length) return null;
  return (
    <View style={{ gap: 6, padding: 9, borderRadius: 8, backgroundColor: colors.surface1 }}>
      {entries.map(entry => (
        <View key={entry.key} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <View style={{ backgroundColor: colors.statusWarning, width: 4, height: 14, borderRadius: 2 }} />
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, fontWeight: "700", flex: 1, minWidth: 100 }}>
            {entry.item.name || t("tower.awaitingLabel")}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={[t("tower.reviewDetails"), entry.context, entry.item.name].join(" · ")}
            onPress={() => onInspect(entry)} style={{ minHeight: 38, justifyContent: "center", paddingHorizontal: 10,
              borderRadius: 7, backgroundColor: colors.surface2 }}>
            <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>{t("tower.reviewDetails")}</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

export function ReviewModal({ pinned, liveEntries, colors, decisions, close }: {
  pinned: ReviewEntry | null;
  liveEntries: readonly ReviewEntry[];
  colors: Colors;
  decisions: ReviewDecisionController;
  close: () => void;
}) {
  const { t } = useTowerTranslation();
  const resolved = resolveModalEntry(pinned, liveEntries);
  const state = pinned && decisions.stateOf(pinned.key);
  useEffect(() => {
    if (state === "sent" && resolved && !resolved.isLive) close();
  }, [state, resolved?.isLive, close]);
  if (!resolved || !pinned) return null;
  const { item } = pinned;
  return (
    <Modal open title={t("tower.reviewQueue")} onOpenChange={open => { if (!open) close(); }}>
      <Modal.Content key={pinned.key} scrollable={false} style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ flex: 1, minHeight: 0, padding: 0, gap: 0 }}>
        <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 16, gap: 10 }}>
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{pinned.context}</Text>
          <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "700" }}>{item.name || t("tower.awaitingLabel")}</Text>
          {!!item.description && <Text selectable style={{ fontSize: 13, lineHeight: 19, color: colors.foreground }}>{item.description}</Text>}
          {item.actionable && <View style={{ padding: 10, backgroundColor: colors.surface1, borderRadius: 8 }}>
            <Text selectable style={{ fontSize: 13, lineHeight: 20, color: colors.foreground }}>{item.details}</Text>
          </View>}
        </ScrollView>
        <View style={{ padding: 12, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, flexShrink: 0 }}>
          <ReviewActions entry={resolved.entry} colors={colors} decisions={decisions} isLive={resolved.isLive} close={close} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
