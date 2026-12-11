import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo, useTranslation } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Platform, Pressable, Text, View } from "react-native";
import { agentActivity, type DashboardAgent } from "../shared/agent-tree";
import { isInFlight, type TowerCall } from "../shared/tower-calls";
import { clip, isPlaceholderTitle } from "../shared/tower";
import { messages } from "./i18n";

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

function RouteLine({ call, colors }: { call: TowerCall; colors: Colors }) {
  const distance = useRef(new Animated.Value(0)).current;
  const previous = useRef(call.state);
  const [width, setWidth] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(true);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (mounted) setReducedMotion(value); }).catch(() => {});
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    return () => { mounted = false; listener.remove(); };
  }, []);
  useEffect(() => {
    const before = previous.current;
    previous.current = call.state;
    if (reducedMotion || (before !== "answering" && before !== "requesting") || call.state !== "completed") return;
    distance.setValue(1);
    const animation = Animated.timing(distance, { toValue: 0, duration: 650, useNativeDriver: Platform.OS !== "web" });
    animation.start();
    return () => animation.stop();
  }, [call.state, distance, reducedMotion]);
  return (
    <View accessible={false} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={{ flex: 1, minWidth: 12, height: 12, justifyContent: "center" }}>
      <View style={{ height: 1, backgroundColor: isInFlight(call) ? colors.accent : colors.border }} />
      <Animated.View pointerEvents="none" style={{
        position: "absolute", width: 7, height: 7, borderRadius: 4, backgroundColor: colors.statusSuccess,
        transform: [{ translateX: distance.interpolate({ inputRange: [0, 1], outputRange: [0, Math.max(0, width - 7)] }) }],
        opacity: distance.interpolate({ inputRange: [0, 0.01, 1], outputRange: [0, 1, 1] }),
      }} />
    </View>
  );
}

function CallRow({ agent, call, colors }: { agent: DashboardAgent; call: TowerCall; colors: Colors }) {
  const { t } = useTranslation(messages);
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
        <RouteLine call={call} colors={colors} />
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
  const { t } = useTranslation(messages);
  const turnId = agent.activeTurn?.turnId;
  const startedAt = calls.length ? Math.min(...calls.map((call) => call.startedAt)) : Date.parse(agent.activeTurn?.startedAt ?? "");
  const query = useQuery({
    queryKey: ["agent-tower", "reply-preview", agent.id, turnId ?? startedAt],
    queryFn: async () => {
      const page = await paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 24 });
      for (const entry of [...page.entries].reverse()) {
        if (turnId && entry.turnId !== turnId) continue;
        if (!turnId && Number.isFinite(startedAt) && Date.parse(entry.timestamp) < startedAt) continue;
        if (entry.item.type === "assistant_message" && entry.item.text.trim()) return clip(entry.item.text.replace(/\s+/gu, " "), 320);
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

export function AgentActivityRow({ agent, parent, shownCalls, colors, showGateway, open }: {
  agent: DashboardAgent;
  parent?: DashboardAgent;
  shownCalls: readonly TowerCall[];
  colors: Colors;
  showGateway: boolean;
  open?: (id: string) => void;
}) {
  const { t } = useTranslation(messages);
  const [preview, setPreview] = useState(false);
  const activity = agentActivity(agent);
  const gatewayActivity = showGateway && shownCalls.some(isInFlight);
  const tone = activity === "awaiting" ? colors.statusWarning : gatewayActivity || activity === "working" ? colors.accent : colors.statusSuccess;
  return (
    <View style={{ gap: 9, padding: 12, borderWidth: 1, borderRadius: 9, borderColor: colors.border, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ marginTop: 5, width: 7, height: 7, borderRadius: 4, backgroundColor: tone }} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13, lineHeight: 18 }} numberOfLines={2}>{agentLabel(agent)}</Text>
          {parent ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
            {t("tower.delegatedBy", { agent: agentLabel(parent) })}
          </Text> : null}
        </View>
      </View>
      {showGateway && shownCalls.length ? shownCalls.map((call) => <CallRow key={call.id} agent={agent} call={call} colors={colors} />) : (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: tone, fontSize: 12, fontWeight: "600" }}>
            {activity === "awaiting" ? t("tower.awaitingLabel") : activity === "working" ? t("tower.workingLabel") : t("tower.returned")}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
            {agent.model ? t("tower.configuredModel", { model: agent.model }) : providerName(agent.provider)}
          </Text>
        </View>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {!agent.subagent ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: preview }} onPress={() => setPreview((value) => !value)}>
          <Text style={{ color: colors.accent, fontSize: 12 }}>{t(preview ? "tower.hideReply" : "tower.showReply")}</Text>
        </Pressable> : null}
        {open ? <Pressable accessibilityRole="button" onPress={() => open(agent.subagent ? agent.id.split(":")[1] ?? agent.id : agent.id)}>
          <Text style={{ color: colors.accent, fontSize: 12 }}>{t("tower.openSession")}</Text>
        </Pressable> : null}
      </View>
      {preview ? <ReplyPreview agent={agent} calls={shownCalls} colors={colors} /> : null}
    </View>
  );
}
