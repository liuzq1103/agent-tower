import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { ScrollView, Text, View } from "react-native";
import { towerSettings, type TowerSettings } from "../shared/tower-settings";
import { towerSubscriptionsRpc, type TowerQuota } from "../shared/tower-usage";
import { useTowerTranslation } from "./i18n";
import { QuotaSourceOptions } from "./TowerSettings";

type Colors = PluginScreenProps["theme"]["colors"];

function QuotaCard({ quota, source, showAccountNames, colors, compact }: {
  quota: TowerQuota;
  source: string;
  showAccountNames: boolean;
  colors: Colors;
  compact: boolean;
}) {
  const { t } = useTowerTranslation();
  const formatTime = (value: string) => new Date(value).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const now = Date.now();
  const account = showAccountNames ? quota.accountName ?? quota.account : quota.account;
  const caption = [quota.plan, account].filter(Boolean).join(" · ");
  const muted = { color: colors.foregroundMuted, fontSize: 11 };
  return (
    <View style={{ width: compact ? 224 : 252, flexShrink: 0,
      padding: 12, gap: 9, borderWidth: 1, borderRadius: 10, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }} numberOfLines={2}>{quota.label}</Text>
          {caption ? <Text style={muted} numberOfLines={2}>{caption}</Text> : null}
        </View>
        <Text style={muted}>{quota.sources?.join(" + ") ?? source}</Text>
      </View>
      {quota.status !== "available" ? <Text style={muted}>{t("tower.usageUnavailable")}</Text> : null}
      {quota.windows.map((entry, index) => {
        const remaining = entry.remainingPct;
        const expired = Boolean(entry.resetsAt && Date.parse(entry.resetsAt) <= now);
        const tone = expired || quota.status !== "available" ? colors.foregroundMuted
          : remaining !== null && remaining <= 10 ? colors.statusDanger
            : remaining !== null && remaining <= 25 ? colors.statusWarning : colors.accent;
        const value = entry.unlimited ? t("tower.unlimited") : remaining === null ? t("tower.metricUnknown")
          : t("tower.remaining", { pct: Math.round(remaining * 10) / 10 });
        return (
          <View key={index} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 4 }}>
              <Text style={{ color: colors.foreground, fontSize: 12 }}>
                {entry.label || t("tower.quotaTitle")}{quota.sources && quota.sources.length > 1 && entry.source ? ` · ${entry.source}` : ""}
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
            {expired ? <Text style={muted}>{t("tower.quotaStale")}</Text>
              : entry.resetsAt ? <Text style={muted}>{t("tower.resetsAt", { time: formatTime(entry.resetsAt) })}</Text> : null}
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
      {quota.fetchedAt ? <Text style={muted}>{t("tower.asOf", { time: formatTime(quota.fetchedAt) })}</Text> : null}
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
  const query = useQuery({
    queryKey: ["agent-tower", "subscriptions", hostId, settings.status === "ready" ? settings.revision : null],
    queryFn: () => read({}),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const data = query.data;
  const native = (data?.native.quotas ?? []).filter((quota) => quota.windows.length || quota.balances.length || quota.plan);
  const magpie = data?.magpie.quotas ?? [];
  const external = data?.external.quotas ?? [];
  const cards = [
    ...native.map((quota) => ({ quota, source: "Paseo" })),
    ...magpie.map((quota) => ({ quota, source: "Magpie" })),
    ...external.map((quota) => ({ quota, source: t("tower.externalLabel") })),
  ];
  const needsFeed = config.quotaSource === "external" && !config.externalQuotaFeed;
  const error = query.isError || [data?.native, data?.magpie, data?.external].some((source) => source?.status === "error");
  const quotaCards = cards.map(({ quota, source }) =>
    <QuotaCard key={quota.id} quota={quota} source={source} showAccountNames={config.showAccountNames} colors={colors} compact={compact} />,
  );
  return (
    <View style={{ gap: 9 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 15, fontWeight: "700" }}>
        {t("tower.subscriptions")}
      </Text>
      <QuotaSourceOptions current={config.quotaSource} colors={colors}
        disabled={settings.status !== "ready" || settings.saving}
        change={(quotaSource) => {
          if (settings.status === "ready" && quotaSource !== config.quotaSource) {
            void settings.save({ ...config, quotaSource }, settings.revision);
          }
        }} />
      {cards.length > 0 ? (
        <ScrollView horizontal contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
          {quotaCards}
        </ScrollView>
      ) : null}
      {query.isLoading || error || needsFeed || cards.length === 0 ? (
        <Text accessibilityLiveRegion="polite" style={{ color: error ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
          {t(needsFeed ? "tower.externalMissing" : query.isLoading ? "loading"
            : error ? (cards.length ? "tower.quotaPartial" : "tower.usageUnavailable") : "tower.quotaEmpty")}
        </Text>
      ) : null}
    </View>
  );
}
