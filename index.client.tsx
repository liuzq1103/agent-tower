import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TOWER_SCREEN_ID, TowerScreen, TowerSidebarItem } from "./client/TowerScreen";

export default function contribute(client: PluginClientContext) {
  const disposeScreen = client.addScreen({
    id: TOWER_SCREEN_ID,
    title: "AgentTower",
    Component: (props) => <TowerScreen key={props.host.id} {...props} />,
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
    keywords: ["active", "routing", "orchestration", "活跃", "路由", "编排"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: TOWER_SCREEN_ID });
    },
  });
  return () => {
    disposeCommand();
    disposeSidebar();
    disposeScreen();
  };
}
