import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentDashboard } from "./client/AgentDashboard";
import { messages } from "./client/i18n";
import { TeamPanel } from "./client/TeamPanel";
import { SCREEN_ID, TeamScreen, TeamSidebarItem } from "./client/TeamScreen";
import { TowerSettings } from "./client/TowerSettings";
import { ArchiveTimelineItem } from "./client/TowerArchive";
import { ARCHIVE_TIMELINE_KIND, archiveTimelineSchema } from "./shared/tower-archive";

export default function contribute(client: PluginClientContext) {
  client.addTimelineRenderer({ kind: ARCHIVE_TIMELINE_KIND, version: 1, schema: archiveTimelineSchema, Component: ArchiveTimelineItem });
  client.addSettingsScreen({ id: "tower-settings", title: messages.message("tower.settings"), icon: "Settings", Component: TowerSettings });
  client.addWorkspacePanel({ id: "tower-dashboard", title: messages.message("dashboardTitle"), icon: "Network", locations: ["workspace", "explorer"], Component: AgentDashboard });
  client.addWorkspacePanel({ id: "tower-team", title: messages.message("panelTitle"), icon: "Users", locations: ["workspace"], Component: TeamPanel });
  client.addScreen({ id: SCREEN_ID, title: messages.message("commandTitle"), Component: (props) => <TeamScreen {...props} openTeamPanel={(workspaceId) => client.openPanel("tower-team", { workspaceId })} /> });
  client.addSidebarHeaderItem({ id: "tower-team", title: messages.message("commandTitle"), Component: TeamSidebarItem });
  client.addCommandCenterItem({
    id: "tower-team",
    title: messages.message("commandTitle"),
    icon: "Users",
    keywords: ["team", "agents", "orchestrator", "팀", "에이전트", "チーム", "エージェント", "团队", "智能体"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("tower-team");
    },
  });
  return () => {};
}
