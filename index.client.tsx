import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TOWER_SCREEN_ID, TowerScreen, TowerSidebarItem } from "./client/TowerScreen";
import { TowerSettingsScreen } from "./client/TowerSettings";

export default function contribute(client: PluginClientContext) {
  const settingsId = "tower-settings";
  const disposeSettings = client.addSettingsScreen({ id: settingsId, title: "AgentTower", icon: "Settings", Component: TowerSettingsScreen });
  const disposeScreen = client.addScreen({
    id: TOWER_SCREEN_ID,
    title: "AgentTower",
    Component: (props) => <TowerScreen key={props.host.id} {...props} openSettings={() => client.openSettings(settingsId)} />,
  });
  const disposeSidebar = client.addSidebarHeaderItem({
    id: TOWER_SCREEN_ID,
    title: "AgentTower",
    Component: TowerSidebarItem,
  });
  const disposeCommand = client.addCommandCenterItem({
    id: TOWER_SCREEN_ID,
    title: "AgentTower",
    icon: "Network",
    keywords: ["active", "routing", "orchestration", "approvals", "permissions", "活跃", "路由", "编排", "审批", "权限"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: TOWER_SCREEN_ID });
    },
  });
  return () => {
    disposeCommand();
    disposeSidebar();
    disposeScreen();
    disposeSettings();
  };
}
