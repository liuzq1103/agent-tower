import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { settingsRpc } from "@getpaseo/plugin";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { displayFromSettings, orderAllCards, selectAndOrderCards } from "../server/widget/collector";
import { followsDashboard, widgetSettings } from "../shared/widget/settings";
import { getStatusRpc, tokenSummaryRpc } from "../shared/widget/rpc";
import { towerSettings } from "../shared/tower-settings";
import { proxySummary, testableNode, towerProxyRpc } from "../shared/tower-proxy";
import { towerRoutingRpc } from "../shared/tower-routing";
import { towerSubscriptionsRpc } from "../shared/tower-usage";
import { resumeListRpc, resumeProjectRpc } from "../shared/tower-resume";
import { activeRows, towerCallsRpc } from "../shared/tower-calls";
import { projectDashboard } from "../server/widget/dashboard";
import { arrangeQuotas, saveQuotaLayout } from "../shared/quota-layout";
import { collectPages } from "../shared/tower-pages";

// Run only against a local daemon with AgentTower installed.
const url = process.env.TOWER_E2E_URL;
const settings = settingsRpc(towerSettings.id);

describe.skipIf(!url)("installed AgentTower", () => {
  let client: DaemonClient;
  const invoke = (name: string, input: unknown = {}) => client.invokePluginRpc("agent-tower", name, input);
  const readRouting = async () => {
    const raw = await invoke(towerRoutingRpc.name);
    const parsed = towerRoutingRpc.output.parse(raw);
    expect(raw).toEqual(parsed);
    return parsed;
  };

  beforeAll(async () => {
    client = new DaemonClient({ url: url!, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: 5_000 });
    await client.connect();
  });
  afterAll(async () => {
    await client?.close();
  });

  it("publishes a single AgentTower screen in the installed client bundle", async () => {
    const [catalog, installed] = await Promise.all([client.getPluginCatalog(), client.listPlugins()]);
    const plugin = catalog.find(({ id }) => id === "agent-tower");
    expect(installed.find(({ id }) => id === "agent-tower")?.name).toBe("AgentTower");
    expect(plugin?.clientBundle).toContain("tower-active");
    expect(plugin?.clientBundle).toContain("tower-iphone-widget");
    expect(plugin?.clientBundle).toContain("tower.iphoneWidget");
    expect(plugin?.clientBundle).toContain("widget.status");
    expect(plugin?.clientBundle).toContain("tower.tokens.read");
    expect(plugin?.clientBundle).toContain("tower.todayUsage");
    expect(plugin?.clientBundle).toContain("tower.quotaLabel");
    expect(plugin?.clientBundle).toContain("tower.pinQuota");
    expect(plugin?.clientBundle).toContain("tower.pinPeriod");
    expect(plugin?.clientBundle).toContain("tower.proxyLabel");
    expect(plugin?.clientBundle).toContain("tower.proxyShort");
    expect(plugin?.clientBundle).toContain("tower.activeServices");
    expect(plugin?.clientBundle).toContain("tower.measuredAt");
    expect(plugin?.clientBundle).toContain("tower.previousReading");
    expect(plugin?.clientBundle).toContain("cards.selectedMissing");
    expect(plugin?.clientBundle).toContain("cards.autoAdd");
    expect(plugin?.clientBundle).toContain("nav.manageSources");
    expect(plugin?.clientBundle).toContain("nav.confirmCloud");
    expect(plugin?.clientBundle).not.toContain("settingsPage.extraAddBtn");
    expect(plugin?.clientBundle).not.toContain("cards.dupSourceLabel");
    expect(plugin?.clientBundle).not.toContain("cards.todayTokens");
    expect(plugin?.clientBundle).toContain("tower.editCards");
    expect(plugin?.clientBundle).toContain("tower.allowOnce");
    expect(plugin?.clientBundle).toContain("respondToPermission");
    expect(plugin?.clientBundle).toContain("selectedActionId");
    expect(plugin?.clientBundle).toContain("better-paseo-antigravity");
    expect(plugin?.clientBundle).toContain("CommandLine");
    expect(plugin?.clientBundle).toContain("tower.searchActivity");
    expect(plugin?.clientBundle).toContain("tower.resume.recent");
    expect(plugin?.clientBundle).toContain("tower.recentSessions");
    expect(plugin?.clientBundle).toContain("tower.proxy.read");
    expect(plugin?.clientBundle).toContain("tower.proxy.test");
    expect(plugin?.clientBundle).toContain("tower.proxy.secret.status");
    expect(plugin?.clientBundle).toContain("tower.proxy.secret.write");
    expect(plugin?.clientBundle).toContain("tower.routeDetails");
    expect(plugin?.clientBundle).toContain("tower.allHosts");
    expect(plugin?.clientBundle).toContain("getPaseoClient");
    expect(plugin?.clientBundle).toContain("useHosts");
    expect(plugin?.clientBundle).toContain("tower.resumeOnce");
    expect(plugin?.clientBundle).toContain("tower.resume.project");
    expect(plugin?.clientBundle).toContain("tower.resumeSkip");
    expect(plugin?.clientBundle).toContain("tower.resumeDelay");
    expect(plugin?.clientBundle).toContain("tower.resumeDefault");
    expect(plugin?.clientBundle).toContain("tower.resumeSearch");
    expect(plugin?.clientBundle).toContain("tower.resumeNext");
    expect(plugin?.clientBundle).toContain("tower.autoAllowProgress");
    expect(plugin?.clientBundle).toContain("mcp_persist_session");
    expect(plugin?.clientBundle).toContain("autoAllowProjects");
    expect(plugin?.clientBundle).toContain("tower.refreshQuotas");
    expect(plugin?.clientBundle.match(/\.addScreen\(/g)).toHaveLength(1);
    expect(plugin?.clientBundle.match(/\.addSettingsScreen\(/g)).toHaveLength(1);
    expect(plugin?.clientBundle).not.toMatch(/\.addWorkspacePanel\(|"tower-team"/);
  });

  it("reads local token totals without requesting a widget pairing payload", async () => {
    const state = settings.read.output.parse(await invoke(settings.read.name));
    if (state.status !== "ready") throw new Error("Settings unavailable");
    const raw = await invoke(tokenSummaryRpc.name);
    const summary = tokenSummaryRpc.output.parse(raw);
    if (!towerSettings.schema.parse(state.values).showTokenUsage) return expect(summary).toBeNull();
    expect(summary).toBeTruthy();
    expect(summary!.trend).toHaveLength(7);
    expect(summary!.trend.at(-1)?.totalTokens).toBe(summary!.today.totalTokens);
    expect(Object.keys(raw as object)).toEqual(Object.keys(summary!));
  }, 60_000);

  it("reads the iPhone widget settings and verifies the active layout or disabled guard", async () => {
    const { read } = settingsRpc(widgetSettings.id);
    const state = read.output.parse(await invoke(read.name));
    if (state.status !== "ready") throw new Error("Widget settings unavailable");
    const values = widgetSettings.schema.parse(state.values);
    if (!values.enabled) {
      await expect(invoke(getStatusRpc.name)).rejects.toThrow(/Enable the iPhone widget/);
      return;
    }
    const tower = settings.read.output.parse(await invoke(settings.read.name));
    if (tower.status !== "ready") throw new Error("Settings unavailable");
    const quotas = towerSubscriptionsRpc.output.parse(await invoke(towerSubscriptionsRpc.name));
    const source = projectDashboard(quotas, towerSettings.schema.parse(tower.values), Date.now());
    const display = displayFromSettings(values, source.cards);
    const status = getStatusRpc.output.parse(await invoke(getStatusRpc.name));
    expect(status.followsDashboard).toBe(followsDashboard(values));
    expect(status.overview.display.widgetMode).toBe(values.widgetMode);
    expect(status.overview.display.widgetCard === display.widgetCard).toBe(true);
    expect(status.allSubscriptions.every(card => card.account === null && card.status === "available")).toBe(true);
    expect(status.extraQuota.extraFeedConfigured).toBe(false);
    expect(status.extraQuota.feeds).toHaveLength(0);
    const order = orderAllCards(source.cards, display);
    expect(status.allSubscriptions.length).toBe(order.length);
    expect(order.every((c, i) => status.allSubscriptions[i].id === c.id)).toBe(true);
    const shown = selectAndOrderCards(source.cards, display);
    expect(shown).toHaveLength(status.shownIds.length);
    expect(shown.every(({ id }, i) => id === status.shownIds[i] && id === status.overview.subscriptions[i]?.id)).toBe(true);
  }, 30_000);

  it("reads current node names once per node without running a latency probe", async () => {
    const report = towerProxyRpc.output.parse(await invoke(towerProxyRpc.name));
    if (report.status !== "available") expect(report.routes).toHaveLength(0);
    const summary = proxySummary(report.routes, Date.now());
    const names = new Set(report.routes.map(route => route.node).filter(testableNode));
    expect(summary.connections).toBe(report.routes.reduce((n, route) => n + route.count, 0));
    expect(summary.readings).toHaveLength(names.size);
    expect(summary.readings.every(({ name }) => names.has(name))).toBe(true);
    expect(new Set(summary.readings.map(r => r.name)).size).toBe(names.size);
  }, 30_000);

  it("lists recent sessions without continuing them", async () => {
    const raw = await invoke(resumeListRpc.name);
    const { recent } = resumeListRpc.output.parse(raw);
    expect(new Set(recent.map(item => item.agentId)).size).toBe(recent.length);
    for (const item of recent) {
      expect(item).not.toHaveProperty("sessionId");
      expect(item).not.toHaveProperty("lastError");
      expect(item.state === "scheduled").toBe(!!item.reservation);
    }
  }, 30000);

  it("reads quota stops and refreshes subscriptions without scheduling a resume", async () => {
    const raw = await invoke(resumeListRpc.name);
    expect(resumeListRpc.output.parse(raw)).toEqual(raw);
    const missing = await invoke(resumeProjectRpc.name, {
      projectId: "missing-" + randomUUID(), enabled: false, delayMinutes: 0, prompt: "", revision: 0, include: [],
    });
    expect(missing).toEqual({ changed: false });
    const quotas = towerSubscriptionsRpc.output.parse(await invoke(towerSubscriptionsRpc.name, { forceRefresh: true }));
    for (const card of quotas.native.quotas.filter(card => card.provider === "better-paseo-antigravity")) {
      const labels = card.windows.map(window => window.label);
      for (const label of labels.filter(label => label.endsWith("· 7d"))) {
        const short = labels.indexOf(label.replace(/7d$/, "5h"));
        if (short !== -1) expect(short).toBeLessThan(labels.indexOf(label));
      }
    }
  }, 30000);

  it("honors account visibility in live Magpie calls without changing settings", async () => {
    const settingsState = settings.read.output.parse(await invoke(settings.read.name));
    if (settingsState.status !== "ready") throw new Error("Settings unavailable");
    const config = towerSettings.schema.parse(settingsState.values);
    const raw = await invoke(towerCallsRpc.name);
    const result = towerCallsRpc.output.parse(raw);
    expect(result).toEqual(raw);
    if (!config.magpieEnabled) expect(result.status).toBe("off");
    for (const call of result.calls) {
      if (!config.showAccountNames) expect(call.accountName).toBeUndefined();
      if (call.accountName) expect(call.accountName).not.toMatch(/@|[\\/]|^sk-/i);
    }
  }, 30000);

  it("excludes stopped errors from real daemon snapshots", async () => {
    const entries = await collectPages((cursor) => client.fetchAgents({ page: { limit: 100, cursor } }));
    const rows = activeRows(entries.map(({ agent }) => agent), new Map(), Date.now());
    expect(rows.filter(({ agent }) => agent.status === "error").length).toBe(0);
    expect(rows.filter(({ agent }) => agent.status !== "running" && !agent.pendingPermissions?.length
      && agent.attentionReason !== "permission").length).toBe(0);
  });

  it("reads subscription quotas and routing in both modes and restores host settings", async () => {
    const original = settings.read.output.parse(await invoke(settings.read.name));
    if (original.status !== "ready") throw new Error("Agent Tower settings must be valid");
    const values = towerSettings.schema.parse(original.values);
    let revision = original.revision;
    let wrote = false;
    const save = async (changes: typeof values) => {
      const result = settings.write.output.parse(await invoke(settings.write.name, { revision, values: changes }));
      if (result.status !== "saved") throw new Error(`Agent Tower settings write returned ${result.status}`);
      revision = result.revision;
      wrote = true;
    };
    let connections = 0;
    const probe = createServer((request, response) => {
      connections++;
      if (request.url !== "/quotas") {
        response.destroy();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ subscriptions: [{
        provider: "fixture", name: "External subscription", account: { label: "fixture-user@example.com" },
        windows: [{ label: "7d", remainingPct: 42 }],
      }] }));
    });
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", resolve);
    });
    try {
      const port = (probe.address() as AddressInfo).port;
      const defaults = { ...values, quotaSource: "auto" as const, showAccountNames: true, externalQuotaFeed: "" };
      await save({ ...defaults, magpieEnabled: false, magpiePort: port });
      expect(await readRouting()).toEqual({ status: "off", groups: [], matchedAgentIds: [] });
      const native = towerSubscriptionsRpc.output.parse(await invoke(towerSubscriptionsRpc.name));
      expect(native.native.status).toBe("available");
      expect(native.magpie).toEqual({ status: "off", quotas: [] });
      expect(towerCallsRpc.output.parse(await invoke(towerCallsRpc.name))).toEqual({ status: "off", calls: [] });
      expect(connections).toBe(0);

      await save({ ...defaults, magpieEnabled: true, magpiePort: port });
      expect(await readRouting()).toEqual({ status: "offline", groups: [], matchedAgentIds: [] });
      const fallback = towerSubscriptionsRpc.output.parse(await invoke(towerSubscriptionsRpc.name));
      expect(fallback.native.status).toBe("available");
      expect(fallback.magpie.status).toBe("error");
      expect(towerCallsRpc.output.parse(await invoke(towerCallsRpc.name))).toEqual({ status: "unavailable", calls: [] });
      expect(connections).toBeGreaterThan(0);

      await save({ ...defaults, magpieEnabled: true, magpiePort: Number(process.env.TOWER_E2E_MAGPIE_PORT ?? 3425) });
      const enabled = await readRouting();
      expect(enabled.status).toBe("ready");
      expect(new Set(enabled.matchedAgentIds).size).toBe(enabled.matchedAgentIds.length);
      const rawQuotas = await invoke(towerSubscriptionsRpc.name);
      const subscriptions = towerSubscriptionsRpc.output.parse(rawQuotas);
      expect(rawQuotas).toEqual(subscriptions);
      expect(subscriptions.magpie.status).toBe("available");
      expect([
        ...subscriptions.magpie.quotas,
        ...subscriptions.native.quotas.filter((quota) => quota.sources?.includes("Magpie")),
      ].some((quota) => quota.windows.length > 0)).toBe(true);
      expect(subscriptions.magpie.quotas.every(({ account }) => account === null || /^account-[a-f0-9]{10}$/.test(account))).toBe(true);
      const namedAccounts = [...subscriptions.native.quotas, ...subscriptions.magpie.quotas]
        .filter((quota) => /chatgpt|codex/i.test(`${quota.label} ${quota.provider}`))
        .map(({ accountName }) => accountName).filter(Boolean);
      expect(namedAccounts.length).toBeGreaterThan(0);
      expect(namedAccounts.every((name) => !name?.includes("@"))).toBe(true);
      const rawCalls = await invoke(towerCallsRpc.name);
      const calls = towerCallsRpc.output.parse(rawCalls);
      expect(rawCalls).toEqual(calls);
      expect(calls.status).toBe("available");

      await save({ ...defaults, magpieEnabled: false, magpiePort: port, quotaSource: "external",
        externalQuotaFeed: `http://127.0.0.1:${port}/quotas` });
      const external = towerSubscriptionsRpc.output.parse(await invoke(towerSubscriptionsRpc.name));
      expect(external.native.quotas).toEqual([]);
      expect(external.magpie.status).toBe("off");
      expect(external.external.quotas).toMatchObject([{ accountName: "fixture-user", windows: [{ remainingPct: 42 }] }]);
      const cards = arrangeQuotas(external.external.quotas.map((quota) => ({ source: "External", quota })), []);
      const quotaLayout = saveQuotaLayout([], [{ ...cards[0]!, name: "Example" }]);
      await save({ ...defaults, magpieEnabled: false, quotaSource: "external", showAccountNames: false,
        externalQuotaFeed: `http://127.0.0.1:${port}/quotas`, quotaLayout, quotaLayoutSeed: external.layoutSeed });
      const saved = settings.read.output.parse(await invoke(settings.read.name));
      expect(saved.status === "ready" && towerSettings.schema.parse(saved.values).quotaLayout).toEqual(quotaLayout);
      const hidden = towerSubscriptionsRpc.output.parse(await invoke(towerSubscriptionsRpc.name));
      expect(hidden.external.quotas[0]?.accountName).toBeUndefined();
      expect(hidden.external.quotas[0]?.layoutId).toBe(external.external.quotas[0]?.layoutId);
    } finally {
      try {
        if (wrote) await save(values);
      } finally {
        await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
      }
    }
    const restored = settings.read.output.parse(await invoke(settings.read.name));
    expect(restored.status === "ready" && towerSettings.schema.parse(restored.values)).toEqual(values);
  }, 30_000);

  it("does not expose the former team, quota or archive RPCs", async () => {
    for (const method of ["tower.team.projects", "tower.usage.read", "tower.archive.list"]) {
      await expect(invoke(method)).rejects.toThrow(/does not contribute RPC/i);
    }
  }, 30_000);
});
