import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View, type ScrollView as NativeScrollView } from "react-native";
import { allDashboardCards, arrangeQuotas, companionQuotaWindow, formatQuotaBalance, lowestQuotaWindow, quotaSummary, withQuotaLayout, withQuotaPin } from "../shared/quota-layout";
import { towerSettings, type TowerSettings } from "../shared/tower-settings";
import { towerSubscriptionsRpc, type TowerQuota, type TowerSubscriptions } from "../shared/tower-usage";
import { useTowerTranslation } from "./i18n";
import { QuotaSourceOptions, sourceLabels } from "./TowerSettings";

type Colors = PluginScreenProps["theme"]["colors"];

function sourceFailed(data: TowerSubscriptions) {
  return [data.native, data.magpie, data.external].some(source => source.status === "error");
}

function quotaIssue(quota: TowerQuota) {
  if (quota.status === "available") return null;
  if (quota.issue === "signIn") return "tower.quotaSignIn";
  if (quota.issue === "inactive") return "tower.quotaInactive";
  return quota.status === "error" ? "tower.quotaReadFailed" : "tower.quotaNoReading";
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
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("tower.cardVisibilityHint")}</Text>
      {draft.map(({ key, quota, source, name, hidden }, index) => (
        <View key={key} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexBasis: 220, flexGrow: 1, gap: 8 }}>
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !hidden, disabled: saving }}
              accessibilityLabel={[t("tower.showCard"), name || quota.label, index + 1].join(" · ")}
              disabled={saving} onPress={() => setDraft(items => items.map(item =>
                item.key === key ? { ...item, hidden: !item.hidden } : item))}
              style={{ minHeight: 40, minWidth: 40, alignItems: "center", justifyContent: "center" }}>
              <Icon name={hidden ? "Square" : "SquareCheck"} size={20} color={hidden ? colors.foregroundMuted : colors.accent} />
            </Pressable>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: hidden ? colors.foregroundMuted : colors.foreground, fontSize: 12 }}>
                {[quota.label, showNames ? quota.accountName ?? quota.account : quota.account, quota.sources?.join(" + ") ?? source].filter(Boolean).join(" · ")}
              </Text>
              {quotaIssue(quota) && <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t(quotaIssue(quota)!)}</Text>}
            </View>
          </View>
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

function QuotaCard({ quota, source, showAccountNames, colors, width, language, pin, setPin, saving, expanded, toggleAll }: {
  quota: TowerQuota;
  source: string;
  showAccountNames: boolean;
  colors: Colors;
  width: number;
  language: TowerSettings["language"];
  pin: TowerSettings["pinnedQuota"];
  setPin: (pinned: boolean, period?: string) => void;
  saving: boolean;
  expanded: boolean;
  toggleAll: () => void;
}) {
  const { t } = useTowerTranslation();
  const formatTime = (value: string) => new Date(value).toLocaleString(language === "auto" ? undefined : language, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const now = Date.now();
  const hiddenMinimum = lowestQuotaWindow(quota, now, 2)?.remaining ?? 100;
  const showWarning = !expanded && quota.status === "available" && hiddenMinimum <= 25;
  const account = showAccountNames ? quota.accountName ?? quota.account : quota.account;
  const caption = [quota.plan, account].filter(Boolean).join(" · ");
  const muted = { color: colors.foregroundMuted, fontSize: 11 };
  const issue = quotaIssue(quota);
  const canPin = pin || quota.windows.some(w => !w.unlimited) || (!quota.windows.length && quota.balances.length > 0);
  const periods = pin ? [...new Set(quota.windows.filter(w => !w.unlimited && w.label).map(w => w.label))] : [];
  if (pin?.window && !periods.includes(pin.window)) periods.push(pin.window);
  return (
    <View style={{ width, flexShrink: 0, padding: 12, gap: 12, borderWidth: 1, borderRadius: 12,
      borderColor: pin ? colors.accent : colors.border, backgroundColor: colors.surface1 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }} numberOfLines={2}>{quota.label}</Text>
          {caption ? <Text style={muted} numberOfLines={2}>{caption}</Text> : null}
        </View>
        <Text style={{ ...muted, alignSelf: "center" }}>{quota.sources?.join(" + ") ?? source}</Text>
        {canPin ? (
          <Pressable accessibilityRole="button" disabled={saving} hitSlop={4}
            accessibilityLabel={[t(pin ? "tower.unpinQuota" : "tower.pinQuota"), quota.label, account].filter(Boolean).join(" · ")}
            accessibilityState={{ selected: !!pin, disabled: saving }} aria-selected={!!pin}
            onPress={() => setPin(!pin)}
            style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center",
              backgroundColor: pin ? colors.accent : pressed ? colors.surface2 : undefined, opacity: saving ? 0.5 : 1 })}>
            <Icon name="Pin" size={16} color={pin ? colors.accentForeground : colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
      {issue && <Text style={{ color: quota.status === "error" ? colors.statusWarning : colors.foregroundMuted, fontSize: 13 }}>{t(issue)}</Text>}
      {!issue && quota.windows.slice(0, expanded ? undefined : 2).map((entry, index) => {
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
      {!issue && quota.balances.map((balance, index) => (
        <View key={index} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 4 }}>
          <Text style={{ color: colors.foreground, fontSize: 12 }}>{balance.label || t("tower.quotaBalance")}</Text>
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "700" }}>
            {balance.remaining === null ? t("tower.metricUnknown") : formatQuotaBalance(balance.remaining, balance.unit)}
          </Text>
        </View>
      ))}
      {pin && (periods.length > 1 || pin.window) ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={t("tower.pinPeriod")}
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
          <Text style={muted}>{t("tower.pinPeriod")}</Text>
          {[undefined, ...periods].map(period => {
            const selected = pin.window === period;
            const label = period ?? t("tower.pinLowest");
            return (
              <Pressable key={period ?? ""} accessibilityRole="radio" aria-checked={selected}
                accessibilityLabel={t("tower.pinPeriod") + " · " + label} disabled={saving} hitSlop={2}
                onPress={() => { if (!selected) setPin(true, period); }}
                style={{ paddingHorizontal: 9, minHeight: 30, maxWidth: "100%", justifyContent: "center",
                  borderRadius: 7, backgroundColor: selected ? colors.accent : colors.surface2 }}>
                <Text style={{ color: selected ? colors.accentForeground : colors.foreground, fontSize: 12 }}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: "auto" }}>
        {quota.fetchedAt ? <Text style={{ ...muted, flexGrow: 1 }}>{t("tower.asOf", { time: formatTime(quota.fetchedAt) })}</Text> : null}
        {!issue && quota.windows.length > 2 ? <Pressable accessibilityRole="button" hitSlop={6} aria-expanded={expanded}
          onPress={toggleAll}>
          <Text style={{ color: showWarning ? hiddenMinimum <= 10 ? colors.statusDanger : colors.statusWarning : colors.accent, fontSize: 12 }}>
            {showWarning ? `${t("tower.remaining", { pct: Math.round(hiddenMinimum * 10) / 10 })} · ` : ""}
            {expanded ? t("tower.showLess") : `${t("tower.showAll")} (${quota.windows.length})`}
          </Text>
        </Pressable> : null}
      </View>
    </View>
  );
}

type Settings = ReturnType<typeof useSettings<typeof towerSettings.schema>>;

export function useSubscriptionQuotas(hostId: string, config: TowerSettings, settings: Settings) {
  const { t } = useTowerTranslation();
  const read = useRpc(towerSubscriptionsRpc);
  const [editing, setEditing] = useState<string | null>(null);
  const refreshing = useRef<{ hostId: string; revision: string } | null>(null);
  const revision = settings.status === "ready" ? settings.revision : null;
  const manualRefresh = () => refreshing.current?.hostId === hostId && refreshing.current.revision === revision;
  const query = useQuery({
    queryKey: ["agent-tower", "subscriptions", hostId, revision],
    queryFn: async () => {
      const result = await read(manualRefresh() ? { forceRefresh: true } : {});
      if (sourceFailed(result) && ![result.native, result.magpie, result.external].some(source => source.quotas.length)) {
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
  const allCards = data ? allDashboardCards(data, config.quotaLayout, t("tower.externalLabel")) : [];
  const cards = allCards.filter(card => !card.hidden);
  const needsFeed = config.quotaSource === "external" && !config.externalQuotaFeed;
  const error = query.isError || (data && sourceFailed(data)) || cards.some(card => card.quota.status === "error");
  const pin = config.pinnedQuota;
  const pinnedCard = pin && cards.find(card => card.key === pin.key);
  const now = Date.now();
  const reading = query.isError ? undefined : quotaSummary(cards, now, pin)[0];
  const current = reading && cards.find(card => card.key === reading.key);
  const companion = current && companionQuotaWindow(current.quota, reading.label, now);
  const balance = !query.isError && !pin?.window && pinnedCard?.quota.status === "available" && !pinnedCard.quota.windows.length
    ? pinnedCard.quota.balances.find(item => item.remaining !== null) : undefined;
  const missingPin = !!pin && !query.isLoading && !reading && !balance;
  return { query, data, allCards, cards, needsFeed, error, editing, setEditing, revision, refresh, refreshDisabled,
    pinnedCard, reading, companion, balance, missingPin };
}

export function SubscriptionQuotas({ config, settings, colors, compact, state, focusKey }: {
  config: TowerSettings;
  settings: Settings;
  colors: Colors;
  compact: boolean;
  state: ReturnType<typeof useSubscriptionQuotas>;
  focusKey?: string;
}) {
  const { t } = useTowerTranslation();
  const [width, setWidth] = useState(0);
  const [showSources, setShowSources] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const toggleAll = () => setExpanded(current => !current);
  const { query, data, cards, needsFeed, error, editing, setEditing, revision, refresh, refreshDisabled } = state;
  const slots = Math.max(1, Math.min(cards.length, Math.floor((width + 12) / 288)));
  const peek = cards.length > slots && slots === 1 && width >= 324 ? 28 : 0;
  const cardWidth = width ? Math.min(440, Math.floor((width + 12) / slots) - 12 - peek) : compact ? 300 : 316;
  const scroller = useRef<NativeScrollView>(null);
  const positioned = useRef(false);
  const focusIndex = cards.findIndex(card => card.key === focusKey);
  useEffect(() => {
    if (!cards.length) positioned.current = false;
    if (positioned.current || !width || !cards.length || !scroller.current) return;
    if (focusIndex < slots) {
      positioned.current = true;
      return;
    }
    // Reveal the pinned or low card on first open without changing the stored order or
    // interrupting a user who has scrolled elsewhere during the next refresh.
    const frame = requestAnimationFrame(() => {
      scroller.current?.scrollTo({ x: focusIndex * (cardWidth + 12), animated: false });
      positioned.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusIndex, width, cards.length, slots, cardWidth]);
  const pinDisabled = settings.status !== "ready" || settings.saving || editing === revision;
  const savePin = (pinnedQuota?: TowerSettings["pinnedQuota"]) => {
    if (settings.status !== "ready" || pinDisabled) return;
    void settings.save(withQuotaPin(config, pinnedQuota, data?.layoutSeed), settings.revision);
  };
  const quotaCards = cards.map(({ key, name, quota, source }) =>
    <QuotaCard key={key} quota={name ? { ...quota, label: name } : quota} source={source} showAccountNames={config.showAccountNames}
      expanded={expanded} toggleAll={toggleAll}
      pin={key === config.pinnedQuota?.key ? config.pinnedQuota : undefined} saving={pinDisabled}
      setPin={(enabled, window) => savePin(enabled ? { key, window } : undefined)}
      colors={colors} width={cardWidth} language={config.language} />,
  );
  return (
    <View style={{ gap: 8 }} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%" }}>
          <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16, fontWeight: "700" }}>
            {t("tower.subscriptions")}
          </Text>
          <Pressable accessibilityRole="button" disabled={settings.status !== "ready" || settings.saving || editing === revision}
            aria-expanded={showSources} accessibilityLabel={t("tower.quotaSource")}
            onPress={() => setShowSources(value => !value)}
            style={{ flexShrink: 1, flexDirection: "row", gap: 4, alignItems: "center", paddingHorizontal: compact ? 0 : 8, minHeight: 40 }}>
            <Text style={{ fontSize: 12, color: colors.foregroundMuted, flexShrink: 1 }}>{t(sourceLabels[config.quotaSource])}</Text>
            <Icon name={showSources ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
          </Pressable>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
          {settings.status === "ready" && editing !== settings.revision && !settings.saving && (
            <Pressable accessibilityRole="button" accessibilityLabel={config.showAccountNames ? t("tower.hideAccountNames") : t("tower.showAccountNames")}
              onPress={() => void settings.save({ ...config, showAccountNames: !config.showAccountNames }, settings.revision)}
              style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
              <Icon name={config.showAccountNames ? "eye" : "eye-off"} size={16} color={colors.foregroundMuted} />
            </Pressable>
          )}
          <Pressable accessibilityRole="button" accessibilityLabel={t("tower.refreshQuotas")} disabled={refreshDisabled}
            aria-disabled={refreshDisabled} aria-busy={query.isFetching} onPress={refresh}
            style={{ minWidth: 40, minHeight: 40, justifyContent: "center", alignItems: "center", flexDirection: "row", gap: 6 }}>
            <Icon name="RefreshCw" size={15} color={refreshDisabled ? colors.foregroundMuted : colors.accent} />
            {!compact && <Text style={{ color: refreshDisabled ? colors.foregroundMuted : colors.accent, fontSize: 12 }}>
              {t(query.isFetching ? "tower.refreshingQuotas" : "tower.refreshQuotas")}
            </Text>}
          </Pressable>
          {state.allCards.length > 0 && settings.status === "ready" && editing !== settings.revision && (
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={() => { setShowSources(false); setEditing(settings.revision); }}
              style={{ minHeight: 40, paddingHorizontal: compact ? 2 : 12, justifyContent: "center" }}>
              <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>{t("tower.editCards")}</Text>
            </Pressable>
          )}
        </View>
      </View>
      {showSources && <QuotaSourceOptions current={config.quotaSource} colors={colors}
        disabled={settings.status !== "ready" || settings.saving || editing === settings.revision}
        change={quotaSource => {
          setShowSources(false);
          if (settings.status === "ready" && quotaSource !== config.quotaSource) {
            void settings.save({ ...config, quotaSource }, settings.revision);
          }
        }} />}
      {state.missingPin && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.statusWarning, fontSize: 12 }}>{t("tower.pinMissing")}</Text>
          <Pressable accessibilityRole="button" disabled={pinDisabled} onPress={() => savePin()}
            style={{ minHeight: 36, justifyContent: "center" }}>
            <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{t("tower.pinReset")}</Text>
          </Pressable>
        </View>
      )}
      {query.isLoading || error || needsFeed || (cards.length === 0 && !state.missingPin) ? (
        <Text accessibilityLiveRegion="polite" style={{ color: error ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
          {t(needsFeed ? "tower.externalMissing" : query.isLoading ? "loading"
            : query.isError ? (cards.length ? "tower.previousReading" : "tower.quotaRefreshFailed")
            : error ? (cards.length ? "tower.quotaPartial" : "tower.quotaRefreshFailed")
            : state.allCards.length ? "tower.allCardsHidden" : "tower.quotaEmpty")}
        </Text>
      ) : null}
      {settings.status === "ready" && editing === settings.revision ? (
        <QuotaEditor cards={state.allCards} colors={colors} saving={settings.saving} cancel={() => setEditing(null)}
          showNames={config.showAccountNames} save={async (draft) => {
            const result = await settings.save(withQuotaLayout(config, draft, data?.layoutSeed), settings.revision);
            if (result) setEditing(null);
          }} />
      ) : cards.length > 0 ? (
        <ScrollView ref={scroller} horizontal contentContainerStyle={{ gap: 12, paddingBottom: 4, alignItems: expanded ? "flex-start" : "stretch" }}>
          {quotaCards}
        </ScrollView>
      ) : null}
    </View>
  );
}
