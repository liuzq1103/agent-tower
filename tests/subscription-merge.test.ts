import { describe, expect, it } from "vitest";
import { mergeSubscriptionQuotas } from "../server/subscription-merge";
import type { TowerQuota } from "../shared/tower-usage";

const now = Date.parse("2026-12-11T02:00:00Z");
const next = "2026-12-11T07:00:00Z";
const window = (label: string, remainingPct: number, resetsAt = next) =>
  ({ label, remainingPct, resetsAt, runsOutAt: null, unlimited: false });
const quota = (value: Partial<TowerQuota> = {}): TowerQuota => ({
  id: "paseo", provider: "codex", label: "Codex", plan: "Plus", account: "account-one", status: "available",
  fetchedAt: "2026-12-11T01:30:00Z", windows: [window("5h", 90), window("7d", 52)], balances: [], ...value,
});

describe("subscription quota deduplication", () => {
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
