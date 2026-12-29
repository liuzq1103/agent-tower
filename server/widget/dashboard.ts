import { execCommand } from "@getpaseo/plugin/server";
import path from "node:path";
import { z } from "zod";
import { dashboardCards, formatQuotaBalance } from "../../shared/quota-layout";
import type { TowerSettings } from "../../shared/tower-settings";
import type { TowerSubscriptions } from "../../shared/tower-usage";
import type { TokenSummary } from "../../shared/widget/rpc";
import { normalizeNative } from "../tower-usage";
import { normalizeProviderFamily, resolvePaseoBinary, UsageReportEntryCliSchema, type QuotaFetchResult } from "./quotas";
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

const cachedEntry = UsageReportEntryCliSchema.extend({
  report: UsageReportEntryCliSchema.shape.report.extend({
    balances: z.array(z.object({
      label: z.string().default(""), remaining: z.number().nullish(), unit: z.enum(["tokens", "usd", "credits", "requests"]),
    })).nullish(),
    details: z.array(z.object({ id: z.string(), value: z.string() })).nullish(),
  }),
});

// Older hosts have no background SDK context. Read only the
// local usage cache, then run it through the dashboard's normal identity and
// account masking logic. A CLI card ID is never a phone selection key.
export async function readCachedNative(seed: string): Promise<TowerSubscriptions["native"]> {
  try {
    const { stdout } = await execCommand(resolvePaseoBinary(), ["usage", "ls", "--json"], { timeout: 5_000 });
    const rows = z.array(z.unknown()).parse(JSON.parse(stdout));
    const quotas = rows.flatMap((row, index) => {
      const parsed = cachedEntry.safeParse(row);
      if (!parsed.success) return [];
      const { sourceId, sourceLabel, account, fetchedAt, report } = parsed.data;
      const name = sourceLabel || sourceId;
      return [normalizeNative({
        providerId: sourceId, displayName: account?.label ? name + " (" + account.label + ")" : name,
        status: report.status === "not_fetched" ? "unavailable" : report.status,
        planLabel: report.planLabel ?? null, fetchedAt: report.observedAt ?? fetchedAt ?? null,
        windows: report.windows ?? [], balances: report.balances, details: report.details,
      }, index, fetchedAt ?? "", seed)];
    });
    return { status: quotas.length ? "available" : rows.length ? "error" : "unavailable", quotas };
  } catch {
    return { status: "error", quotas: [] };
  }
}

// One layout key per source/account/slot. Do not match by a display name or export raw account names.
export function projectDashboard(data: TowerSubscriptions, settings: TowerSettings, now: number): QuotaFetchResult {
  // Filter after assigning slots so an unavailable sibling cannot move a pin.
  const ordered = dashboardCards(data, settings.quotaLayout).filter(({ quota }) =>
    quota.status === "available" && (quota.windows.some(w => w.unlimited || w.remainingPct !== null)
      || quota.balances.some(b => b.remaining !== null)));
  // A successful response containing only retired entries is authoritative.
  // An unrelated source failure must not restore those entries from memory.
  const sources = [data.native, data.magpie, data.external];
  if (!sources.some(s => s.quotas.length) && sources.some(s => s.status === "error")) {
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
        windows: [
          ...quota.windows.flatMap((w, index) => w.unlimited || w.remainingPct !== null ? [{
            id: String(index), label: w.label, remainingPercent: w.unlimited ? null : w.remainingPct,
            usedPercent: w.unlimited || w.remainingPct === null ? null : 100 - w.remainingPct, resetsAt: w.resetsAt,
            ...(w.unlimited && { valueLabel: "∞" }),
          }] : []),
          ...quota.balances.flatMap((b, index) => b.remaining === null ? [] : [{
            id: "balance-" + index, label: b.label || (provider === "deepseek" ? "API" : b.unit) || "Balance", remainingPercent: null,
            usedPercent: null, resetsAt: null,
            valueLabel: provider === "deepseek" ? formatQuotaBalance(b.remaining, b.unit) : String(b.remaining),
          }]),
        ],
      };
    }),
  };
}
