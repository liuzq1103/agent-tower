import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createRoutingReader } from "./server/tower-routing";
import { createSubscriptionReader } from "./server/tower-usage";
import { towerRoutingRpc } from "./shared/tower-routing";
import { defaultTowerSettings, towerSettings } from "./shared/tower-settings";
import { towerSubscriptionsRpc } from "./shared/tower-usage";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(towerSettings);
  const readRouting = createRoutingReader();
  const readSubscriptions = createSubscriptionReader();
  server.handle(towerRoutingRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    return readRouting(paseo, state.status === "ready" ? state.values : defaultTowerSettings);
  });
  server.handle(towerSubscriptionsRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    return readSubscriptions(paseo, state.status === "ready" ? state.values : defaultTowerSettings);
  });
  return () => {};
}
