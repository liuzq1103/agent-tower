import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { useState } from "react";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import { defaultTowerSettings, languages, quotaSources, towerSettings, type TowerSettings } from "../shared/tower-settings";
import { TowerLanguage, useTowerTranslation } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];

const sourceLabels = {
  auto: "tower.sourceAuto", paseo: "tower.sourcePaseo", magpie: "tower.sourceMagpie",
  both: "tower.sourceBoth", external: "tower.sourceExternal",
} as const;
const languageLabels = { auto: "tower.languageAuto", zh: "tower.languageChinese", en: "tower.languageEnglish" } as const;
type Ready = Extract<ReturnType<typeof useSettings<typeof towerSettings.schema>>, { status: "ready" }>;

function OptionGroup<T extends string>({ values, current, change, colors, label, disabled = false }: {
  values: readonly T[];
  current: T;
  change: (value: T) => void;
  colors: Colors;
  label: (value: T) => string;
  disabled?: boolean;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, maxWidth: "100%" }}>
      {values.map((item) => (
        <Pressable key={item} accessibilityRole="button" disabled={disabled}
          accessibilityState={{ selected: item === current, disabled }} onPress={() => change(item)}
          style={{ paddingVertical: 6, paddingHorizontal: 9, borderRadius: 7, borderWidth: 1,
            borderColor: item === current ? colors.accent : colors.border,
            backgroundColor: item === current ? colors.accent : colors.surface1 }}>
          <Text style={{ color: item === current ? colors.accentForeground : colors.foreground, fontSize: 12 }}>{label(item)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function QuotaSourceOptions({ current, change, colors, disabled }: {
  current: TowerSettings["quotaSource"];
  change: (value: TowerSettings["quotaSource"]) => void;
  colors: Colors;
  disabled?: boolean;
}) {
  const { t } = useTowerTranslation();
  return <OptionGroup values={quotaSources} current={current} change={change} colors={colors} disabled={disabled}
    label={(value) => t(sourceLabels[value])} />;
}

function ToggleField({ label, value, onChange, colors }: {
  label: string; value: boolean; onChange: (value: boolean) => void; colors: Colors;
}) {
  return <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
    <Text style={{ color: colors.foreground, flex: 1 }}>{label}</Text>
    <Switch accessibilityLabel={label} value={value} onValueChange={onChange} />
  </View>;
}

function SettingsForm({ settings, colors }: { settings: Ready; colors: Colors }) {
  const { t } = useTowerTranslation();
  const [draft, setDraft] = useState(settings.values);
  const [port, setPort] = useState(String(settings.values.magpiePort));
  const [refresh, setRefresh] = useState(String(settings.values.refreshSeconds));
  const [advanced, setAdvanced] = useState(false);
  const result = towerSettings.schema.safeParse({
    ...draft, magpiePort: Number(port), refreshSeconds: Number(refresh),
  });
  const change = <Key extends keyof TowerSettings>(key: Key, value: TowerSettings[Key]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const inputStyle = { color: colors.foreground, backgroundColor: colors.surface0, borderWidth: 1,
    borderRadius: 7, borderColor: colors.border, paddingVertical: 8, paddingHorizontal: 10 };
  const label = { color: colors.foreground, fontWeight: "600" as const };
  const hint = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 7 }}>
        <Text style={label}>{t("tower.language")}</Text>
        <OptionGroup values={languages} current={draft.language} change={(value) => change("language", value)}
          colors={colors} label={(value) => t(languageLabels[value])} />
      </View>
      <View style={{ gap: 7 }}>
        <Text style={label}>{t("tower.quotaSource")}</Text>
        <QuotaSourceOptions current={draft.quotaSource} change={(value) => change("quotaSource", value)} colors={colors} />
      </View>
      <ToggleField colors={colors} label={t("tower.showAccountNames")} value={draft.showAccountNames}
        onChange={(value) => change("showAccountNames", value)} />
      <ToggleField colors={colors} label={t("tower.showApprovals")} value={draft.showApprovals}
        onChange={(value) => change("showApprovals", value)} />
      <ToggleField colors={colors} label={t("tower.animate")} value={draft.animate}
        onChange={(value) => change("animate", value)} />
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced((value) => !value)}>
        <Text style={{ color: colors.accent, fontWeight: "700" }}>{t("tower.advanced")} {advanced ? "−" : "+"}</Text>
      </Pressable>
      {advanced ? <View style={{ gap: 13, borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }}>
        <ToggleField colors={colors} label={t("tower.magpieRouteToggle")} value={draft.magpieEnabled}
          onChange={(value) => change("magpieEnabled", value)} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {([
            [t("tower.port"), port, setPort],
            [t("tower.refreshSeconds"), refresh, setRefresh],
          ] as const).map(([title, value, setValue]) => (
            <View key={title} style={{ flexGrow: 1, flexBasis: 140, gap: 6 }}>
              <Text style={label}>{title}</Text>
              <TextInput accessibilityLabel={title} value={value} keyboardType="number-pad"
                onChangeText={(text) => setValue(text.replace(/\D/g, ""))} maxLength={5} style={inputStyle} />
            </View>
          ))}
        </View>
        <View style={{ gap: 6 }}>
          <Text style={label}>{t("tower.feedUrl")}</Text>
          <TextInput accessibilityLabel={t("tower.feedUrl")} value={draft.externalQuotaFeed}
            onChangeText={(value) => change("externalQuotaFeed", value)} autoCorrect={false} autoCapitalize="none"
            keyboardType="url" placeholder="http://127.0.0.1:8792/quotas" placeholderTextColor={colors.foregroundMuted} style={inputStyle} />
          <Text style={hint}>{t("tower.feedHelp")}</Text>
        </View>
      </View> : null}
      {!result.success || settings.saveError ? <Text accessibilityRole="alert" style={{ color: colors.statusWarning }}>
        {t(settings.saveError ? "tower.settingsError" : "tower.settingsValidation")}
      </Text> : null}
      <Pressable accessibilityRole="button" disabled={settings.saving || !result.success}
        onPress={() => { if (result.success) void settings.save(result.data, settings.revision); }}
        style={{ alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8,
          backgroundColor: colors.accent, opacity: settings.saving || !result.success ? 0.5 : 1 }}>
        <Text style={{ color: colors.accentForeground, fontWeight: "700" }}>{t("tower.save")}</Text>
      </Pressable>
    </View>
  );
}

function SettingsBody({ settings, colors }: { settings: ReturnType<typeof useSettings<typeof towerSettings.schema>>; colors: Colors }) {
  const { t } = useTowerTranslation();
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12, maxWidth: 640 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 19, fontWeight: "700" }}>{t("tower.settings")}</Text>
      {settings.status === "ready" ? <SettingsForm key={settings.revision} settings={settings} colors={colors} /> : (
        <Text style={{ color: colors.foregroundMuted }}>{t(settings.status === "loading" ? "loading" : "tower.settingsError")}</Text>
      )}
    </ScrollView>
  );
}

export function TowerSettingsScreen({ theme }: Pick<PluginScreenProps, "theme">) {
  const settings = useSettings(towerSettings);
  const language = settings.status === "ready" ? settings.values.language : defaultTowerSettings.language;
  return <TowerLanguage.Provider value={language}><SettingsBody settings={settings} colors={theme.colors} /></TowerLanguage.Provider>;
}
