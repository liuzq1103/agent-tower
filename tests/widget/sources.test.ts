import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSubscriptionReader } from "../../server/tower-usage";
import { projectDashboard, readCachedNative } from "../../server/widget/dashboard";
import { defaultTowerSettings, subscriptionSettingsKey } from "../../shared/tower-settings";
import { towerSubscriptionsRpc } from "../../shared/tower-usage";

vi.mock("@getpaseo/plugin/server", () => ({ execCommand: vi.fn() }));

const settings = {
  ...defaultTowerSettings, quotaLayoutSeed: "12345678".repeat(4), magpieEnabled: true,
  magpiePort: 9784, externalQuotaFeed: "https://example.test/usage",
};
const now = Date.parse("2026-12-24T10:00:00Z");
const fetchedAt = new Date(now).toISOString();
const windows = [{ id: "weekly", label: "Weekly", remainingPct: 40 }];

describe("AgentTower iPhone quota sources", () => {
  beforeEach(() => { vi.mocked(execCommand).mockReset(); });

  it("shows DeepSeek API balances with their original currency, including zero, without percentage windows", async () => {
    const cfg = { ...settings, quotaSource: "magpie" as const };
    const reader = createSubscriptionReader(async () => Response.json({ data: [
      { provider: "deepseek", kind: "balance", name: "DeepSeek", windows: [], balance: "¥12.50", readAt: fetchedAt },
      { provider: "deepseek", kind: "balance", balance: "¥0.00", windows: [{ name: "unused", remaining: 20 }] },
      { provider: "deepseek", kind: "balance", balance: { amount: "8.25", currency: "CNY" } },
      { provider: "deepseek", kind: "balance", balance: "USD 1,200.50" },
      { provider: "deepseek", kind: "balance", balance: "sk-not-a-balance" },
      { provider: "deepseek", kind: "balance", balance: "¥15", enabled: false },
      { provider: "deepseek", kind: "balance", balance: { amount: "20", unit: "untrusted text" } },
      { provider: "other", kind: "balance", balance: "¥30.00" },
    ] }));
    const result = towerSubscriptionsRpc.output.parse(await reader(null, cfg));
    expect(result.magpie.quotas).toHaveLength(6);
    expect(result.magpie.quotas[0]).toMatchObject({
      label: "DeepSeek API", status: "available", windows: [], balances: [{ remaining: 12.5, unit: "¥" }],
    });
    expect(result.magpie.quotas[4]).toMatchObject({ status: "error", windows: [], balances: [] });
    expect(result.magpie.quotas[5]).toMatchObject({ status: "error", windows: [], balances: [] });
    expect(JSON.stringify(result)).not.toMatch(/sk-not-a-balance|untrusted text/);
    const cards = projectDashboard(result, cfg, now).cards;
    expect(cards.map(c => c.windows[0].valueLabel)).toEqual(["¥12.50", "¥0.00", "8.25 CNY", "1,200.50 USD"]);
    expect(cards.every(c => c.windows.length === 1 && c.windows[0].remainingPercent === null)).toBe(true);
  });

  it("distinguishes failed sign-in, temporary lookup errors, absent data and inactive plans without forwarding raw errors", async () => {
    const cfg = { ...settings, quotaSource: "magpie" as const, showAccountNames: false };
    const rows = [
      { error: "WorkBuddy refused sign-in (401) refresh token failed: sensitive" },
      { error: "timeout, sensitive", windows: [{ name: "Daily", remaining: 55 }] },
      { windows: [] },
      { status: "expired", windows: [{ name: "Daily", remaining: 95 }] },
      { status: "available", windows: [{ name: "Daily", remaining: 0 }] },
    ].map((row, i) => ({ provider: "workbuddy", user: "sensitive" + i, kind: "subscription", ...row }));
    const reader = createSubscriptionReader(async () => Response.json({ data: rows }));
    const result = towerSubscriptionsRpc.output.parse(await reader(null, cfg));
    expect(result.magpie.quotas.map(q => [q.status, q.issue, q.windows.length])).toEqual([
      ["error", "signIn", 0], ["error", undefined, 0], ["unavailable", "noReading", 0],
      ["unavailable", "inactive", 0], ["available", undefined, 1],
    ]);
    expect(JSON.stringify(result)).not.toContain("sensitive");
    expect(projectDashboard(result, cfg, now).cards.map(c => c.windows[0].remainingPercent)).toEqual([0]);
  });

  it.each([
    ["paseo", true, false, false],
    ["magpie", false, true, false],
    ["external", false, false, true],
    ["both", true, true, false],
    ["auto", true, true, true],
  ] as const)("respects %s and the configured port before a desktop RPC", async (quotaSource, native, magpie, external) => {
    const fallback = vi.fn(async () => ({ status: "unavailable" as const, quotas: [] }));
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    await createSubscriptionReader(fetcher, fallback)(null, { ...settings, quotaSource });
    expect(fallback).toHaveBeenCalledTimes(native ? 1 : 0);
    expect(fetcher.mock.calls.map(([url]) => String(url)).sort()).toEqual([
      ...(magpie ? ["http://127.0.0.1:9784/v1/magpie/quotas?kept=1"] : []),
      ...(external ? [settings.externalQuotaFeed] : []),
    ].sort());
  });

  it("keeps the same native ID when moving from the local cache to the SDK", async () => {
    const cfg = { ...settings, quotaSource: "paseo" as const };
    const account = "private@example.org";
    const entry = {
      id: "private", sourceId: "codex", sourceLabel: "Codex", fetchedAt,
      account: { label: account }, report: { status: "available", windows, planLabel: "Plus" },
    };
    vi.mocked(execCommand).mockResolvedValue({ stdout: JSON.stringify([entry, {
      id: "old", sourceId: "minimax", sourceLabel: "MiniMax", account: null, report: { status: "unavailable" },
    }]), stderr: "" });
    const reader = createSubscriptionReader(vi.fn(), readCachedNative);
    const before = projectDashboard(await reader(null, cfg), cfg, now);
    const api = { providers: { listUsage: async () => ({ fetchedAt, providers: [{
      providerId: "codex", displayName: "Codex (" + account + ")", ...entry.report, fetchedAt,
    }] }) } } as unknown as PluginHandlerContext["paseo"];
    const after = projectDashboard(await reader(api, cfg), cfg, now);
    expect(execCommand).toHaveBeenCalledExactlyOnceWith(expect.any(String), ["usage", "ls", "--json"], expect.any(Object));
    expect(before.cards).toHaveLength(1);
    expect(before.cards).toEqual(after.cards);
    expect(JSON.stringify(before.cards)).not.toMatch(/private|example\.org|MiniMax/);
  });

  it("still reads the selected external source if the native cache fails", async () => {
    vi.mocked(execCommand).mockRejectedValue(new Error("offline"));
    const cfg = { ...settings, magpieEnabled: false };
    const reader = createSubscriptionReader(async () => Response.json({ providers: [
      { provider: "minimax", status: "unavailable", windows },
      { provider: "old", disabled: true, windows },
      { provider: "cancelled", enabled: false, windows },
      { provider: "old2", status: "error", windows },
      { provider: "claude", windows },
    ] }), readCachedNative);
    const result = await reader(null, cfg);
    expect(result.native.status).toBe("error");
    expect(projectDashboard(result, cfg, now).cards.map(c => c.provider)).toEqual(["claude"]);
  });

  it("excludes disabled gateway subscriptions even when they retain a percentage", async () => {
    const cfg = { ...settings, quotaSource: "magpie" as const };
    const reader = createSubscriptionReader(async () => Response.json({ data: [
      { provider: "minimax", enabled: false, windows: [{ name: "5h", remaining: 62 }] },
      { provider: "disabled", status: "disabled", windows: [{ name: "7d", remaining: 80 }] },
      { provider: "codex", windows: [{ name: "5h", remaining: 0 }] },
    ] }));
    const data = await reader(null, cfg);
    expect(projectDashboard(data, cfg, now).cards.map(c => c.provider)).toEqual(["codex"]);
  });

  it("invalidates on source or layout edits only", () => {
    const key = subscriptionSettingsKey(settings);
    expect(subscriptionSettingsKey({ ...settings, animate: false, showAccountNames: false,
      pinnedQuota: { key: "other" }, autoAllowProjects: ["another"] })).toBe(key);
    for (const patch of [{ magpiePort: 1234 }, { magpieEnabled: false }, { externalQuotaFeed: "" },
      { quotaLayout: [{ key: "id", name: "New" }] }, { quotaLayoutSeed: "8".repeat(32) }]) {
      expect(subscriptionSettingsKey({ ...settings, ...patch })).not.toBe(key);
    }
  });
});
