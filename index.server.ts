import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createRoutingReader } from "./server/tower-routing";
import { towerRoutingRpc } from "./shared/tower-routing";
import { defaultTowerSettings, towerSettings } from "./shared/tower-settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(towerSettings);
  const readRouting = createRoutingReader();
  server.handle(towerRoutingRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    return readRouting(paseo, state.status === "ready" ? state.values : defaultTowerSettings);
  });
  return () => {};
}
