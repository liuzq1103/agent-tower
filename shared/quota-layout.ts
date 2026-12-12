import type { TowerSettings } from "./tower-settings";
import type { TowerQuota } from "./tower-usage";

type Layout = TowerSettings["quotaLayout"];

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
