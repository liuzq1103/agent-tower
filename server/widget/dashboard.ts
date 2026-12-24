import path from "node:path";
import { dashboardCards } from "../../shared/quota-layout";
import type { TowerSettings } from "../../shared/tower-settings";
import type { TowerSubscriptions } from "../../shared/tower-usage";
import type { TokenSummary } from "../../shared/widget/rpc";
import { normalizeProviderFamily, type QuotaFetchResult } from "./quotas";
import { resolvePluginDataDir } from "./state";
import { localDayKey, scanLocalTokens, type TokenAggregationResult } from "./tokens";

export function createTokenReader(scan = scanLocalTokens, clock = Date.now) {
  const cacheFile = path.join(resolvePluginDataDir(), "..", "token-cache.json");
  let cached: TokenAggregationResult | undefined;
  let pending: Promise<TokenAggregationResult> | undefined;
  return async function readTokens(): Promise<TokenAggregationResult> {
    const nowMs = clock();
    if (cached && nowMs - Date.parse(cached.observedAt) < 60_000 &&
        cached.todayDay === localDayKey(nowMs, cached.timezone)) return cached;
    if (!pending) {
      pending = scan({ cacheFile, nowMs }).then(result => cached = result)
        .finally(() => { pending = undefined; });
    }
    return pending;
  };
}

export function tokenSummary({ observedAt, today, week, trend, rankings }: TokenAggregationResult): TokenSummary {
  return { observedAt, today, week, trend, models: rankings.models };
}

// One layout key per source/account/slot. Do not match by a display name or export raw account names.
export function projectDashboard(data: TowerSubscriptions, settings: TowerSettings, now: number): QuotaFetchResult {
  const ordered = dashboardCards(data, settings.quotaLayout);
  if (!ordered.length && [data.native, data.magpie, data.external].some(s => s.status === "error")) {
    throw new Error("Dashboard quotas unavailable");
  }
  const counts = new Map<string, number>();
  for (const { quota, name } of ordered) {
    const label = name || quota.label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return {
    observedAt: new Date(now).toISOString(),
    via: "sdk",
    cards: ordered.map(({ key, name, quota, source }) => {
      const provider = normalizeProviderFamily(quota.provider).family;
      const base = name || quota.label;
      const slot = (seen.get(base) ?? 0) + 1;
      seen.set(base, slot);
      const label = counts.get(base)! > 1 ? base + " #" + slot : base;
      return {
        id: provider + "@" + key,
        provider, vendor: label, label,
        sourceName: quota.sources?.join(" + ") || source,
        plan: quota.plan || "", account: null, status: quota.status,
        stale: quota.status !== "available", updatedAt: quota.fetchedAt, usage: null,
        windows: quota.windows.map((w, index) => ({
          id: String(index), label: w.label, remainingPercent: w.remainingPct,
          usedPercent: w.remainingPct === null ? null : 100 - w.remainingPct, resetsAt: w.resetsAt,
        })),
      };
    }),
  };
}
