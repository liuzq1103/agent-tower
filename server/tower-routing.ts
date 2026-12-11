import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { collectPages } from "../shared/tower-pages";
import type { TowerRouting } from "../shared/tower-routing";
import type { TowerSettings } from "../shared/tower-settings";
import { linkSessions, magpieAdapter } from "./tower-usage";

type Paseo = PluginHandlerContext["paseo"];
type MagpieReading = Awaited<ReturnType<ReturnType<typeof magpieAdapter>["read"]>>;

export function createRoutingReader(fetcher: typeof fetch = fetch) {
  let cache: { port: number; expires: number; reading: Promise<MagpieReading> } | undefined;
  return async (paseo: Paseo, settings: TowerSettings): Promise<TowerRouting> => {
    if (!settings.magpieEnabled) {
      cache = undefined;
      return { status: "off", groups: [], matchedAgentIds: [] };
    }
    if (!cache || cache.port !== settings.magpiePort || cache.expires <= Date.now()) {
      cache = {
        port: settings.magpiePort,
        expires: Date.now() + 30_000,
        reading: magpieAdapter(settings.magpiePort, fetcher, false).read(),
      };
    }
    const source = await cache.reading;
    const groups = source.models.filter(({ group }) => group).map(({ id }) => id);
    if (!source.rawSessions.length) return { status: source.status, groups, matchedAgentIds: [] };
    try {
      const entries = await collectPages((cursor) => paseo.agents.list({ page: { limit: 100, cursor } }));
      return {
        status: source.status,
        groups,
        matchedAgentIds: linkSessions(entries.map(({ agent }) => agent), source.rawSessions).map(({ agentId }) => agentId),
      };
    } catch {
      return { status: "partial", groups, matchedAgentIds: [] };
    }
  };
}
