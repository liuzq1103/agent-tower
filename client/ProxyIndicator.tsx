import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PROXY_DELAY_TTL, proxyServices, testableNode, towerProxyRpc, towerProxyTestRpc } from "../shared/tower-proxy";
import { useTowerTranslation } from "./i18n";

export function useProxyStatus(hostId: string, port: number, enabled: boolean) {
  const read = useRpc(towerProxyRpc);
  return useQuery({
    queryKey: ["agent-tower", "proxy", hostId, port],
    queryFn: () => read({}),
    enabled, refetchInterval: 5_000, gcTime: 0, retry: false,
  });
}

export function ProxyIndicator({ hostLabel, port, colors, query }: {
  hostLabel: string; port: number; colors: PluginScreenProps["theme"]["colors"];
  query: ReturnType<typeof useProxyStatus>;
}) {
  const { t } = useTowerTranslation();
  const measure = useRpc(towerProxyTestRpc);
  const busy = useRef(false);
  const [testing, setTesting] = useState<string>();
  const [testError, setTestError] = useState(false);
  const report = query.isError ? undefined : query.data;
  const routes = report?.status === "available" ? report.routes : [];
  const failed = !query.isLoading && report?.status !== "available";
  const test = async (node: string) => {
    if (busy.current) return;
    busy.current = true;
    setTesting(node);
    setTestError(false);
    try {
      const reply = await measure({ port, node });
      if (!reply.routes.some(route => route.node === node && route.delay)) setTestError(true);
      await query.refetch();
    } catch {
      setTestError(true);
    } finally {
      setTesting(undefined);
      busy.current = false;
    }
  };
  const muted = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  return <View style={{ gap: 8 }}>
    <Text style={{ ...muted, color: colors.foreground, fontWeight: "600" }} numberOfLines={2}>
      {t("tower.proxyTitle")} · {hostLabel}
    </Text>
    {routes.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {routes.map(({ service, client, node, count, delay }) => {
        const stale = delay && Date.now() - delay.at > PROXY_DELAY_TTL;
        const color = !delay || stale ? colors.foregroundMuted : !delay.ms || delay.ms > 400
          ? colors.statusDanger : delay.ms > 200 ? colors.statusWarning : colors.statusSuccess;
        return <View key={JSON.stringify([service, client, node])} style={{ maxWidth: "100%", paddingHorizontal: 10,
          paddingVertical: 8, gap: 5, backgroundColor: colors.surface2, borderRadius: 9 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Text style={{ ...muted, fontWeight: "600", color: colors.foreground, flexShrink: 1 }}>
              {client ? client + " · " + service : service}
            </Text>
            <Text style={muted}>×{count}</Text>
          </View>
          <Text style={{ ...muted, fontWeight: "600", color: node === "REJECT" || node === "REJECT-DROP"
            ? colors.statusDanger : node ? colors.accent : colors.foregroundMuted }}>
            {node || t("tower.proxyUnknown")}
          </Text>
          {testableNode(node) ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <Text style={{ ...muted, color, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {!delay ? t("tower.proxyUntested") : (delay.ms ? delay.ms + " ms" : t("tower.proxyTimeout")) +
                (stale ? " · " + t("tower.proxyStale") : "")}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("tower.proxyTest") + " · " + node}
              hitSlop={5} disabled={!!testing} onPress={() => void test(node)}
              style={{ marginLeft: "auto", paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6,
                backgroundColor: colors.surface1, opacity: testing && testing !== node ? 0.5 : 1 }}>
              <Text style={{ ...muted, color: colors.accent, fontWeight: "600" }}>
                {t(testing === node ? "tower.proxyTesting" : "tower.proxyTest")}
              </Text>
            </Pressable>
          </View> : null}
          {delay ? <Text style={muted}>{new Date(delay.at).toLocaleString()}</Text> : null}
        </View>;
      })}
    </View> : <Text style={{ ...muted, color: failed ? colors.statusWarning : colors.foregroundMuted }}>
      {t(query.isLoading ? "loading" : report?.status === "auth" ? "tower.proxyAuth" : failed ? "tower.proxyOffline" : "tower.proxyEmpty")}
    </Text>}
    {testError ? <Text accessibilityRole="alert" style={{ ...muted, color: colors.statusWarning }}>{t("tower.proxyTestError")}</Text> : null}
    <Text style={muted}>{t("tower.proxyHelp")}</Text>
    <Text style={muted}>{t("tower.proxyLatencyHelp")}</Text>
    <Text style={muted}>{t("tower.proxyServices")} · {proxyServices.join(" / ")}</Text>
  </View>;
}
