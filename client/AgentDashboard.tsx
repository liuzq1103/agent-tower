import type { PaseoApi } from "./activity-hosts";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { withAlpha } from "../shared/color";
import { agentActivity, buildAgentForest, isHidden, titleParts, type AgentNode, type DashboardAgent } from "../shared/agent-tree";
import { clip, displayTitle, isLive, isPlaceholderTitle, towerActivity, towerCounts, towerForest, trackActive, type ActivityHistory, type TowerNode } from "../shared/tower";
import {
  DEFAULT_DENSITY,
  densityLayout,
  type DashboardDensityLayout,
} from "../shared/dashboard-density";
import { providerIcon } from "../shared/provider-icons";
import { collectPages } from "../shared/tower-pages";
import {
  applySubagentUpdate,
  mergeSubagents,
  subagentAgents,
  subagentsFromTimeline,
  type ProviderSubagent,
} from "../shared/subagents";
import { messages } from "./i18n";
import { AgentRoute, routeLabels, useTowerRouting } from "./AgentRoute";

const RED = "#ff5a5f";
const GLOW = "#ff9a9d";
const AMBER = "#ffb347";
type Colors = PluginScreenProps["theme"]["colors"];
type TreeProps = {
  node: TowerNode;
  hostId: string;
  colors: Colors;
  compact: boolean;
  layout: DashboardDensityLayout;
  icons: Map<string, string | undefined>;
  flow: Animated.Value;
  glow: Animated.Value;
  packet: Animated.Value;
  phase?: Animated.AnimatedModulo<number>;
  open?: (id: string) => void;
  caption: (node: AgentNode) => string;
  waitingLabel: string;
  openParentLabel: string;
  subagentLabel: (count: number) => string;
  expandedSubagents: Record<string, boolean>;
  toggleSubagents: (id: string) => void;
  routeReason: (node: TowerNode) => string | undefined;
  decorate?: (node: TowerNode) => ReactNode;
};

function usePromptHint(node: TowerNode, hostId: string) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["agent-tower", "title-hint", hostId, node.agent.id, node.agent.status],
    enabled: !node.waiting && !node.agent.subagent && !node.agent.archivedAt && isPlaceholderTitle(node.agent.title),
    staleTime: 60_000,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const timeline = paseo.agents.ref(node.agent.id).timeline;
      let page = await timeline.refetch({ direction: "tail", limit: 50 });
      for (let i = 0; i < 4 && page.hasOlder && page.startCursor; i++) {
        const cursor = page.startCursor;
        page = await timeline.refetch({ direction: "before", cursor, limit: 50 });
        if (page.staleCursor || page.reset) return null;
      }
      if (page.hasOlder) return null;
      const first = page.entries.find(({ item }) => item.type === "user_message")?.item;
      return first?.type === "user_message" ? clip(first.text) : null;
    },
  });
}

function shortModel(model: string): string {
  const base = (model.split("/").pop() ?? model).replace(/-\d{8}$/, "");
  return base.replace(/^claude-/, "");
}

function Logo({
  node,
  icons,
  colors,
  size,
}: {
  node: AgentNode;
  icons: TreeProps["icons"];
  colors: Colors;
  size: number;
}) {
  const icon = providerIcon(
    node.agent.provider,
    icons.get(node.agent.provider),
  );
  const svgSize = size >= 24 ? size - 10 : Math.max(9, size - 5);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 3,
        backgroundColor: colors.surface2,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {icon.kind === "svg" ? (
        <Icon
          icon={{ svg: icon.svg }}
          size={svgSize}
          color={colors.foreground}
        />
      ) : (
        <Text
          style={{
            color: colors.foreground,
            fontWeight: "700",
            fontSize: size / 2,
          }}
        >
          {icon.letter}
        </Text>
      )}
    </View>
  );
}

function Badge({
  node,
  colors,
  flow,
  waitingLabel,
  layout,
}: Pick<TreeProps, "node" | "colors" | "flow" | "waitingLabel" | "layout">) {
  if (node.waiting)
    return (
      <Text
        style={{
          color: colors.foregroundMuted,
          fontSize: layout.captionFontSize,
          lineHeight: layout.autoWidth ? 12 : undefined,
          fontWeight: "700",
        }}
      >
        {waitingLabel}
      </Text>
    );
  if (!node.badge) return null;
  if (node.badge === "running") {
    const dotSize = layout.showChips ? 8 : layout.autoWidth ? 6 : 7;
    return (
      <Animated.View
        style={{
          width: dotSize,
          height: dotSize,
          borderRadius: dotSize / 2,
          backgroundColor: AMBER,
          opacity: flow.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [0.45, 1, 0.45],
          }),
        }}
      />
    );
  }
  const badgeSize = layout.showChips ? 17 : layout.autoWidth ? 13 : 15;
  const badgeFontSize = layout.showChips ? 11 : layout.autoWidth ? 9 : 10;
  const badgeLineHeight = layout.showChips ? 14 : layout.autoWidth ? 11 : 12;
  return (
    <View
      style={{
        width: badgeSize,
        height: badgeSize,
        borderRadius: Math.ceil(badgeSize / 2),
        backgroundColor:
          node.badge === "attention" ? RED : node.badge === "question" ? colors.statusWarning : colors.statusSuccess,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: node.badge === "question" ? colors.surface0 : colors.accentForeground,
          fontSize: badgeFontSize,
          fontWeight: "800",
          lineHeight: badgeLineHeight,
        }}
      >
        {node.badge === "attention" ? "!" : node.badge === "question" ? "?" : "✓"}
      </Text>
    </View>
  );
}

/** x and y are relative to the dashboard view root once stored; the card reports them in window coordinates. */
type TooltipData = { key: string; name: string; id: string | null; meta: string; x: number; y: number; width: number; height: number; rootWidth: number; rootHeight: number; tipWidth: number; tipHeight: number; shown: boolean };
type TooltipApi = { show(data: TooltipData): void; hide(key: string): void };
const TooltipContext = createContext<TooltipApi | null>(null);

/** The one tooltip of a dashboard view, placed inside the view root beside the hovered card (web only). */
function DashboardTooltip({ tip, colors, measured, onHidden }: { tip: TooltipData; colors: Colors; measured: (size: { width: number; height: number }) => void; onHidden: () => void }) {
  const ready = tip.tipWidth > 0;
  const opacity = useRef(new Animated.Value(0)).current;
  const shownKey = useRef<string | null>(null);
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (active) setReduceMotion(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  // Fade in once measured (from 0 for a new card), fade out on hide and then drop the tooltip; a new show stops a running fade-out.
  useEffect(() => {
    if (tip.shown) {
      if (!ready) return;
      if (shownKey.current !== tip.key) {
        shownKey.current = tip.key;
        opacity.setValue(0);
      }
      if (reduceMotion) {
        opacity.setValue(1);
        return;
      }
      const animation = Animated.timing(opacity, { toValue: 1, duration: 150, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" });
      animation.start();
      return () => animation.stop();
    }
    if (reduceMotion) {
      opacity.setValue(0);
      shownKey.current = null;
      onHidden();
      return;
    }
    const animation = Animated.timing(opacity, { toValue: 0, duration: 120, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" });
    animation.start(({ finished }) => {
      if (!finished) return;
      shownKey.current = null;
      onHidden();
    });
    return () => animation.stop();
  }, [tip.shown, tip.key, ready, reduceMotion, opacity, onHidden]);
  const below = tip.y + tip.height + 6;
  const above = tip.y - tip.tipHeight - 6;
  const top = ready && below + tip.tipHeight > tip.rootHeight && above >= 0 ? above : below;
  const left = Math.max(4, Math.min(tip.x, tip.rootWidth - tip.tipWidth - 4));
  return (
    <Animated.View
      pointerEvents="none"
      onLayout={(event) => measured(event.nativeEvent.layout)}
      style={{
        position: "absolute",
        left,
        top,
        maxWidth: Math.min(360, tip.rootWidth - 8),
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: colors.foreground,
        gap: 1,
        zIndex: 1000,
        opacity,
        shadowColor: "#000",
        shadowOpacity: 0.3,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 4 },
        elevation: 8,
      }}
    >
      <Text style={{ color: colors.surface0, fontSize: 12, fontWeight: "600" }}>
        {tip.name}
        {tip.id !== null ? <Text style={{ opacity: 0.75 }}>{" " + tip.id}</Text> : null}
      </Text>
      {tip.meta ? <Text style={{ color: colors.surface0, fontSize: 11, opacity: 0.8 }}>{tip.meta}</Text> : null}
    </Animated.View>
  );
}

/** The Paseo agent a provider sub-agent card belongs to: its dashboard id is `subagent:<paseo agent id>:<sub-agent id>`. */
function owningAgentId(node: AgentNode): string {
  return node.kind === "subagent" ? node.agent.id.split(":")[1] ?? node.agent.id : node.agent.id;
}

function Card(
  props: TreeProps & {
    root?: boolean;
    collapseRoot?: boolean;
    subagentCount?: number;
    subagentCountLabel?: string;
    subagentsExpanded?: boolean;
    onToggleSubagents?: () => void;
  },
) {
  const {
    node,
    colors,
    compact,
    layout,
    open,
    caption,
    flow,
    glow,
    icons,
    root,
    collapseRoot,
    phase,
    waitingLabel,
    subagentCount = 0,
    subagentCountLabel,
    subagentsExpanded = false,
    onToggleSubagents,
  } = props;
  const collapsed = Boolean(root && collapseRoot);
  // Hover tooltip (web only): after a short delay the card is measured and the view's shared tooltip shows its full text.
  const tooltips = useContext(TooltipContext);
  const cardRef = useRef<View>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipKey = node.agent.id;
  const hideTip = () => {
    if (tipTimer.current !== null) clearTimeout(tipTimer.current);
    tipTimer.current = null;
    tooltips?.hide(tipKey);
  };
  const showTipSoon = () => {
    if (Platform.OS !== "web" || !tooltips || tipTimer.current !== null) return;
    tipTimer.current = setTimeout(() => {
      tipTimer.current = null;
      cardRef.current?.measureInWindow((x, y, width, height) => {
        const model = [node.model, node.effort, node.mode].filter(Boolean).join(" · ");
        const meta = [model, props.routeReason(node)].filter(Boolean).join("\n");
        tooltips?.show({ key: tipKey, name: title.name, id: title.id, meta, x, y, width, height, rootWidth: 0, rootHeight: 0, tipWidth: 0, tipHeight: 0, shown: true });
      });
    }, 1000);
  };
  useEffect(() => () => {
    if (tipTimer.current !== null) clearTimeout(tipTimer.current);
    tooltips?.hide(tipKey);
  }, [tooltips, tipKey]);
  const subagentPill =
    !collapsed && subagentCount > 0 && onToggleSubagents ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={subagentCountLabel}
        accessibilityState={{ expanded: subagentsExpanded }}
        onPress={onToggleSubagents}
        style={{
          backgroundColor: subagentsExpanded ? colors.accent : colors.surface2,
          borderRadius: 6,
          paddingHorizontal: 4,
          paddingVertical: 1,
          borderWidth: 1,
          borderColor: colors.accent,
        }}
      >
        <Text
          style={{
            color: subagentsExpanded ? colors.accentForeground : colors.accent,
            fontSize: layout.captionFontSize,
            lineHeight: 11,
            fontWeight: "700",
          }}
        >
          +{subagentCount}
        </Text>
      </Pressable>
    ) : null;

  const prompt = usePromptHint(node, props.hostId);
  const display = displayTitle({ ...node, children: [...node.children, ...node.folded] }, prompt.data);
  const briefLabel = display.text;
  const title = titleParts(display.text);
  const titleContent = (fontSize: number) => <>{title.name}{title.id !== null ? <Text style={{ color: withAlpha(colors.foregroundMuted, 0.55), fontSize: Math.round(fontSize * 0.85) }}>{" " + title.id}</Text> : null}</>;
  const briefBadgeSpace = node.waiting
    ? 42
    : node.badge === "running"
      ? 10
      : node.badge
        ? 17
        : 0;
  const briefTitleMaxWidth =
    layout.maxWidth -
    (layout.padding + 2) * 2 -
    2 -
    layout.logoSize -
    layout.gap -
    briefBadgeSpace;
  const showBriefModel = Boolean(node.model && briefLabel.length < 11);

  const content = layout.autoWidth ? (
    collapsed ? (
      <>
        <Logo node={node} icons={icons} colors={colors} size={layout.logoSize} />
        <Badge
          node={node}
          colors={colors}
          flow={flow}
          waitingLabel={waitingLabel}
          layout={layout}
        />
      </>
    ) : (
      <>
        <Logo node={node} icons={icons} colors={colors} size={layout.logoSize} />
        <Text
          numberOfLines={2}
          style={{
            flexShrink: 0,
            maxWidth: briefTitleMaxWidth,
            color: colors.foreground,
            fontSize: layout.titleFontSize,
            lineHeight: 14,
            fontWeight: "700",
          }}
        >
          {titleContent(layout.titleFontSize)}
        </Text>
        {showBriefModel && node.model ? (
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              minWidth: 0,
              color: colors.foregroundMuted,
              fontSize: layout.captionFontSize,
              lineHeight: 12,
            }}
          >
            {shortModel(node.model)}
          </Text>
        ) : null}
        <View style={{ flexShrink: 0 }}>
          <Badge
            node={node}
            colors={colors}
            flow={flow}
            waitingLabel={waitingLabel}
            layout={layout}
          />
        </View>
      </>
    )
  ) : !layout.showChips ? (
    collapsed ? (
      <>
        <Logo node={node} icons={icons} colors={colors} size={layout.logoSize} />
        {node.model ? (
          <Text
            numberOfLines={1}
            style={{
              color: colors.foregroundMuted,
              fontSize: layout.captionFontSize,
              textAlign: "center",
              maxWidth: "100%",
            }}
          >
            {shortModel(node.model)}
          </Text>
        ) : null}
        <View style={{ position: "absolute", right: 4, top: 4 }}>
          <Badge
            node={node}
            colors={colors}
            flow={flow}
            waitingLabel={waitingLabel}
            layout={layout}
          />
        </View>
      </>
    ) : (
      <>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: layout.gap,
          }}
        >
          <Logo
            node={node}
            icons={icons}
            colors={colors}
            size={layout.logoSize}
          />
          <Text
            numberOfLines={2}
            style={{
              flex: 1,
              minWidth: 0,
              color: colors.foreground,
              fontSize: layout.titleFontSize,
              fontWeight: "700",
            }}
          >
            {titleContent(layout.titleFontSize)}
          </Text>
          <Badge
            node={node}
            colors={colors}
            flow={flow}
            waitingLabel={waitingLabel}
            layout={layout}
          />
        </View>
        {[node.model, layout.showMode ? node.mode : null].some(Boolean) ? (
          <Text
            numberOfLines={1}
            style={{
              color: colors.foregroundMuted,
              fontSize: layout.captionFontSize,
            }}
          >
            {[node.model, layout.showMode ? node.mode : null]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        ) : null}
      </>
    )
  ) : collapsed ? (
    <>
      <Logo node={node} icons={icons} colors={colors} size={layout.logoSize} />
      {node.model ? (
        <Text
          numberOfLines={2}
          style={{
            color: colors.foregroundMuted,
            fontSize: layout.captionFontSize,
            textAlign: "center",
            maxWidth: "100%",
          }}
        >
          {node.model}
        </Text>
      ) : null}
      <View style={{ position: "absolute", right: 6, top: 6 }}>
        <Badge
          node={node}
          colors={colors}
          flow={flow}
          waitingLabel={waitingLabel}
          layout={layout}
        />
      </View>
    </>
  ) : (
    <>
      <Logo node={node} icons={icons} colors={colors} size={layout.logoSize} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        {layout.showCaption ? (
          <Text
            numberOfLines={1}
            style={{
              color: colors.foregroundMuted,
              fontSize: layout.captionFontSize,
              fontWeight: "700",
              letterSpacing: 0.8,
              textTransform: "uppercase",
              paddingRight: 18,
            }}
          >
            {caption(node)}
          </Text>
        ) : null}
        <Text
          numberOfLines={2}
          style={{
            color: colors.foreground,
            fontSize: layout.titleFontSize,
            fontWeight: "700",
          }}
        >
          {titleContent(layout.titleFontSize)}
        </Text>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 4,
            marginTop: 3,
          }}
        >
          {[
            node.model,
            layout.showEffort ? node.effort : null,
            layout.showMode ? node.mode : null,
          ].map((chip, i) =>
            chip ? (
              <View
                key={i}
                style={{
                  backgroundColor: colors.surface2,
                  borderWidth: i === 2 ? 1 : 0,
                  borderColor: colors.accent,
                  borderRadius: 5,
                  paddingHorizontal: 5,
                  paddingVertical: 2,
                  maxWidth: "100%",
                  opacity: i === 1 && node.effortDefault ? 0.55 : 1,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: i === 2 ? colors.accent : colors.foregroundMuted,
                    fontSize: layout.captionFontSize,
                  }}
                >
                  {chip}
                </Text>
              </View>
            ) : null,
          )}
        </View>
      </View>
      <View style={{ position: "absolute", right: 9, top: 9 }}>
        <Badge
          node={node}
          colors={colors}
          flow={flow}
          waitingLabel={waitingLabel}
          layout={layout}
        />
      </View>
    </>
  );

  const fixedWidth = collapsed
    ? layout.collapsedRootWidth
    : compact
      ? root
        ? layout.rootWidth.compact
        : layout.childWidth.compact
      : root
        ? layout.rootWidth.regular
        : layout.childWidth.regular;

  const style = {
    ...(layout.autoWidth && !collapsed
      ? {
          minWidth: layout.minWidth,
          maxWidth: layout.maxWidth,
          paddingHorizontal: layout.padding + 2,
          paddingVertical: layout.paddingVertical,
        }
      : {
          width: fixedWidth,
          paddingHorizontal: collapsed
            ? layout.collapsedPadding
            : layout.padding,
          paddingVertical: collapsed
            ? layout.collapsedPadding
            : layout.paddingVertical,
        }),
    minHeight: layout.minHeight,
    flexDirection: layout.autoWidth
      ? ("row" as const)
      : collapsed
        ? ("column" as const)
        : layout.showChips
          ? ("row" as const)
          : ("column" as const),
    alignItems: layout.autoWidth
      ? ("center" as const)
      : collapsed
        ? ("center" as const)
        : undefined,
    justifyContent: collapsed
      ? ("center" as const)
      : !layout.autoWidth && !layout.showChips
        ? ("center" as const)
        : undefined,
    gap: collapsed
      ? layout.collapsedGap
      : !layout.autoWidth && !layout.showChips
        ? 3
        : layout.gap,
    borderWidth: 1,
    borderStyle: (!layout.showChips && node.waiting) || node.tower === "grace" ? ("dashed" as const) : undefined,
    borderColor: node.live
      ? RED
      : node.delegating
        ? AMBER
        : root
          ? colors.accent
          : colors.border,
    borderRadius: layout.borderRadius,
    backgroundColor: colors.surface1,
    shadowColor: RED,
    shadowOpacity: node.live ? layout.glowOpacity : 0,
    shadowRadius: layout.glowRadius,
    shadowOffset: { width: 0, height: 0 },
    // A role with no session yet: dimmed, and nothing to open.
    opacity: node.waiting ? 0.45 : node.kind === "subagent" ? 0.85 : 1,
  };
  const bareCard =
    open && !node.waiting ? (
      <Pressable
        ref={cardRef}
        accessibilityRole="button"
        accessibilityLabel={display.text}
        accessibilityHint={node.kind === "subagent" ? props.openParentLabel : undefined}
        onHoverIn={showTipSoon}
        onHoverOut={hideTip}
        onPressIn={hideTip}
        onPress={() => open(owningAgentId(node))}
        style={style}
      >
        {content}
      </Pressable>
    ) : (
      <Pressable ref={cardRef} accessibilityLabel={display.text} focusable={false} onHoverIn={showTipSoon} onHoverOut={hideTip} onPressIn={hideTip} style={style}>
        {content}
      </Pressable>
    );
  const extra = props.decorate?.(node);
  const card = extra ? <View style={{ gap: 3, alignItems: "flex-start" }}>{bareCard}{extra}</View> : bareCard;
  if (!node.live) {
    return subagentPill ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {card}
        {subagentPill}
      </View>
    ) : (
      card
    );
  }
  const peak = (layout.arrival + 1) / 2;
  const ping =
    phase?.interpolate({
      inputRange: [0, layout.arrival, peak, 1],
      outputRange: [1, 1, layout.arrivalFlash.scale, 1],
    }) ?? 1;
  const flash =
    phase?.interpolate({
      inputRange: [0, layout.arrival, peak, 1],
      outputRange: [0, 0, layout.arrivalFlash.opacity, 0],
    }) ?? 0;
  const flashInset = layout.autoWidth ? -1 : -2;
  const liveCard = (
    <Animated.View style={{ transform: [{ scale: ping }] }}>
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: -1,
          bottom: -1,
          left: -1,
          right: -1,
          borderRadius: layout.borderRadius,
          borderWidth: 1,
          borderColor: GLOW,
          backgroundColor: GLOW,
          shadowColor: GLOW,
          shadowOpacity: layout.arrivalFlash.opacity,
          shadowRadius: Math.max(2, layout.glowRadius * 0.6),
          shadowOffset: { width: 0, height: 0 },
          elevation: 4,
          opacity: glow.interpolate({
            inputRange: [0, 1],
            outputRange: [layout.glowOpacity * 0.32, layout.glowOpacity * 1.28],
          }),
          transform: [
            {
              scale: glow.interpolate({
                inputRange: [0, 1],
                outputRange: [
                  1,
                  1 + (layout.arrivalFlash.scale - 1) * (2 / 3),
                ],
              }),
            },
          ],
        }}
      />
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: flashInset,
          bottom: flashInset,
          left: flashInset,
          right: flashInset,
          borderRadius: layout.borderRadius,
          backgroundColor: GLOW,
          shadowColor: GLOW,
          shadowOpacity: Math.min(1, layout.glowOpacity * 5.6),
          shadowRadius: layout.glowRadius * 1.4,
          elevation: 8,
          opacity: flash,
        }}
      />
      {card}
    </Animated.View>
  );
  return subagentPill ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {liveCard}
      {subagentPill}
    </View>
  ) : (
    liveCard
  );
}

function Dashes({
  flow,
  layout,
  vertical = false,
  reverse = false,
}: {
  flow: Animated.Value;
  layout: DashboardDensityLayout;
  vertical?: boolean;
  reverse?: boolean;
}) {
  const [length, setLength] = useState(0);
  const step = layout.dashLength + layout.dashGap;
  const count = Math.ceil(length / step) + 2;
  const offset = flow.interpolate({
    inputRange: [0, 1],
    outputRange: reverse ? [step, 0] : [0, step],
  });
  return (
    <View
      pointerEvents="none"
      onLayout={(event) =>
        setLength(
          vertical
            ? event.nativeEvent.layout.height
            : event.nativeEvent.layout.width,
        )
      }
      style={{ flex: 1, overflow: "hidden" }}
    >
      <Animated.View
        style={{
          position: "absolute",
          flexDirection: vertical ? "column" : "row",
          ...(vertical ? { top: -step } : { left: -step }),
          transform: [
            vertical ? { translateY: offset } : { translateX: offset },
          ],
        }}
      >
        {Array.from({ length: count }, (_, i) => (
          <View
            key={i}
            style={{
              width: vertical ? 2 : layout.dashLength,
              height: vertical ? layout.dashLength : 2,
              marginBottom: vertical ? layout.dashGap : 0,
              marginRight: vertical ? 0 : layout.dashGap,
              backgroundColor: RED,
            }}
          />
        ))}
      </Animated.View>
    </View>
  );
}

const TREE_PAD_X = 16;

function visibleInDensity(child: TowerNode, collapseSubagents: boolean, expanded: boolean) {
  return !collapseSubagents || expanded || child.kind !== "subagent" || isLive(child.tower);
}

function treeDepth(
  node: TowerNode,
  collapseSubagents: boolean,
  expandedSubagents: Record<string, boolean>,
): number {
  const children = node.children.filter((child) => visibleInDensity(child, collapseSubagents, Boolean(expandedSubagents[node.agent.id])));
  if (!children.length) return 0;
  return (
    1 +
    Math.max(
      ...children.map((child) =>
        treeDepth(child, collapseSubagents, expandedSubagents),
      ),
    )
  );
}

function expandedTreeWidth(
  node: TowerNode,
  compact: boolean,
  layout: DashboardDensityLayout,
  expandedSubagents: Record<string, boolean>,
): number {
  const rootWidth = compact
    ? layout.rootWidth.compact
    : layout.rootWidth.regular;
  const childWidth = compact
    ? layout.childWidth.compact
    : layout.childWidth.regular;
  return (
    rootWidth +
    treeDepth(node, layout.collapseSubagents, expandedSubagents) *
      (layout.stem + layout.branch + childWidth)
  );
}

function CommandPacket({
  phase,
  junction,
  center,
  colors,
  layout,
}: {
  phase: Animated.AnimatedModulo<number>;
  junction: number;
  center: number;
  colors: Colors;
  layout: DashboardDensityLayout;
}) {
  const { stem, branch, arrival, signalDotSize, glowRadius } = layout;
  const distance = stem + Math.abs(center - junction) + branch;
  const first = (arrival * stem) / distance;
  const second = (arrival * (stem + Math.abs(center - junction))) / distance;
  const input =
    second > first ? [0, first, second, arrival, 1] : [0, first, arrival, 1];
  const x =
    second > first
      ? [0, stem, stem, stem + branch, stem + branch]
      : [0, stem, stem + branch, stem + branch];
  const y =
    second > first
      ? [junction, junction, center, center, center]
      : [junction, junction, center, center];
  const half = Math.floor(signalDotSize / 2);
  return (
    <Animated.View
      style={{
        position: "absolute",
        left: -half,
        top: -half,
        width: signalDotSize,
        height: signalDotSize,
        borderRadius: Math.ceil(signalDotSize / 2),
        backgroundColor: colors.foreground,
        shadowColor: RED,
        shadowOpacity: 1,
        shadowRadius: Math.max(2, Math.round(glowRadius * 0.6)),
        shadowOffset: { width: 0, height: 0 },
        elevation: 5,
        opacity: phase.interpolate({
          inputRange: [0, 0.02, arrival, arrival + 0.01, 1],
          outputRange: [0, 1, 1, 0, 0],
        }),
        transform: [
          {
            translateX: phase.interpolate({
              inputRange: input,
              outputRange: x,
            }),
          },
          {
            translateY: phase.interpolate({
              inputRange: input,
              outputRange: y,
            }),
          },
        ],
      }}
    />
  );
}

function Connector({
  colors,
  flow,
  layout,
  junction,
  children,
  centers,
  phases,
}: {
  colors: Colors;
  flow: Animated.Value;
  layout: DashboardDensityLayout;
  junction: number;
  children: AgentNode[];
  centers: Record<string, number>;
  phases: Record<string, Animated.AnimatedModulo<number>>;
}) {
  const { stem, branch } = layout;
  const positioned = children.filter(
    (child) => centers[child.agent.id] !== undefined,
  );
  if (!positioned.length) return null;
  const ys = positioned.map((child) => centers[child.agent.id]!);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        bottom: 0,
        width: stem + branch,
      }}
    >
      {max > min && (
        <View
          style={{
            position: "absolute",
            left: stem,
            top: min + 8,
            height: Math.max(0, max - min - 16),
            borderLeftWidth: 1,
            borderColor: colors.border,
          }}
        />
      )}
      {positioned.map((child) => {
        const center = centers[child.agent.id]!;
        const delta = center - junction;
        const straight = Math.abs(delta) < 1 || positioned.length === 1;
        const radius = Math.min(8, Math.abs(delta));
        const above = delta < 0;
        return (
          <View
            key={child.agent.id}
            style={{
              position: "absolute",
              left: stem,
              top: 0,
              bottom: 0,
              width: branch,
            }}
          >
            {straight ? (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: center,
                  borderTopWidth: 1,
                  borderColor: colors.border,
                  borderStyle: child.waiting ? "dashed" : "solid",
                }}
              />
            ) : (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: above ? center : center - radius,
                  height: radius,
                  borderLeftWidth: 1,
                  borderColor: colors.border,
                  borderStyle: child.waiting ? "dashed" : "solid",
                  ...(above
                    ? { borderTopWidth: 1, borderTopLeftRadius: radius }
                    : { borderBottomWidth: 1, borderBottomLeftRadius: radius }),
                }}
              />
            )}
            {child.live && (
              <>
                {Math.abs(delta) > 0 && (
                  <View
                    style={{
                      position: "absolute",
                      left: 0,
                      top: Math.min(center, junction),
                      height: Math.abs(delta),
                      width: 2,
                    }}
                  >
                    <Dashes flow={flow} layout={layout} vertical reverse={above} />
                  </View>
                )}
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: center,
                    height: 2,
                  }}
                >
                  <Dashes flow={flow} layout={layout} />
                </View>
              </>
            )}
          </View>
        );
      })}
      {positioned.some((child) => child.live) && (
        <View
          style={{
            position: "absolute",
            left: 0,
            top: junction,
            width: stem,
            height: 2,
          }}
        >
          <Dashes flow={flow} layout={layout} />
        </View>
      )}
      {positioned
        .filter((child) => child.live)
        .map((child) => (
          <CommandPacket
            key={child.agent.id}
            phase={phases[child.agent.id]!}
            junction={junction}
            center={centers[child.agent.id]!}
            colors={colors}
            layout={layout}
          />
        ))}
    </View>
  );
}

function Tree(props: TreeProps & { root?: boolean; collapseRoot?: boolean }) {
  const {
    node,
    colors,
    flow,
    packet,
    layout,
    subagentLabel,
    expandedSubagents,
    toggleSubagents,
  } = props;
  const subagents = useMemo(
    () => node.children.filter((child) => child.kind === "subagent" && !isLive(child.tower)),
    [node.children],
  );
  const collapseSubagents = layout.collapseSubagents && subagents.length > 0;
  const subagentsExpanded = Boolean(expandedSubagents[node.agent.id]);
  const visibleChildren = useMemo(
    () =>
      node.children.filter((child) => visibleInDensity(child, collapseSubagents, subagentsExpanded)),
    [collapseSubagents, subagentsExpanded, node.children],
  );
  const [height, setHeight] = useState(0);
  const [heights, setHeights] = useState<Record<string, number>>({});
  useEffect(() => {
    const ids = new Set(visibleChildren.map((child) => child.agent.id));
    setHeights((previous) => {
      const entries = Object.entries(previous).filter(([id]) => ids.has(id));
      return entries.length === Object.keys(previous).length
        ? previous
        : Object.fromEntries(entries);
    });
  }, [visibleChildren]);
  const centers: Record<string, number> = {};
  let offset = 0;
  let measured = true;
  for (const child of visibleChildren) {
    const rowHeight = heights[child.agent.id];
    if (rowHeight === undefined) measured = false;
    if (measured && rowHeight !== undefined) {
      centers[child.agent.id] = offset + rowHeight / 2;
      offset += rowHeight;
    }
  }
  const childKey = JSON.stringify(
    visibleChildren.map((child) => child.agent.id),
  );
  const phases = useMemo(() => {
    const ids: string[] = JSON.parse(childKey);
    return Object.fromEntries(
      ids.map((id, index) => [
        id,
        Animated.modulo(
          Animated.add(packet, index / Math.max(1, ids.length)),
          1,
        ),
      ]),
    );
  }, [childKey, packet]);
  const rowPadY = layout.autoWidth ? 3 : layout.showChips ? 6 : 4;
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Card
        {...props}
        subagentCount={collapseSubagents ? subagents.length : 0}
        subagentCountLabel={
          collapseSubagents ? subagentLabel(subagents.length) : undefined
        }
        subagentsExpanded={subagentsExpanded}
        onToggleSubagents={
          collapseSubagents ? () => toggleSubagents(node.agent.id) : undefined
        }
      />
      {visibleChildren.length > 0 && (
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              top: "50%",
              width: layout.stem,
              height: 1,
              backgroundColor: colors.border,
            }}
          />
          <Connector
            colors={colors}
            flow={flow}
            layout={layout}
            junction={height / 2}
            children={visibleChildren}
            centers={centers}
            phases={phases}
          />
          {visibleChildren.map((child) => (
            <View
              key={child.agent.id}
              onLayout={(event) => {
                const rowHeight = event.nativeEvent.layout.height;
                setHeights((previous) =>
                  previous[child.agent.id] === rowHeight
                    ? previous
                    : { ...previous, [child.agent.id]: rowHeight },
                );
              }}
              style={{
                paddingLeft: layout.stem + layout.branch,
                paddingVertical: rowPadY,
              }}
            >
              <Tree
                {...props}
                root={false}
                collapseRoot={false}
                node={child}
                phase={phases[child.agent.id]}
              />
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function AnimationAnchor({ value }: { value: Animated.Value }) {
  const opacity = useMemo(
    () =>
      value.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 0],
      }),
    [value],
  );
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        width: 0,
        height: 0,
        opacity,
      }}
    />
  );
}

/** Keeps the shared agent list fresh: agent events invalidate it at most once a second without cancelling a fetch in flight. */
function useAgentsRefresh(hostId: string, paseo: PaseoApi) {
  const client = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void client.invalidateQueries(
          { queryKey: ["dashboard", "agents", hostId] },
          { cancelRefetch: false },
        );
      }, 1000);
    };
    const off = paseo.agents.subscribe(refresh);
    let active = true;
    let release: (() => void) | null = null;
    void paseo.agents
      .list({ subscribe: {} })
      .then(({ subscription }) => {
        if (active)
          release = () => {
            void subscription.release().catch(() => {});
          };
        else void subscription.release().catch(() => {});
      })
      .catch(() => {});
    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
      off();
      release?.();
    };
  }, [paseo, client, hostId]);
}

/** Returns true only when sub-agent state visible on the dashboard changed (ignoring pure heartbeat timestamps). */
export function hasVisibleSubagentChange(
  previous: Record<string, ProviderSubagent | null>,
  next: Record<string, ProviderSubagent | null>,
): boolean {
  if (previous === next) return false;
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    const a = previous[key];
    const b = next[key];
    if (a === b) continue;
    if (!a || !b) return true;
    if (
      a.id !== b.id ||
      a.parentAgentId !== b.parentAgentId ||
      a.parentSubagentId !== b.parentSubagentId ||
      a.title !== b.title ||
      a.description !== b.description ||
      a.model !== b.model ||
      a.status !== b.status
    ) {
      return true;
    }
  }
  return false;
}

/** Keeps sub-agents in stable creation order so periodic timeline refreshes never shuffle rows. */
export function sortSubagentAgents(agents: readonly DashboardAgent[]): DashboardAgent[] {
  return [...agents].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function useHostActivity(hostId: string, paseo: PaseoApi, includeProviders = false) {
  const client = useQueryClient();
  const [live, setLive] = useState<Record<string, ProviderSubagent | null>>({});
  const latestLiveRef = useRef<Record<string, ProviderSubagent | null>>({});
  const committedLiveRef = useRef<Record<string, ProviderSubagent | null>>({});
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const coalesce = (fn: () => void, delayMs = 1000) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      return () => {
        if (timer !== null) return;
        timer = setTimeout(() => {
          timers.delete(timer!);
          timer = null;
          fn();
        }, delayMs);
        timers.add(timer);
      };
    };
    const invalidate = (key: string) =>
      void client.invalidateQueries(
        { queryKey: ["dashboard", key, hostId] },
        { cancelRefetch: false },
      );
    const refreshWorkspaces = coalesce(() => {
      invalidate("workspaces");
      invalidate("projects");
    });
    const flushSubagents = coalesce(() => {
      if (!hasVisibleSubagentChange(committedLiveRef.current, latestLiveRef.current)) return;
      committedLiveRef.current = latestLiveRef.current;
      setLive(latestLiveRef.current);
    }, 600);
    const off = [
      paseo.workspaces.subscribe(refreshWorkspaces),
      paseo.projects.subscribe(refreshWorkspaces),
    ];
    if (includeProviders) off.push(paseo.providers.subscribe(coalesce(() => invalidate("providers"))));
    const events = paseo.observeEvents(["agent.provider_subagents.update"]);
    events.subscribe({
      snapshot() {},
      update(message) {
        if (message.type !== "agent.provider_subagents.update") return;
        const next = applySubagentUpdate(latestLiveRef.current, message.payload);
        if (next === latestLiveRef.current) return;
        latestLiveRef.current = next;
        // Compare the batch once, even when dozens of children send heartbeats.
        flushSubagents();
      },
    });
    let active = true;
    const releases: Array<() => void> = [];
    void paseo.workspaces
      .list({ subscribe: {} })
      .then(({ subscription }) => {
        if (active)
          releases.push(() => {
            void subscription.release().catch(() => {});
          });
        else void subscription.release().catch(() => {});
      })
      .catch(() => {});
    return () => {
      active = false;
      timers.forEach(clearTimeout);
      void events.release().catch(() => {});
      off.forEach((f) => f());
      releases.forEach((f) => f());
    };
  }, [paseo, client, hostId, includeProviders]);
  useAgentsRefresh(hostId, paseo);
  const agents = useQuery({
    queryKey: ["dashboard", "agents", hostId],
    gcTime: 0,
    retry: false,
    refetchInterval: 15_000,
    queryFn: () => collectPages((cursor) => paseo.agents.list({ page: { limit: 100, cursor } })),
  });
  const parentAgents = useMemo(() => (agents.data ?? []).flatMap(({ agent }) =>
    agent.workspaceId && !isHidden(agent) ? [agent] : [],
  ), [agents.data]);
  const ids = useMemo(() => parentAgents.filter((agent) => agentActivity(agent) !== "idle").map(({ id }) => id).sort(), [parentAgents]);
  const subagents = useQuery({
    queryKey: ["dashboard", "subagents", hostId, ids],
    enabled: ids.length > 0,
    gcTime: 0,
    refetchInterval: 30_000,
    queryFn: async () => {
      const discovered: ProviderSubagent[] = [];
      for (let start = 0; start < ids.length; start += 12) {
        const results = await Promise.allSettled(ids.slice(start, start + 12).map(async (id) => {
          const page = await paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 200 });
          return subagentsFromTimeline(id, page.entries);
        }));
        for (const result of results) {
          if (result.status === "fulfilled") discovered.push(...result.value);
        }
      }
      return discovered;
    },
  });
  const dashboardAgents = useMemo(() => [
    ...parentAgents,
    ...sortSubagentAgents(subagentAgents(mergeSubagents(subagents.data ?? [], live), parentAgents)),
  ], [parentAgents, subagents.data, live]);
  const workspaces = useQuery({
    queryKey: ["dashboard", "workspaces", hostId],
    queryFn: () => collectPages((cursor) => paseo.workspaces.list({ page: { limit: 100, cursor } })),
    refetchInterval: 60_000,
    gcTime: 0,
    retry: false,
  });
  const projects = useQuery({
    queryKey: ["dashboard", "projects", hostId],
    queryFn: () => paseo.projects.list(),
    refetchInterval: 60_000,
    gcTime: 0,
    retry: false,
  });
  return { agents, dashboardAgents, workspaces, projects, paseo, hostId };
}

export function useDashboardData(hostId: string) {
  const paseo = usePaseo();
  const routing = useTowerRouting(hostId);
  const graceMinutes = routing.config.graceMinutes;
  const activity = useHostActivity(hostId, paseo, true);
  const { agents } = activity;
  const [now, setNow] = useState(Date.now);
  const [history, setHistory] = useState<ActivityHistory>(() => new Map());
  useEffect(() => {
    if (!agents.data) return;
    const at = Date.now();
    setHistory((previous) => trackActive(previous, agents.data.map(({ agent }) => agent), at));
    setNow(at);
  }, [agents.data]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);
  const activityOf = useCallback((node: AgentNode) => {
    const at = history.get(node.agent.id)?.at ?? Date.parse(node.agent.updatedAt ?? "");
    return towerActivity(node.agent, Math.min(at, now), now, graceMinutes * 60_000);
  }, [history, now, graceMinutes]);
  const providers = useQuery({
    queryKey: ["dashboard", "providers", hostId],
    queryFn: () => paseo.providers.snapshot(),
  });
  const defaultEfforts = useMemo(() => {
    const defaults: Record<string, string> = {};
    for (const entry of providers.data?.entries ?? []) {
      for (const model of entry.models ?? []) {
        if (model.defaultThinkingOptionId) {
          defaults[`${entry.provider}/${model.id}`] =
            model.defaultThinkingOptionId;
        }
      }
    }
    return defaults;
  }, [providers.data]);
  const icons = useMemo(
    () =>
      new Map(
        (providers.data?.entries ?? []).map((p) => [p.provider, p.iconSvg]),
      ),
    [providers.data],
  );
  return { ...activity, defaultEfforts, icons, activityOf, routing };
}

type DashboardData = ReturnType<typeof useDashboardData>;

export function AgentDashboardView({ data, agents, workspaceIds, colors, compact, open }: {
  data: DashboardData;
  agents: DashboardAgent[];
  workspaceIds: string[];
  colors: Colors;
  compact: boolean;
  open?: (id: string) => void;
}) {
  const { defaultEfforts, icons, activityOf, routing } = data;
  const flow = useRef(new Animated.Value(0)).current;
  const glow = useRef(new Animated.Value(0)).current;
  const packet = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(packet, {
        toValue: 1,
        duration: 1600,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [packet]);
  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(glow, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(glow, {
          toValue: 0,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [glow]);
  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(flow, {
        toValue: 1,
        duration: 900,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [flow]);
  const { t } = useTranslation(messages);
  // Closed sessions are excluded by the dashboard query. Preserve idle siblings for the fold control.
  const fullForest = useMemo(() => buildAgentForest(agents, workspaceIds, { showClosed: true, defaultEfforts }),
    [agents, workspaceIds, defaultEfforts]);
  const [expandedIdle, setExpandedIdle] = useState<ReadonlySet<string>>(() => new Set());
  const forest = useMemo(() => towerForest(fullForest, "active", activityOf, expandedIdle), [fullForest, activityOf, expandedIdle]);
  const counts = towerCounts([fullForest], activityOf);
  const pad = compact ? 12 : 16;
  const [panelWidth, setPanelWidth] = useState(0);
  const [expandedSubagents, setExpandedSubagents] = useState<
    Record<string, boolean>
  >({});
  const toggleSubagents = (id: string) =>
    setExpandedSubagents((current) => ({ ...current, [id]: !current[id] }));
  const layout = useMemo(() => densityLayout(DEFAULT_DENSITY), []);
  const widestTree = useMemo(
    () =>
      forest.trees.reduce(
        (max, node) =>
          Math.max(
            max,
            expandedTreeWidth(
              node,
              compact,
              layout,
              expandedSubagents,
            ),
          ),
        0,
      ),
    [forest.trees, compact, layout, expandedSubagents],
  );
  const collapseRoot =
    panelWidth > 0 && widestTree > panelWidth - (pad + TREE_PAD_X) * 2;
  const treeProps = {
    hostId: data.hostId,
    colors,
    compact: compact,
    layout,
    icons,
    flow,
    glow,
    packet,
    open,
    caption: (node: AgentNode) =>
      node.role ||
      (node.kind === "orchestrator"
        ? t("orchestrator")
        : node.kind === "planner"
          ? t("planner")
          : node.kind === "subagent"
            ? node.agent.subagentType
              ? `${t("subagent")} · ${node.agent.subagentType}`
              : t("subagent")
            : node.agent.provider),
    waitingLabel: t("waiting"),
    openParentLabel: t("openParentAgent"),
    subagentLabel: (count: number) => t("subagentCount", { count }),
    expandedSubagents,
    toggleSubagents,
    routeReason: (node: TowerNode) => node.waiting ? undefined : t(routeLabels(routing.status, routing.matches.has(node.agent.id)).reason),
    decorate: (node: TowerNode) => node.waiting ? null : (
      <>
        <AgentRoute node={node} colors={colors} status={routing.status}
          matched={routing.matches.has(node.agent.id)} group={node.model !== null && routing.groups.has(node.model)} />
        {node.tower === "grace" ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.grace")}</Text> : null}
        {node.idleCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: expandedIdle.has(node.agent.id) }}
            onPress={() => setExpandedIdle((current) => {
              const next = new Set(current);
              if (next.has(node.agent.id)) next.delete(node.agent.id);
              else next.add(node.agent.id);
              return next;
            })}
            style={{ paddingHorizontal: 6, paddingVertical: 3, borderColor: colors.border, borderWidth: 1, borderRadius: 6 }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {expandedIdle.has(node.agent.id) ? t("tower.collapseIdle") : t("tower.idleFold", { count: node.idleCount })}
            </Text>
          </Pressable>
        ) : null}
      </>
    ),
  };
  const content = (
    <>
          {!forest.trees.length && !forest.solo.length ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {t("tower.noActive")}
            </Text>
          ) : (
            <>
              {forest.trees.length > 0 && (
                <View
                  style={{
                    paddingHorizontal: TREE_PAD_X,
                    paddingVertical: 12,
                    gap: 26,
                    alignItems: "flex-start",
                  }}
                >
                  {forest.trees.map((node) => (
                    <Tree
                      key={node.agent.id}
                      {...treeProps}
                      node={node}
                      root
                      collapseRoot={collapseRoot}
                    />
                  ))}
                </View>
              )}
              {forest.solo.length > 0 && (
                <View
                  style={{
                    gap: 12,
                    width:
                      panelWidth > 0
                        ? Math.max(0, panelWidth - pad * 2)
                        : undefined,
                  }}
                >
                  <Text
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 11,
                      fontWeight: "700",
                      textTransform: "uppercase",
                      letterSpacing: 1,
                    }}
                  >
                    {t("soloAgents")}
                  </Text>
                  <View
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}
                  >
                    {forest.solo.map((node) => (
                      <Card key={node.agent.id} {...treeProps} node={node} />
                    ))}
                  </View>
                </View>
              )}
            </>
          )}
    </>
  );
  const [tip, setTip] = useState<TooltipData | null>(null);
  const rootRef = useRef<View>(null);
  const pendingTip = useRef<string | null>(null);
  const tooltipApi = useMemo<TooltipApi>(() => ({
    // The card reports window coordinates; the root is measured the same way and the difference is the position inside the root.
    show: (data) => {
      pendingTip.current = data.key;
      rootRef.current?.measureInWindow((rootX, rootY, rootWidth, rootHeight) => {
        if (pendingTip.current !== data.key) return;
        // Keep the last measured tooltip size: onLayout only fires again when the size changes.
        setTip((current) => ({ ...data, x: data.x - rootX, y: data.y - rootY, rootWidth, rootHeight, tipWidth: current?.tipWidth ?? 0, tipHeight: current?.tipHeight ?? 0 }));
      });
    },
    hide: (key) => {
      if (pendingTip.current === key) pendingTip.current = null;
      setTip((current) => (current?.key === key && current.shown ? { ...current, shown: false } : current));
    },
  }), []);
  const dropTip = useCallback(() => setTip((current) => (current && !current.shown ? null : current)), []);
  return (
    <TooltipContext.Provider value={tooltipApi}>
      <View ref={rootRef} collapsable={false} style={{ overflow: "visible" }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, paddingHorizontal: pad, paddingTop: 10 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("tower.workingCount", { count: counts.working })}</Text>
        <Text style={{ color: counts.awaiting ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>{t("tower.awaitingCount", { count: counts.awaiting })}</Text>
      </View>
      <AnimationAnchor value={flow} />
      <AnimationAnchor value={glow} />
      <AnimationAnchor value={packet} />
      <ScrollView
        horizontal
        contentContainerStyle={{ flexGrow: 1 }}
        onLayout={(event) => setPanelWidth(event.nativeEvent.layout.width)}
      >
        <View style={{ flexGrow: 1, flexShrink: 0, padding: pad, gap: 12 }}>{content}</View>
      </ScrollView>
      {Platform.OS === "web" && tip ? (
        <DashboardTooltip
          tip={tip}
          colors={colors}
          onHidden={dropTip}
          measured={({ width, height }) => setTip((current) => current && (current.tipWidth === width && current.tipHeight === height ? current : { ...current, tipWidth: width, tipHeight: height }))}
        />
      ) : null}
      </View>
    </TooltipContext.Provider>
  );
}
