import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AgentNode } from "../shared/agent-tree";
import { towerRoutingRpc, type TowerRouting } from "../shared/tower-routing";
import { defaultTowerSettings, towerSettings } from "../shared/tower-settings";
import { messages } from "./i18n";

export function useTowerRouting(hostId: string) {
  const settings = useSettings(towerSettings);
  const config = settings.status === "ready" ? settings.values : defaultTowerSettings;
  const read = useRpc(towerRoutingRpc);
  const query = useQuery({
    queryKey: ["agent-tower", "routing", hostId, config.magpieEnabled, config.magpiePort],
    queryFn: () => read({}),
    enabled: config.magpieEnabled,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
  const status: RouteStatus = !config.magpieEnabled ? "off" : query.isError ? "offline" : query.data?.status ?? "loading";
  const reading = status === "ready" || status === "partial" ? query.data : undefined;
  const matches = useMemo(() => new Set(reading?.matchedAgentIds), [reading]);
  const groups = useMemo(() => new Set(reading?.groups), [reading]);
  return { settings, config, status, matches, groups };
}

type RouteStatus = TowerRouting["status"] | "loading";

export function routeLabels(status: RouteStatus, matched: boolean) {
  if (matched) return { badge: "tower.routed", reason: "tower.routeConfirmed" } as const;
  if (status === "off") return { badge: "tower.configuredRoute", reason: "tower.routeConfigured" } as const;
  return { badge: "tower.undetermined", reason: "tower.routeUnknown" } as const;
}

export function AgentRoute({ node, colors, status, matched, group }: {
  node: AgentNode;
  colors: PluginScreenProps["theme"]["colors"];
  status: RouteStatus;
  matched: boolean;
  group: boolean;
}) {
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);
  const route = routeLabels(status, matched);
  return (
    <View style={{ alignItems: "flex-start", gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
        style={{ paddingVertical: 4, paddingHorizontal: 7, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
        <Text style={{ color: matched ? colors.accent : colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
          {t(route.badge)}
        </Text>
      </Pressable>
      {expanded ? (
        <View style={{ gap: 4, padding: 8, borderRadius: 7, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, maxWidth: 240 }}>
          {node.model ? <Text selectable style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
            {group ? t("tower.configuredGroup", { model: node.model }) : t("tower.configuredModel", { model: node.model })}
          </Text> : null}
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t(route.reason)}</Text>
        </View>
      ) : null}
    </View>
  );
}
