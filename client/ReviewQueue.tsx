import { usePaseo, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { compactReview, respondOnce, type Decision, type ReviewItem } from "../shared/tower-review";
import { useTowerTranslation } from "./i18n";

type QueueProps = {
  items: ReviewItem[];
  colors: PluginScreenProps["theme"]["colors"];
  context: string;
  refresh: () => void;
};

function RequestCard({ item, colors, context, refresh }: Omit<QueueProps, "items"> & { item: ReviewItem }) {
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
  const short = !compactReview(item);
  const collapsed = !short && !expanded;
  const feedback = { sending: "tower.sending", sent: "tower.sent", stale: "tower.staleRequest", failed: "tower.unconfirmed" } as const;
  return (
    <View style={{ gap: 6, padding: 10, borderRadius: 8, backgroundColor: colors.surface1 }}>
      <Text numberOfLines={collapsed ? 2 : undefined} style={{ fontSize: 13, color: colors.foreground, fontWeight: "700" }}>
        {item.name || t("tower.awaitingLabel")}
      </Text>
      {item.description ? <Text numberOfLines={collapsed ? 2 : undefined} style={{ fontSize: 13, color: colors.foreground }}>{item.description}</Text> : null}
      {item.actionable ? (
        <View style={{ padding: 8, backgroundColor: colors.surface0, borderRadius: 6 }}>
          <Text selectable numberOfLines={collapsed ? 4 : undefined}
            style={{ fontSize: 13, lineHeight: 19, color: colors.foreground }}>{item.details}</Text>
        </View>
      ) : null}
      {!item.actionable || state !== "ready" ? (
        <Text accessibilityLiveRegion="polite" style={{ color: state === "failed" ? colors.statusDanger : colors.foregroundMuted, fontSize: 13 }}>
          {state === "ready" ? t("tower.sessionRequired") : t(feedback[state])}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        {item.actionable && state === "ready" ? (["allow", "deny"] as const).map(decision => {
          if (decision === "allow" && collapsed) return null;
          const label = t(decision === "allow" ? "tower.allowOnce" : "tower.deny");
          return (
            <Pressable key={decision} accessibilityRole="button" accessibilityLabel={`${label} · ${context} · ${item.name}`}
              onPress={() => void answer(decision)} style={{ paddingHorizontal: 15, paddingVertical: 11, borderRadius: 8,
                backgroundColor: decision === "allow" ? colors.accent : colors.surface2 }}>
              <Text style={{ color: decision === "allow" ? colors.accentForeground : colors.statusDanger, fontWeight: "600", fontSize: 13 }}>{label}</Text>
            </Pressable>
          );
        }) : null}
        {!short ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
            style={{ paddingVertical: 9 }}>
            <Text style={{ color: colors.accent, fontSize: 13 }}>{t(expanded ? "tower.hideDetails" : "tower.reviewDetails")}</Text>
          </Pressable>
        ) : null}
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
        <Text accessibilityRole="header" style={{ color: props.colors.foreground, fontSize: 13, fontWeight: "700" }}>{t("tower.reviewQueue")}</Text>
        <Text accessibilityLiveRegion="polite" style={{ color: props.colors.statusWarning, fontWeight: "700" }}>{items.length}</Text>
      </View>
      {items.map((item, index) => <RequestCard {...props} item={item}
        key={item.actionable ? item.identity : `fallback-${index}`} />)}
    </View>
  );
}
