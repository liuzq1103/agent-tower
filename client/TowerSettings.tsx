import { WidgetPanel, type WidgetPage } from "./widget/WidgetPanel";
import type { PluginScreenProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useHosts, usePaseo, useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import { defaultTowerSettings, languages, quotaSources, towerSettings, type TowerSettings } from "../shared/tower-settings";
import { remoteHosts } from "./activity-hosts";
import { proxySecretStatusRpc, proxySecretValue, proxySecretWriteRpc, type ProxySecretUpdate } from "../shared/tower-proxy";
import { TowerLanguage, useTowerTranslation } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];

export const sourceLabels = {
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
          aria-selected={item === current} aria-disabled={disabled} onPress={() => change(item)}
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

function SettingsForm({ settings, colors, hostId, saving, secretError, save }: {
  settings: Ready; colors: Colors; hostId: string; saving: boolean; secretError: boolean;
  save: (values: TowerSettings, update?: ProxySecretUpdate) => Promise<void>;
}) {
  const { t } = useTowerTranslation();
  const [draft, setDraft] = useState(settings.values);
  const [port, setPort] = useState(String(settings.values.magpiePort));
  const [proxyPort, setProxyPort] = useState(String(settings.values.proxyPort ?? 9090));
  const [secret, setSecret] = useState("");
  const [clear, setClear] = useState(false);
  const status = useRpc(proxySecretStatusRpc);
  const info = useQuery({
    queryKey: ["agent-tower", "proxy-secret-status", hostId],
    queryFn: () => status({}), enabled: draft.proxyEnabled, retry: false, gcTime: 0,
  });
  const stored = info.data;
  const editable = !info.isError && (stored?.source === "empty" || stored?.source === "saved");
  const changing = draft.proxyEnabled && (clear || !!secret);
  const mismatch = draft.proxyEnabled && stored?.port != null && stored.port !== Number(proxyPort);
  const invalidSecret = changing && (!editable || (!clear && !proxySecretValue.safeParse(secret).success));
  const [refresh, setRefresh] = useState(String(settings.values.refreshSeconds));
  const [quotaRefresh, setQuotaRefresh] = useState(String(settings.values.quotaRefreshSeconds));
  const [advanced, setAdvanced] = useState(false);
  const result = towerSettings.schema.safeParse({
    ...draft, magpiePort: Number(port), proxyPort: draft.proxyEnabled ? Number(proxyPort) : draft.proxyPort,
    refreshSeconds: Number(refresh), quotaRefreshSeconds: Number(quotaRefresh),
  });
  const change = <Key extends keyof TowerSettings>(key: Key, value: TowerSettings[Key]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const inputStyle = { color: colors.foreground, backgroundColor: colors.surface0, borderWidth: 1,
    borderRadius: 7, borderColor: colors.border, paddingVertical: 8, paddingHorizontal: 10 };
  const label = { color: colors.foreground, fontWeight: "600" as const };
  const hint = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  const disabled = settings.saving || saving || !result.success || invalidSecret || (mismatch && !changing);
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
      <Pressable accessibilityRole="button" aria-expanded={advanced} onPress={() => setAdvanced((value) => !value)}>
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
      <RemoteHostOptions hostId={hostId} ignored={draft.ignoredHosts}
        change={(ignoredHosts) => change("ignoredHosts", ignoredHosts)} colors={colors} />
      <View style={{ gap: 4 }}>
        <ToggleField colors={colors} label={t("tower.showTokenUsage")} value={draft.showTokenUsage}
          onChange={showTokenUsage => change("showTokenUsage", showTokenUsage)} />
        <Text style={hint}>{t("tower.tokenHint")}</Text>
      </View>
      <ToggleField colors={colors} label={t("tower.showAccountNames")} value={draft.showAccountNames}
        onChange={(value) => change("showAccountNames", value)} />
      <ToggleField colors={colors} label={t("tower.showApprovals")} value={draft.showApprovals}
        onChange={(value) => change("showApprovals", value)} />
      <ToggleField colors={colors} label={t("tower.animate")} value={draft.animate}
        onChange={(value) => change("animate", value)} />
      <Text style={hint}>{t("tower.animateHelp")}</Text>
      <View style={{ gap: 7 }}>
        <ToggleField colors={colors} label={t("tower.proxyToggle")} value={draft.proxyEnabled}
          onChange={value => { change("proxyEnabled", value); setSecret(""); setClear(false); }} />
        {draft.proxyEnabled ? <>
          <Text style={hint}>{t("tower.proxyHelp")}</Text>
          <Text style={label}>{t("tower.proxyPort")}</Text>
          <TextInput accessibilityLabel={t("tower.proxyPort")} value={proxyPort} keyboardType="number-pad"
            onChangeText={text => setProxyPort(text.replace(/\D/g, ""))} maxLength={5} style={inputStyle} />
          <Text style={label}>{t("tower.secretLabel")}</Text>
          {editable ? <>
            <TextInput accessibilityLabel={t("tower.secretLabel")} secureTextEntry autoCapitalize="none"
              autoComplete="off" autoCorrect={false} editable={!clear && !saving} value={secret} onChangeText={setSecret}
              placeholder={t(stored.source === "saved" ? "tower.secretSaved" : "tower.secretOptional")}
              placeholderTextColor={colors.foregroundMuted} style={inputStyle} />
            <Text style={hint}>{t("tower.secretHint")}</Text>
            {stored.source === "saved" ? <ToggleField colors={colors} label={t("tower.secretClear")}
              value={clear} onChange={value => { setSecret(""); setClear(value); }} /> : null}
          </> : <Text style={hint}>{t(info.isLoading ? "loading" : stored?.source === "environment"
            ? "tower.secretEnvironment" : "tower.secretUnavailable")}</Text>}
          {mismatch && !changing ? <Text accessibilityRole="alert" style={{ ...hint, color: colors.statusWarning }}>
            {t("tower.secretPort", { port: String(stored.port) })}
          </Text> : null}
          {invalidSecret || secretError ? <Text accessibilityRole="alert" style={{ ...hint, color: colors.statusDanger }}>
            {t(invalidSecret ? "tower.secretInvalid" : "tower.secretFailed")}
          </Text> : null}
        </> : null}
      </View>
      {!result.success || settings.saveError ? <Text accessibilityRole="alert" style={{ color: colors.statusWarning }}>
        {t(settings.saveError ? "tower.settingsError" : "tower.settingsValidation")}
      </Text> : null}
      <Pressable accessibilityRole="button" disabled={disabled}
        onPress={() => {
          if (disabled || !result.success) return;
          void save(result.data, changing && stored ? { port: result.data.proxyPort,
            revision: stored.revision, secret: clear ? null : secret.trim() } : undefined);
        }}
        style={{ alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8,
          backgroundColor: colors.accent, opacity: disabled ? 0.5 : 1 }}>
        <Text style={{ color: colors.accentForeground, fontWeight: "700" }}>{t(saving ? "loading" : "tower.save")}</Text>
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
  const write = useRpc(proxySecretWriteRpc);
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [secretError, setSecretError] = useState(false);
  const [generation, setGeneration] = useState(0);
  // Keep the write alive across the settings revision change. Only the
  // dedicated RPC receives the secret, never the general settings document.
  const save = async (values: TowerSettings, update?: ProxySecretUpdate) => {
    if (settings.status !== "ready" || saving) return;
    setSaving(true);
    setSecretError(false);
    try {
      if (!await settings.save(values, settings.revision) || !update) return;
      const changed = await write(update).then(reply => reply.changed, () => false);
      setSecretError(!changed);
      await client.invalidateQueries({ queryKey: ["agent-tower", "proxy-secret-status", hostId] });
      if (changed) {
        setGeneration(value => value + 1);
        await client.invalidateQueries({ queryKey: ["agent-tower", "proxy", hostId] });
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12, maxWidth: 640 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 19, fontWeight: "700" }}>{t("tower.settings")}</Text>
      {settings.status === "ready" ? <SettingsForm key={settings.revision + ":" + generation} settings={settings} colors={colors}
        hostId={hostId} saving={saving} secretError={secretError} save={save} /> : (
        <Text style={{ color: colors.foregroundMuted }}>{t(settings.status === "loading" ? "loading" : "tower.settingsError")}</Text>
      )}
    </ScrollView>
  );
}

type SettingsProps = PluginSurfaceProps & { onOpenDashboard: () => void };

function SettingsTabs(props: SettingsProps & { settings: ReturnType<typeof useSettings<typeof towerSettings.schema>> }) {
  const { theme, host, settings } = props;
  const { t } = useTowerTranslation();
  const [tab, setTab] = useState<"general" | "widget">("general");
  const widgetPage = useState<WidgetPage>("connect");
  const tabs = <OptionGroup values={["general", "widget"] as const} current={tab} change={setTab} colors={theme.colors}
    label={value => t(value === "general" ? "tower.general" : "tower.iphoneWidget")} />;
  return (
    <View style={{ flex: 1 }}>
      {tab === "general" && <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>{tabs}</View>}
      <View style={{ flex: 1, display: tab === "general" ? "flex" : "none" }}>
        <SettingsBody settings={settings} colors={theme.colors} hostId={host.id} />
      </View>
      {tab === "widget" && <WidgetPanel tabs={tabs} pageState={widgetPage}
        onManageSources={() => setTab("general")} onOpenDashboard={props.onOpenDashboard}
        theme={theme} host={host} layout={{ ...props.layout, compact: true }} />}
    </View>
  );
}

export function TowerSettingsScreen(props: SettingsProps) {
  const settings = useSettings(towerSettings);
  const language = settings.status === "ready" ? settings.values.language : defaultTowerSettings.language;
  return <TowerLanguage.Provider value={language}><SettingsTabs key={props.host.id} {...props} settings={settings} /></TowerLanguage.Provider>;
}
