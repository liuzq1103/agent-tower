import type { PluginServerContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { registerWidget } from "../../server/widget/register";
import { UsageCollector } from "../../server/widget/collector";
import { resolvePluginDataDir } from "../../server/widget/state";
import { detectTailscale } from "../../server/widget/tailnet";
import { deviceActionRpc, getScriptRpc, getStatusRpc, refreshDataRpc, setSecretsRpc, testConnectionRpc } from "../../shared/widget/rpc";
import { widgetSettings, WidgetSettingsSchema } from "../../shared/widget/settings";
import { OverviewPayloadSchema } from "../../shared/widget/types";
import { scanLocalTokens } from "../../server/widget/tokens";

vi.mock("../../server/widget/tailnet", async importOriginal => ({
  ...await importOriginal<typeof import("../../server/widget/tailnet")>(),
  detectTailscale: vi.fn(async () => ({
    connected: false, installed: false, ip: "", dnsName: "", iosPeers: [], error: "",
  })),
}));

it.each(["on", "addHook"])("starts only on opt-in and releases the listener with %s", async hook => {
  const root = await mkdtemp(path.join(tmpdir(), "tower-widget-"));
  vi.clearAllMocks();
  vi.stubEnv("PASEO_HOME", root);
  const refresh = vi.spyOn(UsageCollector.prototype, "refresh").mockResolvedValue();
  vi.spyOn(UsageCollector.prototype, "ensureFresh").mockImplementation(async function (this: UsageCollector) {
    return this.projectOverview();
  });
  const initial = { status: "ready", revision: "1", values: WidgetSettingsSchema.parse({}) };
  let update!: (next: typeof initial) => Promise<void>;
  const detach = vi.fn();
  const handlers = new Map<string, (args: unknown, ctx: unknown) => Promise<unknown>>();
  const server = {
    registerSettings: (definition: unknown) => {
      expect(definition).toBe(widgetSettings);
      return {
        read: async () => initial,
        subscribe: (listener: typeof update) => { update = listener; return detach; },
      };
    },
    handle: ({ name }: { name: string }, handler: (args: unknown, ctx: unknown) => Promise<unknown>) => {
      handlers.set(name, handler);
    },
    [hook]: () => detach,
  };
  const invoke = (name: string, args: unknown = {}) => handlers.get(name)!(args, { paseo: {} });
  const status = async () => getStatusRpc.output.parse(await invoke(getStatusRpc.name));
  const dispose = registerWidget(server as unknown as PluginServerContext);
  const dir = resolvePluginDataDir();
  let url = "";
  try {
    expect(dir).toBe(path.join(root, "plugin-data", "agent-tower", "iphone-widget"));
    expect(initial.values.enabled).toBe(false);
    await expect(status()).rejects.toThrow(/Enable the iPhone widget/);
    await expect(invoke(getScriptRpc.name, { kind: "setup" })).rejects.toThrow(/Enable the iPhone widget/);
    expect(existsSync(dir)).toBe(false);
    expect(detectTailscale).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    const values = WidgetSettingsSchema.parse({ enabled: true, connectionMode: "custom", customExternalUrl: "https://widget.example.com" });
    // Ask the OS for a free loopback port in the test only.
    await update({ ...initial, values: { ...values, directPort: 0 } });
    const active = await status();
    expect(active.direct.running).toBe(true);
    expect(active.qrSvg).toContain("<svg");
    url = "http://127.0.0.1:" + active.direct.port + "/health";
    expect((await fetch(url)).ok).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    expect(existsSync(path.join(root, "plugin-data", "iphone-token-widget"))).toBe(false);
    const script = getScriptRpc.output.parse(await invoke(getScriptRpc.name, { kind: "widget", embedConfig: true }));
    expect(script.containsSecret).toBe(true);
    await update(initial);
    await expect(fetch(url)).rejects.toThrow();
    await expect(status()).rejects.toThrow(/Enable the iPhone widget/);
    await update({ ...initial, values: { ...values, directPort: 0 } });
    url = "http://127.0.0.1:" + (await status()).direct.port + "/health";
    expect((await fetch(url)).ok).toBe(true);
  } finally {
    await dispose();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
  expect(detach).toHaveBeenCalledTimes(5);
  await expect(fetch(url)).rejects.toThrow();
});

it("serves only selected dashboard cards over direct HTTP and retires the old feed RPC", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tower-phone-http-"));
  vi.stubEnv("PASEO_HOME", root);
  const card = (id: string) => ({
    id, provider: "codex", vendor: "Code", label: "Code", account: null, plan: "Pro",
    status: "available" as const, usage: null, stale: false, updatedAt: null,
    windows: [{ id: "0", label: "5h", remainingPercent: 45, usedPercent: 55, resetsAt: null }],
  });
  const first = card("codex@native:first:0");
  const hidden = card("codex@magpie:hidden:0");
  let cards = [first, hidden];
  const read = vi.fn(async (_api: unknown) => ({ observedAt: new Date().toISOString(), via: "sdk" as const, cards }));
  const values = { ...WidgetSettingsSchema.parse({
    enabled: true, followDashboard: false, connectionMode: "custom", customExternalUrl: "https://widget.example.com",
    extraQuotaUrl: "https://unused.example.com", widgetCard: first.id, subscriptionHidden: [hidden.id],
    names: { [first.id]: "Phone", [hidden.id]: "Never share" },
  }), directPort: 0 };
  const initial = { status: "ready", revision: "1", values };
  let update!: (next: typeof initial) => Promise<void>;
  let sourceChanged!: () => void;
  const handlers = new Map<string, (input: unknown, ctx: unknown) => Promise<unknown>>();
  const background = { config: { get: async () => ({ config: {} }) } };
  const caller = {};
  const server = {
    paseo: background,
    registerSettings: () => ({
      read: async () => initial, subscribe: (listener: typeof update) => { update = listener; return vi.fn(); },
    }),
    handle: ({ name }: { name: string }, handler: (input: unknown, ctx: unknown) => Promise<unknown>) =>
      handlers.set(name, handler),
    addHook: () => vi.fn(),
  };
  const invoke = (name: string, input: unknown = {}) => handlers.get(name)!(input, { paseo: caller });
  const status = async () => getStatusRpc.output.parse(await invoke(getStatusRpc.name));
  const dispose = registerWidget(server as unknown as PluginServerContext, {
    scanTokens: () => scanLocalTokens({ home: root, env: {}, timeZone: "UTC" }),
    readDashboard: read,
    subscribe(listener) { sourceChanged = listener; return vi.fn(); },
  });
  try {
    const started = await status();
    // Use the assigned test port on later saves, as production does. Port
    // zero requests a different ephemeral port on each bind.
    values.directPort = started.direct.port;
    expect(started.allSubscriptions).toHaveLength(2);
    expect(read.mock.calls[0]?.[0]).toBe(background);
    await invoke(refreshDataRpc.name, { forceQuotas: true });
    expect(read.mock.lastCall?.[0]).toBe(caller);
    expect(started.extraQuota.extraFeedUrl).toBe("");
    const { createdToken } = deviceActionRpc.output.parse(await invoke(deviceActionRpc.name, { action: "create" }));
    const phone = async () => {
      const res = await fetch("http://127.0.0.1:" + started.direct.port + "/api/v1/overview", {
        headers: { Authorization: "Bearer " + createdToken },
      });
      expect(res.status).toBe(200);
      return OverviewPayloadSchema.parse(await res.json());
    };
    const payload = await phone();
    expect(payload.subscriptions.map(c => c.label)).toEqual(["Phone"]);
    expect(JSON.stringify(payload)).not.toMatch(/Never share|hidden|unused.example/);
    const reads = read.mock.calls.length;
    await update({ ...initial, values: { ...values, followDashboard: true } });
    expect((await phone()).subscriptions.map(c => c.label)).toEqual(["Code", "Code"]);
    await update(initial);
    expect(read).toHaveBeenCalledTimes(reads);
    cards = [hidden];
    sourceChanged();
    expect((await status()).shownIds).toEqual([]);
    // After the RPC ends, the phone must never reuse its expired caller API.
    expect(read.mock.lastCall?.[0]).toBe(background);
    const unavailable = await phone();
    expect(unavailable.subscriptions).toEqual([]);
    expect(unavailable.display.widgetCard).toBe("@unavailable");
    const retired = await invoke(testConnectionRpc.name, { target: "extra-quota" });
    expect(retired).toMatchObject({ ok: false, detail: "Manage quota sources in AgentTower settings." });
    await invoke(setSecretsRpc.name, { githubToken: "demo", extraQuotaToken: "legacy", extraQuotaFeedId: "legacy" });
    await invoke(setSecretsRpc.name, { extraQuotaToken: "second", extraQuotaFeedId: "another" });
    expect((await status()).extraQuota.hasExtraFeedToken).toBe(true);
    const cleared = await invoke(setSecretsRpc.name, { clearLegacyQuotaTokens: true });
    expect(cleared).toMatchObject({ hasPushToken: true, hasExtraFeedToken: false, feedTokenIds: [] });
  } finally {
    await dispose();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
