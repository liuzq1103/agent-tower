import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { followsDashboard, widgetSettings } from "../../shared/widget/settings";
import { WidgetPreview } from "./WidgetPreview";
import { WidgetScreen } from "./WidgetScreen";
import { WidgetSettingsScreen } from "./WidgetSettingsScreen";
import { useWidgetI18n } from "./i18n";

export type WidgetPage = "connect" | "display";

type WidgetPanelProps = PluginSurfaceProps & {
  pageState?: [WidgetPage, (page: WidgetPage) => void];
  tabs?: ReactNode;
  onBack?: () => void;
  onOpenDashboard?: () => void;
  onManageSources?: () => void;
};

export function WidgetPanel({ onBack, onOpenDashboard, onManageSources, pageState, tabs, ...props }: WidgetPanelProps) {
  const settings = useSettings(widgetSettings);
  const cache = useQueryClient();
  const { t } = useWidgetI18n(settings.status === "ready" ? settings.values.language : "auto");
  const localPage = useState<WidgetPage>("connect");
  const [page, setPage] = pageState ?? localPage;
  const [advanced, setAdvanced] = useState(false);
  const { colors } = props.theme;
  const enabled = settings.status === "ready" && settings.values.enabled;
  const toggle = async (value: boolean) => {
    if (settings.status !== "ready" || settings.saving) return;
    if (await settings.save({ ...settings.values, enabled: value, followDashboard: followsDashboard(settings.values) }, settings.revision)) {
      if (!value) cache.removeQueries({ queryKey: ["agent-tower", "widget-status", props.host.id] });
      setPage("connect");
      setAdvanced(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 8, borderBottomWidth: 1, borderColor: colors.border }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
          {tabs ?? <>
            {onBack && (
              <Pressable accessibilityRole="button" accessibilityLabel="AgentTower" onPress={onBack}
                style={{ flexDirection: "row", minWidth: 36, minHeight: 40, alignItems: "center", gap: 6 }}>
                <Icon name="ArrowLeft" size={18} color={colors.accent} />
                {!props.layout.compact && <Text style={{ color: colors.accent }}>AgentTower</Text>}
              </Pressable>
            )}
            <Icon name="Smartphone" size={18} color={colors.foreground} />
            <Text numberOfLines={1} style={{ flex: 1, fontWeight: "600", fontSize: 15, color: colors.foreground }}>{t("nav.screenTitle")}</Text>
          </>}
          <View style={{ marginLeft: "auto", minHeight: 40, flexDirection: "row", alignItems: "center", gap: 6 }}>
            {settings.status === "ready" && !enabled && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("nav.off")}</Text>}
            <Switch accessibilityLabel={t("nav.enable")} disabled={settings.saving || settings.status !== "ready"}
              value={enabled} onValueChange={value => void toggle(value)} />
          </View>
        </View>
        {settings.saveError && <Text style={{ color: colors.statusDanger }}>{settings.saveError}</Text>}
      </View>
      {settings.status === "loading" ? <Loading /> : settings.status !== "ready" ? (
        <Text style={{ padding: 16, color: colors.statusDanger }}>{t("settingsPage.loadingFail", { error: settings.error })}</Text>
      ) : !enabled ? (
        <ScrollView contentContainerStyle={{ padding: 20, gap: 24, maxWidth: 800, width: "100%",
          flexDirection: props.layout.compact ? "column" : "row", alignItems: "center", flexWrap: "wrap" }}>
          <WidgetPreview t={t} colors={colors} />
          <View style={{ flexGrow: 1, flexBasis: props.layout.compact ? "auto" : 300, maxWidth: "100%", gap: 12 }}>
            <Text style={{ color: colors.foreground, fontSize: 18, fontWeight: "600" }}>{t("nav.enable")}</Text>
            <Text style={{ color: colors.foreground, lineHeight: 21 }}>{t("nav.intro")}</Text>
            <Text style={{ color: colors.foregroundMuted, lineHeight: 20 }}>{t("nav.migration")}</Text>
          </View>
        </ScrollView>
      ) : advanced ? (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16, maxWidth: 720 }}>
          <Pressable accessibilityRole="button" onPress={() => setAdvanced(false)}>
            <Text style={{ color: colors.accent }}>‹ {t("nav.overview")}</Text>
          </Pressable>
          <WidgetSettingsScreen {...props} onManageSources={onManageSources} />
        </ScrollView>
      ) : (
        <WidgetScreen {...props} onManageSources={onManageSources} params={{}} page={page} setPage={setPage} onOpenDashboard={onOpenDashboard ?? onBack} onOpenSettings={() => setAdvanced(true)} />
      )}
    </View>
  );
}
