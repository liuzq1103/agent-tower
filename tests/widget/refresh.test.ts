import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { UsageCollector, type CollectorDeps } from "../../server/widget/collector";
import { scanLocalTokens } from "../../server/widget/tokens";
import { WidgetSettingsSchema } from "../../shared/widget/settings";

const empty = { observedAt: new Date().toISOString(), cards: [], via: "sdk" as const };

async function withCollector(overrides: Partial<CollectorDeps>, run: (collector: UsageCollector) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "tower-widget-refresh-"));
  const settings = WidgetSettingsSchema.parse({ enabled: true, followDashboard: false });
  const collector = new UsageCollector({
    getPaseoApi: () => null, getSettings: () => settings,
    snapshotFile: path.join(dir, "usage.json"), tokenCacheFile: path.join(dir, "tokens.json"),
    fetchQuotas: async () => empty,
    scanTokens: () => scanLocalTokens({ home: dir, env: {} }),
    ...overrides,
  });
  collector.start();
  try {
    await run(collector);
  } finally {
    collector.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

describe("iPhone background refresh", () => {
  it("keeps one explicit refresh queued while an automatic scan is busy", async () => {
    const fetchQuotas = vi.fn<NonNullable<CollectorDeps["fetchQuotas"]>>(async () => empty);
    await withCollector({ fetchQuotas }, async collector => {
      await Promise.all([collector.refresh(), collector.refresh(true), collector.refresh(true)]);
      expect(fetchQuotas.mock.calls.map(args => args[2]?.forceRefresh)).toEqual([false, true]);
    });
  });

  it("drops pending source errors and does not publish after being turned off", async () => {
    const onUpdated = vi.fn();
    const settings = WidgetSettingsSchema.parse({ enabled: true, extraQuotaUrl: "https://example.test/usage" });
    const fetchExtraFeed = vi.fn(async () => { throw new Error("offline"); });
    await withCollector({ getSettings: () => settings, fetchExtraFeed, onUpdated }, async collector => {
      const work = collector.refresh();
      collector.stop();
      await work;
      expect(fetchExtraFeed).toHaveBeenCalledOnce();
      expect(collector.extraQuotaStatus().extraFeedError).toBe("");
      expect(collector.projectOverview().sources.quotas.state).toBe("unavailable");
      expect(onUpdated).not.toHaveBeenCalled();
    });
  });

  it("continues scheduled cloud collection after a long period without direct phone requests", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let clock = Date.now();
      const settings = WidgetSettingsSchema.parse({ enabled: true, followDashboard: false });
      await withCollector({ clock: () => clock, getSettings: () => settings }, async collector => {
        const refresh = vi.spyOn(collector, "refresh").mockResolvedValue();
        clock += 40 * 60_000;
        vi.advanceTimersByTime(60_000);
        expect(refresh).not.toHaveBeenCalled();
        settings.cloudEnabled = true;
        vi.advanceTimersByTime(60_000);
        expect(refresh).toHaveBeenCalledOnce();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
