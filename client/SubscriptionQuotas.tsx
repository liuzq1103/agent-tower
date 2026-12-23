import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { arrangeQuotas, saveQuotaLayout } from "../shared/quota-layout";
import { towerSettings, type TowerSettings } from "../shared/tower-settings";
import { towerSubscriptionsRpc, type TowerQuota, type TowerSubscriptions } from "../shared/tower-usage";
import { useTowerTranslation } from "./i18n";
import { QuotaSourceOptions } from "./TowerSettings";

type Colors = PluginScreenProps["theme"]["colors"];

function quotaError(data: TowerSubscriptions) {
  return [data.native, data.magpie, data.external].some((source) =>
    source.status === "error" || source.quotas.some((quota) => quota.status === "error"));
}

function QuotaEditor({ cards, colors, save, cancel, saving, showNames }: {
  cards: ReturnType<typeof arrangeQuotas>;
  colors: Colors;
  save: (layout: TowerSettings["quotaLayout"]) => void;
  cancel: () => void;
  saving: boolean;
  showNames: boolean;
}) {
  const { t } = useTowerTranslation();
  const [draft, setDraft] = useState(cards);
  const move = (index: number, offset: number) => {
    const next = [...draft];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    setDraft(next);
  };
  return (
    <View style={{ padding: 12, gap: 10, borderRadius: 10, backgroundColor: colors.surface1, maxWidth: 760 }}>
      {draft.map(({ key, quota, source, name }, index) => (
        <View key={key} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexBasis: 200, flexGrow: 1 }}>
            {[quota.label, showNames ? quota.accountName ?? quota.account : quota.account, quota.sources?.join(" + ") ?? source].filter(Boolean).join(" · ")}
          </Text>
          <View style={{ flexDirection: "row", flexBasis: 235, flexGrow: 2, flexShrink: 1, alignItems: "center", gap: 6 }}>
            <TextInput accessibilityLabel={`${t("tower.cardName")} ${index + 1}`} value={name} maxLength={48}
              placeholder={quota.label} placeholderTextColor={colors.foregroundMuted}
              style={{ color: colors.foreground, flex: 1, minWidth: 0, backgroundColor: colors.surface0, borderWidth: 1,
                borderColor: colors.border, borderRadius: 7, padding: 8, fontSize: 13 }}
              onChangeText={(text) => setDraft((items) => items.map((item) => item.key === key ? { ...item, name: text } : item))} />
            {[-1, 1].map((offset) => {
              const disabled = !draft[index + offset] || saving;
              return <Pressable key={offset} accessibilityRole="button" disabled={disabled}
                accessibilityLabel={`${t(offset < 0 ? "tower.moveUp" : "tower.moveDown")} ${index + 1}`}
                onPress={() => move(index, offset)} style={{ padding: 7, borderRadius: 7, backgroundColor: colors.surface2, opacity: disabled ? 0.3 : 1 }}>
                <Text style={{ color: colors.foreground, fontSize: 16 }}>{offset < 0 ? "↑" : "↓"}</Text>
              </Pressable>;
            })}
          </View>
        </View>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
        <Pressable accessibilityRole="button" disabled={saving} onPress={() => save(draft)}
          style={{ paddingVertical: 7, paddingHorizontal: 13, backgroundColor: colors.accent, borderRadius: 7 }}>
          <Text style={{ color: colors.accentForeground, fontWeight: "600" }}>{t("tower.save")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={saving} onPress={cancel}>
          <Text style={{ color: colors.foreground }}>{t("tower.cancelCards")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={saving} onPress={() => setDraft(arrangeQuotas([...cards].sort((left, right) => left.index - right.index), []))}>
          <Text style={{ color: colors.foregroundMuted }}>{t("tower.reset")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function QuotaCard({ quota, source, showAccountNames, colors, width, language }: {
  quota: TowerQuota;
  source: string;
  showAccountNames: boolean;
  colors: Colors;
  width: number;
  language: TowerSettings["language"];
}) {
  const { t } = useTowerTranslation();
  const [expanded, setExpanded] = useState(true);
  const formatTime = (value: string) => new Date(value).toLocaleString(language === "auto" ? undefined : language, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const now = Date.now();
  const hiddenMinimum = quota.windows.slice(2).reduce((lowest, entry) =>
    entry.unlimited || entry.remainingPct === null || (entry.resetsAt && Date.parse(entry.resetsAt) <= now)
      ? lowest : Math.min(lowest, entry.remainingPct), 100);
  const showWarning = !expanded && quota.status === "available" && hiddenMinimum <= 25;
  const account = showAccountNames ? quota.accountName ?? quota.account : quota.account;
  const caption = [quota.plan, account].filter(Boolean).join(" · ");
  const muted = { color: colors.foregroundMuted, fontSize: 11 };
  return (
    <View style={{ width, flexShrink: 0, padding: 13, gap: 10, borderWidth: 1, borderRadius: 12,
      borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }} numberOfLines={2}>{quota.label}</Text>
          {caption ? <Text style={muted} numberOfLines={2}>{caption}</Text> : null}
        </View>
        <Text style={muted}>{quota.sources?.join(" + ") ?? source}</Text>
      </View>
      {quota.status !== "available" ? <Text style={muted}>{t("tower.usageUnavailable")}</Text> : null}
      {quota.windows.slice(0, expanded ? undefined : 2).map((entry, index) => {
        const remaining = entry.remainingPct;
        const expired = Boolean(entry.resetsAt && Date.parse(entry.resetsAt) <= now);
        const tone = expired || quota.status !== "available" ? colors.foregroundMuted
          : remaining !== null && remaining <= 10 ? colors.statusDanger
            : remaining !== null && remaining <= 25 ? colors.statusWarning : colors.accent;
        const value = entry.unlimited ? t("tower.unlimited") : remaining === null ? t("tower.metricUnknown")
          : t("tower.remaining", { pct: Math.round(remaining * 10) / 10 });
        return (
          <View key={index} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ color: colors.foreground, fontSize: 12, flexShrink: 1 }} numberOfLines={2}>
                {entry.label || t("tower.quotaTitle")}{quota.sources && quota.sources.length > 1 && entry.source ? ` · ${entry.source}` : ""}
              </Text>
              <Text style={{ ...muted, flex: 1, textAlign: "right" }} numberOfLines={2}>
                {entry.resetsAt && !expired ? t("tower.resetsAt", { time: formatTime(entry.resetsAt) }) : ""}
              </Text>
              <Text style={{ color: tone, fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{value}</Text>
            </View>
            {remaining !== null && !entry.unlimited ? (
              <View accessibilityRole="progressbar" accessibilityLabel={entry.label || t("tower.quotaTitle")}
                accessibilityValue={{ min: 0, max: 100, now: Math.round(remaining), text: value }}
                style={{ height: 5, borderRadius: 3, backgroundColor: colors.surface2, overflow: "hidden" }}>
                <View style={{ width: `${remaining}%`, height: 5, borderRadius: 3, backgroundColor: tone }} />
              </View>
            ) : null}
            {expired ? <Text style={muted}>{t("tower.quotaStale")}</Text> : null}
          </View>
        );
      })}
      {quota.balances.map((balance, index) => (
        <View key={index} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 4 }}>
          <Text style={{ color: colors.foreground, fontSize: 12 }}>{balance.label || t("tower.quotaBalance")}</Text>
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "700" }}>
            {balance.remaining === null ? t("tower.metricUnknown") : [balance.remaining.toLocaleString(), balance.unit].filter(Boolean).join(" ")}
          </Text>
        </View>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: "auto" }}>
        {quota.fetchedAt ? <Text style={{ ...muted, flexGrow: 1 }}>{t("tower.asOf", { time: formatTime(quota.fetchedAt) })}</Text> : null}
        {quota.windows.length > 2 ? <Pressable accessibilityRole="button" hitSlop={6} accessibilityState={{ expanded }}
          onPress={() => setExpanded((current) => !current)}>
          <Text style={{ color: showWarning ? hiddenMinimum <= 10 ? colors.statusDanger : colors.statusWarning : colors.accent, fontSize: 12 }}>
            {showWarning ? `${t("tower.remaining", { pct: Math.round(hiddenMinimum * 10) / 10 })} · ` : ""}
            {expanded ? t("tower.showLess") : `${t("tower.showAll")} (${quota.windows.length})`}
          </Text>
        </Pressable> : null}
      </View>
    </View>
  );
}

export function SubscriptionQuotas({ hostId, config, settings, colors, compact }: {
  hostId: string;
  config: TowerSettings;
  settings: ReturnType<typeof useSettings<typeof towerSettings.schema>>;
  colors: Colors;
  compact: boolean;
}) {
  const { t } = useTowerTranslation();
  const read = useRpc(towerSubscriptionsRpc);
  const [width, setWidth] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const refreshing = useRef<{ hostId: string; revision: string } | null>(null);
  const revision = settings.status === "ready" ? settings.revision : null;
  const manualRefresh = () => refreshing.current?.hostId === hostId && refreshing.current.revision === revision;
  const query = useQuery({
    queryKey: ["agent-tower", "subscriptions", hostId, revision],
    queryFn: async () => {
      const result = await read(manualRefresh() ? { forceRefresh: true } : {});
      if (quotaError(result) && ![result.native, result.magpie, result.external].some((source) =>
        source.quotas.some((quota) => quota.status === "available"))) {
        throw new Error("Quota sources unavailable");
      }
      return result;
    },
    enabled: settings.status === "ready",
    networkMode: "always",
    gcTime: 0,
    staleTime: 5_000,
    refetchInterval: settings.status === "ready" && editing === settings.revision ? false : config.quotaRefreshSeconds * 1_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  });
  const refreshDisabled = settings.status !== "ready" || settings.saving || editing === revision || query.isFetching;
  const refresh = async () => {
    if (refreshDisabled || manualRefresh() || revision === null) return;
    const request = { hostId, revision };
    refreshing.current = request;
    try {
      await query.refetch({ cancelRefetch: false, throwOnError: false });
    } finally {
      if (refreshing.current === request) refreshing.current = null;
    }
  };
  const data = query.data;
  const native = (data?.native.quotas ?? []).filter((quota) => quota.windows.length || quota.balances.length || quota.plan);
  const magpie = data?.magpie.quotas ?? [];
  const external = data?.external.quotas ?? [];
  const cards = arrangeQuotas([
    ...native.map((quota) => ({ quota, source: "Paseo" })),
    ...magpie.map((quota) => ({ quota, source: "Magpie" })),
    ...external.map((quota) => ({ quota, source: t("tower.externalLabel") })),
  ], config.quotaLayout);
  const needsFeed = config.quotaSource === "external" && !config.externalQuotaFeed;
  const error = query.isError || (data && quotaError(data));
  const cardWidth = Math.min(390, Math.max(compact ? 244 : 268, Math.floor((width + 10) / Math.max(1, cards.length)) - 10));
  const quotaCards = cards.map(({ key, name, quota, source }) =>
    <QuotaCard key={key} quota={name ? { ...quota, label: name } : quota} source={source} showAccountNames={config.showAccountNames}
      colors={colors} width={cardWidth} language={config.language} />,
  );
  return (
    <View style={{ gap: 11 }} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16, fontWeight: "700" }}>
          {t("tower.subscriptions")}
        </Text>
        {settings.status === "ready" && editing !== settings.revision && !settings.saving ? <Pressable accessibilityRole="button"
          accessibilityLabel={config.showAccountNames ? t("tower.hideAccountNames") : t("tower.showAccountNames")}
          hitSlop={6} onPress={() => void settings.save({ ...config, showAccountNames: !config.showAccountNames }, settings.revision)}
          style={{ padding: 3 }}>
          <Icon name={config.showAccountNames ? "eye" : "eye-off"} size={16} color={colors.foregroundMuted} />
        </Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={t("tower.refreshQuotas")} hitSlop={6}
          accessibilityState={{ disabled: refreshDisabled, busy: query.isFetching }}
          disabled={refreshDisabled} onPress={refresh}>
          <Text style={{ color: refreshDisabled ? colors.foregroundMuted : colors.accent, fontSize: 12 }}>
            {t(query.isFetching ? "tower.refreshingQuotas" : "tower.refreshQuotas")}
          </Text>
        </Pressable>
        {cards.length && settings.status === "ready" && editing !== settings.revision ? <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setEditing(settings.revision)}>
          <Text style={{ color: colors.accent, fontSize: 12 }}>{t("tower.editCards")}</Text>
        </Pressable> : null}
      </View>
      <QuotaSourceOptions current={config.quotaSource} colors={colors}
        disabled={settings.status !== "ready" || settings.saving || editing === settings.revision}
        change={(quotaSource) => {
          if (settings.status === "ready" && quotaSource !== config.quotaSource) {
            void settings.save({ ...config, quotaSource }, settings.revision);
          }
        }} />
      </View>
      {settings.status === "ready" && editing === settings.revision ? (
        <QuotaEditor cards={cards} colors={colors} saving={settings.saving} cancel={() => setEditing(null)}
          showNames={config.showAccountNames} save={async (draft) => {
            const result = await settings.save({ ...config, quotaLayout: saveQuotaLayout(config.quotaLayout, draft),
              quotaLayoutSeed: data?.layoutSeed ?? config.quotaLayoutSeed }, settings.revision);
            if (result) setEditing(null);
          }} />
      ) : cards.length > 0 ? (
        <ScrollView horizontal contentContainerStyle={{ gap: 10, paddingBottom: 4, alignItems: "flex-start" }}>
          {quotaCards}
        </ScrollView>
      ) : null}
      {query.isLoading || error || needsFeed || cards.length === 0 ? (
        <Text accessibilityLiveRegion="polite" style={{ color: error ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
          {t(needsFeed ? "tower.externalMissing" : query.isLoading ? "loading"
            : query.isError ? "tower.quotaRefreshFailed"
            : error ? (cards.length ? "tower.quotaPartial" : "tower.usageUnavailable") : "tower.quotaEmpty")}
        </Text>
      ) : null}
    </View>
  );
}
