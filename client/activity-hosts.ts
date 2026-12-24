import type { PluginHostSummary, usePaseo } from "@getpaseo/plugin/client";
import type { DashboardAgent } from "../shared/agent-tree";
import type { QuotaStop } from "../shared/tower-resume";
import type { ProjectSection } from "./resume-projects";

// The client loader resolves even type-only imports. Use the injected SDK so
// Git and npm installations work without a local @getpaseo/client package.
export type PaseoApi = ReturnType<typeof usePaseo>;
type HostSummary = Awaited<ReturnType<PaseoApi["hosts"]["list"]>>["hosts"][number];
type DirectoryEntry = Pick<HostSummary, "serverId" | "label" | "enabled" | "status">;
export type RemoteHost = {
  id: string;
  label: string;
  route: "direct" | "routed" | "offline" | "connecting";
};

export function remoteHosts(self: string, configured: readonly PluginHostSummary[], directory: readonly DirectoryEntry[],
  ignored: readonly string[] = []) {
  const hosts = new Map<string, RemoteHost>();
  const ignoredIds = new Set(ignored);
  for (const entry of [...configured, ...directory]) {
    const id = entry.serverId;
    const routed = "enabled" in entry;
    if (!id?.trim() || id === self || ignoredIds.has(id) || (routed && (!entry.enabled || entry.status === "disabled"))) continue;
    const existing = hosts.get(id);
    if (existing?.route === "direct" || existing?.route === "routed") continue;
    const route = entry.status === "online" ? (routed ? "routed" : "direct")
      : entry.status === "connecting" || existing?.route === "connecting" ? "connecting" : "offline";
    hosts.set(id, { id, label: entry.label?.trim() || existing?.label || id, route });
  }
  return [...hosts.values()];
}

export function watchRemote(host: Pick<RemoteHost, "id" | "route">, origin: PaseoApi, borrow: (id: string) => PaseoApi,
  report: (api: PaseoApi | null) => void) {
  let active = true;
  let owned: PaseoApi | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const connect = async () => {
    try {
      if (host.route === "routed") {
        owned = await origin.hosts.client(host.id);
        if (!active) return void owned.dispose().catch(() => {});
        report(owned);
      } else if (host.route === "direct") {
        report(borrow(host.id));
      }
    } catch {
      if (!active) return;
      report(null);
      retry = setTimeout(connect, 15_000);
    }
  };
  void connect();
  return () => {
    active = false;
    clearTimeout(retry);
    void owned?.dispose().catch(() => {});
  };
}

type ProjectName = { projectId: string; projectCustomName?: string | null; projectDisplayName: string };
type Workspace = ProjectName & { id: string; archivingAt?: string | null };

export function projectSections(projectNames: readonly ProjectName[], workspaces: readonly Workspace[],
  agents: readonly DashboardAgent[], stops?: ReadonlyMap<string, QuotaStop>) {
  const names = new Map(projectNames.map((project) =>
    [project.projectId, project.projectCustomName || project.projectDisplayName]));
  const projects = new Map<string, ProjectSection>();
  const byWorkspace = new Map<string, ProjectSection>();
  for (const workspace of workspaces) {
    if (workspace.archivingAt) continue;
    const project = projects.get(workspace.projectId) ?? {
      name: names.get(workspace.projectId) || workspace.projectCustomName || workspace.projectDisplayName,
      agents: [],
    };
    projects.set(workspace.projectId, project);
    byWorkspace.set(workspace.id, project);
  }
  for (const agent of agents) {
    const stop = stops?.get(agent.id);
    const paused = stop && stop.workspaceId === agent.workspaceId && stop.provider === agent.provider &&
      stop.model === (agent.model ?? null) && agent.lastUserMessageAt === stop.lastUserMessageAt &&
      ["idle", "error"].includes(agent.status) && !agent.activeTurn && !agent.pendingPermissions?.length &&
      agent.attentionReason !== "permission";
    byWorkspace.get(agent.workspaceId ?? "")?.agents.push(paused ? { ...agent, quotaStop: stop } : agent);
  }
  return [...projects].sort(([, a], [, b]) => a.name.localeCompare(b.name));
}
