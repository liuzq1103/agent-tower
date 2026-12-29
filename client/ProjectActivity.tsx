import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PaseoApi } from "./activity-hosts";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, Text, View } from "react-native";
import { agentActivity, parentOf, type DashboardAgent } from "../shared/agent-tree";
import { activityFlow, isInFlight, paseoModel, type TowerCall } from "../shared/tower-calls";
import { elapsedTurn } from "../shared/tower-review";
import { clip, isPlaceholderTitle } from "../shared/tower";
import { useTowerTranslation } from "./i18n";
import { providerIcon } from "../shared/provider-icons";
import { watchReducedMotion } from "./web";

type Colors = PluginScreenProps["theme"]["colors"];
const providerLabels: Record<string, string> = {
  "better-paseo-antigravity": "Antigravity",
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
    if (Platform.OS === "web") return watchReducedMotion(setReducedMotion);
    let mounted = true;
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (mounted) setReducedMotion(value); }).catch(() => {});
    return () => { mounted = false; listener.remove(); };
  }, []);
  return enabled && !reducedMotion;
}

function FlowLine({ active, returned = false, reverse = false, animate, colors, seed }: {
  active: boolean; returned?: boolean; reverse?: boolean; animate: boolean; colors: Colors; seed: string;
}) {
  const [distance] = useState(() => new Animated.Value(0));
  const previous = useRef(active);
  const [length, setLength] = useState(0);
  const phase = [...seed].reduce((value, char) => (value * 31 + char.charCodeAt(0)) % 997, 0);
  useEffect(() => {
    const before = previous.current;
    previous.current = active;
    distance.setValue(0);
    if (!animate || (!active && !(before && returned))) return;
    const timing = { useNativeDriver: Platform.OS !== "web", isInteraction: false, easing: Easing.linear };
    const animation = active
      ? Animated.loop(Animated.timing(distance, { ...timing, toValue: 1, duration: 1500 + phase % 420 }))
      : Animated.timing(distance, { ...timing, toValue: 1, duration: 720 });
    const launch = setTimeout(() => animation.start(), active ? phase % 550 : 0);
    return () => { clearTimeout(launch); animation.stop(); };
  }, [active, returned, distance, animate, phase, reverse]);
  const tone = returned ? colors.statusSuccess : active ? colors.accent : colors.border;
  const backward = returned || reverse;
  const span = Math.max(0, length - 9);
  const travel = distance.interpolate({ inputRange: [0, 1], outputRange: backward ? [span, 0] : [0, span] });
  return (
    <View accessible={false} onLayout={({ nativeEvent }) => setLength(nativeEvent.layout.width)}
      style={{ flex: 1, minWidth: 32, height: 16, justifyContent: "center" }}>
      <View style={{ height: 2, borderRadius: 2, backgroundColor: tone, opacity: active || returned ? 0.32 : 1 }} />
      <View style={{ position: "absolute", top: 5, ...(backward ? { left: 1 } : { right: 1 }),
        width: 6, height: 6, borderTopWidth: 1.5, borderRightWidth: 1.5, borderColor: tone,
        transform: [{ rotate: backward ? "-135deg" : "45deg" }] }} />
      {animate && (active || returned) ? <Animated.View testID="tower-flow-dot" pointerEvents="none" style={{
        position: "absolute", left: 0, top: 4, width: 8, height: 8, borderRadius: 4, backgroundColor: tone,
        transform: [{ translateX: travel }],
        opacity: distance.interpolate({ inputRange: [0, 0.12, 0.85, 1], outputRange: [0, 1, 1, 0] }),
      }}>
        <View style={{ position: "absolute", top: -4, left: -4, width: 16, height: 16, borderRadius: 8, backgroundColor: tone, opacity: 0.17 }} />
        {[5, 10, 15].map((offset) => <View key={offset} style={{ position: "absolute", top: 2, left: 2 + (backward ? offset : -offset),
          width: 4, height: 4, borderRadius: 2, backgroundColor: tone, opacity: 0.8 - offset / 22 }} />)}
      </Animated.View> : null}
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
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, maxWidth: "36%" }} numberOfLines={2}>{providerName(agent.provider)} · Magpie</Text>
        <FlowLine seed={`${agent.id}/${call.id}`} active={isInFlight(call)} reverse={call.state === "answering"}
          returned={call.state === "completed"} animate={animate} colors={colors} />
        <View style={{ flexShrink: 1, minWidth: 0, maxWidth: "47%" }}>
          <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12 }} numberOfLines={2}>
            {call.provider === "codex" ? "ChatGPT" : providerName(call.provider)}{model ? ` · ${model}` : ""}
          </Text>
          {call.accountName ? <Text numberOfLines={1} ellipsizeMode="middle"
            style={{ color: colors.accent, fontSize: 11, marginTop: 2 }}>{call.accountName}</Text> : null}
          {(!call.model && model) || changedModel ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {t("tower.requestedRoute")}{changedModel ? ` · ${call.requestedModel}` : ""}
          </Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center", minHeight: 18 }}>
        <Text style={{ color: tone, fontWeight: "600", fontSize: 12 }}>{t(state[call.state])}</Text>
        {call.model ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {t(call.modelSource === "served" ? "tower.servedModel" : "tower.targetModel")}
        </Text> : null}
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {[estimate ?? measured, call.effort].filter(Boolean).join(" · ")}
        </Text>
      </View>
    </View>
  );
}

function ReplyPreview({ agent, calls, colors, hostId, paseo }: {
  agent: DashboardAgent; calls: readonly TowerCall[]; colors: Colors; hostId: string; paseo: PaseoApi;
}) {
  const { t } = useTowerTranslation();
  const turnId = agent.activeTurn?.turnId;
  const startedAt = calls.length ? Math.min(...calls.map((call) => call.startedAt)) : Date.parse(agent.activeTurn?.startedAt ?? "");
  const query = useQuery({
    queryKey: ["agent-tower", "reply-preview", hostId, agent.id, turnId ?? startedAt],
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

export function AgentActivityRow({ agent, parent, shownCalls, colors, showGateway, animate, split, open, hostId, paseo, now, children }: {
  paseo: PaseoApi;
  children?: React.ReactNode;
  now: number;
  hostId: string;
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
  const [details, setDetails] = useState(false);
  const native = paseoModel(agent);
  const activity = agentActivity(agent);
  const elapsed = elapsedTurn(agent, now);
  const icon = providerIcon(agent.provider);
  const flow = activityFlow(agent, showGateway ? shownCalls : []);
  const tone = activity === "awaiting" ? colors.statusWarning : activity === "working" ? colors.accent : colors.statusSuccess;
  const routes = showGateway && shownCalls.length ? shownCalls.map((call) =>
    <CallRow key={call.id} agent={agent} call={call} colors={colors} animate={animate} />,
  ) : (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", gap: 7, alignItems: "center" }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, maxWidth: "36%" }} numberOfLines={2}>{providerName(agent.provider)}</Text>
        <FlowLine seed={agent.id} active={flow === "agent"} animate={animate} colors={colors} />
        <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1, maxWidth: "47%" }} numberOfLines={2}>
          {native.model ?? t("tower.modelUnknown")}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: tone, fontSize: 12, fontWeight: "600" }}>
          {agent.quotaStop ? t("tower.quotaPaused") : activity === "awaiting" ? t("tower.awaitingLabel") : activity === "working" ? t("tower.workingLabel") : t("tower.returned")}
        </Text>
        {native.model ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t(native.source)}</Text> : null}
      </View>
    </View>
  );
  return (
    <View style={{ gap: 8, paddingHorizontal: 13, paddingTop: 12, paddingBottom: 7, borderWidth: 1, borderRadius: 10,
      borderColor: activity === "awaiting" ? colors.statusWarning : colors.border, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: split ? "row" : "column", gap: 9, alignItems: split ? "flex-start" : "stretch" }}>
        <View style={{ flexDirection: "row", alignItems: "center", flex: split ? 0.85 : undefined, minWidth: 0, gap: 9 }}>
          <View style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: colors.surface2 }}>
            {icon.kind === "svg" ? <Icon icon={{ svg: icon.svg }} size={17} color={colors.foreground} />
              : <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13 }}>{icon.letter}</Text>}
            <View style={{ position: "absolute", right: -2, bottom: -2, width: 10, height: 10, borderRadius: 5, borderWidth: 1.5,
              borderColor: colors.surface0, backgroundColor: tone }} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 14, lineHeight: 19 }} numberOfLines={2}>{agentLabel(agent)}</Text>
            {elapsed ? <Text style={{ fontSize: 11, fontVariant: ["tabular-nums"], color: colors.foregroundMuted }}>
              {t("tower.turnTime", { time: elapsed })}
            </Text> : null}
            {parent ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
              {t("tower.delegatedBy", { agent: agentLabel(parent) })}
            </Text> : null}
          </View>
        </View>
        <View style={{ flex: split ? 1.25 : undefined, minWidth: 0, minHeight: 42, gap: 9 }}>
          {showGateway && shownCalls.length > 0 && flow === "agent" ? (
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>{t("tower.workingLabel")}</Text>
              <FlowLine seed={agent.id} active animate={animate} colors={colors} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>Paseo</Text>
            </View>
          ) : null}
          {routes}
        </View>
      </View>
      {children}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "center", minHeight: 26 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => setDetails(value => !value)}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, paddingVertical: 4 }}>{t("tower.routeDetails")} {details ? "−" : "+"}</Text>
        </Pressable>
        {!agent.subagent ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: preview }} onPress={() => setPreview((value) => !value)}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, paddingVertical: 4 }}>{t(preview ? "tower.hideReply" : "tower.showReply")}</Text>
        </Pressable> : null}
        {open ? <Pressable accessibilityRole="button" onPress={() => open(agent.subagent ? agent.id.split(":")[1] ?? parentOf(agent) ?? agent.id : agent.id)}>
          <Text style={{ color: colors.accent, fontSize: 12, paddingVertical: 4 }}>{t("tower.openSession")} ↗</Text>
        </Pressable> : null}
      </View>
      {details ? <View style={{ gap: 5, padding: 10, backgroundColor: colors.surface1, borderRadius: 8 }}>
        <Text selectable style={{ color: colors.foreground, fontSize: 12 }}>
          {providerName(agent.provider)} · {t(agent.subagent ? "tower.childModel" : "tower.configuredRoute")} · {agent.model || t("tower.modelUnknown")}
        </Text>
        {native.source === "tower.runtimeModel" ? <Text selectable style={{ color: colors.foreground, fontSize: 12 }}>
          {t(native.source)} · {native.model}
        </Text> : null}
        {showGateway ? shownCalls.map(call => <Text key={call.id} selectable style={{ color: colors.foreground, fontSize: 12 }}>
          {["Magpie", call.requestedModel, call.model && t(call.modelSource === "served" ? "tower.servedModel" : "tower.targetModel") + " · " + call.model].filter(Boolean).join(" → ")}
        </Text>) : null}
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("tower.routeHint")}</Text>
      </View> : null}
      {preview ? <ReplyPreview hostId={hostId} paseo={paseo} agent={agent} calls={shownCalls} colors={colors} /> : null}
    </View>
  );
}
