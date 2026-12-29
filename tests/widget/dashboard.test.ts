import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { settingsRpc } from "@getpaseo/plugin";
import { describe, expect, it, vi } from "vitest";
import { defaultTowerSettings, towerSettings } from "../../shared/tower-settings";
import { allDashboardCards, companionQuotaWindow, dashboardCards, quotaSummary, withQuotaLayout, withQuotaPin } from "../../shared/quota-layout";
import type { TowerQuota, TowerSubscriptions } from "../../shared/tower-usage";
import { followsDashboard, WidgetSettingsSchema } from "../../shared/widget/settings";
import { tokenSummaryRpc } from "../../shared/widget/rpc";
import { cloudCardId, displayFromSettings, sanitizeForCloud, sanitizeForDevice, UsageCollector } from "../../server/widget/collector";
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
  it("hides a pinned account across the dashboard and phone and allows restoring every hidden card", () => {
    const seed = "ab".repeat(16);
    const initial = withQuotaPin(config, { key: "native:b:0" });
    const draft = allDashboardCards(data, initial.quotaLayout);
    draft[0].hidden = true;
    const saved = towerSettings.schema.parse(withQuotaLayout(initial, draft, seed));
    expect(saved).not.toHaveProperty("pinnedQuota");
    expect(saved.quotaLayoutSeed).toBe(seed);
    expect(settingsRpc(towerSettings.id).write.input.safeParse({ revision: "r", values: saved }).success).toBe(true);
    const reordered = { ...data, native: { ...data.native, quotas: [...data.native.quotas].reverse() } };
    expect(quotaSummary(dashboardCards(reordered, saved.quotaLayout), now).map(q => q.name)).toEqual(["Backup"]);
    expect(projectDashboard(reordered, saved, now).cards.map(c => c.id)).toEqual(["codex@native:a:0"]);
    const hidden = withQuotaLayout(saved, draft.map(card => ({ ...card, hidden: true })));
    expect(dashboardCards(data, hidden.quotaLayout)).toEqual([]);
    expect(projectDashboard(data, hidden, now).cards).toEqual([]);
    const editor = allDashboardCards(data, hidden.quotaLayout);
    expect(editor.map(card => [card.name, card.hidden])).toEqual([["Primary", true], ["Backup", true]]);
    expect(withQuotaLayout(hidden, editor.map(c => ({ ...c, hidden: false }))).quotaLayout).toEqual(config.quotaLayout);
  });

  it("assigns anonymous sibling slots before hiding and retains preferences for offline accounts", () => {
    const anonymous = { ...data, native: { ...data.native, quotas: [quota("same"), quota("same")] } };
    const draft = allDashboardCards(anonymous, []);
    draft[0].hidden = true;
    const saved = withQuotaLayout(config, draft);
    expect(saved.quotaLayout.slice(0, 2)).toEqual(config.quotaLayout);
    expect(dashboardCards(anonymous, saved.quotaLayout).map(c => c.key)).toEqual(["native:same:1"]);
    expect(projectDashboard(anonymous, saved, now).cards[0].id).toBe("codex@native:same:1");
  });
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
    expect(quotaSummary(rows, now)).toEqual([{ key: "native:a:0", name: "Backup", remaining: 5.2, label: "7d", resetsAt: null }]);
    expect(quotaSummary(dashboardCards(data, config.quotaLayout), now).map(item => item.name)).toEqual(["Primary", "Backup"]);
  });

  it("passes the settings write contract on every pin action before JSON serialization", () => {
    const write = settingsRpc(towerSettings.id).write;
    const seed = "abc1".repeat(8);
    const key = "native:a:0";
    const initial = { ...config, showAccountNames: false };
    let current = towerSettings.schema.parse(initial);
    const save = (pin: typeof current.pinnedQuota, layoutSeed?: string) => {
      const values = withQuotaPin(current, pin, layoutSeed);
      const request = write.input.parse({ revision: "test", values });
      current = towerSettings.schema.parse(request.values);
      return current;
    };
    const first = save({ key, window: undefined }, seed);
    expect(first.pinnedQuota).toStrictEqual({ key });
    expect(first.quotaLayoutSeed).toBe(seed);
    expect(save({ key, window: "5h" }).pinnedQuota).toStrictEqual({ key, window: "5h" });
    expect(save({ key, window: "7d" }).pinnedQuota).toStrictEqual({ key, window: "7d" });
    expect(save({ key, window: undefined })).toStrictEqual(first);
    expect(save({ key: "native:b:0" }, "def2".repeat(8)).quotaLayoutSeed).toBe(seed);
    expect(save(undefined)).toStrictEqual({ ...initial, quotaLayoutSeed: seed });
    expect(initial).not.toHaveProperty("pinnedQuota");
    expect(first.pinnedQuota).toStrictEqual({ key });
  });

  it("can pin without a layout seed and clear an offline pin without subscription data", () => {
    const input = settingsRpc(towerSettings.id).write.input;
    const pinned = withQuotaPin(config, { key: "native:a:0" });
    expect(pinned).not.toHaveProperty("quotaLayoutSeed");
    expect(input.safeParse({ revision: "test", values: pinned }).success).toBe(true);
    const cleared = withQuotaPin(pinned, undefined);
    expect(cleared).not.toHaveProperty("pinnedQuota");
    expect(input.parse({ revision: "test", values: cleared }).values).toStrictEqual(config);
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
      { key: "native:a:0", name: "Studio", label: "7d", remaining: 68, resetsAt: null },
    ]);
    expect(projectDashboard(subscriptions, saved, now)).toEqual(projectDashboard(subscriptions, config, now));
  });

  it("pairs the selected window with its own reset and a valid second period from the same card", () => {
    const a = quota("a");
    const resetsAt = new Date(now + 900_000).toISOString();
    const w = a.windows[0];
    a.windows = [
      { ...w, label: "Pro · 5h", remainingPct: 84, resetsAt },
      { ...w, label: "Basic · 5h", remainingPct: 3 },
      { ...w, label: "Pro · 7d", remainingPct: 54 },
      { ...w, label: "Pro · 24h", remainingPct: 0, resetsAt: new Date(now).toISOString() },
      { ...w, label: "Pro · 30d", remainingPct: 0, unlimited: true },
    ];
    const rows = dashboardCards({ ...data, native: { ...data.native, quotas: [a, quota("b")] } }, []);
    const pinned = quotaSummary(rows, now, { key: "native:a:0", window: "Pro · 5h" })[0];
    expect(pinned).toMatchObject({ resetsAt, remaining: 84 });
    expect(companionQuotaWindow(a, pinned.label, now)).toMatchObject({ label: "Pro · 7d", remaining: 54 });
    expect(companionQuotaWindow(quota("b"), "5h", now)).toBeNull();
    expect(companionQuotaWindow({ ...a, status: "error" }, pinned.label, now)).toBeNull();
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

  it("keeps one dashboard source in both layouts and ignores late replies from an old source", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tower-linked-"));
    let settings = WidgetSettingsSchema.parse({ followDashboard: true, extraQuotaUrl: "https://example.test/usage" });
    const fetchQuotas = vi.fn(async () => ({ via: "sdk" as const, cards: [], observedAt: new Date(now).toISOString() }));
    const fetchExtraFeed = vi.fn(async () => []);
    let linked = projectDashboard(data, config, now);
    const readDashboard = vi.fn(async () => linked);
    const collector = new UsageCollector({
      snapshotFile: path.join(dir, "snapshot.json"), tokenCacheFile: path.join(dir, "cache.json"),
      getPaseoApi: () => null, getSettings: () => settings, clock: () => now,
      scanTokens: () => scanLocalTokens({ home: dir, env: {}, nowMs: now, timeZone: "UTC" }),
      fetchQuotas, fetchExtraFeed, readDashboard,
    });
    collector.start();
    try {
      await collector.refresh(false);
      expect(fetchQuotas).not.toHaveBeenCalled();
      expect(fetchExtraFeed).not.toHaveBeenCalled();
      expect(sanitizeForCloud(collector.projectOverview()).subscriptions.map(c => c.label)).toEqual(["Primary", "Backup"]);
      const [first, second] = linked.cards;
      settings = { ...settings, followDashboard: false, widgetCard: second.id,
        names: { [second.id]: "Personal" }, subscriptionOrder: [second.id, first.id],
        sourcePreference: { codex: "extra-feed" } };
      expect(collector.projectOverview().subscriptions.map(c => c.label)).toEqual(["Personal", "Primary"]);
      expect(readDashboard).toHaveBeenCalledTimes(1);
      settings = { ...settings, subscriptionHidden: [first.id] };
      await collector.refresh(true);
      collector.remerge();
      expect(readDashboard).toHaveBeenLastCalledWith(null, now, { forceRefresh: true });
      expect(collector.allSubscriptions().map(c => c.id)).toEqual([first.id, second.id]);
      expect(collector.projectOverview().subscriptions.map(c => c.id)).toEqual([second.id]);
      expect(collector.extraQuotaStatus()).toMatchObject({ extraFeedConfigured: false, extraFeedUrl: "", feeds: [] });
      const cloud = sanitizeForCloud(collector.projectOverview());
      expect(cloud.display.widgetCard).toEqual(cloudCardId(second));
      expect(cloud.subscriptions[0].label).toBe("Personal");
      expect(JSON.stringify(cloud)).not.toMatch(/native:|Primary|private-|account-/);
      settings = { ...settings, followDashboard: true };
      expect(collector.projectOverview().subscriptions.map(c => c.label)).toEqual(["Primary", "Backup"]);
      settings = { ...settings, followDashboard: false };
      const pending = collector.refresh(false);
      linked = { ...linked, cards: [first] };
      collector.invalidateCards();
      await pending;
      expect(collector.allSubscriptions().map(c => c.id)).toEqual([first.id]);
      expect(collector.projectOverview().subscriptions).toEqual([]);
      expect(fetchExtraFeed).not.toHaveBeenCalled();
      expect(fetchQuotas).not.toHaveBeenCalled();
    } finally {
      collector.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("drops inactive and empty entries from every source without blacklisting a healthy provider", () => {
    const inactive = { ...quota("old"), provider: "minimax", label: "MiniMax", status: "unavailable" as const };
    const disabled = { ...inactive, id: "magpie-1", status: "error" as const };
    expect(projectDashboard({ ...data, native: { status: "available", quotas: [inactive] },
      external: { status: "error", quotas: [] } }, config, now).cards).toEqual([]);
    const active = { ...inactive, id: "external-1", status: "available" as const };
    const empty = { ...active, id: "magpie-2", windows: [] };
    const unknown = { ...active, id: "native-4", windows: [{ ...active.windows[0], remainingPct: null }] };
    const healthy = projectDashboard({
      native: { status: "available", quotas: [inactive, unknown, { ...inactive, plan: null, windows: [] }] },
      magpie: { status: "available", quotas: [disabled, empty] },
      external: { status: "available", quotas: [active] },
    }, defaultTowerSettings, now);
    expect(healthy.cards).toHaveLength(1);
    expect(healthy.cards[0]).toMatchObject({ label: "MiniMax", sourceName: "External", stale: false, account: null });
  });

  it("keeps unlimited, exhausted and balance readings distinct", () => {
    const base = quota("a");
    const rows = [
      { ...base, windows: [{ ...base.windows[0], remainingPct: 0, unlimited: true }] },
      { ...base, windows: [{ ...base.windows[0], remainingPct: 0 }] },
      { ...base, windows: [], balances: [{ label: "", unit: "USD", remaining: 0 }] },
    ];
    const projected = projectDashboard({ ...data, native: { status: "available", quotas: rows } }, config, now);
    expect(projected.cards.map(c => c.windows[0])).toMatchObject([
      { valueLabel: "∞", usedPercent: null, remainingPercent: null },
      { usedPercent: 100, remainingPercent: 0 },
      { label: "USD", valueLabel: "0", usedPercent: null, remainingPercent: null },
    ]);
  });

  it.each([false, true])("does not restore retired cards from a disk snapshot (dashboard=%s)", async dashboard => {
    const root = await mkdtemp(path.join(tmpdir(), "tower-old-phone-"));
    const snapshotFile = path.join(root, "snapshot.json");
    const old = projectDashboard(data, config, now);
    const [a, b] = old.cards;
    const settings = WidgetSettingsSchema.parse({
      followDashboard: false, widgetCard: a.id, names: { [a.id]: "Hidden name", "codex@private": "Legacy name" },
      subscriptionHidden: [a.id], subscriptionOrder: [b.id, a.id], extraQuotaUrl: "https://private.example",
    });
    try {
      await writeFile(snapshotFile, JSON.stringify({ version: 1, dashboard, quotas: old, tokens: null }));
      const reader = vi.fn(async () => ({ ...old, cards: [b] }));
      const collector = new UsageCollector({
        snapshotFile, tokenCacheFile: path.join(root, "cache.json"),
        getPaseoApi: () => null, getSettings: () => settings, clock: () => now,
        scanTokens: () => scanLocalTokens({ home: root, env: {}, nowMs: now, timeZone: "UTC" }),
        readDashboard: reader,
      });
      await collector.load();
      expect(collector.allSubscriptions()).toEqual([]);
      await collector.refresh();
      const overview = collector.projectOverview();
      expect(overview.subscriptions.map(c => c.id)).toEqual([b.id]);
      for (const safe of [sanitizeForCloud(overview), sanitizeForDevice(overview)]) {
        expect(safe.display.widgetCard).toBe("@unavailable");
        expect(JSON.stringify(safe)).not.toMatch(/Hidden name|Legacy name|codex@private|native:b:0|private.example/);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
