import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { tokenSummaryRpc, type TokenSummary } from "../shared/widget/rpc";
import { useTowerTranslation } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];

export function tokens(value: number) {
  const divisor = value >= 1e9 ? 1e9 : value >= 1e6 ? 1e6 : value >= 1e3 ? 1e3 : 1;
  const unit = divisor === 1e9 ? "B" : divisor === 1e6 ? "M" : divisor === 1e3 ? "K" : "";
  return (value / divisor).toLocaleString(undefined, { maximumFractionDigits: 2 }) + unit;
}

export function useTokenSummary(host: PluginScreenProps["host"], enabled: boolean) {
  const read = useRpc(tokenSummaryRpc);
  return useQuery({
    enabled,
    queryKey: ["agent-tower", "token-summary", host.id],
    queryFn: () => read({}),
    refetchInterval: 60_000, staleTime: 30_000, retry: false, gcTime: 0,
  });
}

export function TokenOverview({ host, colors, compact, query }: {
  host: PluginScreenProps["host"]; colors: Colors; compact: boolean; query: ReturnType<typeof useTokenSummary>;
}) {
  const { t } = useTowerTranslation();
  return (
    <View style={{ gap: 12 }}>
      {query.isError ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Text accessibilityRole="alert" style={{ color: colors.statusWarning, fontSize: 13, flexShrink: 1 }}>{t(query.data ? "tower.previousReading" : "tower.tokenError")}</Text>
          <Pressable accessibilityRole="button" onPress={() => void query.refetch()} disabled={query.isFetching}
            style={{ minHeight: 40, justifyContent: "center" }}>
            <Text style={{ color: colors.accent }}>{t("tower.retryTokens")}</Text>
          </Pressable>
        </View>
      ) : query.isLoading ? <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted }}>{t("tower.scanningTokens")}</Text> : null}
      {query.data ? <TokenReport summary={query.data} colors={colors} compact={compact} hostLabel={host.label} /> : null}
    </View>
  );
}

function TokenReport({ summary, hostLabel, compact, colors }: {
  summary: TokenSummary; hostLabel: string; compact: boolean; colors: Colors;
}) {
  const { t } = useTowerTranslation();
  const [day, setDay] = useState("");
  const { today, week, trend, models } = summary;
  const selected = trend.find(d => d.date === day);
  const peak = Math.max(1, ...trend.map(d => d.totalTokens));
  const time = new Date(summary.observedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const digits = { color: colors.foreground, fontWeight: "600" as const, fontVariant: ["tabular-nums" as const] };
  const metrics = [
    [t("tower.requests"), today.requests.toLocaleString()],
    [t("tower.cacheRate"), today.cacheHitPercent == null ? "—" : today.cacheHitPercent + "%"],
    [t("tower.weekUsage"), tokens(week.totalTokens)],
  ];
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: compact ? 12 : 20 }}>
        <View style={{ gap: 4, flexGrow: 1, flexBasis: compact ? "100%" : 148, minWidth: 0 }}>
          <Text numberOfLines={1} style={muted}>{hostLabel} · {time}</Text>
          <Text selectable style={{ ...digits, fontSize: 18 }}>{today.totalTokens.toLocaleString()} Token</Text>
          {!today.requests && !today.totalTokens ? <Text style={muted}>{t("tower.noTokens")}</Text> : null}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 8,
          flexBasis: compact ? "100%" : 288, flexGrow: 2, maxWidth: "100%" }}>
          {metrics.map(([label, value]) => (
            <View key={label} style={{ gap: 8, flexGrow: 1, flexBasis: 68 }}>
              <Text style={muted}>{label}</Text>
              <Text style={{ ...digits, fontSize: 18 }}>{value}</Text>
            </View>
          ))}
        </View>
        {trend.length > 0 && (
          <View style={{ flexGrow: 1, flexBasis: compact ? "100%" : 280, maxWidth: "100%", gap: 4 }}>
            <View style={{ flexDirection: "row", gap: 4 }}>
              {trend.map((d, i) => {
                const active = selected ? d === selected : i === trend.length - 1;
                return (
                  <Pressable key={d.date} accessibilityRole="button" aria-selected={active}
                    accessibilityLabel={d.date + " · " + d.totalTokens.toLocaleString() + " Token"}
                    onPress={() => setDay(day === d.date ? "" : d.date)}
                    style={({ pressed }) => ({ flex: 1, minWidth: 0, height: 60, justifyContent: "flex-end", alignItems: "center",
                      backgroundColor: pressed ? colors.surface2 : "transparent", borderRadius: 6, gap: 6 })}>
                    <View style={{ width: "64%", maxWidth: 32, borderRadius: 3,
                      height: d.totalTokens ? Math.max(3, Math.round(36 * d.totalTokens / peak)) : 2,
                      backgroundColor: d.totalTokens ? colors.accent : colors.foregroundMuted, opacity: active ? 1 : 0.34 }} />
                    <Text numberOfLines={1} style={{ fontSize: 11, color: active ? colors.accent : colors.foregroundMuted }}>
                      {i === trend.length - 1 ? t("tower.todayShort") : d.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {selected && <Text accessibilityLiveRegion="polite" style={{ ...muted, textAlign: "right" }}>
              {selected.date} · {selected.totalTokens.toLocaleString()} Token · {t("tower.requests")} {selected.requests.toLocaleString()}
            </Text>}
          </View>
        )}
      </View>
      <View style={{ gap: 12, paddingTop: 12, borderTopWidth: 1, borderColor: colors.border }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
          {[[t("tower.tokenInput"), today.inputTokens],
            [t("tower.tokenOutput"), today.outputTokens], [t("tower.tokenCache"), today.cacheReadTokens]].map(([label, value]) => (
            <View key={label} style={{ flexGrow: 1, flexBasis: 116, gap: 4 }}>
              <Text style={muted}>{label}</Text>
              <Text selectable style={{ ...digits, fontSize: 14 }}>{value.toLocaleString()}</Text>
            </View>
          ))}
        </View>
        {models.length > 0 && <Text style={muted}>{t("tower.tokenModels")}</Text>}
        {models.map(model => (
          <View key={model.id} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Text numberOfLines={1} style={{ color: colors.foreground, width: "38%", maxWidth: 240, fontSize: 13 }}>{model.label}</Text>
            <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.surface2 }}>
              <View style={{ width: `${Math.min(100, 100 * model.totalTokens / Math.max(1, week.totalTokens))}%`,
                height: 4, backgroundColor: colors.accent, borderRadius: 2 }} />
            </View>
            <Text style={{ ...digits, fontSize: 13 }}>{tokens(model.totalTokens)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
