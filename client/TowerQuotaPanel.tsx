import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useTranslation } from "@getpaseo/plugin/client";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { AgentNode, DashboardAgent } from "../shared/agent-tree";
import type { TowerQuota } from "../shared/tower-usage";
import type { useTowerUsage } from "./TowerAgentDetails";
import { messages } from "./i18n";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type Focus = { source: "native"; provider: string } | { source: "magpie" };
type Usage = ReturnType<typeof useTowerUsage>;

export function useQuotaPanel(usage: Usage) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<Focus | null>(null);
  const select = (next: Focus | null) => {
    setFocus(next);
    if (next) setOpen(true);
  };
  const matches = (agent: DashboardAgent) => {
    if (!open || !focus || agent.subagent || agent.archivedAt) return false;
    return focus.source === "magpie" ? usage.sessions.has(agent.id) : agent.provider === focus.provider;
  };
  return {
    open, setOpen, focus, select, matches,
    showAgent: (node: AgentNode) => select(usage.sessions.has(node.agent.id)
      ? { source: "magpie" }
      : { source: "native", provider: node.agent.provider }),
  };
}

export type QuotaPanelState = ReturnType<typeof useQuotaPanel>;

export function QuotaToggle({ panel, colors }: { panel: QuotaPanelState; colors: Colors }) {
  const { t } = useTranslation(messages);
  return (
    <QuotaButton colors={colors} title={t("tower.quotaTitle")} selected={panel.open} run={() => panel.setOpen(!panel.open)} />
  );
}

function QuotaButton({ colors, title, run, selected }: { colors: Colors; title: string; run: () => void; selected?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={run}
      style={{ alignSelf: "flex-start", maxWidth: "100%", flexShrink: 1, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: selected ? colors.accent : colors.border, backgroundColor: colors.surface1 }}>
      <Text numberOfLines={1} style={{ color: selected ? colors.accent : colors.foreground, fontSize: 12, fontWeight: "600" }}>{title}</Text>
    </Pressable>
  );
}

function QuotaCard({ quota, colors, children }: { quota: TowerQuota; colors: Colors; children?: ReactNode }) {
  const { t } = useTranslation(messages);
  const date = (text: string) => new Date(text).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  return (
    <View style={{ flexBasis: 210, flexGrow: 1, minWidth: 0, maxWidth: 360, padding: 10, gap: 7, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface1 }}>
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "700" }}>{quota.label}</Text>
      {quota.plan || quota.account ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{[quota.plan, quota.account].filter(Boolean).join(" · ")}</Text>
      ) : null}
      {quota.status !== "available" ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.usageUnavailable")}</Text> : null}
      {quota.windows.map((usageWindow, i) => {
        const remaining = usageWindow.remainingPct;
        const exhausted = !usageWindow.unlimited && remaining === 0;
        const level = exhausted ? colors.statusDanger : remaining !== null && remaining <= 20 ? colors.statusWarning : colors.accent;
        const value = usageWindow.unlimited ? t("tower.unlimited")
          : exhausted && usageWindow.resetsAt ? t("tower.quotaExhausted", { time: date(usageWindow.resetsAt) })
            : remaining === null ? t("tower.metricUnknown") : t("tower.remaining", { pct: Math.round(remaining * 10) / 10 });
        return (
          <View key={i} style={{ gap: 3 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 4 }}>
              {usageWindow.label ? <Text style={{ color: colors.foreground, fontSize: 11 }}>{usageWindow.label}</Text> : null}
              <Text style={{ color: exhausted ? level : colors.foregroundMuted, fontSize: 11 }}>{value}</Text>
            </View>
            {remaining !== null && !usageWindow.unlimited ? (
              <View accessibilityRole="progressbar" accessibilityLabel={usageWindow.label}
                accessibilityValue={{ min: 0, max: 100, now: Math.round(remaining), text: value }}
                style={{ height: 5, borderRadius: 3, backgroundColor: colors.surface2, overflow: "hidden" }}>
                <View style={{ width: `${remaining}%`, height: 5, backgroundColor: level }} />
              </View>
            ) : null}
            {usageWindow.resetsAt && !exhausted ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.resetsAt", { time: date(usageWindow.resetsAt) })}</Text>
            ) : null}
            {usageWindow.runsOutAt && !exhausted ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.runsOut", { time: date(usageWindow.runsOutAt) })}</Text>
            ) : null}
          </View>
        );
      })}
      {quota.balances.map((balance, i) => (
        <Text key={i} style={{ color: colors.foreground, fontSize: 11 }}>
          {[balance.label, balance.remaining === null ? t("tower.metricUnknown") : t("tower.balanceRemaining", {
            amount: balance.remaining.toLocaleString(),
            unit: balance.unit,
          })].filter(Boolean).join(" · ")}
        </Text>
      ))}
      {quota.fetchedAt ? <Text style={{ color: colors.foregroundMuted, fontSize: 10 }}>{t("tower.asOf", { time: date(quota.fetchedAt) })}</Text> : null}
      {children}
    </View>
  );
}

const PREVIEW_COUNT = 6;

export function TowerQuotaPanel({ panel, usage, colors, agents, onOpenAgent, onReveal }: {
  panel: QuotaPanelState;
  usage: Usage;
  colors: Colors;
  agents: readonly DashboardAgent[];
  onOpenAgent?: (id: string) => void;
  onReveal: () => void;
}) {
  const { t } = useTranslation(messages);
  const [showAll, setShowAll] = useState(false);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const result = usage.query.data;
  if (!panel.open) return null;

  const linked = agents.filter(panel.matches);
  const select = (focus: Focus) => {
    panel.select(focus);
    setShowAllSessions(false);
    onReveal();
  };
  const native = result?.native.quotas ?? [];
  const magpie = result?.magpie.quotas ?? [];
  const limited = (quotas: TowerQuota[]) => showAll ? quotas : quotas.slice(0, PREVIEW_COUNT);
  const hint = { color: colors.foregroundMuted, fontSize: 12 };
  const heading = { color: colors.foreground, fontSize: 14, fontWeight: "700" as const };
  return (
    <View style={{ padding: 12, gap: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={heading}>{t("tower.quotaTitle")}</Text>
        <QuotaButton colors={colors} title={t("tower.close")} run={() => panel.setOpen(false)} />
      </View>
      {usage.query.isLoading ? <Text style={hint}>{t("loading")}</Text> : null}
      {usage.query.isError ? <Text accessibilityRole="alert" style={hint}>{t("tower.usageUnavailable")}</Text> : null}
      {result ? (
        <>
          <Text style={heading}>{t("tower.nativeUsage")}</Text>
          {native.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 8 }}>
              {limited(native).map((quota) => (
                <QuotaCard key={quota.id} quota={quota} colors={colors}>
                  <QuotaButton colors={colors} title={t("tower.highlight")}
                    selected={panel.focus?.source === "native" && panel.focus.provider === quota.provider}
                    run={() => select({ source: "native", provider: quota.provider })} />
                </QuotaCard>
              ))}
            </View>
          ) : <Text style={hint}>{t(result.native.status === "error" ? "tower.usageUnavailable" : "tower.quotaEmpty")}</Text>}
          {usage.config.magpieEnabled ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <Text style={heading}>{t("tower.magpieOnline")}</Text>
                {result.magpie.sessionCount !== null ? <Text style={hint}>{t("tower.sessions", { count: result.magpie.sessionCount })}</Text> : null}
                {result.magpie.status === "partial" || result.magpie.status === "ready" ? (
                  <QuotaButton colors={colors} title={t("tower.linkedSessions")} selected={panel.focus?.source === "magpie"}
                    run={() => select({ source: "magpie" })} />
                ) : null}
              </View>
              {result.magpie.status === "offline" ? <Text style={hint}>{t("tower.magpieOffline")}</Text> : null}
              {result.magpie.status === "partial" ? <Text style={hint}>{t("tower.magpiePartial")}</Text> : null}
              {magpie.length ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 8 }}>
                  {limited(magpie).map((quota) => <QuotaCard key={quota.id} quota={quota} colors={colors} />)}
                </View>
              ) : result.magpie.status === "ready" ? <Text style={hint}>{t("tower.quotaEmpty")}</Text> : null}
            </>
          ) : null}
          {native.length > PREVIEW_COUNT || magpie.length > PREVIEW_COUNT ? (
            <QuotaButton colors={colors} title={t(showAll ? "tower.showLess" : "tower.showAll")} run={() => setShowAll(!showAll)} />
          ) : null}
        </>
      ) : null}
      {panel.focus ? (
        <View style={{ gap: 7, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <Text style={heading}>{t(panel.focus.source === "magpie" ? "tower.linkedSessions" : "tower.providerSessions")}</Text>
            <QuotaButton colors={colors} title={t("tower.clearHighlight")} run={() => panel.select(null)} />
          </View>
          {linked.length ? (showAllSessions ? linked : linked.slice(0, PREVIEW_COUNT)).map((agent) => {
            const calls = usage.sessions.get(agent.id)?.calls;
            const title = agent.title?.trim() || agent.model || agent.provider;
            return (
              <View key={agent.id} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                {onOpenAgent ? <QuotaButton colors={colors} title={title} run={() => onOpenAgent(agent.id)} />
                  : <Text numberOfLines={1} style={hint}>{title}</Text>}
                {panel.focus?.source === "magpie" && calls !== undefined ? <Text style={hint}>{t("tower.calls", { count: calls })}</Text> : null}
              </View>
            );
          }) : <Text style={hint}>{t("tower.noLinkedSessions")}</Text>}
          {linked.length > PREVIEW_COUNT ? (
            <QuotaButton colors={colors} title={t(showAllSessions ? "tower.showLess" : "tower.showAll")}
              run={() => setShowAllSessions(!showAllSessions)} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
