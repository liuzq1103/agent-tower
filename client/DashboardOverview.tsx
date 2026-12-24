import type { PluginScreenProps, useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { proxySummary } from "../shared/tower-proxy";
import type { TowerSettings, towerSettings } from "../shared/tower-settings";
import { useTowerTranslation } from "./i18n";
import { ProxyIndicator, useProxyStatus } from "./ProxyIndicator";
import { SubscriptionQuotas, useSubscriptionQuotas } from "./SubscriptionQuotas";
import { TokenOverview, tokens, useTokenSummary } from "./TokenOverview";

type Section = "usage" | "quota" | "proxy";
type Entry = {
  id: Section;
  title: string;
  label: string;
  value: string;
  hint?: string;
  color?: string;
  pending?: boolean;
  warning?: string;
  nodes?: { name: string; delay: string; color: string }[];
};

export function DashboardOverview({ host, colors, config, settings, width, local, initialQuota }: {
  host: PluginScreenProps["host"];
  colors: PluginScreenProps["theme"]["colors"];
  settings: ReturnType<typeof useSettings<typeof towerSettings.schema>>;
  config: TowerSettings;
  width: number;
  local: boolean;
  initialQuota: boolean;
}) {
  const { t } = useTowerTranslation();
  const [panel, setPanel] = useState<Section | null>(initialQuota ? "quota" : null);
  const [proxyWidth, setProxyWidth] = useState(0);
  const ready = settings.status === "ready";
  const usage = useTokenSummary(host, ready && config.showTokenUsage);
  const quotas = useSubscriptionQuotas(host.id, config, settings);
  const showProxy = ready && local && config.proxyEnabled;
  const proxy = useProxyStatus(host.id, config.proxyPort, showProxy);
  const compact = width < 670;
  const showTokens = ready && config.showTokenUsage && usage.data !== null;
  const narrow = width < 400 && showTokens && showProxy;
  const entries: Entry[] = [];
  const failed = t("tower.summaryFailed");
  const loading = t("loading");

  if (showTokens) {
    const today = usage.data?.today;
    entries.push({
      id: "usage", title: t("tower.todayUsage"),
      label: narrow ? t("tower.tokenShort") : t("tower.tokenLabel"),
      value: usage.isError ? failed : today ? tokens(today.totalTokens) : loading,
      hint: !usage.isError && today ? t("tower.requestCount", { count: today.requests }) : undefined,
      color: usage.isError ? colors.statusWarning : undefined, pending: usage.isLoading,
    });
  }
  const now = Date.now();
  const { reading, pinnedCard, balance, missingPin } = quotas;
  const pin = config.pinnedQuota;
  const partial = quotas.error || quotas.needsFeed;
  const quotaLabel = pin ? pinnedCard?.name || pinnedCard?.quota.label
    || config.quotaLayout.find(card => card.key === pin.key)?.name || t("tower.pinnedQuota")
    : reading ? (compact ? t("tower.lowestShort") : t("tower.quotaLabel"))
    : t("tower.subscriptions");
  entries.push({
    id: "quota", title: pin ? t("tower.pinnedQuota") + " · " + quotaLabel
      : reading ? t("tower.subscriptions") + " · " + quotaLabel : quotaLabel,
    label: quotaLabel, warning: partial && (reading || balance) ? t("tower.summaryPartial") : undefined,
    value: quotas.query.isLoading ? loading : quotas.query.isError || missingPin ? failed
      : reading ? Math.round(reading.remaining * 10) / 10 + "%"
      : balance ? [balance.remaining?.toLocaleString(), balance.unit].filter(Boolean).join(" ")
      : partial ? failed : quotas.cards.length ? String(quotas.cards.length) : t("tower.summaryEmpty"),
    hint: pin ? reading?.label || pin.window || balance?.label
      : reading ? [reading.name, reading.label].filter(Boolean).join(" · ") : undefined,
    color: reading && reading.remaining <= 10 ? colors.statusDanger
      : missingPin || partial || (reading && reading.remaining <= 25) ? colors.statusWarning : undefined,
    pending: quotas.query.isLoading,
  });
  if (showProxy) {
    const routes = !proxy.isError && proxy.data?.status === "available" ? proxy.data.routes : null;
    const { connections, nodes, readings, blocked, slow } = proxySummary(routes ?? [], now);
    const issue = blocked ? t("tower.summaryBlocked") : slow ? t("tower.summarySlow") : undefined;
    const inline = nodes > 0 && nodes <= 2;
    const visible = inline ? readings.map(({ name, ms }) => ({
      name,
      delay: ms === undefined ? t("tower.proxyUntested") : ms === 0 ? t("tower.proxyTimeout") : ms + " ms",
      color: ms === undefined ? colors.foregroundMuted : ms === 0 || ms > 400 ? colors.statusDanger
        : ms > 200 ? colors.statusWarning : colors.statusSuccess,
    })) : undefined;
    entries.push({
      id: "proxy", title: t("tower.proxyTitle"), label: t(narrow ? "tower.proxyShort" : "tower.proxyLabel"),
      value: proxy.isLoading ? loading : !routes ? failed : inline ? String(connections) : issue ?? String(connections),
      hint: visible ? [issue, ...visible.map(node => node.name + " " + node.delay)].filter(Boolean).join(" · ")
        : nodes ? t("tower.nodeCount", { count: nodes }) : undefined,
      color: blocked ? colors.statusDanger : slow || (!proxy.isLoading && !routes) ? colors.statusWarning : undefined,
      nodes: visible, pending: proxy.isLoading,
    });
  }

  // Keep the editor mounted while a name or an order is being changed.
  const editing = ready && quotas.editing === settings.revision;
  const active = editing ? "quota" : entries.find(entry => entry.id === panel)?.id;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 12, backgroundColor: colors.surface1, padding: 4 }}>
        {entries.map(({ id, title, value, label, hint, color, pending, nodes, warning }, index) => {
          const expanded = active === id;
          const pinned = id === "quota" && !!pin;
          const stacked = !!nodes && proxyWidth < 220;
          const tight = stacked && nodes.length === 2;
          const labelColor = expanded ? colors.accent : colors.foregroundMuted;
          const valueColor = pending ? colors.foregroundMuted : color ?? colors.foreground;
          const valueSize = pending || value.length > 7 ? 13 : compact ? 16 : 18;
          const flex = id === "proxy" ? (compact ? 1.28 : 1.53) : id === "quota" ? 1.1 : 1;
          return (
            <View key={id} style={{ flex, minWidth: 0,
              paddingLeft: index ? 4 : 0, marginLeft: index ? 4 : 0, borderLeftWidth: index ? 1 : 0, borderColor: colors.border }}>
              <Pressable accessibilityRole="button" accessibilityLabel={[title, value, hint, warning].filter(Boolean).join(" · ")}
                aria-expanded={expanded} aria-busy={!!pending} disabled={editing}
                onLayout={id === "proxy" ? e => setProxyWidth(e.nativeEvent.layout.width) : undefined}
                onPress={() => setPanel(expanded ? null : id)}
                style={({ pressed }) => ({ borderRadius: 8, gap: 4, paddingHorizontal: narrow ? 4 : compact ? 8 : 14,
                  minHeight: compact ? 56 : 60, paddingVertical: tight ? 3 : 6, justifyContent: "center",
                  backgroundColor: pressed || expanded ? colors.surface2 : undefined })}>
                <View style={{ flexDirection: stacked ? "column" : "row", alignItems: "stretch", justifyContent: "space-between", gap: tight ? 2 : stacked ? 4 : 14 }}>
                  <View style={{ gap: 4, flex: !nodes ? 1 : undefined, minWidth: 0 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                      {pinned && <Icon name="Pin" size={13} color={colors.accent} />}
                      <Text numberOfLines={1} style={{ flex: !nodes || stacked ? 1 : undefined,
                        color: labelColor, lineHeight: 15, fontSize: 12, fontWeight: "500" }}>{label}</Text>
                      {warning && <Text numberOfLines={1} style={{ fontSize: 12, color: colors.statusWarning }}>
                        {compact ? "!" : warning}
                      </Text>}
                      {!nodes && !(pinned && narrow) && (!narrow || width >= 330 || id !== "usage") && <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={labelColor} />}
                      {stacked && <Text numberOfLines={1} style={{ color: valueColor, lineHeight: 15, fontSize: 13, fontWeight: "600" }}>{value}</Text>}
                    </View>
                    {!stacked && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text numberOfLines={1} style={{ color: valueColor, fontWeight: "600", fontSize: valueSize,
                        flexShrink: 1, fontVariant: ["tabular-nums"] }}>{value}</Text>
                      {hint && !nodes && (pinned || !compact || (id === "quota" && (width > 460 || entries.length < 3))) ?
                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: colors.foregroundMuted }}>{hint}</Text> : null}
                    </View>}
                  </View>
                  {nodes && <View style={{ flexShrink: 1, minWidth: 0, justifyContent: "center", gap: tight ? 1 : 4 }}>
                    {nodes.map(node => (
                      <View key={node.name} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: stacked ? 4 : 12 }}>
                        <Text numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1, color: colors.foreground, lineHeight: 15, fontSize: stacked ? 11 : 12 }}>{node.name}</Text>
                        <Text numberOfLines={1} style={{ flexShrink: 0, color: node.color, lineHeight: 15, fontSize: stacked ? 11 : 12, fontWeight: "600",
                          fontVariant: ["tabular-nums"] }}>{node.delay}</Text>
                      </View>
                    ))}
                  </View>}
                </View>
              </Pressable>
            </View>
          );
        })}
      </View>
      {active === "usage" && <TokenOverview colors={colors} host={host} compact={compact} query={usage} />}
      {active === "quota" && <SubscriptionQuotas colors={colors} config={config} settings={settings} compact={compact}
        state={quotas} focusKey={pin?.key ?? (reading && reading.remaining <= 25 ? reading.key : undefined)} />}
      {active === "proxy" && <ProxyIndicator key={config.proxyPort} hostLabel={host.label || host.id}
        colors={colors} port={config.proxyPort} query={proxy} />}
    </View>
  );
}
