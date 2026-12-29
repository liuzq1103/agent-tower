import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TOWER_SCREEN_ID, TowerScreen, TowerSidebarItem } from "./client/TowerScreen";
import { TowerSettingsScreen } from "./client/TowerSettings";
import { WidgetPanel } from "./client/widget/WidgetPanel";
import { pluginMessages } from "./client/widget/i18n";

export default function contribute(client: PluginClientContext) {
  const settingsId = "tower-settings";
  const openSubscriptions = () => client.openScreen({ screenId: TOWER_SCREEN_ID, params: { view: "subscriptions" } });
  const disposeSettings = client.addSettingsScreen({ id: settingsId, title: "AgentTower", icon: "Settings",
    Component: props => <TowerSettingsScreen {...props} onOpenDashboard={openSubscriptions} />,
  });
  const disposeScreen = client.addScreen({
    id: TOWER_SCREEN_ID,
    title: "AgentTower",
    Component: (props) => props.params.view === "iphone-widget"
      ? <WidgetPanel key={props.host.id} {...props} onManageSources={() => client.openSettings(settingsId)}
          onOpenDashboard={openSubscriptions} onBack={() => client.openScreen({ screenId: TOWER_SCREEN_ID })} />
      : <TowerScreen key={props.host.id} {...props} openSettings={() => client.openSettings(settingsId)}
          openWidget={() => client.openScreen({ screenId: TOWER_SCREEN_ID, params: { view: "iphone-widget" } })} />,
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
  const disposeWidgetCommand = client.addCommandCenterItem({
    id: "tower-iphone-widget",
    title: pluginMessages.message("nav.commandTitle"),
    icon: "Smartphone",
    keywords: ["AgentTower", "widget", "iphone", "scriptable", "quota", "token", "小组件", "配额"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: TOWER_SCREEN_ID, params: { view: "iphone-widget" } });
    },
  });
  return () => {
    disposeWidgetCommand();
    disposeCommand();
    disposeSidebar();
    disposeScreen();
    disposeSettings();
  };
}
