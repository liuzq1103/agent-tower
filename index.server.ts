import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createRoutingReader } from "./server/tower-routing";
import { createSubscriptionReader } from "./server/tower-usage";
import { towerRoutingRpc } from "./shared/tower-routing";
import { defaultTowerSettings, towerSettings } from "./shared/tower-settings";
import { towerSubscriptionsRpc } from "./shared/tower-usage";
import { createCallsReader } from "./server/tower-calls";
import { towerCallsRpc } from "./shared/tower-calls";
import { registerResumes } from "./server/tower-resume";
import { registerAutoAllow } from "./server/tower-auto-allow";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(towerSettings);
  const readRouting = createRoutingReader();
  const readSubscriptions = createSubscriptionReader();
  const readCalls = createCallsReader();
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
  const stopAutoAllow = registerAutoAllow(server, async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values.autoAllowProjects : [];
  });
  const stopResumes = registerResumes(server);
  return () => { stopAutoAllow(); stopResumes(); };
}
