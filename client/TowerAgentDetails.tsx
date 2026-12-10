import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AgentNode } from "../shared/agent-tree";
import { defaultTowerSettings, towerSettings } from "../shared/tower-settings";
import { towerUsageRpc, type LinkedSession } from "../shared/tower-usage";
import { messages } from "./i18n";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

export function useTowerUsage(hostId: string, enabled: boolean) {
  const settings = useSettings(towerSettings);
  const config = settings.status === "ready" ? settings.values : defaultTowerSettings;
  const read = useRpc(towerUsageRpc);
  const query = useQuery({
    queryKey: ["agent-tower", "usage", hostId, config.magpieEnabled, config.magpiePort],
    queryFn: () => read({}),
    enabled: enabled && settings.status !== "loading",
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const sessions = useMemo(() => new Map(query.data?.magpie.sessions.map((session) => [session.agentId, session])), [query.data]);
  const groups = useMemo(() => new Set(query.data?.magpie.models.filter((model) => model.group).map((model) => model.id)), [query.data]);
  return { query, config, sessions, groups };
}

export function routeLabels(magpieEnabled: boolean, session: LinkedSession | undefined) {
  if (session) return { badge: "tower.routed", reason: "tower.routeConfirmed" } as const;
  if (magpieEnabled) return { badge: "tower.undetermined", reason: "tower.routeUnknown" } as const;
  return { badge: "tower.nativeUsage", reason: "tower.routeNative" } as const;
}

export function TowerAgentDetails({ node, colors, magpieEnabled, session, group, onShowQuota }: {
  node: AgentNode;
  colors: Colors;
  magpieEnabled: boolean;
  session?: LinkedSession;
  group: boolean;
  onShowQuota?: () => void;
}) {
  const { t } = useTranslation(messages);
  const [open, setOpen] = useState(false);
  const route = routeLabels(magpieEnabled, session);
  const usage = node.agent.lastUsage;
  const number = (value: number | null | undefined) => typeof value === "number" ? value.toLocaleString() : t("tower.metricUnknown");
  const hasTokens = usage?.inputTokens != null || usage?.outputTokens != null;
  const hasContext = usage?.contextWindowUsedTokens != null || usage?.contextWindowMaxTokens != null;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t(route.badge)}, ${t("tower.details")}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={{ paddingVertical: 4, paddingHorizontal: 7, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
      >
        <Text style={{ color: session ? colors.accent : colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
          {t(route.badge)} {open ? "▴" : "▾"}
        </Text>
      </Pressable>
      {open ? (
        <View style={{ gap: 4, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, maxWidth: 240 }}>
          {node.model ? <Text selectable style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
            {t(group ? "tower.routeGroup" : "tower.configuredModel", { model: node.model })}{group ? ` · ${node.model}` : ""}
          </Text> : null}
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.routeReason", { reason: t(route.reason) })}</Text>
          <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600", marginTop: 4 }}>{t("tower.lastTurn")}</Text>
          {hasTokens ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("tower.tokens", { input: number(usage?.inputTokens), output: number(usage?.outputTokens) })}
          </Text> : null}
          {hasContext ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("tower.context", { used: number(usage?.contextWindowUsedTokens), max: number(usage?.contextWindowMaxTokens) })}
          </Text> : null}
          {usage?.cachedInputTokens != null ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("tower.cachedInput", { count: usage.cachedInputTokens })}
          </Text> : null}
          {usage?.totalCostUsd != null ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("tower.cost", { amount: usage.totalCostUsd.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 6 }) })}
          </Text> : null}
          {!hasTokens && !hasContext && usage?.cachedInputTokens == null && usage?.totalCostUsd == null ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.usageUnavailable")}</Text>
          ) : null}
          {session ? (
            <>
              <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600", marginTop: 4 }}>{t("tower.sessionUsage")}</Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.calls", { count: session.calls })}</Text>
              {session.input != null || session.output != null ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                {t("tower.tokens", { input: number(session.input), output: number(session.output) })}
              </Text> : null}
              {session.cachedInput != null ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                {t("tower.cachedInput", { count: session.cachedInput })}
              </Text> : null}
              {session.errors != null || session.retries != null ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                {[session.errors === null ? null : t("tower.errorCount", { count: session.errors }),
                  session.retries === null ? null : t("tower.retryCount", { count: session.retries })].filter(Boolean).join(" · ")}
              </Text> : null}
            </>
          ) : null}
          {onShowQuota ? (
            <Pressable accessibilityRole="button" onPress={onShowQuota} style={{ alignSelf: "flex-start", paddingVertical: 5 }}>
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{t("tower.showQuota")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
