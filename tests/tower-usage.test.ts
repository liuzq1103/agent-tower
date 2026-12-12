import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { createSubscriptionReader, createUsageReader, linkSessions, magpieAdapter } from "../server/tower-usage";
import { createRoutingReader } from "../server/tower-routing";
import { defaultTowerSettings } from "../shared/tower-settings";
import { towerSubscriptionsRpc, towerUsageRpc } from "../shared/tower-usage";

type Paseo = PluginHandlerContext["paseo"];
const timestamp = "2026-01-01T12:00:00Z";
const fixturePaseo = () => ({
  providers: { listUsage: vi.fn(async () => ({
    fetchedAt: timestamp,
    providers: [{
      providerId: "codex",
      displayName: "Codex",
      status: "available",
      planLabel: null,
      windows: [{ id: "weekly", label: "Weekly", usedPct: 30 }],
    }],
  })) },
  agents: { list: vi.fn(async () => ({ entries: [{
    agent: { id: "host-agent", persistence: { sessionId: "provider-session", provider: "codex" } },
  }] })) },
});

const fixtureAgent = (id: string, sessionId: string) => ({ id, persistence: { sessionId, provider: "codex" } });
const fixtures: Record<string, unknown> = {
  "/api/hello": { name: "magpie", version: "fixture" },
  "/v1/models": { data: [{ id: "example/model", display_name: "Model" }, { id: "group/example", type: "group" }] },
  "/v1/magpie/quotas?kept=1": { data: [{
    provider: "example",
    name: "Example",
    user: "person@example.com",
    rawPrivateField: "private sentinel",
    windows: [{ name: "Daily", remaining: 0, resetsAt: timestamp }],
  }] },
  "/v1/magpie/usage": { sessions: [
    { id: "provider-session", calls: 3, input: 21, cache_read: 0, agent: "private sentinel" },
    { id: "different-provider-session", calls: 5, agent: "host-agent" },
  ], sessionCount: 2 },
};

function gateway(available = fixtures) {
  return vi.fn<typeof fetch>(async (url) => {
    const { pathname, search } = new URL(String(url));
    return pathname + search in available ? Response.json(available[pathname + search]) : new Response(null, { status: 404 });
  });
}

describe("Tower usage sources", () => {
  it("reads native usage with zero Magpie requests by default", async () => {
    const fetcher = gateway();
    const paseo = fixturePaseo();
    const result = await createUsageReader(fetcher)(paseo as unknown as Paseo, defaultTowerSettings);
    expect(result.magpie.status).toBe("off");
    expect(result.native.quotas[0]?.windows[0]?.remainingPct).toBe(70);
    expect(paseo.agents.list).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(towerUsageRpc.output.safeParse(result).success).toBe(true);
  });

  it("uses only loopback GET with redirects disabled and returns sanitized, exact matches", async () => {
    const fetcher = gateway();
    const paseo = fixturePaseo() as unknown as Paseo;
    const read = createUsageReader(fetcher);
    const enabled = { ...defaultTowerSettings, magpieEnabled: true };
    const [result, again] = await Promise.all([read(paseo, enabled), read(paseo, enabled)]);
    expect(fetcher).toHaveBeenCalledTimes(4);
    for (const [url, init] of fetcher.mock.calls) {
      expect(new URL(String(url)).origin).toBe("http://127.0.0.1:3425");
      expect(init).toMatchObject({ method: "GET", redirect: "error", credentials: "omit" });
    }
    expect(result).toEqual(again);
    expect(result.magpie).toMatchObject({
      status: "ready",
      quotas: [{ account: expect.stringMatching(/^account-[a-f0-9]{10}$/), windows: [{ remainingPct: 0 }] }],
      models: [{ id: "example/model", group: false }, { id: "group/example", group: true }],
      sessions: [{ agentId: "host-agent", calls: 3, input: 21, output: null, cachedInput: 0 }],
    });
    expect(JSON.stringify(result)).not.toMatch(/person@example\.com|private sentinel|provider-session/);
    expect(towerUsageRpc.output.safeParse(result).success).toBe(true);
    expect((await read(paseo, defaultTowerSettings)).magpie.status).toBe("off");
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("preserves quota rows when the aggregate is malformed", async () => {
    const source = await magpieAdapter(3425, gateway({ ...fixtures, "/v1/magpie/usage": {} })).read();
    expect(source.status).toBe("partial");
    expect(source.quotas).toHaveLength(1);
    expect(source.rawSessions).toEqual([]);
    expect(source.sessionCount).toBeNull();
  });

  it("continues with native quota when the configured Magpie endpoint is unreachable", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("connection failed"));
    const read = createUsageReader(fetcher);
    const result = await read(fixturePaseo() as unknown as Paseo, { ...defaultTowerSettings, magpieEnabled: true });
    expect(result.native.status).toBe("available");
    expect(result.magpie.status).toBe("offline");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("omits ambiguous IDs and exact matches whose session has duplicate rows", () => {
    const agents = [
      fixtureAgent("one", "shared"),
      fixtureAgent("two", "shared"),
      fixtureAgent("three", "unique"),
      fixtureAgent("four", "duplicate"),
    ];
    const sessions = ["shared", "uni", "Unique", "unique ", "unique", "duplicate", "duplicate"].map((id) => ({ id, calls: 1 }));
    expect(linkSessions(agents, sessions).map(({ agentId }) => agentId)).toEqual(["three"]);
  });
});

it("projects only route evidence and never requests quota for the active dashboard", async () => {
  const fetcher = gateway();
  const paseo = fixturePaseo();
  const entry = { agent: { id: "host-agent", persistence: { sessionId: "provider-session", provider: "codex" } } };
  const list = vi.fn().mockResolvedValueOnce({ entries: [], pageInfo: { nextCursor: "next" } })
    .mockResolvedValueOnce({ entries: [entry], pageInfo: { nextCursor: null } });
  const api = { ...paseo, agents: { list } } as unknown as Paseo;
  const read = createRoutingReader(fetcher);
  expect(await read(api, defaultTowerSettings)).toEqual({ status: "off", groups: [], matchedAgentIds: [] });
  expect(fetcher).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();

  const routing = await read(api, { ...defaultTowerSettings, magpieEnabled: true });
  expect(routing).toEqual({ status: "ready", groups: ["group/example"], matchedAgentIds: ["host-agent"] });
  expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/api/hello", "/v1/models", "/v1/magpie/usage"]);
  expect(paseo.providers.listUsage).not.toHaveBeenCalled();
  expect(list).toHaveBeenLastCalledWith({ page: { limit: 100, cursor: "next" } });
});

it("shows short account names from Paseo and Magpie and masks them on request", async () => {
  const paseo = {
    providers: { listUsage: async () => ({ fetchedAt: timestamp, providers: [{
      providerId: "plugin:magpie",
      displayName: "Aggregator (ChatGPT · native-account@example.com)",
      status: "available",
      planLabel: "Plus",
      windows: [{ id: "interval", label: "5 小时", usedPct: 25 }],
    }] }) },
  } as unknown as Paseo;
  const fetcher = gateway({
    "/v1/magpie/quotas?kept=1": { data: [{
      provider: "codex", kind: "subscription", name: "ChatGPT", user: "magpie-account@example.com",
      windows: [{ name: "7 days", remaining: "63.5%", resetsAt: timestamp }],
    }, {
      provider: "other", kind: "balance", windows: [{ name: "Daily", remaining: 10 }],
    }] },
  });
  const read = createSubscriptionReader(fetcher);
  const nativeOnly = await read(paseo, defaultTowerSettings);
  expect(fetcher).not.toHaveBeenCalled();
  expect(nativeOnly.magpie.status).toBe("off");
  expect(nativeOnly.native.quotas[0]).toMatchObject({
    label: "ChatGPT", accountName: "native-account", windows: [{ label: "5h", remainingPct: 75 }],
  });

  const result = await read(paseo, { ...defaultTowerSettings, magpieEnabled: true });
  expect(result.magpie.quotas).toMatchObject([{
    label: "ChatGPT", accountName: "magpie-account", windows: [{ label: "7d", remainingPct: 63.5 }],
  }]);
  expect(JSON.stringify(result)).not.toContain("example.com");
  expect(towerSubscriptionsRpc.output.parse(result)).toEqual(result);
  const masked = await read(paseo, { ...defaultTowerSettings, magpieEnabled: true, showAccountNames: false });
  expect(JSON.stringify(masked)).not.toMatch(/native-account|magpie-account|example\.com/);
  expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/v1/magpie/quotas"]);
});

it("merges the MiniMax four-hour reading into the general interval only in auto mode", async () => {
  const reset = "2030-01-01T16:00:00.000Z";
  const listUsage = async () => ({ fetchedAt: timestamp, providers: [{
    providerId: "minimax", displayName: "MiniMax", status: "available",
    windows: ["general · Interval", "general · Weekly", "video · Interval", "video · Weekly"]
      .map((label, index) => ({ id: String(index), label, remainingPct: index ? 100 : 8, resetsAt: reset })),
  }] });
  const paseo = { providers: { listUsage } } as unknown as Paseo;
  const read = createSubscriptionReader(gateway({
    "/v1/magpie/quotas?kept=1": { data: [{
      provider: "minimax-cn", name: "MiniMax", kind: "plan", readAt: "2026-01-01T12:01:00Z",
      windows: [{ name: "4 hours", remaining: 0, resetsAt: "2030-01-02T00:00:00+08:00" }],
    }] },
  }));
  const settings = { ...defaultTowerSettings, magpieEnabled: true };
  const both = await read(paseo, { ...settings, quotaSource: "both" });
  expect(both.native.quotas[0]?.windows).toHaveLength(4);
  expect(both.magpie.quotas).toHaveLength(1);
  const merged = await read(paseo, settings);
  expect(merged.magpie.quotas).toEqual([]);
  expect(merged.native.quotas).toMatchObject([{
    layoutId: both.native.quotas[0]?.layoutId,
    windows: [
      { label: "4h", remainingPct: 0, source: "Magpie" },
      { label: "general · Weekly", remainingPct: 100 },
      { label: "video · Interval", remainingPct: 100 },
      { label: "video · Weekly", remainingPct: 100 },
    ],
  }]);
});

it("uses the product name and keeps the card identifier across visibility changes", async () => {
  const paseo = { providers: { listUsage: async () => ({ fetchedAt: timestamp, providers: [{
    providerId: "better-paseo-antigravity", displayName: "Better Paseo Antigravity", status: "available", windows: [],
  }] }) } } as unknown as Paseo;
  const initial = await createSubscriptionReader()(paseo, defaultTowerSettings);
  const masked = await createSubscriptionReader()(paseo, { ...defaultTowerSettings, quotaLayoutSeed: initial.layoutSeed, showAccountNames: false });
  expect(masked.native.quotas[0]).toMatchObject({ label: "Antigravity", layoutId: initial.native.quotas[0]?.layoutId });
});

it("reads only the selected source and keeps Paseo and Magpie cards separate in both mode", async () => {
  const data = { fetchedAt: timestamp, providers: [{
    providerId: "codex", displayName: "ChatGPT (demo@example.com)", status: "available",
    windows: [{ id: "5h", label: "5h", remainingPct: 25 }],
  }] };
  const listUsage = vi.fn().mockResolvedValue(data);
  const paseo = { providers: { listUsage } } as unknown as Paseo;
  const fetcher = gateway({
    "/v1/magpie/quotas?kept=1": { data: [{
      provider: "codex", name: "ChatGPT", user: "demo@example.com", windows: [{ name: "5h", remaining: 25 }],
    }] },
  });
  const read = createSubscriptionReader(fetcher);
  const native = await read(paseo, { ...defaultTowerSettings, quotaSource: "paseo", magpieEnabled: true });
  expect(native.native.quotas).toHaveLength(1);
  expect(fetcher).not.toHaveBeenCalled();
  const magpie = await read(paseo, { ...defaultTowerSettings, quotaSource: "magpie" });
  expect(magpie.magpie.quotas).toHaveLength(1);
  expect(listUsage).toHaveBeenCalledTimes(1);
  const both = await read(paseo, { ...defaultTowerSettings, quotaSource: "both" });
  expect(both.native.quotas).toHaveLength(1);
  expect(both.magpie.quotas).toHaveLength(1);
  const merged = await read(paseo, { ...defaultTowerSettings, magpieEnabled: true });
  expect(merged.native.quotas).toHaveLength(1);
  expect(merged.magpie.quotas).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("normalizes external percentage and balance data with a credential-free GET", async () => {
  const listUsage = vi.fn();
  const paseo = { providers: { listUsage } } as unknown as Paseo;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ providers: [{
    sourceId: "example", displayName: "Example", account: { label: "demo@example.org" },
    windows: [{ label: "Weekly", used_percent: "30%" }, { label: "Daily", remainingPct: 0 }],
    balance: { amount: "12.5", currency: "credits" },
  }] }));
  const read = createSubscriptionReader(fetcher);
  const settings = { ...defaultTowerSettings, quotaSource: "external" as const, externalQuotaFeed: "http://127.0.0.1:8792/quotas" };
  const result = await read(paseo, settings);
  expect(result.external.quotas).toMatchObject([{
    label: "Example", accountName: "demo", windows: [{ label: "7d", remainingPct: 70 }, { label: "24h", remainingPct: 0 }],
    balances: [{ remaining: 12.5, unit: "credits" }],
  }]);
  expect(result.magpie.status).toBe("off");
  expect(listUsage).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledWith(new URL(settings.externalQuotaFeed), expect.objectContaining({
    method: "GET", credentials: "omit", redirect: "error",
  }));
  expect(await read(paseo, { ...settings, externalQuotaFeed: "http://example.org/quotas" }))
    .toMatchObject({ external: { status: "off", quotas: [] } });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
