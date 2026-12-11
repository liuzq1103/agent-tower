import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import { agentActivity, parentOf, type DashboardAgent } from "../shared/agent-tree";
import { callsForAgent, isInFlight, orchestrationGroups, projectColumns, towerCallsRpc, type TowerCall } from "../shared/tower-calls";
import { useDashboardData } from "./AgentDashboard";
import { TowerLanguage, useTowerTranslation } from "./i18n";
import { AgentActivityRow, agentLabel, FlowLine, useOrchestrationMotion } from "./ProjectActivity";
import { SubscriptionQuotas } from "./SubscriptionQuotas";

export const TOWER_SCREEN_ID = "tower-active";

type ProjectSection = { name: string; agents: DashboardAgent[] };
type ActivityRow = { agent: DashboardAgent; parent?: DashboardAgent; calls: TowerCall[] };

function ProjectCard({ project, rows, width, colors, compact, showGateway, animate, open }: {
  project: ProjectSection;
  rows: ActivityRow[];
  width?: number;
  colors: PluginScreenProps["theme"]["colors"];
  compact: boolean;
  showGateway: boolean;
  animate: boolean;
  open?: (id: string) => void;
}) {
  const [showTree, setShowTree] = useState(true);
  const { t } = useTowerTranslation();
  const groups = useMemo(() => orchestrationGroups(rows, project.agents), [project.agents, rows]);
  const wide = (width ?? 0) >= 730;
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
      {showTree ? groups.map(({ leader, rows: members }) => {
        const delegates = members.some(({ agent }) => agent.id !== leader.id);
        const inProgress = members.some(({ agent, calls }) => agentActivity(agent) === "working" || calls.some(isInFlight));
        return (
          <View key={leader.id} style={{ flexDirection: wide && delegates ? "row" : "column", alignItems: "stretch",
            padding: 10, backgroundColor: colors.surface2, borderRadius: 9 }}>
            {delegates ? (
              <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "center" : "stretch",
                width: wide ? "22%" : undefined }}>
                <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 4, padding: 9, borderRadius: 8,
                  backgroundColor: colors.surface0, borderColor: inProgress ? colors.accent : colors.border, borderWidth: 1 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.flowParent")}</Text>
                  <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13 }} numberOfLines={2}>{agentLabel(leader)}</Text>
                  {leader.model ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>{leader.model}</Text> : null}
                </View>
                <FlowLine active={inProgress} animate={animate} colors={colors} branch vertical={!wide} />
              </View>
            ) : null}
            <View style={{ flex: 1, minWidth: 0, gap: 7,
              borderLeftWidth: delegates ? 2 : 0, marginLeft: delegates && !wide ? 8 : 0,
              paddingLeft: delegates && !wide ? 7 : 0, borderColor: inProgress ? colors.accent : colors.border }}>
              {members.map(({ agent, parent, calls }) => (
                <View key={agent.id} style={{ flexDirection: delegates && wide ? "row" : "column", alignItems: delegates && wide ? "center" : "stretch" }}>
                  {delegates && wide ? <FlowLine active={agentActivity(agent) === "working" || calls.some(isInFlight)}
                    animate={animate} colors={colors} branch /> : null}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AgentActivityRow agent={agent} parent={parent?.id === leader.id ? undefined : parent}
                      shownCalls={calls} colors={colors} showGateway={showGateway} animate={animate}
                      split={wide} open={open} />
                  </View>
                </View>
              ))}
            </View>
          </View>
        );
      }) : null}
    </View>
  );
}

export function TowerSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow icon="Network" label="AgentTower" active={currentScreen?.screenId === TOWER_SCREEN_ID}
      onPress={() => openScreen({ screenId: TOWER_SCREEN_ID })} />
  );
}

type TowerScreenProps = PluginScreenProps & { openSettings: () => void };

export function TowerScreen(props: TowerScreenProps) {
  const data = useDashboardData(props.host.id);
  return <TowerLanguage.Provider value={data.routing.config.language}><TowerScreenContent {...props} data={data} /></TowerLanguage.Provider>;
}

function TowerScreenContent({ theme, host, layout, navigation, openSettings, data }: TowerScreenProps & { data: ReturnType<typeof useDashboardData> }) {
  const { t } = useTowerTranslation();
  const { colors } = theme;
  const { settings, config, status } = data.routing;
  const animate = useOrchestrationMotion(config.animate);
  const readCalls = useRpc(towerCallsRpc);
  const trace = useQuery({
    queryKey: ["agent-tower", "calls", host.id, config.magpiePort],
    queryFn: () => readCalls({}),
    enabled: config.magpieEnabled,
    refetchInterval: config.refreshSeconds * 1_000,
    staleTime: Math.min(2_000, config.refreshSeconds * 1_000),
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
        agents: [],
      };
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
  const cardWidth = width ? Math.floor((width - (columns - 1) * gap) / columns) : undefined;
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
          <Pressable accessibilityRole="button" onPress={openSettings}
            style={{ paddingVertical: 5, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: colors.foreground, fontSize: 12 }}>{t("tower.preferences")}</Text>
          </Pressable>
        </View>
      </View>
      <SubscriptionQuotas hostId={host.id} config={config} settings={settings} colors={colors} compact={layout.compact} />
      {settings.saveError || settings.status === "invalid" || settings.status === "error" ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{t("tower.settingsError")}</Text>
      ) : null}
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
          <ProjectCard key={id} project={project} rows={rows} width={cardWidth} colors={colors}
            compact={layout.compact || columns > 1} showGateway={traceReady} animate={animate} open={open} />
        )) : null}
      </View>
    </ScrollView>
  );
}
