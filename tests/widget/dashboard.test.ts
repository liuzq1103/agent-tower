import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { defaultTowerSettings, towerSettings } from "../../shared/tower-settings";
import { dashboardCards, quotaSummary } from "../../shared/quota-layout";
import type { TowerQuota, TowerSubscriptions } from "../../shared/tower-usage";
import { followsDashboard, WidgetSettingsSchema } from "../../shared/widget/settings";
import { tokenSummaryRpc } from "../../shared/widget/rpc";
import { displayFromSettings, sanitizeForCloud, UsageCollector } from "../../server/widget/collector";
import { createTokenReader, projectDashboard, tokenSummary } from "../../server/widget/dashboard";
import { scanLocalTokens } from "../../server/widget/tokens";

const now = Date.parse("2026-12-24T23:59:45Z");
const quota = (id: string): TowerQuota => ({
  id: "native-" + id, provider: "codex", label: "Codex", layoutId: id,
  account: "account-" + id, accountName: "private-" + id, plan: "Plus", status: "available",
  fetchedAt: new Date(now).toISOString(), balances: [],
  windows: [{ label: "5h", remainingPct: 42, resetsAt: null, runsOutAt: null, unlimited: false }],
});
const data: TowerSubscriptions = {
  native: { status: "available", quotas: [quota("a"), quota("b")] },
  magpie: { status: "off", quotas: [] }, external: { status: "off", quotas: [] },
};
const config = { ...defaultTowerSettings, quotaLayout: [
  { key: "native:b:0", name: "Primary" }, { key: "native:a:0", name: "Backup" },
] };

describe("AgentTower dashboard and iPhone widget", () => {
  it("preserves existing overrides and uses the dashboard for new installations", () => {
    const fresh = WidgetSettingsSchema.parse({});
    expect(followsDashboard(fresh)).toBe(true);
    for (const old of [{ names: { codex: "My code" } }, { subscriptionOrder: ["codex"] },
      { subscriptionHidden: ["codex"] }, { extraQuotaUrl: "https://example.test" }, { cloudEnabled: true },
      { widgetCard: "codex" }, { sourcePreference: { codex: "both" } }]) {
      expect(followsDashboard(WidgetSettingsSchema.parse(old))).toBe(false);
    }
    const linked = { ...fresh, followDashboard: true, subscriptionHidden: ["codex"], widgetCard: "private", dashboardWidgetCard: "work" };
    expect(displayFromSettings(linked)).toMatchObject({ subscriptionHidden: [], widgetCard: "work" });
    expect(displayFromSettings({ ...linked, followDashboard: false })).toMatchObject({ subscriptionHidden: ["codex"], widgetCard: "private" });
  });

  it("uses the same order and label, distinguishes accounts, and omits account information", () => {
    const cards = projectDashboard(data, config, now).cards;
    expect(cards.map(c => c.label)).toEqual(dashboardCards(data, config.quotaLayout).map(c => c.name));
    expect(cards.map(c => c.id)).toEqual(["codex@native:b:0", "codex@native:a:0"]);
    expect(JSON.stringify(cards)).not.toMatch(/private-|account-/);
    expect(cards[0].windows[0]).toMatchObject({ remainingPercent: 42, usedPercent: 58 });
    expect(projectDashboard(data, defaultTowerSettings, now).cards.map(c => c.label)).toEqual(["Codex #1", "Codex #2"]);
    expect(() => projectDashboard({ ...data, native: { status: "error", quotas: [] } }, config, now)).toThrow();
  });

  it("summarizes all current windows and ignores expired, unknown and unlimited readings", () => {
    const base = quota("a");
    const w = base.windows[0];
    const a = { ...base, windows: [
      { ...w, remainingPct: 1, resetsAt: new Date(now).toISOString() },
      { ...w, remainingPct: null }, { ...w, remainingPct: 0, unlimited: true },
      { ...w, label: "7d", remainingPct: 5.2 },
    ] };
    const bad = { ...quota("b"), status: "error" as const, windows: [{ ...w, remainingPct: 0 }] };
    const rows = dashboardCards({ ...data, native: { ...data.native, quotas: [bad, a] } }, config.quotaLayout);
    expect(quotaSummary(rows, now)).toEqual([{ key: "native:a:0", name: "Backup", remaining: 5.2, label: "7d" }]);
    expect(quotaSummary(dashboardCards(data, config.quotaLayout), now).map(item => item.name)).toEqual(["Primary", "Backup"]);
  });

  it("keeps the selected account and optional period across reloads, renames and reordering", () => {
    const a = quota("a");
    a.windows.push({ ...a.windows[0], label: "7d", remainingPct: 68 });
    const b = quota("b");
    b.windows[0].remainingPct = 2;
    const saved = towerSettings.schema.parse(JSON.parse(JSON.stringify({
      ...config, pinnedQuota: { key: "native:a:0", window: "7d" },
    })));
    const subscriptions = { ...data, native: { ...data.native, quotas: [b, a] } };
    const cards = dashboardCards(subscriptions, [{ key: "native:a:0", name: "Studio" }]);
    expect(defaultTowerSettings.pinnedQuota).toBeUndefined();
    expect(quotaSummary(cards, now)[0]).toMatchObject({ key: "native:b:0", remaining: 2 });
    expect(quotaSummary(cards, now, { key: "native:a:0" })[0]).toMatchObject({ name: "Studio", remaining: 42 });
    a.windows.reverse();
    expect(quotaSummary(cards, now, saved.pinnedQuota)).toEqual([
      { key: "native:a:0", name: "Studio", label: "7d", remaining: 68 },
    ]);
    expect(projectDashboard(subscriptions, saved, now)).toEqual(projectDashboard(subscriptions, config, now));
  });

  it("never replaces an expired, unknown or missing pin with a different period or account", () => {
    const a = quota("a");
    const pin = { key: "native:a:0", window: "7d" };
    const card = dashboardCards({ ...data, native: { ...data.native, quotas: [a, quota("b")] } }, []);
    expect(quotaSummary(card, now, pin)).toEqual([]);
    a.windows.push({ ...a.windows[0], label: "7d", remainingPct: 0, resetsAt: new Date(now + 1).toISOString() });
    expect(quotaSummary(card, now, pin)[0].remaining).toBe(0);
    expect(quotaSummary(card, now + 1, pin)).toEqual([]);
    expect(quotaSummary(card.slice(1), now, pin)).toEqual([]);
    a.windows[1].unlimited = true;
    expect(quotaSummary(card, now, pin)).toEqual([]);
    a.windows[1].unlimited = false;
    a.windows[1].remainingPct = null;
    expect(quotaSummary(card, now, pin)).toEqual([]);
    a.status = "error";
    expect(quotaSummary(card, now, { key: pin.key })).toEqual([]);
    expect(quotaSummary(card, now)[0].key).toBe("native:b:0");
  });

  it("shares scans, expires across midnight and returns only dashboard fields", async () => {
    let clock = now;
    const root = await mkdtemp(path.join(tmpdir(), "tower-token-"));
    try {
      const scan = vi.fn(async () => scanLocalTokens({ home: root, env: {}, nowMs: clock, timeZone: "UTC" }));
      const read = createTokenReader(scan, () => clock);
      const [a, b] = await Promise.all([read(), read()]);
      expect(a).toBe(b);
      expect(await read()).toBe(a);
      expect(scan).toHaveBeenCalledTimes(1);
      const mini = tokenSummaryRpc.output.parse(tokenSummary(a));
      expect(Object.keys(mini!).sort()).toEqual(["models", "observedAt", "today", "trend", "week"]);
      expect(mini?.trend).toHaveLength(7);
      clock += 20_000;
      expect((await read()).todayDay).toBe("2026-12-25");
      expect(scan).toHaveBeenCalledTimes(2);
      clock += 60_000;
      await read();
      expect(scan).toHaveBeenCalledTimes(3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("avoids a second native or external request in linked mode and discards late replies when switched", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tower-linked-"));
    let settings = WidgetSettingsSchema.parse({ followDashboard: true, extraQuotaUrl: "https://example.test/usage" });
    const fetchQuotas = vi.fn(async () => ({ via: "sdk" as const, cards: [], observedAt: new Date(now).toISOString() }));
    const fetchExtraFeed = vi.fn(async () => []);
    const linked = projectDashboard(data, config, now);
    const collector = new UsageCollector({
      snapshotFile: path.join(dir, "snapshot.json"), tokenCacheFile: path.join(dir, "cache.json"),
      getPaseoApi: () => null, getSettings: () => settings, clock: () => now,
      scanTokens: () => scanLocalTokens({ home: dir, env: {}, nowMs: now, timeZone: "UTC" }),
      fetchQuotas, fetchExtraFeed, readDashboard: async () => linked,
    });
    collector.start();
    try {
      await collector.refresh(false);
      expect(fetchQuotas).not.toHaveBeenCalled();
      expect(fetchExtraFeed).not.toHaveBeenCalled();
      expect(sanitizeForCloud(collector.projectOverview()).subscriptions.map(c => c.label)).toEqual(["Primary", "Backup"]);
      const pending = collector.refresh(false);
      settings = { ...settings, followDashboard: false };
      collector.invalidateCards();
      await pending;
      expect(collector.allSubscriptions()).toEqual([]);
      expect(fetchExtraFeed).toHaveBeenCalledOnce();
      expect(fetchQuotas).toHaveBeenCalledOnce();
    } finally {
      collector.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
