import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createRoutingReader } from "./server/tower-routing";
import { createSubscriptionReader } from "./server/tower-usage";
import { towerRoutingRpc } from "./shared/tower-routing";
import { defaultTowerSettings, subscriptionSettingsKey, towerSettings } from "./shared/tower-settings";
import { towerSubscriptionsRpc } from "./shared/tower-usage";
import { createCallsReader } from "./server/tower-calls";
import { towerCallsRpc } from "./shared/tower-calls";
import { registerResumes } from "./server/tower-resume";
import { registerAutoAllow } from "./server/tower-auto-allow";
import { createProxyReader } from "./server/tower-proxy";
import { proxySecretStatusRpc, proxySecretWriteRpc, towerProxyRpc, towerProxyTestRpc } from "./shared/tower-proxy";
import { createProxySecretStore } from "./server/proxy-secret";
import { createTokenReader, projectDashboard, readCachedNative, tokenSummary } from "./server/widget/dashboard";
import { tokenSummaryRpc } from "./shared/widget/rpc";
import { registerWidget } from "./server/widget/register";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(towerSettings);
  const readRouting = createRoutingReader();
  const readSubscriptions = createSubscriptionReader(fetch, readCachedNative);
  const readTokens = createTokenReader();
  server.handle(tokenSummaryRpc, async () => {
    const state = await settings.read();
    if (state.status !== "ready" || !state.values.showTokenUsage) return null;
    return tokenSummary(await readTokens());
  });
  const readCalls = createCallsReader();
  const secrets = createProxySecretStore();
  const readProxy = createProxyReader(fetch, process.env, secrets.read);
  server.handle(proxySecretStatusRpc, () => secrets.status());
  server.handle(proxySecretWriteRpc, async input => {
    const state = await settings.read();
    if (state.status !== "ready" || !state.values.proxyEnabled || state.values.proxyPort !== input.port) {
      return { changed: false };
    }
    return secrets.write(input);
  });
  server.handle(towerProxyRpc, async () => {
    const state = await settings.read();
    return readProxy(state.status === "ready" ? state.values : defaultTowerSettings);
  });
  server.handle(towerProxyTestRpc, async ({ node, port }) => {
    const state = await settings.read();
    if (state.status !== "ready" || state.values.proxyPort !== port) return { status: "off" as const, routes: [] };
    return readProxy(state.values, node);
  });
  server.handle(towerRoutingRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    return readRouting(paseo, state.status === "ready" ? state.values : defaultTowerSettings);
  });
  server.handle(towerSubscriptionsRpc, async ({ forceRefresh }, { paseo }) => {
    const state = await settings.read();
    return readSubscriptions(paseo, state.status === "ready" ? state.values : defaultTowerSettings, forceRefresh);
  });
  server.handle(towerCallsRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    return readCalls(paseo, state.status === "ready" ? state.values : defaultTowerSettings);
  });
  const stopAutoAllow = registerAutoAllow(server, async scope => {
    const state = await settings.read();
    if (state.status !== "ready") return [];
    return scope === "progress" ? state.values.autoAllowProgressProjects : state.values.autoAllowProjects;
  });
  const stopResumes = registerResumes(server);
  let widgetSourceKey: string | undefined;
  const stopWidget = registerWidget(server, {
    scanTokens: readTokens,
    subscribe: listener => settings.subscribe(next => {
      const key = next.status === "ready" ? subscriptionSettingsKey(next.values) : undefined;
      if (key === widgetSourceKey) return;
      widgetSourceKey = key;
      listener();
    }),
    readDashboard: async (paseo, now, options) => {
      const state = await settings.read();
      if (state.status !== "ready") throw new Error("Waiting for AgentTower settings");
      widgetSourceKey = subscriptionSettingsKey(state.values);
      const data = await readSubscriptions(paseo, state.values, options?.forceRefresh);
      return projectDashboard(data, state.values, now);
    },
  });
  return async () => {
    stopAutoAllow();
    stopResumes();
    await stopWidget();
  };
}
