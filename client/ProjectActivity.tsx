import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, Text, View } from "react-native";
import { agentActivity, parentOf, type DashboardAgent } from "../shared/agent-tree";
import { isInFlight, type TowerCall } from "../shared/tower-calls";
import { clip, isPlaceholderTitle } from "../shared/tower";
import { useTowerTranslation } from "./i18n";

type Colors = PluginScreenProps["theme"]["colors"];
const providerLabels: Record<string, string> = {
  claude: "Claude Code", codex: "Codex", zhipu: "Zhipu GLM", minimax: "MiniMax", gemini: "Gemini",
};

function providerName(id: string) {
  return providerLabels[id.toLowerCase()] ?? id;
}

export function agentLabel(agent: DashboardAgent) {
  return !isPlaceholderTitle(agent.title) ? agent.title! : agent.labels.role || agent.model || providerName(agent.provider);
}

export function useOrchestrationMotion(enabled: boolean) {
  const [reducedMotion, setReducedMotion] = useState(true);
  useEffect(() => {
    if (Platform.OS === "web") {
      const web = globalThis as typeof globalThis & {
        matchMedia?(query: string): {
          matches: boolean;
          addEventListener(type: "change", listener: () => void): void;
          removeEventListener(type: "change", listener: () => void): void;
        };
      };
      const media = web.matchMedia?.("(prefers-reduced-motion: reduce)");
      const update = () => setReducedMotion(media?.matches ?? false);
      update();
      media?.addEventListener("change", update);
      return () => media?.removeEventListener("change", update);
    }
    let mounted = true;
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (mounted) setReducedMotion(value); }).catch(() => {});
    return () => { mounted = false; listener.remove(); };
  }, []);
  return enabled && !reducedMotion;
}

export function FlowLine({ active, returned = false, animate, colors, branch = false, vertical = false }: {
  active: boolean; returned?: boolean; animate: boolean; colors: Colors; branch?: boolean; vertical?: boolean;
}) {
  const distance = useRef(new Animated.Value(0)).current;
  const previous = useRef(active);
  const [length, setLength] = useState(0);
  useEffect(() => {
    const before = previous.current;
    previous.current = active;
    distance.setValue(0);
    if (!animate || (!active && !(before && returned))) return;
    const timing = { useNativeDriver: Platform.OS !== "web", isInteraction: false, easing: Easing.linear };
    if (before && returned && !active) distance.setValue(1);
    const animation = active
      ? Animated.loop(Animated.timing(distance, { ...timing, toValue: 1, duration: 1400 }))
      : Animated.timing(distance, { ...timing, toValue: 0, duration: 650 });
    animation.start();
    return () => animation.stop();
  }, [active, returned, distance, animate]);
  const tone = returned ? colors.statusSuccess : active ? colors.accent : colors.border;
  const travel = distance.interpolate({ inputRange: [0, 1], outputRange: [0, Math.max(0, length - 7)] });
  return (
    <View accessible={false} onLayout={({ nativeEvent }) => setLength(vertical ? nativeEvent.layout.height : nativeEvent.layout.width)}
      style={vertical ? { width: 18, height: 17, alignItems: "center" }
        : { flex: branch ? undefined : 1, width: branch ? 28 : undefined, minWidth: 18, height: 12, justifyContent: "center" }}>
      <View style={{ height: vertical ? "100%" : 2, width: vertical ? 2 : undefined,
        borderRadius: 2, backgroundColor: tone, opacity: active ? 0.62 : 1 }} />
      {animate ? <Animated.View pointerEvents="none" style={{
        position: "absolute", width: 7, height: 7, borderRadius: 4, backgroundColor: tone,
        transform: vertical ? [{ translateY: travel }] : [{ translateX: travel }],
        opacity: distance.interpolate({ inputRange: [0, 0.06, 0.92, 1], outputRange: [0, 1, 1, returned ? 1 : 0] }),
      }} /> : null}
    </View>
  );
}

function CallRow({ agent, call, colors, animate }: { agent: DashboardAgent; call: TowerCall; colors: Colors; animate: boolean }) {
  const { t } = useTowerTranslation();
  const state = {
    requesting: "tower.requesting", answering: "tower.answering",
    completed: "tower.returned", failed: "tower.callFailed",
  } as const;
  const tone = call.state === "failed" ? colors.statusDanger : call.state === "completed" ? colors.statusSuccess : colors.accent;
  const model = call.model ?? call.requestedModel;
  const changedModel = call.model && call.requestedModel && call.model !== call.requestedModel
    && call.model !== call.requestedModel.split("/").at(-1);
  const estimate = call.estimatedOutput ? t("tower.estimatedOutput", { value: call.estimatedOutput.toLocaleString() }) : null;
  const measured = call.tokens != null && call.outputTokens != null
    ? t("tower.totalAndOutput", { total: call.tokens.toLocaleString(), output: call.outputTokens.toLocaleString() })
    : call.outputTokens != null ? t("tower.outputTokens", { value: call.outputTokens.toLocaleString() })
      : call.tokens != null ? t("tower.totalTokens", { value: call.tokens.toLocaleString() }) : null;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>{providerName(agent.provider)} · Magpie</Text>
        <FlowLine active={isInFlight(call)} returned={call.state === "completed"} animate={animate} colors={colors} />
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12 }} numberOfLines={2}>
            {call.provider === "codex" ? "ChatGPT" : providerName(call.provider)}{model ? ` · ${model}` : ""}
          </Text>
          {(!call.model && model) || changedModel ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("tower.requestedRoute")}{changedModel ? ` · ${call.requestedModel}` : ""}
          </Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Text style={{ color: tone, fontWeight: "600", fontSize: 12 }}>{t(state[call.state])}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {[estimate ?? measured, call.effort].filter(Boolean).join(" · ")}
        </Text>
      </View>
    </View>
  );
}

function ReplyPreview({ agent, calls, colors }: { agent: DashboardAgent; calls: readonly TowerCall[]; colors: Colors }) {
  const paseo = usePaseo();
  const { t } = useTowerTranslation();
  const turnId = agent.activeTurn?.turnId;
  const startedAt = calls.length ? Math.min(...calls.map((call) => call.startedAt)) : Date.parse(agent.activeTurn?.startedAt ?? "");
  const query = useQuery({
    queryKey: ["agent-tower", "reply-preview", agent.id, turnId ?? startedAt],
    queryFn: async () => {
      const page = await paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 24 });
      for (const entry of [...page.entries].reverse()) {
        if (turnId && entry.turnId !== turnId) continue;
        if (!turnId && Number.isFinite(startedAt) && Date.parse(entry.timestamp) < startedAt) continue;
        if (entry.item.type === "assistant_message" && entry.item.text.trim() && !/^\[System Error\]|^API Error:/i.test(entry.item.text.trim())) {
          return clip(entry.item.text.replace(/\s+/gu, " "), 320);
        }
      }
      return null;
    },
    refetchInterval: agent.status === "running" ? 3_000 : false,
    gcTime: 0,
    retry: false,
  });
  return (
    <Text selectable style={{ color: query.data ? colors.foreground : colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
      {query.data || t(query.isLoading ? "loading" : query.isError ? "tower.previewUnavailable" : "tower.previewEmpty")}
    </Text>
  );
}

export function AgentActivityRow({ agent, parent, shownCalls, colors, showGateway, animate, split, open }: {
  agent: DashboardAgent;
  parent?: DashboardAgent;
  shownCalls: readonly TowerCall[];
  colors: Colors;
  showGateway: boolean;
  animate: boolean;
  split: boolean;
  open?: (id: string) => void;
}) {
  const { t } = useTowerTranslation();
  const [preview, setPreview] = useState(false);
  const activity = agentActivity(agent);
  const gatewayActivity = showGateway && shownCalls.some(isInFlight);
  const tone = activity === "awaiting" ? colors.statusWarning : gatewayActivity || activity === "working" ? colors.accent : colors.statusSuccess;
  const routes = showGateway && shownCalls.length ? shownCalls.map((call) =>
    <CallRow key={call.id} agent={agent} call={call} colors={colors} animate={animate} />,
  ) : (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", gap: 7, alignItems: "center" }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{providerName(agent.provider)}</Text>
        <FlowLine active={activity === "working"} animate={animate} colors={colors} />
        <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1 }} numberOfLines={2}>
          {agent.model ?? t("tower.modelUnknown")}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: tone, fontSize: 12, fontWeight: "600" }}>
          {activity === "awaiting" ? t("tower.awaitingLabel") : activity === "working" ? t("tower.workingLabel") : t("tower.returned")}
        </Text>
        {agent.model ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.requestedRoute")}</Text> : null}
      </View>
    </View>
  );
  return (
    <View style={{ gap: 9, padding: 11, borderWidth: 1, borderRadius: 9, borderColor: colors.border, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: split ? "row" : "column", gap: 12, alignItems: split ? "flex-start" : "stretch" }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", flex: split ? 0.85 : undefined, minWidth: 0, gap: 8 }}>
          <View style={{ marginTop: 5, width: 7, height: 7, borderRadius: 4, backgroundColor: tone }} />
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13, lineHeight: 18 }} numberOfLines={2}>{agentLabel(agent)}</Text>
            {parent ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
              {t("tower.delegatedBy", { agent: agentLabel(parent) })}
            </Text> : null}
          </View>
        </View>
        <View style={{ flex: split ? 1.25 : undefined, minWidth: 0, gap: 9 }}>{routes}</View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {!agent.subagent ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: preview }} onPress={() => setPreview((value) => !value)}>
          <Text style={{ color: colors.accent, fontSize: 12 }}>{t(preview ? "tower.hideReply" : "tower.showReply")}</Text>
        </Pressable> : null}
        {open ? <Pressable accessibilityRole="button" onPress={() => open(agent.subagent ? agent.id.split(":")[1] ?? parentOf(agent) ?? agent.id : agent.id)}>
          <Text style={{ color: colors.accent, fontSize: 12 }}>{t("tower.openSession")}</Text>
        </Pressable> : null}
      </View>
      {preview ? <ReplyPreview agent={agent} calls={shownCalls} colors={colors} /> : null}
    </View>
  );
}
