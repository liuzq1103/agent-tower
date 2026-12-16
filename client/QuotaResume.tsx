import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { resumeListRpc, resumeSetRpc, type QuotaStop } from "../shared/tower-resume";
import { useTowerTranslation } from "./i18n";

const resumeKey = (hostId: string) => ["agent-tower", "quota-stops", hostId];

export function useQuotaStops(hostId: string) {
  const read = useRpc(resumeListRpc);
  const query = useQuery({
    queryKey: resumeKey(hostId),
    queryFn: () => read({}),
    refetchInterval: 15000,
    retry: false,
  });
  const stops = useMemo(() => new Map(query.data?.stops?.map(stop => [stop.agentId, stop])), [query.data]);
  return { stops, error: query.isError };
}

export function QuotaResume({ stop, hostId, colors }: {
  stop: QuotaStop;
  hostId: string;
  colors: PluginScreenProps["theme"]["colors"];
}) {
  const { t } = useTowerTranslation();
  const client = useQueryClient();
  const change = useRpc(resumeSetRpc);
  const busy = useRef(false);
  const [state, setState] = useState<"ready" | "saving" | "failed">("ready");
  const scheduled = stop.state === "scheduled";
  const toggle = async () => {
    if (busy.current) return;
    busy.current = true;
    setState("saving");
    try {
      const result = await change({ agentId: stop.agentId, token: stop.token, enabled: !scheduled });
      setState(result.changed ? "ready" : "failed");
    } catch {
      setState("failed");
    } finally {
      await client.invalidateQueries({ queryKey: resumeKey(hostId) });
      busy.current = false;
    }
  };
  const label = scheduled ? t("tower.cancelResume") : t("tower.resumeOnce");
  return (
    <View style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: colors.surface1 }}>
      {stop.state === "external" || stop.state === "unconfirmed" ? (
        <Text style={{ color: colors.statusWarning, fontSize: 13 }}>
          {t(stop.state === "external" ? "tower.resumeExternal" : "tower.resumeUnconfirmed")}
        </Text>
      ) : <>
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
          {stop.dueAt ? t("tower.resumeAt", { time: new Date(stop.dueAt).toLocaleString() }) : t("tower.resumeUnknown")}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("tower.resumeHint")}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={state === "saving"}
          onPress={() => void toggle()} style={{ alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 10,
            borderRadius: 8, backgroundColor: scheduled ? colors.surface2 : colors.accent }}>
          <Text style={{ color: scheduled ? colors.foreground : colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
            {state === "saving" ? t("loading") : label}
          </Text>
        </Pressable>
        {state === "failed" ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{t("tower.resumeFailed")}</Text> : null}
      </>}
    </View>
  );
}
