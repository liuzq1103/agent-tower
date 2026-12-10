import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { GRACE_MAX_MINUTES, GRACE_MIN_MINUTES } from "../shared/tower";
import { defaultTowerSettings, towerSettings } from "../shared/tower-settings";
import { messages } from "./i18n";

type Colors = PluginSurfaceProps["theme"]["colors"];

export function TowerSettings({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(towerSettings);
  const { t } = useTranslation(messages);
  const colors = theme.colors;
  return (
    <ScrollView contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16, maxWidth: 520 }}>
      <Text style={{ color: colors.foreground, fontSize: 20, fontWeight: "700" }}>{t("tower.settings")}</Text>
      {settings.status === "loading" ? <Text style={{ color: colors.foregroundMuted }}>{t("loading")}</Text> : null}
      {settings.status === "ready" ? <SettingsForm key={settings.revision} settings={settings} colors={colors} /> : null}
      {settings.status === "error" || settings.status === "invalid" ? (
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("tower.settingsError")}</Text>
          {settings.status === "invalid" ? <SettingsButton colors={colors} label={t("tower.reset")} disabled={settings.saving} run={() => void settings.reset()} /> : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

function SettingsButton({ colors, label, disabled, primary, run }: {
  colors: Colors;
  label: string;
  disabled?: boolean;
  primary?: boolean;
  run: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={run}
      style={{ alignSelf: "flex-start", borderWidth: 1, borderColor: colors.border, borderRadius: 7, paddingVertical: 8, paddingHorizontal: 10, opacity: disabled ? 0.5 : 1, backgroundColor: primary ? colors.accent : colors.surface1 }}>
      <Text style={{ color: primary ? colors.accentForeground : colors.foreground, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function SettingsForm({ settings, colors }: {
  settings: Extract<ReturnType<typeof useSettings<typeof towerSettings.schema>>, { status: "ready" }>;
  colors: Colors;
}) {
  const { t } = useTranslation(messages);
  const [graceMinutes, setGrace] = useState(settings.values.graceMinutes);
  const [magpieEnabled, setEnabled] = useState(settings.values.magpieEnabled);
  const [port, setPort] = useState(String(settings.values.magpiePort));
  const magpiePort = !magpieEnabled && !Number(port) ? settings.values.magpiePort : Number(port);
  const result = towerSettings.schema.safeParse({ graceMinutes, magpieEnabled, magpiePort });
  const changed = magpiePort !== settings.values.magpiePort || magpieEnabled !== settings.values.magpieEnabled || graceMinutes !== settings.values.graceMinutes;
  const save = () => {
    if (result.success) void settings.save(result.data, settings.revision);
  };
  return (
    <View style={{ gap: 18 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("tower.graceSetting")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {Array.from({ length: GRACE_MAX_MINUTES - GRACE_MIN_MINUTES + 1 }, (_, i) => GRACE_MIN_MINUTES + i).map((count) => (
            <Pressable key={count} accessibilityRole="button" accessibilityState={{ selected: count === graceMinutes }}
              onPress={() => setGrace(count)}
              style={{ borderRadius: 6, padding: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: count === graceMinutes ? colors.accent : colors.surface1 }}>
              <Text style={{ color: count === graceMinutes ? colors.accentForeground : colors.foreground }}>{t("tower.minutes", { count })}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("tower.magpieEnabled")}</Text>
          <Text style={{ color: colors.foregroundMuted }}>{t("tower.magpieHelp")}</Text>
        </View>
        <Switch accessibilityLabel={t("tower.magpieEnabled")} value={magpieEnabled} onValueChange={setEnabled}
          trackColor={{ false: colors.surface2, true: colors.accent }} />
      </View>
      {magpieEnabled ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("tower.port")}</Text>
          <TextInput accessibilityLabel={t("tower.port")} keyboardType="number-pad" maxLength={5} value={port}
            onChangeText={(text) => setPort(text.replace(/[^0-9]/g, ""))}
            style={{ color: colors.foreground, backgroundColor: colors.surface1, borderColor: result.success ? colors.border : colors.statusDanger, borderWidth: 1, padding: 8, borderRadius: 7, maxWidth: 110 }} />
        </View>
      ) : null}
      {settings.saveError ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("tower.settingsError")}</Text> : null}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <SettingsButton colors={colors} label={t("tower.save")} disabled={!changed || !result.success || settings.saving} primary run={save} />
        <SettingsButton colors={colors} label={t("tower.reset")} disabled={settings.saving} run={() => {
          setGrace(defaultTowerSettings.graceMinutes);
          setEnabled(defaultTowerSettings.magpieEnabled);
          setPort(String(defaultTowerSettings.magpiePort));
        }} />
      </View>
    </View>
  );
}
