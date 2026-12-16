import type { TowerSettings } from "./tower-settings";
import type { TowerQuota } from "./tower-usage";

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
