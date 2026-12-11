import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Loading, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import { agentActivity, parentOf, type DashboardAgent } from "../shared/agent-tree";
import { callsForAgent, projectColumns, towerCallsRpc, type TowerCall } from "../shared/tower-calls";
import { AgentDashboardView, useDashboardData } from "./AgentDashboard";
import { messages } from "./i18n";
import { AgentActivityRow } from "./ProjectActivity";
import { SubscriptionQuotas } from "./SubscriptionQuotas";

export const TOWER_SCREEN_ID = "tower-active";

type ProjectSection = { name: string; workspaceIds: string[]; agents: DashboardAgent[] };
type ActivityRow = { agent: DashboardAgent; parent?: DashboardAgent; calls: TowerCall[] };

function ProjectCard({ project, rows, width, data, colors, compact, showGateway, open }: {
  project: ProjectSection;
  rows: ActivityRow[];
  width?: number;
  data: ReturnType<typeof useDashboardData>;
  colors: PluginScreenProps["theme"]["colors"];
  compact: boolean;
  showGateway: boolean;
  open?: (id: string) => void;
}) {
  const [showTree, setShowTree] = useState(false);
  const { t } = useTranslation(messages);
  const working = rows.filter(({ agent }) => agentActivity(agent) === "working").length;
  const awaiting = rows.filter(({ agent }) => agentActivity(agent) === "awaiting").length;
  return (
    <View style={{ width: width ?? "100%", gap: 12, padding: compact ? 12 : 16,
      borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flex: 1, gap: 5, minWidth: 0 }}>
          <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16, fontWeight: "700" }}>{project.name}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            {working ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("tower.workingCount", { count: working })}</Text> : null}
            {awaiting ? <Text style={{ color: colors.statusWarning, fontSize: 12 }}>{t("tower.awaitingCount", { count: awaiting })}</Text> : null}
            {!working && !awaiting ? <Text style={{ color: colors.statusSuccess, fontSize: 12 }}>{t("tower.recentlyReturned")}</Text> : null}
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showTree }} onPress={() => setShowTree((value) => !value)}
          style={{ borderWidth: 1, borderRadius: 6, borderColor: colors.border, paddingHorizontal: 8, paddingVertical: 5 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t(showTree ? "tower.hideTree" : "tower.showTree")}</Text>
        </Pressable>
      </View>
      {rows.map(({ agent, parent, calls }) => (
        <AgentActivityRow key={agent.id} agent={agent} parent={parent} shownCalls={calls} colors={colors} showGateway={showGateway} open={open} />
      ))}
      {showTree ? <AgentDashboardView data={data} agents={project.agents} workspaceIds={project.workspaceIds} colors={colors} compact={compact} open={open} /> : null}
    </View>
  );
}

export function TowerSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow icon="Network" label="AgentTower" active={currentScreen?.screenId === TOWER_SCREEN_ID}
      onPress={() => openScreen({ screenId: TOWER_SCREEN_ID })} />
  );
}

export function TowerScreen({ theme, host, layout, navigation }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const data = useDashboardData(host.id);
  const { colors } = theme;
  const { settings, config, status } = data.routing;
  const readCalls = useRpc(towerCallsRpc);
  const trace = useQuery({
    queryKey: ["agent-tower", "calls", host.id, config.magpiePort],
    queryFn: () => readCalls({}),
    enabled: config.magpieEnabled,
    refetchInterval: 3_000,
    staleTime: 2_000,
    retry: false,
  });
  const traceReady = config.magpieEnabled && !trace.isError && trace.data?.status === "available";
  const byAgent = useMemo(() => {
    const calls = new Map<string, TowerCall[]>();
    if (traceReady) for (const call of trace.data?.calls ?? []) {
      const own = calls.get(call.agentId) ?? [];
      own.push(call);
      calls.set(call.agentId, own);
    }
    return calls;
  }, [traceReady, trace.data]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!traceReady) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [traceReady]);
  const [width, setWidth] = useState(0);
  const sections = useMemo(() => {
    const names = new Map((data.projects.data?.projects ?? []).map((project) =>
      [project.projectId, project.projectCustomName || project.projectDisplayName]));
    const projects = new Map<string, ProjectSection>();
    const byWorkspace = new Map<string, ProjectSection>();
    for (const workspace of data.workspaces.data ?? []) {
      if (workspace.archivingAt) continue;
      const project = projects.get(workspace.projectId) ?? {
        name: names.get(workspace.projectId) || workspace.projectCustomName || workspace.projectDisplayName,
        workspaceIds: [],
        agents: [],
      };
      project.workspaceIds.push(workspace.id);
      projects.set(workspace.projectId, project);
      byWorkspace.set(workspace.id, project);
    }
    for (const agent of data.dashboardAgents) byWorkspace.get(agent.workspaceId ?? "")?.agents.push(agent);
    return [...projects].sort(([, a], [, b]) => a.name.localeCompare(b.name));
  }, [data.projects.data, data.workspaces.data, data.dashboardAgents]);
  const visible = useMemo(() => sections.flatMap(([id, project]) => {
    const agents = new Map(project.agents.map((agent) => [agent.id, agent]));
    const rows = project.agents.flatMap((agent) => {
      const calls = callsForAgent(byAgent.get(agent.id) ?? [], agent, now);
      if (!calls.length && agentActivity(agent) === "idle") return [];
      const parent = agents.get(parentOf(agent) ?? "");
      return [{ agent, parent, calls }];
    });
    return rows.length ? [{ id, project, rows }] : [];
  }), [sections, byAgent, now]);
  const gap = 14;
  const columns = layout.compact ? 1 : projectColumns(visible.length, width);
  const cardWidth = width ? Math.min(1040, Math.floor((width - (columns - 1) * gap) / columns)) : undefined;
  const open = navigation ? (agentId: string) => navigation.openAgent({ agentId, serverId: host.id }) : undefined;
  const loading = data.agents.isLoading || data.workspaces.isLoading || data.projects.isLoading;
  const error = data.agents.isError || data.workspaces.isError || data.projects.isError;
  const routeLabel = status === "off" ? "tower.magpieOff" : status === "offline" ? "tower.magpieOffline"
    : status === "partial" ? "tower.magpiePartial" : status === "loading" ? "loading" : "tower.magpieReady";
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 12 : 20, gap: 16 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 20, fontWeight: "700" }}>AgentTower</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: status === "offline" || status === "partial" ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
            {t(routeLabel)}
          </Text>
          <Switch accessibilityLabel={t("tower.magpieEnabled")} value={config.magpieEnabled}
            disabled={settings.status !== "ready" || settings.saving}
            onValueChange={(magpieEnabled) => {
              if (settings.status === "ready") void settings.save({ ...config, magpieEnabled }, settings.revision);
            }} />
        </View>
      </View>
      {settings.saveError || settings.status === "invalid" || settings.status === "error" ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{t("tower.settingsError")}</Text>
      ) : null}
      <SubscriptionQuotas hostId={host.id} magpieEnabled={config.magpieEnabled} magpiePort={config.magpiePort} colors={colors} compact={layout.compact} />
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 15, fontWeight: "700" }}>{t("tower.activeProjects")}</Text>
      {loading ? <Loading /> : null}
      {error ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("dashboardError")}</Text> : null}
      {config.magpieEnabled && (trace.isError || trace.data?.status === "unavailable") ? (
        <Text style={{ color: colors.statusWarning, fontSize: 12 }}>{t("tower.traceUnavailable")}</Text>
      ) : null}
      {!loading && !error && visible.length === 0 ? <Text style={{ color: colors.foregroundMuted }}>{t("tower.noActiveProjects")}</Text> : null}
      <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        style={{ alignSelf: "stretch", flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap }}>
        {!loading && !error ? visible.map(({ id, project, rows }) => (
          <ProjectCard key={id} project={project} rows={rows} width={cardWidth} data={data} colors={colors}
            compact={layout.compact || columns > 1} showGateway={traceReady} open={open} />
        )) : null}
      </View>
    </ScrollView>
  );
}
