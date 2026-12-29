import type { PluginScreenProps, useSettings } from "@getpaseo/plugin/client";
import { useState } from "react";
import { View } from "react-native";
import { proxySummary } from "../shared/tower-proxy";
import { formatQuotaBalance } from "../shared/quota-layout";
import type { TowerSettings, towerSettings } from "../shared/tower-settings";
import { SummaryTile, type Entry } from "./DashboardMetrics";
import { useTowerTranslation } from "./i18n";
import { ProxyIndicator, useProxyStatus } from "./ProxyIndicator";
import { SubscriptionQuotas, useSubscriptionQuotas } from "./SubscriptionQuotas";
import { TokenOverview, tokens, useTokenSummary } from "./TokenOverview";

type Section = Entry["id"];

function clockTime(date: Date) {
  return [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
}

function resetTime(timestamp: string | null | undefined, now: number) {
  if (!timestamp) return;
  const reset = new Date(timestamp);
  if (!Number.isFinite(reset.getTime()) || reset.getTime() <= now) return;
  const today = reset.toDateString() === new Date(now).toDateString();
  const time = clockTime(reset);
  return today ? time : reset.toLocaleDateString([], { month: "numeric", day: "numeric" }) + " " + time;
}

const pct = (remaining: number) => Math.round(remaining * 10) / 10;
const describe = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ");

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
    const summary = usage.isError ? undefined : usage.data ?? undefined;
    const today = summary?.today;
    const value = usage.isError ? failed : today ? tokens(today.totalTokens) : loading;
    const hint = today ? t("tower.requestCount", { count: today.requests }) : undefined;
    entries.push({
      id: "usage", label: t(narrow ? "tower.tokenShort" : "tower.tokenLabel"), value, hint, summary,
      title: describe(t("tower.todayUsage"), value, hint,
        today?.cacheHitPercent != null ? t("tower.cacheRate") + " " + today.cacheHitPercent + "%" : undefined,
        summary && t("tower.weekUsage") + " " + tokens(summary.week.totalTokens)),
      color: usage.isError ? colors.statusWarning : undefined, pending: usage.isLoading,
    });
  }
  const now = Date.now();
  const { reading, companion, pinnedCard, balance, missingPin } = quotas;
  const pin = config.pinnedQuota;
  const partial = quotas.error || quotas.needsFeed;
  const quotaLabel = pin ? pinnedCard?.name || pinnedCard?.quota.label
    || config.quotaLayout.find(card => card.key === pin.key)?.name || t("tower.pinnedQuota")
    : reading ? (compact ? t("tower.lowestShort") : t("tower.quotaLabel"))
    : t("tower.subscriptions");
  const quotaValue = quotas.query.isLoading ? loading : quotas.query.isError || missingPin ? failed
    : reading ? pct(reading.remaining) + "%"
    : balance?.remaining != null ? formatQuotaBalance(balance.remaining, balance.unit)
    : partial ? failed : quotas.cards.length ? String(quotas.cards.length) : t("tower.summaryEmpty");
  const hint = pin ? reading?.label || pin.window || balance?.label : reading && describe(reading.name, reading.label);
  const time = resetTime(reading?.resetsAt, now);
  const reset = time && t("tower.resetsAt", { time });
  const scope = reading?.label.slice(0, reading.label.lastIndexOf("·") + 1);
  const other = companion ? {
    label: scope && companion.label.startsWith(scope) ? companion.label.slice(scope.length).trim() : companion.label,
    value: t("tower.remaining", { pct: pct(companion.remaining) }),
  } : undefined;
  const warning = partial && (reading || balance) ? t("tower.summaryPartial") : undefined;
  entries.push({
    id: "quota", pinned: !!pin, value: quotaValue, label: quotaLabel, hint, warning,
    title: describe(pin ? t("tower.pinnedQuota") : reading ? t("tower.subscriptions") : undefined,
      quotaLabel, quotaValue, hint, reset, other && other.label + " " + other.value, warning),
    remaining: reading?.remaining, reset, companion: other,
    color: reading && reading.remaining <= 10 ? colors.statusDanger
      : missingPin || partial || (reading && reading.remaining <= 25) ? colors.statusWarning : undefined,
    pending: quotas.query.isLoading,
  });
  if (showProxy) {
    const routes = !proxy.isError && proxy.data?.status === "available" ? proxy.data.routes : null;
    const { connections, nodes, readings, blocked, slow, serviceCount } = proxySummary(routes ?? [], now);
    const issue = blocked ? t("tower.summaryBlocked") : slow ? t("tower.summarySlow") : undefined;
    const visible = nodes > 0 && nodes <= 2 ? readings.map(node => ({
      ...node,
      delay: node.ms === undefined ? t("tower.proxyUntested") : node.ms === 0 ? t("tower.proxyTimeout") : node.ms + " ms",
      color: node.ms === undefined ? colors.foregroundMuted : node.ms === 0 || node.ms > 400 ? colors.statusDanger
        : node.ms > 200 ? colors.statusWarning : colors.statusSuccess,
    })) : undefined;
    const services = serviceCount ? t("tower.activeServices", { count: serviceCount }) : undefined;
    const latency = readings.flatMap(({ ms }) => ms ? [ms] : []);
    const range = latency.length ? [...new Set([Math.min(...latency), Math.max(...latency)])].join("–") + " ms" : undefined;
    const measuredAt = nodes === 1 && readings[0].measuredAt !== undefined
      ? t("tower.measuredAt", { time: clockTime(new Date(readings[0].measuredAt)) }) : undefined;
    const detail = nodes ? range ? t("tower.latency", { value: range }) : t(blocked ? "tower.proxyTimeout" : "tower.proxyUntested") : routes?.length
      ? [...new Set(routes.map(r => r.node || t("tower.proxyUnknown")))].join(" · ") : undefined;
    const value = proxy.isLoading ? loading : !routes ? failed : String(connections);
    const nodeCount = nodes > 2 ? t("tower.nodeCount", { count: nodes }) : undefined;
    entries.push({
      id: "proxy", label: t(narrow ? "tower.proxyShort" : "tower.proxyLabel"),
      title: describe(t("tower.proxyTitle"), value, services, nodeCount, issue, measuredAt,
        visible ? visible.map(n => describe(n.name, n.delay, ...n.services.map(s => s.label + " ×" + s.count))).join(" · ") : detail),
      value, hint: nodeCount, warning: visible && !blocked ? undefined : issue, services, detail, measuredAt,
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
        {entries.map((item, index) => (
          <SummaryTile key={item.id} item={item} colors={colors} expanded={active === item.id} disabled={editing}
            compact={compact} narrow={narrow} first={index === 0} toggle={() => setPanel(active === item.id ? null : item.id)} />
        ))}
      </View>
      {active === "usage" && <TokenOverview colors={colors} host={host} compact={compact} query={usage} />}
      {active === "quota" && <SubscriptionQuotas colors={colors} config={config} settings={settings} compact={compact}
        state={quotas} focusKey={pin?.key ?? (reading && reading.remaining <= 25 ? reading.key : undefined)} />}
      {active === "proxy" && <ProxyIndicator key={config.proxyPort} hostLabel={host.label || host.id}
        colors={colors} port={config.proxyPort} query={proxy} />}
    </View>
  );
}
