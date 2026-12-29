import { describe, expect, it, vi } from "vitest";
import { createProxyReader, summarizeProxy } from "../server/tower-proxy";
import { defaultTowerSettings, towerSettings } from "../shared/tower-settings";
import { proxySummary, proxySecretWriteRpc, towerProxyRpc, towerProxyTestRpc } from "../shared/tower-proxy";
import { createProxySecretStore } from "../server/proxy-secret";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const proxies = { Auto: { type: "Selector", all: ["HK-Direct"] }, "HK-Direct": { type: "Shadowsocks" },
  "private@name": { type: "Http" }, "10.1.1.1": { type: "Http" } };
const connection = (host: string, chains: string[]) => ({
  metadata: { host, processPath: "/user/private", sourceIP: "192.168.1.1" }, chains, rule: "private rule",
});
const data = { connections: [
  connection("api.openai.com", ["HK-Direct", "Auto"]),
  connection("API.OPENAI.COM.", ["GLOBAL", "Auto", "HK-Direct"]),
  connection("api.anthropic.com", ["DIRECT"]),
  connection("api.openai.com.evil.test", ["REJECT"]),
  connection("some-site.test", ["HK-Direct"]),
  connection("api.minimaxi.com", ["REJECT"]),
] };
const config = { proxyEnabled: true, proxyPort: 9090 };
const stub = async (url: URL | RequestInfo) => Response.json(String(url).endsWith("/connections") ? data : { proxies });

describe("host AI proxy indicator", () => {
  it("counts live connections and unique nodes and ignores outdated latency failures", () => {
    const now = 2_000_000;
    const first = { node: "A", service: "ChatGPT", count: 3, delay: { ms: 0, at: now - 900_001 } };
    const second = { ...first, service: "Anthropic", count: 2, delay: { ms: 445, at: now } };
    const direct = { node: "DIRECT", service: "Gemini", count: 1 };
    expect(proxySummary([first, second, direct], now)).toEqual({
      connections: 6, nodes: 1, serviceCount: 3, blocked: false, slow: true,
      readings: [{ name: "A", ms: 445, measuredAt: now, connections: 5,
        services: [{ label: "ChatGPT", count: 3 }, { label: "Anthropic", count: 2 }] }],
    });
    expect(proxySummary([{ ...first, delay: { ms: 0, at: now } }], now).blocked).toBe(true);
    expect(proxySummary([{ ...direct, node: "REJECT" }], now).blocked).toBe(true);
  });

  it("shows each active node once, favoring new samples over stale or older failures", () => {
    const now = 2_000_000;
    const route = { node: "Tokyo", service: "ChatGPT", count: 2 };
    const current = { ...route, delay: { ms: 76, at: now } };
    const earlier = { ...route, service: "Anthropic", delay: { ms: 0, at: now - 100 } };
    const other = { ...route, node: "HK", delay: { ms: 800, at: now - 900_001 } };
    for (const pair of [[earlier, current], [current, earlier]]) {
      const { readings, connections, blocked, slow } = proxySummary([
        ...pair, other, { ...route, node: null }, { ...route, node: "DIRECT" },
      ], now);
      expect(readings.map(({ name, ms, connections }) => ({ name, ms, connections }))).toEqual([
        { name: "Tokyo", ms: 76, connections: 4 }, { name: "HK", ms: undefined, connections: 2 },
      ]);
      expect(connections).toBe(10);
      expect(readings.map(node => node.measuredAt)).toEqual([now, undefined]);
      expect(blocked).toBe(false);
      expect(slow).toBe(false);
    }
  });

  it("keeps the per-node client breakdown separate from distinct services and direct connections", () => {
    const single = { node: "A", service: "ChatGPT", client: "Magpie" as const, count: 3 };
    const summary = proxySummary([
      single, { ...single, count: 2 }, { ...single, client: "Codex", count: 1 },
      { ...single, node: "B", count: 4 }, { ...single, node: "DIRECT", service: "Gemini", count: 5 },
    ], Date.now());
    expect(summary).toMatchObject({ serviceCount: 2, connections: 15, nodes: 2 });
    expect(summary.readings[0]).toMatchObject({ name: "A", connections: 6, services: [
      { label: "Magpie · ChatGPT", count: 5 }, { label: "Codex · ChatGPT", count: 1 },
    ] });
    expect(summary.readings[1].connections).toBe(4);
  });

  it("saves, pins, replaces and clears a write-only secret without exposing it to peers", async () => {
    const root = await mkdtemp(join(tmpdir(), "tower-mihomo-"));
    try {
      const store = createProxySecretStore(root, {});
      const first = { port: 9090, revision: null, secret: "test-fixture" };
      expect(await store.status()).toMatchObject({ source: "empty" });
      expect(await store.write(first)).toEqual({ changed: true });
      const restored = createProxySecretStore(root, {});
      const status = await restored.status();
      expect(status).toEqual({ source: "saved", port: 9090, revision: expect.any(String) });
      expect(await restored.write(first)).toEqual({ changed: false });
      const headers: (string | null)[] = [];
      const read = createProxyReader(async (url, init) => {
        headers.push(new Headers(init?.headers).get("authorization"));
        return stub(url);
      }, {}, restored.read);
      expect((await read({ ...config, proxyPort: 8888 })).status).toBe("auth");
      expect(headers).toEqual([]);
      expect((await read(config)).status).toBe("available");
      expect(headers).toEqual(["Bearer test-fixture", "Bearer test-fixture"]);
      expect(await restored.write({ ...first, revision: status.revision, secret: "replaced" })).toEqual({ changed: true });
      await read(config);
      expect(headers.at(-1)).toBe("Bearer replaced");
      const managed = createProxySecretStore(root, { AGENT_TOWER_MIHOMO_SECRET: "host-only" });
      expect(await managed.status()).toEqual({ source: "environment", port: 9090, revision: null });
      expect(await managed.write(first)).toEqual({ changed: false });
      const clear = { ...first, secret: null, revision: (await restored.status()).revision };
      expect(await restored.write(clear)).toEqual({ changed: true });
      expect((await restored.status()).source).toBe("empty");
      await read(config);
      expect(headers.at(-1)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects empty secrets and header injection, and keeps credentials out of public settings", () => {
    for (const secret of ["", "   ", "test\r\nAuthorization:x", "a".repeat(1025)]) {
      expect(proxySecretWriteRpc.input.safeParse({ secret, revision: null, port: 9090 }).success).toBe(false);
    }
    expect(towerSettings.schema.parse({ proxySecret: "private" })).not.toHaveProperty("proxySecret");
  });
  it("does no I/O by default and rejects invalid ports", async () => {
    const fetcher = vi.fn(stub);
    expect(await createProxyReader(fetcher)(defaultTowerSettings)).toEqual({ status: "off", routes: [] });
    expect(fetcher).not.toHaveBeenCalled();
    for (const proxyPort of [0, -1, 65536, 1.2, "127.0.0.1"]) {
      expect(towerSettings.schema.safeParse({ proxyPort }).success).toBe(false);
    }
  });

  it("groups exact service hosts and does not expose unrelated connections or metadata", () => {
    const routes = summarizeProxy(data, proxies);
    expect(routes).toHaveLength(3);
    expect(routes).toContainEqual({ service: "OpenAI API", node: "HK-Direct", count: 2 });
    expect(routes).toContainEqual({ service: "Anthropic", node: "DIRECT", count: 1 });
    expect(routes).toContainEqual({ service: "MiniMax", node: "REJECT", count: 1 });
    expect(JSON.stringify(routes)).not.toMatch(/private|192\.168|\.com|Auto|some-site/);
  });

  it("does not guess a leaf from an unknown, sensitive or group-only chain", () => {
    const connections = [["Auto"], [], ["unknown", "DIRECT"], ["private@name"], ["10.1.1.1"]]
      .map(chain => connection("api.openai.com", chain));
    expect(summarizeProxy({ connections }, proxies)).toEqual([{ service: "OpenAI API", node: null, count: 5 }]);
    expect(summarizeProxy({ connections: [] }, proxies)).toEqual([]);
  });

  it("separates Codex from Magpie and rejects browser or unattributed ChatGPT traffic", () => {
    const connections = [
      { process: "codeX.EXE" }, { processPath: "/opt/bin/codex" }, { process: "magpie.exe" },
      { processPath: "C:\\Apps\\Magpie.exe" }, { process: "chrome.exe" }, { process: "firefox" },
      { process: "msedge.exe", processPath: "/bin/codex" }, { process: "fake-codex" }, { process: "node" }, {},
    ].map(metadata => ({ metadata: { host: "chatgpt.com", ...metadata }, chains: ["HK-Direct"] }));
    const rows = summarizeProxy({ connections }, proxies);
    expect(rows).toEqual([
      { service: "ChatGPT", client: "Codex", node: "HK-Direct", count: 2 },
      { service: "ChatGPT", client: "Magpie", node: "HK-Direct", count: 2 },
    ]);
    expect(summarizeProxy({ connections: [{ metadata: { host: "api.openai.com", process: "chrome.exe" },
      chains: ["DIRECT"] }] }, proxies)).toEqual([]);
  });

  it("selects the latest health check by timestamp, including a failed check", () => {
    const history = [{ time: "2026-12-20T10:00:00Z", delay: 0 }, { time: "2026-12-18T10:00:00Z", delay: 99 },
      { time: "bad", delay: 9 }];
    const rows = summarizeProxy(data, { ...proxies, "HK-Direct": { type: "Vless", history } });
    expect(rows[0].delay).toEqual({ ms: 0, at: Date.parse(history[0].time) });
    expect(rows[1].delay).toBeUndefined();
  });

  it("rechecks active nodes, deduplicates probes and keeps the result after polling", async () => {
    const calls: URL[] = [];
    const read = createProxyReader(async (url, options) => {
      const request = new URL(String(url));
      if (request.pathname.endsWith("/delay")) {
        calls.push(request);
        expect(options?.redirect).toBe("error");
        return Response.json({ delay: 128 });
      }
      return stub(url);
    }, {});
    await read(config);
    await read(config, "DIRECT");
    await read(config, "Auto");
    await read(config, "not-in-use");
    await read({ ...config, proxyEnabled: false }, "HK-Direct");
    expect(calls).toHaveLength(0);
    const reports = await Promise.all([read(config, "HK-Direct"), read(config, "HK-Direct")]);
    expect(calls).toHaveLength(1);
    expect(calls[0].pathname).toBe("/proxies/HK-Direct/delay");
    expect(calls[0].searchParams.get("url")).toBe("https://www.gstatic.com/generate_204");
    expect(reports.map(r => r.routes[0].delay?.ms)).toEqual([128, 128]);
    expect((await read(config)).routes[0].delay?.ms).toBe(128);
    for (const node of ["..", "REJECT", "DIRECT", "../secret", ""]) {
      expect(towerProxyTestRpc.input.safeParse({ port: 9090, node }).success).toBe(false);
    }
    expect(towerProxyTestRpc.input.safeParse({ port: 9090, node: "HK-Direct", url: "http://test" }).success).toBe(false);
  });

  it("uses a provider-specific health check for subscription nodes without accepting arbitrary URLs", async () => {
    const node = "HK #1";
    const requested: URL[] = [];
    const read = createProxyReader(async url => {
      const request = new URL(String(url));
      requested.push(request);
      if (request.pathname === "/connections") return Response.json({ connections: [connection("api.openai.com", [node])] });
      if (request.pathname === "/proxies") return Response.json({ proxies: {} });
      if (request.pathname === "/providers/proxies") return Response.json({ providers: { "sub A": {
        testUrl: "http://example.invalid", proxies: [{ type: "Trojan", name: node,
          history: [{ time: "2025-12-21T01:00:00Z", delay: 75 }] }] } } });
      return new Response(null, { status: 504 });
    }, {});
    expect((await read(config)).routes[0].delay?.ms).toBe(75);
    expect((await read(config, node)).routes[0].delay?.ms).toBe(0);
    expect(requested.at(-1)?.pathname).toBe("/providers/proxies/sub%20A/HK%20%231/healthcheck");
    expect(requested.at(-1)?.searchParams.get("url")).toBe("https://www.gstatic.com/generate_204");
  });

  it("reads fresh connections, caches the catalog per port and never follows redirects", async () => {
    const fetcher = vi.fn(async (url: URL | RequestInfo, options?: RequestInit) => {
      expect(options).toMatchObject({ method: "GET", credentials: "omit", redirect: "error", cache: "no-store" });
      expect(new Headers(options?.headers).has("authorization")).toBe(false);
      return stub(url);
    });
    const read = createProxyReader(fetcher, {});
    const result = await read(config);
    expect(towerProxyRpc.output.parse(result).status).toBe("available");
    await read(config);
    await read({ ...config, proxyPort: 9999 });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "http://127.0.0.1:9090/connections", "http://127.0.0.1:9090/proxies", "http://127.0.0.1:9090/connections",
      "http://127.0.0.1:9999/connections", "http://127.0.0.1:9999/proxies",
    ]);
  });

  it("pins credentials to the host port and never returns secrets or stale routes on errors", async () => {
    const fetcher = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => {
      expect(new Headers(options?.headers).get("authorization")).toBe("Bearer private");
      return new Response("private", { status: 401 });
    });
    const read = createProxyReader(fetcher, { AGENT_TOWER_MIHOMO_SECRET: "private" });
    expect(await read({ ...config, proxyPort: 9091 })).toEqual({ status: "auth", routes: [] });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await read(config)).toEqual({ status: "auth", routes: [] });
    expect(fetcher).toHaveBeenCalledOnce();
    const broken = createProxyReader(async () => Response.json({ invalid: true }), {});
    expect(await broken(config)).toEqual({ status: "unavailable", routes: [] });
  });
});
