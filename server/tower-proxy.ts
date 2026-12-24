import { proxyEndpoints, testableNode, type NodeDelay, type ProxyReport } from "../shared/tower-proxy";
import type { TowerSettings } from "../shared/tower-settings";
import { getQuotaJson } from "./tower-usage";

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function leaf(chain: unknown, proxies: Record<string, unknown>): string | null {
  if (!Array.isArray(chain)) return null;
  for (const name of chain) {
    if (typeof name !== "string" || !name || name === "GLOBAL") continue;
    if (name === "DIRECT" || name === "REJECT" || name === "REJECT-DROP") return name;
    const entry = Object.hasOwn(proxies, name) && object(proxies[name]);
    if (!entry || typeof entry.type !== "string") return null;
    if (Array.isArray(entry.all) || /^(selector|urltest|fallback|loadbalance|relay|smart)$/i.test(entry.type)) continue;
    if (name.length > 80 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069@]|:\/\/|(?:\d{1,3}\.){3}\d{1,3}|(?:token|secret|password|key)\s*[:=]/i.test(name)) return null;
    return name;
  }
  return null;
}

// TLS hostnames cannot distinguish ChatGPT in a browser from a Codex request.
// Classify only known executables. Raw paths and connection metadata stay here.
function connectionSource(raw: unknown) {
  const metadata = object(object(raw)?.metadata);
  if (typeof metadata?.host !== "string") return;
  const service = proxyEndpoints.get(metadata.host.toLowerCase().replace(/\.$/, ""));
  if (!service) return;
  const names = [metadata.process, metadata.processPath].flatMap(value =>
    typeof value === "string" && value.trim() ? [value.trim().split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.exe$/, "")] : []);
  if (names.some(name => /^(?:chrome|google chrome|msedge|msedgewebview2|firefox|safari|brave|brave browser|opera|vivaldi|arc|chromium|microsoft edge|zen)(?: helper.*)?$/.test(name))) return;
  const client = names.includes("magpie") ? "Magpie" as const : names.includes("codex") ? "Codex" as const : undefined;
  if (service === "ChatGPT" && !client) return;
  return { service, ...(client && { client }) };
}

function latestDelay(proxy: unknown): NodeDelay | undefined {
  const history = object(proxy)?.history;
  let latest: NodeDelay | undefined;
  if (Array.isArray(history)) for (const raw of history) {
    const item = object(raw);
    const at = typeof item?.time === "string" ? Date.parse(item.time) : NaN;
    const ms = item?.delay;
    if (Number.isFinite(at) && at > 0 && typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0 &&
        (!latest || at >= latest.at)) latest = { ms, at };
  }
  return latest;
}

export function summarizeProxy(payload: unknown, proxies: Record<string, unknown>): ProxyReport["routes"] {
  const connections = object(payload)?.connections;
  if (!Array.isArray(connections)) throw new Error("Missing connections");
  const totals = new Map<string, ProxyReport["routes"][number]>();
  for (const raw of connections) {
    const source = connectionSource(raw);
    if (!source) continue;
    const node = leaf(object(raw)?.chains, proxies);
    const key = JSON.stringify([source.service, source.client, node]);
    const existing = totals.get(key);
    if (existing) existing.count++;
    else {
      const delay = testableNode(node) ? latestDelay(proxies[node]) : undefined;
      totals.set(key, { ...source, node, count: 1, ...(delay && { delay }) });
    }
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || a.service.localeCompare(b.service));
}

type Catalog = { port: number; revision?: string | null; until: number; proxies: Record<string, unknown>;
  providers: Map<string, string> };

// Nodes supplied by subscriptions can be absent from /proxies. Resolve only
// unambiguous names, without using arbitrary test URLs from subscriptions.
function addProviders(catalog: Catalog, raw: unknown) {
  const providers = object(object(raw)?.providers);
  if (!providers) return;
  const unique = new Map<string, { provider: string; proxy: Record<string, unknown> } | null>();
  for (const [provider, group] of Object.entries(providers)) {
    const entries = object(group)?.proxies;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const proxy = object(entry);
      const name = proxy?.name;
      if (!proxy || typeof name !== "string" || Object.hasOwn(catalog.proxies, name)) continue;
      unique.set(name, unique.has(name) ? null : { provider, proxy });
    }
  }
  for (const [name, entry] of unique) {
    if (!entry || !entry.provider || /[\\/]/.test(entry.provider) || [".", ".."].includes(entry.provider)) continue;
    catalog.providers.set(name, entry.provider);
    catalog.proxies[name] = entry.proxy;
  }
}

const testQuery = "?timeout=5000&url=" + encodeURIComponent("https://www.gstatic.com/generate_204");

export function createProxyReader(fetcher: typeof fetch = fetch, env = process.env,
  credential = async (): Promise<{ secret?: string; port: number | null; revision?: string | null }> =>
    ({ secret: env.AGENT_TOWER_MIHOMO_SECRET, port: Number(env.AGENT_TOWER_MIHOMO_PORT ?? 9090) })) {
  let catalog: Catalog | undefined;
  const pending = new Map<string, Promise<NodeDelay>>();
  const results = new Map<string, NodeDelay>();
  return async ({ proxyEnabled, proxyPort }: Pick<TowerSettings, "proxyEnabled" | "proxyPort">,
    testNode?: string): Promise<ProxyReport> => {
    if (!proxyEnabled) {
      catalog = undefined;
      results.clear();
      return { status: "off", routes: [] };
    }
    // Changing only the settings port must never redirect an existing secret.
    const saved = await credential().catch(() => null);
    if (!saved || (saved.secret && proxyPort !== saved.port)) return { status: "auth", routes: [] };
    const { secret } = saved;
    let denied = false;
    const read = (path: string, timeout = 3000) => getQuotaJson(
      new URL(path, "http://127.0.0.1:" + proxyPort), async (url, options) => {
        const headers = new Headers(options?.headers);
        if (secret) headers.set("Authorization", "Bearer " + secret);
        const response = await fetcher(url, { ...options, headers });
        if (response.status === 401 || response.status === 403) denied = true;
        return response;
      }, true, timeout);
    try {
      const connections = await read("/connections");
      let current = catalog;
      if (!current || current.port !== proxyPort || current.revision !== saved.revision || current.until <= Date.now()) {
        const proxies = object(object(await read("/proxies"))?.proxies);
        if (!proxies) return { status: "unavailable", routes: [] };
        current = { port: proxyPort, revision: saved.revision, until: Date.now() + 30_000,
          proxies: Object.assign(Object.create(null), proxies), providers: new Map() };
        const list = object(connections)?.connections;
        if (Array.isArray(list) && list.some(raw => {
          const chain = object(raw)?.chains;
          return connectionSource(raw) && Array.isArray(chain) && !leaf(chain, proxies) && chain.some(name =>
            typeof name === "string" && name !== "GLOBAL" && testableNode(name) && !Object.hasOwn(proxies, name));
        })) addProviders(current, await read("/providers/proxies").catch(() => null));
        catalog = current;
      }
      const routes = summarizeProxy(connections, current.proxies);
      for (const [key, value] of results) if (Date.now() - value.at > 15 * 60_000) results.delete(key);
      for (const route of routes) {
        const node = route.node;
        if (!testableNode(node)) continue;
        const provider = current.providers.get(node);
        const key = JSON.stringify([proxyPort, saved.revision, provider, node]);
        // Recheck each requested node against current filtered connections.
        // The client cannot choose a URL, provider, or an unrelated node.
        const previous = results.get(key);
        if (testNode === node && (!previous || Date.now() - previous.at >= 3000)) {
          let task = pending.get(key);
          if (!task) {
            const path = provider
              ? "/providers/proxies/" + encodeURIComponent(provider) + "/" + encodeURIComponent(node) + "/healthcheck"
              : "/proxies/" + encodeURIComponent(node) + "/delay";
            task = read(path + testQuery, 7000).then(raw => {
              const ms = object(raw)?.delay;
              return { ms: typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 ? ms : 0, at: Date.now() };
            }).catch(() => ({ ms: 0, at: Date.now() })).finally(() => pending.delete(key));
            pending.set(key, task);
          }
          results.set(key, await task);
        }
        const result = results.get(key);
        if (result && (!route.delay || result.at >= route.delay.at)) route.delay = result;
      }
      return { status: "available", routes };
    } catch {
      return { status: denied ? "auth" : "unavailable", routes: [] };
    }
  };
}
