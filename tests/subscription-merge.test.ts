import { describe, expect, it } from "vitest";
import { mergeSubscriptionQuotas } from "../server/subscription-merge";
import type { TowerQuota } from "../shared/tower-usage";
import { arrangeQuotas, saveQuotaLayout } from "../shared/quota-layout";

const now = Date.parse("2026-12-11T02:00:00Z");
const next = "2026-12-11T07:00:00Z";
const window = (label: string, remainingPct: number, resetsAt = next) =>
  ({ label, remainingPct, resetsAt, runsOutAt: null, unlimited: false });
const quota = (value: Partial<TowerQuota> = {}): TowerQuota => ({
  id: "paseo", provider: "codex", label: "Codex", plan: "Plus", account: "account-one", status: "available",
  fetchedAt: "2026-12-11T01:30:00Z", windows: [window("5h", 90), window("7d", 52)], balances: [], ...value,
});

describe("subscription quota deduplication", () => {
  it("uses only healthy readings while retaining the native identity for a matched account", () => {
    const bad = quota({ status: "error", issue: "signIn", windows: [window("7d", 1)],
      balances: [{ label: "old", unit: "credits", remaining: 0 }] });
    const good = quota({ windows: [window("5h", 63)], fetchedAt: "2026-12-11T01:00:00Z" });
    for (const [native, gateway, source] of [[bad, good, "Magpie"], [good, bad, "Paseo"]] as const) {
      const merged = mergeSubscriptionQuotas([{ ...native, layoutId: "same" }], [gateway], now).native[0]!;
      expect(merged).toMatchObject({ layoutId: "same", status: "available", balances: [],
        fetchedAt: good.fetchedAt, sources: [source], windows: [{ label: "5h", source, remainingPct: 63 }] });
      expect(merged).not.toHaveProperty("issue");
    }
    const inactive = quota({ status: "unavailable", issue: "inactive" });
    expect(mergeSubscriptionQuotas([bad], [inactive], now).native[0]).toMatchObject({
      issue: "inactive", status: "unavailable", windows: [], balances: [],
    });
    expect(mergeSubscriptionQuotas([{ ...bad, account: null }], [good], now).magpie).toEqual([good]);
  });

  it("merges staggered anonymous MiniMax readings only for a unique matching reset", () => {
    const native = quota({ provider: "minimax", label: "MiniMax", account: null, windows: [window("general · Interval", 61)] });
    const gateway = quota({ provider: "minimax-cn", label: "MiniMax", account: null, windows: [window("5h", 58)],
      fetchedAt: "2026-12-11T01:59:00Z" });
    expect(mergeSubscriptionQuotas([native], [gateway], now).native[0]?.windows).toMatchObject([{ remainingPct: 58 }]);
    expect(mergeSubscriptionQuotas([native], [gateway, gateway], now).magpie).toHaveLength(2);
    expect(mergeSubscriptionQuotas([native], [{ ...gateway, windows: [window("5h", 58, "2026-12-11T08:00:00Z")] }], now).magpie).toHaveLength(1);
  });

  it("requires a unique MiniMax interval with the same scope and reset for a 4h reading", () => {
    const card = quota({ provider: "minimax", label: "MiniMax", account: null, windows: [window("4h", 0)] });
    const native = { ...card, windows: [window("general · Interval", 0)] };
    for (const different of [
      { ...native, windows: [window("video · Interval", 0)] },
      { ...native, windows: [window("general · Interval", 0, "2026-12-11T08:00:00Z")] },
      { ...native, windows: [window("5h", 0)] },
      { ...native, plan: "Pro" },
    ]) {
      expect(mergeSubscriptionQuotas([different], [card], now).magpie).toEqual([card]);
    }
    expect(mergeSubscriptionQuotas([native, native], [card], now).magpie).toEqual([card]);
    expect(mergeSubscriptionQuotas([{ ...native, account: "one" }], [{ ...card, account: "two" }], now).magpie).toHaveLength(1);
  });

  it("pairs repeated periods by reset without overwriting other gateway windows", () => {
    const later = "2026-12-11T08:00:00Z";
    const native = quota({ windows: [window("5h", 80), window("5h", 70, later)] });
    const gateway = quota({ fetchedAt: "2026-12-11T01:59:00Z", windows: [
      window("5h", 65, later), window("5h", 75), window("7d", 50), window("7d", 40, later),
    ] });
    expect(mergeSubscriptionQuotas([native], [gateway], now).native[0]?.windows.map(entry => entry.remainingPct))
      .toEqual([75, 65, 50, 40]);
  });

  it("keeps aliases on the right account after reorder, filtering and source refresh", () => {
    const cards = ["one", "two", "three"].map((layoutId, index) => ({ source: "Paseo", quota: quota({ id: `native-${index}`, layoutId }) }));
    const original = arrangeQuotas(cards, []);
    const saved = saveQuotaLayout([], [{ ...original[2]!, name: "  Work  " }, original[1]!, original[0]!]);
    const filtered = saveQuotaLayout(saved, [original[0]!, saved[0]!]);
    expect(arrangeQuotas([...cards].reverse(), filtered).map(({ quota, name }) => [quota.layoutId, name]))
      .toEqual([["one", ""], ["two", ""], ["three", "Work"]]);
  });
  it("retains gateway-only balances and prefers a fresh zero over an older balance", () => {
    const credits = { label: "", unit: "credits", remaining: 0 };
    const gateway = quota({ windows: [], fetchedAt: "2026-12-11T01:59:00Z", balances: [credits] });
    for (const balances of [[], [{ ...credits, remaining: 12 }]]) {
      const merged = mergeSubscriptionQuotas([quota({ balances })], [gateway], now);
      expect(merged.native[0]).toMatchObject({ balances: [credits], sources: ["Paseo", "Magpie"] });
      expect(merged.magpie).toEqual([]);
    }
  });
  it("keeps separate balances with repeated labels and reports both contributing sources", () => {
    const credits = (remaining: number) => ({ label: "", unit: "credits", remaining });
    const native = quota({ windows: [], balances: [credits(10), credits(20), credits(30)] });
    const gateway = quota({ windows: [], fetchedAt: "2026-12-11T01:59:00Z", balances: [credits(0), credits(15)] });
    expect(mergeSubscriptionQuotas([native], [gateway], now).native[0]).toMatchObject({
      balances: [credits(0), credits(15), credits(30)], sources: ["Paseo", "Magpie"],
    });
  });
  it("keeps the fresher healthy window for the same account and retains additional windows", () => {
    const native = quota();
    const gateway = quota({ id: "gateway", label: "ChatGPT", fetchedAt: "2026-12-11T01:59:00Z", windows: [window("5h", 84)] });
    const other = quota({ id: "second", label: "ChatGPT", account: "account-two" });
    const result = mergeSubscriptionQuotas([native], [gateway, other], now);
    expect(result.native[0]?.windows).toMatchObject([
      { label: "5h", remainingPct: 84, source: "Magpie" },
      { label: "7d", remainingPct: 52, source: "Paseo" },
    ]);
    expect(result.magpie).toEqual([other]);
  });

  it("keeps a healthy older result ahead of a newer but expired duplicate", () => {
    const native = quota();
    const gateway = quota({ fetchedAt: "2026-12-11T01:59:00Z", windows: [window("5h", 0, "2026-12-11T01:58:00Z")] });
    expect(mergeSubscriptionQuotas([native], [gateway], now).native[0]?.windows[0]).toMatchObject({ remainingPct: 90, source: "Paseo" });
  });

  it("joins an anonymous single matching reset window while retaining specialized quotas", () => {
    const native = quota({ provider: "minimax", label: "MiniMax", account: null, plan: null,
      windows: [window("general · Interval", 88), window("video · Interval", 100)] });
    const gateway = quota({ provider: "minimax", label: "MiniMax", account: null,
      windows: [window("5h", 88)], fetchedAt: "2026-12-11T01:59:00Z" });
    const result = mergeSubscriptionQuotas([native], [gateway], now);
    expect(result.native[0]?.windows.map(({ label }) => label)).toEqual(["5h", "video · Interval"]);
    expect(result.magpie).toEqual([]);
  });

  it("keeps cards separate when the account is ambiguous", () => {
    const native = quota({ account: null });
    const gateways = [quota(), quota({ account: "account-two" })];
    expect(mergeSubscriptionQuotas([native], gateways, now)).toEqual({ native: [native], magpie: gateways });
  });
});
