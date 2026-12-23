import type { PaseoApi } from "@getpaseo/client";
import { getPaseoClient, useHosts } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Component, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { QuotaStop } from "../shared/tower-resume";
import { projectSections, remoteHosts, watchRemote, type RemoteHost } from "./activity-hosts";
import { useHostActivity } from "./AgentDashboard";

const useConfiguredHosts = typeof useHosts === "function" ? useHosts : () => [];

export function useHostProjects(data: ReturnType<typeof useHostActivity>, stops?: ReadonlyMap<string, QuotaStop>) {
  const { projects, workspaces, dashboardAgents } = data;
  return useMemo(() => projectSections(projects.data?.projects ?? [], workspaces.data ?? [], dashboardAgents, stops),
    [projects.data, workspaces.data, dashboardAgents, stops]);
}

type Feed = {
  paseo: PaseoApi;
  sections: ReturnType<typeof projectSections>;
  refresh: () => void;
};
type Report = (id: string, value?: Feed | null) => void;

class RemoteBoundary extends Component<{ id: string; report: Report; children: ReactNode }> {
  state = { failed: false };
  retry?: ReturnType<typeof setTimeout>;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.report(this.props.id, null);
    this.retry = setTimeout(() => this.setState({ failed: false }), 15_000);
  }

  componentWillUnmount() {
    clearTimeout(this.retry);
    this.props.report(this.props.id);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function HostFeed({ id, paseo, report }: { id: string; paseo: PaseoApi; report: Report }) {
  const data = useHostActivity(id, paseo);
  const sections = useHostProjects(data);
  const failed = data.agents.isError || data.workspaces.isError;
  const loading = data.agents.isLoading || data.workspaces.isLoading;
  const refresh = data.agents.refetch;
  useEffect(() => {
    report(id, failed ? null : loading ? undefined : { paseo, sections, refresh });
  }, [report, id, failed, loading, paseo, sections, refresh]);
  return null;
}

function RemoteActivity({ host, origin, report }: { host: RemoteHost; origin: PaseoApi; report: Report }) {
  const [api, setApi] = useState<PaseoApi>();
  const { id, route } = host;
  useEffect(() => {
    return watchRemote({ id, route }, origin, getPaseoClient, client => {
      if (client) setApi(client);
      else report(id, null);
    });
  }, [origin, id, route, report]);
  return api ? <HostFeed id={id} paseo={api} report={report} /> : null;
}

export function useRemoteActivity(id: string, origin: PaseoApi, ignoredHosts: readonly string[] = []) {
  const configured = useConfiguredHosts();
  const directory = useQuery({
    queryKey: ["agent-tower", "hosts", id],
    queryFn: () => origin.hosts.list(),
    enabled: !!origin.hosts?.list,
    refetchInterval: 15_000,
    retry: false,
    gcTime: 0,
  });
  const hosts = remoteHosts(id, configured, directory.isError ? [] : directory.data?.hosts ?? [], ignoredHosts);
  const [feeds, setFeeds] = useState(new Map<string, Feed | null>());
  const report = useCallback<Report>((serverId, value) => {
    setFeeds(previous => {
      if (previous.get(serverId) === value) return previous;
      const next = new Map(previous);
      if (value === undefined) next.delete(serverId);
      else next.set(serverId, value);
      return next;
    });
  }, []);
  const monitors = hosts.map(host => host.route === "direct" || host.route === "routed"
    ? <RemoteBoundary key={JSON.stringify([host.id, host.route])} id={host.id} report={report}>
        <RemoteActivity host={host} origin={origin} report={report} />
      </RemoteBoundary> : null);
  return { hosts, feeds, monitors };
}
