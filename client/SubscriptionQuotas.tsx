import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { ScrollView, Text, View } from "react-native";
import { towerSubscriptionsRpc, type TowerQuota } from "../shared/tower-usage";
import { messages } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];

function QuotaCard({ quota, source, colors, compact }: {
  quota: TowerQuota;
  source: string;
  colors: Colors;
  compact: boolean;
}) {
  const { t } = useTranslation(messages);
  const formatTime = (value: string) => new Date(value).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const now = Date.now();
  const caption = [quota.plan, quota.account].filter(Boolean).join(" · ");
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
      {quota.fetchedAt ? <Text style={muted}>{t("tower.asOf", { time: formatTime(quota.fetchedAt) })}</Text> : null}
    </View>
  );
}

export function SubscriptionQuotas({ hostId, magpieEnabled, magpiePort, colors, compact }: {
  hostId: string;
  magpieEnabled: boolean;
  magpiePort: number;
  colors: Colors;
  compact: boolean;
}) {
  const { t } = useTranslation(messages);
  const read = useRpc(towerSubscriptionsRpc);
  const query = useQuery({
    queryKey: ["agent-tower", "subscriptions", hostId, magpieEnabled, magpiePort],
    queryFn: () => read({}),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const data = query.data;
  const native = (data?.native.quotas ?? []).filter((quota) => quota.windows.length || quota.plan);
  const magpie = data?.magpie.quotas ?? [];
  const cards = [
    ...native.map((quota) => ({ quota, source: "Paseo" })),
    ...magpie.map((quota) => ({ quota, source: "Magpie" })),
  ];
  const error = query.isError || data?.native.status === "error" || data?.magpie.status === "error";
  const quotaCards = cards.map(({ quota, source }) =>
    <QuotaCard key={quota.id} quota={quota} source={source} colors={colors} compact={compact} />,
  );
  return (
    <View style={{ gap: 9 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 15, fontWeight: "700" }}>
        {t("tower.subscriptions")}
      </Text>
      {cards.length > 0 ? (
        <ScrollView horizontal contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
          {quotaCards}
        </ScrollView>
      ) : null}
      {query.isLoading || error || cards.length === 0 ? (
        <Text accessibilityLiveRegion="polite" style={{ color: error ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
          {t(query.isLoading ? "loading" : error ? (cards.length ? "tower.quotaPartial" : "tower.usageUnavailable") : "tower.quotaEmpty")}
        </Text>
      ) : null}
    </View>
  );
}
