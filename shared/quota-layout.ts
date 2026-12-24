import type { TowerSettings } from "./tower-settings";
import type { TowerQuota, TowerSubscriptions } from "./tower-usage";

type Layout = TowerSettings["quotaLayout"];

const periods = new Map([
  ["hourly", 1], ["interval", 5], ["daily", 24], ["每日", 24], ["每天", 24],
  ["weekly", 168], ["week", 168], ["wk", 168], ["每周", 168], ["周额度", 168],
  ["monthly", 720], ["month", 720], ["mo", 720], ["每月", 720],
]);

function windowHours(period: string) {
  const duration = /^(\d+(?:\.\d+)?)\s*-?\s*(m|min(?:ute)?s?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|分钟|小时|天|周|月)$/.exec(period);
  if (!duration) return periods.get(period);
  const unit = duration[2];
  const hours = /^(mo|月)/.test(unit) ? 720 : /^(w|周)/.test(unit) ? 168 : /^(d|天)/.test(unit) ? 24
    : /^(h|小时)/.test(unit) ? 1 : 1 / 60;
  return Number(duration[1]) * hours;
}

export function orderQuotaWindows(windows: TowerQuota["windows"]) {
  const groups = new Map<string, number>();
  return windows.map((window) => {
    const parts = window.label.toLowerCase().split("·").map((part) => part.trim());
    if (parts.at(-1) === "disabled") parts.pop();
    const tail = parts.pop() ?? "";
    let hours = windowHours(tail);
    if (hours === undefined) {
      const suffix = /^(.+?)\s+(\d+\s*\S+|\S+)$/.exec(tail);
      if (suffix) {
        hours = windowHours(suffix[2]);
        if (hours !== undefined) parts.push(suffix[1]);
      }
    }
    const scope = parts.filter((part) => !["general", "primary", "default"].includes(part)).join("·");
    if (!groups.has(scope)) groups.set(scope, groups.size);
    return { window, group: groups.get(scope)!, hours: hours ?? Infinity };
  }).sort((left, right) => left.group - right.group || left.hours - right.hours)
    .map(({ window }) => window);
}

export function arrangeQuotas(cards: { source: string; quota: TowerQuota }[], layout: Layout) {
  const saved = new Map(layout.map(({ key, name }, order) => [key, { name, order }]));
  const occurrences = new Map<string, number>();
  return cards.map(({ quota, source }, index) => {
    const prefix = `${quota.id.split("-")[0]}:${quota.layoutId ?? quota.provider}`;
    const slot = occurrences.get(prefix) ?? 0;
    occurrences.set(prefix, slot + 1);
    const key = `${prefix}:${slot}`;
    const preference = saved.get(key);
    return { key, quota, source, index, name: preference?.name ?? "", order: preference?.order ?? layout.length + index };
  }).sort((left, right) => left.order - right.order);
}

export function saveQuotaLayout(previous: Layout, visible: Layout): Layout {
  const keys = new Set(visible.map(({ key }) => key));
  const next = visible.map(({ key, name }) => ({ key, name: name.trim() }));
  let cursor = 0;
  const result = previous.map((entry) => keys.has(entry.key) ? next[cursor++]! : entry);
  return result.concat(next.slice(cursor));
}

export function dashboardCards(data: TowerSubscriptions, layout: Layout, externalLabel = "External") {
  return arrangeQuotas([
    ...data.native.quotas.filter(q => q.windows.length || q.balances.length || q.plan)
      .map(quota => ({ quota, source: "Paseo" })),
    ...data.magpie.quotas.map(quota => ({ quota, source: "Magpie" })),
    ...data.external.quotas.map(quota => ({ quota, source: externalLabel })),
  ], layout);
}

// The summary highlights near exhaustion even in a folded window. Old readings
// and unlimited periods must not make a subscription look exhausted.
export function lowestQuotaWindow(quota: TowerQuota, now: number, start = 0, period?: string) {
  if (quota.status !== "available") return null;
  let lowest: { label: string; remaining: number } | null = null;
  for (let i = start; i < quota.windows.length; i++) {
    const window = quota.windows[i];
    if (period !== undefined && window.label !== period) continue;
    if (window.unlimited || window.remainingPct === null || !Number.isFinite(window.remainingPct) ||
        (window.resetsAt && Date.parse(window.resetsAt) <= now)) continue;
    if (!lowest || window.remainingPct < lowest.remaining) {
      lowest = { label: window.label, remaining: window.remainingPct };
    }
  }
  return lowest;
}

// Pins use the same opaque account identity as the layout. Never substitute a
// different account or window if the requested reading disappears.
export function quotaSummary(cards: ReturnType<typeof dashboardCards>, now: number, pin?: TowerSettings["pinnedQuota"]) {
  return cards.flatMap(({ key, name, quota }) => {
    if (pin && pin.key !== key) return [];
    const window = lowestQuotaWindow(quota, now, 0, pin?.window);
    return window ? [{ key, name: name || quota.label, ...window }] : [];
  }).sort((a, b) => a.remaining - b.remaining);
}
