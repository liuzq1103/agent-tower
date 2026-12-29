import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { getStatusRpc, setSecretsRpc } from "../../shared/widget/rpc";
import { resolveEffectiveExtraFeeds, widgetSettings, type WidgetSettings } from "../../shared/widget/settings";
import { useWidgetI18n } from "./i18n";

export function WidgetSettingsScreen({ theme, host, onManageSources }: PluginSurfaceProps & { onManageSources?: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(widgetSettings);
  const { t } = useWidgetI18n(settings.status === "ready" ? settings.values.language : "auto");
  const fetchStatus = useRpc(getStatusRpc);
  const saveSecrets = useRpc(setSecretsRpc);

  const statusQuery = useQuery({
    queryKey: ["agent-tower", "widget-status", host.id],
    queryFn: () => fetchStatus({}),
    gcTime: 0,
  });

  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [githubTokenDraft, setGithubTokenDraft] = useState<string>("");
  const [pushTokenDraft, setPushTokenDraft] = useState<string>("");
  const [pullTokenDraft, setPullTokenDraft] = useState<string>("");
  const [formEpoch, setFormEpoch] = useState<number>(0);
  const [secretEpoch, setSecretEpoch] = useState<number>(0);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const revWaitersRef = useRef<Array<() => void>>([]);
  const settingsRevision = settings.status === "ready" ? settings.revision : "";

  useEffect(() => {
    const waiters = revWaitersRef.current.splice(0);
    for (const resolve of waiters) resolve();
  }, [settingsRevision]);

  const secretMutation = useMutation({
    mutationFn: saveSecrets,
    onSuccess: (_res, vars) => {
      const onlyClearing =
        vars.githubToken === null ||
        (vars.webhookPushToken === null && vars.webhookPullToken === null) ||
        vars.clearLegacyQuotaTokens;
      toast.show(
        onlyClearing ? t("settingsPage.credClearedToast") : t("settingsPage.credSavedToast"),
        { variant: "success" },
      );
      setGithubTokenDraft("");
      setPushTokenDraft("");
      setPullTokenDraft("");
      setSecretEpoch((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  if (settings.status === "loading") {
    return <Loading />;
  }
  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 20 }}>
        <Text style={{ color: theme.colors.statusDanger }}>
          {t("settingsPage.loadingFail", { error: settings.error })}
        </Text>
      </View>
    );
  }

  const values = settings.values;
  const cloud = statusQuery.data?.cloud;
  const legacyFeeds = resolveEffectiveExtraFeeds(values).some(feed => !!feed.url.trim());
  const legacyTokens = statusQuery.data?.extraQuota.hasExtraFeedToken;

  const effectivePort = (portDraft ?? String(values.directPort)).trim();

  const waitRevisionAdvance = (prevRev: string): Promise<void> =>
    new Promise<void>((resolve) => {
      if (settingsRef.current.status === "ready" && settingsRef.current.revision !== prevRev) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 600);
      revWaitersRef.current.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });

  async function saveWithRetry(
    updater: (prev: WidgetSettings) => WidgetSettings,
  ): Promise<boolean> {
    let snap = settingsRef.current;
    if (snap.status !== "ready") return false;
    const prevRev = snap.revision;
    let ok = await snap.save(updater(snap.values), prevRev);
    if (!ok) {
      await snap.reload();
      await waitRevisionAdvance(prevRev);
      snap = settingsRef.current;
      if (snap.status === "ready") {
        const retryRev = snap.revision;
        ok = await snap.save(updater(snap.values), retryRev);
        if (ok) await waitRevisionAdvance(retryRev);
      }
    } else {
      await waitRevisionAdvance(prevRev);
    }
    return ok;
  }

  async function patchAndSave(
    patch: Partial<WidgetSettings>,
    successMessage = t("settingsPage.savedToast"),
  ): Promise<boolean> {
    const ok = await saveWithRetry((prev) => ({ ...prev, ...patch }));
    if (ok) {
      toast.show(successMessage, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
      return true;
    }
    toast.error(settingsRef.current.saveError || t("settingsPage.retrySaveFail"));
    return false;
  }

  async function clearLegacyFeeds() {
    if (legacyFeeds && !await patchAndSave({ extraQuotaFeeds: [], extraQuotaUrl: "", sourcePreference: {},
      followDashboard: values.followDashboard ?? false })) return;
    if (legacyTokens) secretMutation.mutate({ clearLegacyQuotaTokens: true });
  }

  async function handleResetAll() {
    if (settings.status !== "ready") return;
    const ok = await settings.reset();
    if (ok) {
      setPortDraft(null);
      setFormEpoch((n) => n + 1);
      toast.show(t("settingsPage.resetToast"), { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
    } else {
      toast.error(settingsRef.current.saveError || t("settingsPage.resetFail"));
    }
  }

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t("header.language")}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {(["auto", "zh-CN", "en"] as const).map(language => {
            const label = t(language === "auto" ? "header.langAuto" : language === "zh-CN" ? "header.langZh" : "header.langEn");
            const selected = language === values.language;
            return (
              <Pressable key={language} accessibilityRole="button" accessibilityState={{ selected }}
                disabled={settings.saving || selected}
                onPress={() => void patchAndSave({ language }, t("header.toastLangChanged", { label }))}
                style={{ minHeight: 40, paddingHorizontal: 12, borderRadius: 8, justifyContent: "center",
                  backgroundColor: selected ? theme.colors.accent : theme.colors.surface2 }}>
                <Text style={{ fontSize: 13, color: selected ? theme.colors.accentForeground : theme.colors.foreground }}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </SettingsSection>
      <SettingsSection title={t("settingsPage.sectionPort")}>
        <SettingsCard>
          <SettingsInput
            key={`port-${formEpoch}`}
            label={t("settingsPage.portLabel")}
            hint={t("settingsPage.portHint")}
            initialValue={portDraft ?? String(values.directPort)}
            onChangeText={setPortDraft}
            placeholder="8792"
          />
          <SettingsAction
            label={t("settingsPage.savePortLabel")}
            actionLabel={t("settingsPage.savePortBtn")}
            onPress={() => {
              const parsed = Number(effectivePort);
              if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
                toast.error(t("settingsPage.invalidPortToast"));
                return;
              }
              void patchAndSave({ directPort: parsed }).then((ok) => {
                if (ok) setPortDraft(null);
              });
            }}
          />
          <SettingsAction
            label={t("settingsPage.resetLabel")}
            hint={t("settingsPage.resetHint")}
            actionLabel={t("settingsPage.resetBtn")}
            onPress={() => void handleResetAll()}
          />
        </SettingsCard>
      </SettingsSection>

      {(values.connectionMode === "cloud" || values.cloudEnabled || cloud?.hasPushToken || cloud?.hasPullToken) && (
        <SettingsSection title={t("settingsPage.sectionCloudCreds")}>
          <SettingsCard>
            {values.cloudProvider === "github-gist" ? (
              <>
                <SettingsInput
                  key={`gh-token-${secretEpoch}`}
                  label={t("settingsPage.ghTokenLabel")}
                  hint={
                    cloud?.hasPushToken
                      ? t("settingsPage.ghTokenHintSaved")
                      : t("settingsPage.ghTokenHintUnset")
                  }
                  initialValue=""
                  secureTextEntry
                  onChangeText={setGithubTokenDraft}
                  placeholder={t("settingsPage.ghTokenPlaceholder")}
                />
                <SettingsAction
                  label={
                    cloud?.hasPushToken && !githubTokenDraft.trim()
                      ? t("settingsPage.ghClearLabel")
                      : t("settingsPage.ghSaveLabel")
                  }
                  actionLabel={
                    githubTokenDraft.trim()
                      ? t("settingsPage.saveTokenBtn")
                      : cloud?.hasPushToken
                        ? t("settingsPage.clearTokenBtn")
                        : t("settingsPage.saveTokenBtn")
                  }
                  onPress={() => {
                    const trimmed = githubTokenDraft.trim();
                    if (!trimmed) {
                      if (cloud?.hasPushToken) {
                        secretMutation.mutate({ githubToken: null });
                      } else {
                        toast.error(t("settingsPage.enterGhTokenToast"));
                      }
                      return;
                    }
                    secretMutation.mutate({ githubToken: trimmed });
                  }}
                />
              </>
            ) : (
              <>
                <SettingsInput
                  key={`wh-push-${secretEpoch}`}
                  label={t("settingsPage.whPushLabel")}
                  hint={cloud?.hasPushToken ? t("settingsPage.savedTag") : t("settingsPage.unsetTag")}
                  initialValue=""
                  secureTextEntry
                  onChangeText={setPushTokenDraft}
                  placeholder={t("settingsPage.whPushPlaceholder")}
                />
                <SettingsInput
                  key={`wh-pull-${secretEpoch}`}
                  label={t("settingsPage.whPullLabel")}
                  hint={
                    cloud?.hasPullToken
                      ? t("settingsPage.savedTag")
                      : t("settingsPage.whPullPlaceholder")
                  }
                  initialValue=""
                  secureTextEntry
                  onChangeText={setPullTokenDraft}
                  placeholder={t("settingsPage.whPullPlaceholder")}
                />
                <SettingsAction
                  label={t("settingsPage.whSaveClearLabel")}
                  actionLabel={
                    pushTokenDraft.trim() || pullTokenDraft.trim()
                      ? t("settingsPage.saveTokenBtn")
                      : cloud?.hasPushToken || cloud?.hasPullToken
                        ? t("settingsPage.clearAllBtn")
                        : t("settingsPage.saveTokenBtn")
                  }
                  onPress={() => {
                    const push = pushTokenDraft.trim();
                    const pull = pullTokenDraft.trim();
                    if (!push && !pull) {
                      if (cloud?.hasPushToken || cloud?.hasPullToken) {
                        secretMutation.mutate({
                          webhookPushToken: null,
                          webhookPullToken: null,
                        });
                      } else {
                        toast.error(t("settingsPage.enterWhTokenToast"));
                      }
                      return;
                    }
                    secretMutation.mutate({
                      webhookPushToken: push || undefined,
                      webhookPullToken: pull || undefined,
                    });
                  }}
                />
              </>
            )}
          </SettingsCard>
        </SettingsSection>
      )}

      {(legacyFeeds || legacyTokens) && (
        <SettingsSection title={t("nav.legacyTitle")}>
          <SettingsCard>
            {onManageSources && <SettingsAction label={t("nav.legacyHint")}
              actionLabel={t("nav.manageSources")} onPress={onManageSources} />}
            <SettingsAction label={t("settingsPage.clearLegacyHint")}
              actionLabel={t("settingsPage.clearLegacy")} onPress={() => void clearLegacyFeeds()} />
          </SettingsCard>
        </SettingsSection>
      )}
    </View>
  );
}
