import { usePaseo, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { respondOnce, type Decision, type ReviewItem } from "../shared/tower-review";
import { useTowerTranslation } from "./i18n";
import { agentLabel } from "./ProjectActivity";

type QueueProps = {
  items: (ReviewItem & { project: string })[];
  colors: PluginScreenProps["theme"]["colors"];
  open?: (id: string) => void;
  refresh: () => void;
};

function RequestCard({ item, colors, open, refresh }: Omit<QueueProps, "items"> & { item: QueueProps["items"][number] }) {
  const { t } = useTowerTranslation();
  const paseo = usePaseo();
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<"ready" | "sending" | "sent" | "stale" | "failed">("ready");
  const locked = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (state !== "sent") return;
    const timer = setTimeout(() => {
      refresh();
      setState("failed");
    }, 5000);
    return () => clearTimeout(timer);
  }, [state, refresh]);
  const answer = async (decision: Decision) => {
    if (locked.current) return;
    locked.current = true;
    setState("sending");
    try {
      const handle = paseo.agents.ref(item.agent.id);
      setState(await respondOnce(handle, item, decision, () => active.current));
    } catch {
      setState("failed");
    } finally {
      refresh();
    }
  };
  const short = item.details.length <= 200 && item.details.split("\n").length <= 4;
  const visible = expanded || short;
  const context = [item.project, agentLabel(item.agent), item.agent.provider].join("  ·  ");
  const feedback = { sending: "tower.sending", sent: "tower.sent", stale: "tower.staleRequest", failed: "tower.unconfirmed" } as const;
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 10, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{context}</Text>
      <Text style={{ fontSize: 14, color: colors.foreground, fontWeight: "700" }}>
        {item.name || t("tower.awaitingLabel")}
      </Text>
      {item.description ? <Text style={{ fontSize: 13, color: colors.foreground }}>{item.description}</Text> : null}
      {item.actionable && visible ? (
        <View style={{ padding: 10, backgroundColor: colors.surface0, borderRadius: 7 }}>
          <Text selectable style={{ fontSize: 13, lineHeight: 19, color: colors.foreground }}>{item.details}</Text>
        </View>
      ) : null}
      {!item.actionable || state !== "ready" ? (
        <Text accessibilityLiveRegion="polite" style={{ color: state === "failed" ? colors.statusDanger : colors.foregroundMuted, fontSize: 13 }}>
          {state === "ready" ? t("tower.sessionRequired") : t(feedback[state])}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        {item.actionable && !short ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
            style={{ paddingVertical: 9 }}>
            <Text style={{ color: colors.accent, fontSize: 13 }}>{t(expanded ? "tower.hideDetails" : "tower.reviewDetails")}</Text>
          </Pressable>
        ) : null}
        {item.actionable && visible && state === "ready" ? (["allow", "deny"] as const).map(decision => {
          const label = t(decision === "allow" ? "tower.allowOnce" : "tower.deny");
          return (
            <Pressable key={decision} accessibilityRole="button" accessibilityLabel={`${label} · ${context} · ${item.name}`}
              onPress={() => void answer(decision)} style={{ paddingHorizontal: 15, paddingVertical: 11, borderRadius: 8,
                backgroundColor: decision === "allow" ? colors.accent : colors.surface2 }}>
              <Text style={{ color: decision === "allow" ? colors.accentForeground : colors.statusDanger, fontWeight: "600", fontSize: 13 }}>{label}</Text>
            </Pressable>
          );
        }) : null}
        {open ? <Pressable accessibilityRole="button" onPress={() => open(item.agent.id)} style={{ paddingVertical: 10, marginLeft: "auto" }}>
          <Text style={{ color: colors.accent, fontSize: 13 }}>{t("tower.openSession")} ↗</Text>
        </Pressable> : null}
      </View>
    </View>
  );
}

export function ReviewQueue({ items, ...props }: QueueProps) {
  const { t } = useTowerTranslation();
  if (!items.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <View style={{ backgroundColor: props.colors.statusWarning, width: 4, height: 16, borderRadius: 2 }} />
        <Text accessibilityRole="header" style={{ color: props.colors.foreground, fontSize: 16, fontWeight: "700" }}>{t("tower.reviewQueue")}</Text>
        <Text accessibilityLiveRegion="polite" style={{ color: props.colors.statusWarning, fontWeight: "700" }}>{items.length}</Text>
      </View>
      {items.map((item, index) => <RequestCard {...props} item={item}
        key={JSON.stringify([item.agent.id, item.agent.activeTurn?.turnId, item.requestId, item.actionable ? null : index])} />)}
    </View>
  );
}
