import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useTranslation } from "@getpaseo/plugin/client";
import { Loading, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { ScrollView, Switch, Text, View } from "react-native";
import type { DashboardAgent } from "../shared/agent-tree";
import { projectHasActiveWork } from "../shared/tower";
import { AgentDashboardView, useDashboardData } from "./AgentDashboard";
import { messages } from "./i18n";
import { SubscriptionQuotas } from "./SubscriptionQuotas";

export const TOWER_SCREEN_ID = "tower-active";

type ProjectSection = { name: string; workspaceIds: string[]; agents: DashboardAgent[] };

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
    return [...projects].filter(([, project]) => projectHasActiveWork(project.agents))
      .sort(([, a], [, b]) => a.name.localeCompare(b.name));
  }, [data.projects.data, data.workspaces.data, data.dashboardAgents]);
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
      {!loading && !error && sections.length === 0 ? <Text style={{ color: colors.foregroundMuted }}>{t("tower.noActiveProjects")}</Text> : null}
      {!loading && !error ? sections.map(([id, project]) => (
        <View key={id} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10 }}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border }}>
            <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{project.name}</Text>
          </View>
          <AgentDashboardView data={data} agents={project.agents} workspaceIds={project.workspaceIds} colors={colors} compact={layout.compact}
            open={navigation ? (agentId) => navigation.openAgent({ agentId, serverId: host.id }) : undefined} />
        </View>
      )) : null}
    </ScrollView>
  );
}
