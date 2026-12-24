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
import { getScriptRpc, getStatusRpc } from "../../shared/widget/rpc";
import { widgetSettings, WidgetSettingsSchema } from "../../shared/widget/settings";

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
