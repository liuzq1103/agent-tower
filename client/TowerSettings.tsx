import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useHosts, usePaseo, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import { defaultTowerSettings, languages, quotaSources, towerSettings, type TowerSettings } from "../shared/tower-settings";
import { remoteHosts } from "./activity-hosts";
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

function RemoteHostOptions({ hostId, ignored, change, colors }: {
  hostId: string;
  ignored: readonly string[];
  change: (value: string[]) => void;
  colors: Colors;
}) {
  const { t } = useTowerTranslation();
  const paseo = usePaseo();
  const configured = useHosts();
  const directory = useQuery({
    queryKey: ["agent-tower", "settings-hosts", hostId],
    queryFn: () => paseo.hosts.list(),
    refetchInterval: 15_000,
    retry: false,
  });
  const hosts = useMemo(() => remoteHosts(hostId, configured, directory.data?.hosts ?? []),
    [hostId, configured, directory.data]);
  const ignoredSet = new Set(ignored);
  return (
    <View style={{ gap: 7 }}>
      <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("tower.remoteHosts")}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("tower.remoteHostsHelp")}</Text>
      {hosts.length ? hosts.map((host) => {
        const enabled = !ignoredSet.has(host.id);
        return <View key={host.id} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: colors.foreground }}>{host.label}</Text>
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>{host.id}</Text>
          </View>
          <Text style={{ color: host.route === "offline" ? colors.statusWarning : colors.foregroundMuted, fontSize: 11 }}>
            {t(host.route === "offline" ? "tower.hostOffline" : host.route === "connecting" ? "loading" : "tower.hostOnline")}
          </Text>
          <Switch accessibilityLabel={host.label + " " + t("tower.remoteHostVisible")} value={enabled}
            onValueChange={(value) => change(value ? ignored.filter((id) => id !== host.id) : [...ignored, host.id])} />
        </View>;
      }) : <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("tower.remoteHostsEmpty")}</Text>}
    </View>
  );
}

function SettingsForm({ settings, colors, hostId }: { settings: Ready; colors: Colors; hostId: string }) {
  const { t } = useTowerTranslation();
  const [draft, setDraft] = useState(settings.values);
  const [port, setPort] = useState(String(settings.values.magpiePort));
  const [refresh, setRefresh] = useState(String(settings.values.refreshSeconds));
  const [quotaRefresh, setQuotaRefresh] = useState(String(settings.values.quotaRefreshSeconds));
  const [advanced, setAdvanced] = useState(false);
  const result = towerSettings.schema.safeParse({
    ...draft, magpiePort: Number(port), refreshSeconds: Number(refresh), quotaRefreshSeconds: Number(quotaRefresh),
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
      <RemoteHostOptions hostId={hostId} ignored={draft.ignoredHosts}
        change={(ignoredHosts) => change("ignoredHosts", ignoredHosts)} colors={colors} />
      <ToggleField colors={colors} label={t("tower.showAccountNames")} value={draft.showAccountNames}
        onChange={(value) => change("showAccountNames", value)} />
      <ToggleField colors={colors} label={t("tower.showApprovals")} value={draft.showApprovals}
        onChange={(value) => change("showApprovals", value)} />
      <ToggleField colors={colors} label={t("tower.animate")} value={draft.animate}
        onChange={(value) => change("animate", value)} />
      <Text style={hint}>{t("tower.animateHelp")}</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced((value) => !value)}>
        <Text style={{ color: colors.accent, fontWeight: "700" }}>{t("tower.advanced")} {advanced ? "−" : "+"}</Text>
      </Pressable>
      {advanced ? <View style={{ gap: 13, borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }}>
        <ToggleField colors={colors} label={t("tower.magpieRouteToggle")} value={draft.magpieEnabled}
          onChange={(value) => change("magpieEnabled", value)} />
        <Text style={hint}>{t("tower.magpieHelp")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {([
            [t("tower.port"), port, setPort],
            [t("tower.refreshSeconds"), refresh, setRefresh],
            [t("tower.quotaRefreshSeconds"), quotaRefresh, setQuotaRefresh],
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

function SettingsBody({ settings, colors, hostId }: {
  settings: ReturnType<typeof useSettings<typeof towerSettings.schema>>;
  colors: Colors;
  hostId: string;
}) {
  const { t } = useTowerTranslation();
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12, maxWidth: 640 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 19, fontWeight: "700" }}>{t("tower.settings")}</Text>
      {settings.status === "ready" ? <SettingsForm key={settings.revision} settings={settings} colors={colors} hostId={hostId} /> : (
        <Text style={{ color: colors.foregroundMuted }}>{t(settings.status === "loading" ? "loading" : "tower.settingsError")}</Text>
      )}
    </ScrollView>
  );
}

export function TowerSettingsScreen({ theme, host }: Pick<PluginScreenProps, "theme" | "host">) {
  const settings = useSettings(towerSettings);
  const language = settings.status === "ready" ? settings.values.language : defaultTowerSettings.language;
  return <TowerLanguage.Provider value={language}><SettingsBody settings={settings} colors={theme.colors} hostId={host.id} /></TowerLanguage.Provider>;
}
