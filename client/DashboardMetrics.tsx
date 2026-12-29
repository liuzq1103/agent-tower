import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { TokenSummary } from "../shared/widget/rpc";
import type { proxySummary } from "../shared/tower-proxy";
import { useTowerTranslation } from "./i18n";
import { tokens } from "./TokenOverview";

type Colors = PluginScreenProps["theme"]["colors"];
type Node = ReturnType<typeof proxySummary>["readings"][number] & { delay: string; color: string };
type Common = {
  title: string;
  label: string;
  value: string;
  hint?: string;
  color?: string;
  pending?: boolean;
  warning?: string;
};
type Usage = Common & { id: "usage"; summary?: TokenSummary };
type Quota = Common & {
  id: "quota";
  pinned: boolean;
  remaining?: number;
  reset?: string;
  companion?: { label: string; value: string };
};
type Connections = Common & {
  id: "proxy";
  nodes?: Node[];
  services?: string;
  measuredAt?: string;
  detail?: string;
};
export type Entry = Usage | Quota | Connections;
type Tile<T extends Entry> = { item: T; colors: Colors; width: number; expanded: boolean };

function Heading({ item, colors, expanded, width }: Tile<Entry>) {
  const ink = expanded ? colors.accent : colors.foregroundMuted;
  const pinned = item.id === "quota" && item.pinned;
  const arrow = !(item.id === "proxy" && item.nodes) && width >= (pinned ? 114 : 81);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0, flexShrink: 1, gap: 3 }}>
      {pinned && <View><Icon name="Pin" size={13} color={colors.accent} /></View>}
      <Text numberOfLines={1} style={{ color: ink, lineHeight: 16, fontSize: 12, fontWeight: "500", flexShrink: 1, minWidth: 0 }}>{item.label}</Text>
      {item.warning && <Text numberOfLines={1} style={{ fontSize: 11, color: colors.statusWarning, flexShrink: 0 }}>
        {width < 220 ? "!" : item.warning}
      </Text>}
      {arrow && <View><Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={13} color={ink} /></View>}
    </View>
  );
}

function Value({ item, colors, width }: Tile<Entry>) {
  const size = item.pending || item.value.length > 8 ? 13 : width < 165 ? 16 : 18;
  return (
    <Text numberOfLines={1} style={{ color: item.pending ? colors.foregroundMuted : item.color ?? colors.foreground,
      fontSize: size, lineHeight: 22, fontWeight: "600", fontVariant: ["tabular-nums"],
      flexShrink: item.pending || item.value.length > 8 ? 1 : 0, maxWidth: "100%" }}>{item.value}</Text>
  );
}

function UsageTile(props: Tile<Usage>) {
  const { item, colors, width } = props;
  const { t } = useTowerTranslation();
  const { summary } = item;
  const extra = summary && width >= 195;
  const showChart = extra && width >= 286 && summary.trend.length > 1;
  const showSplit = extra && width >= 410;
  const condensed = width < 238 || (showChart && width < 338) || (showSplit && width < 450);
  const small = { fontSize: condensed ? 11 : 12, lineHeight: 17, color: colors.foregroundMuted };
  const total = summary && t("tower.weekUsage") + " " + tokens(summary.week.totalTokens);
  const peak = showChart ? Math.max(1, ...summary.trend.map(d => d.totalTokens)) : 1;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
      <View style={{ minWidth: 0, gap: 3, maxWidth: "100%" }}>
        <Heading {...props} item={condensed ? { ...item, label: t("tower.tokenShort") } : item} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Value {...props} />
          {!extra && width >= 160 && item.hint ? <Text numberOfLines={1} style={{ ...small, flexShrink: 1 }}>{item.hint}</Text> : null}
        </View>
      </View>
      {extra && <View style={{ gap: 4, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={small}>{item.hint}</Text>
        <Text numberOfLines={1} style={small}>{t(condensed ? "tower.cacheShort" : "tower.cacheRate")} {summary.today.cacheHitPercent == null
          ? "—" : summary.today.cacheHitPercent + "%"}</Text>
      </View>}
      {showSplit && <View style={{ gap: 4, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={small}>{t("tower.tokenInput")} {tokens(summary.today.inputTokens)}</Text>
        <Text numberOfLines={1} style={small}>{t("tower.tokenOutput")} {tokens(summary.today.outputTokens)}</Text>
      </View>}
      {showChart && <View style={{ gap: 4, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ ...small, fontSize: 11 }}>{total}</Text>
        <View style={{ height: 18, flexDirection: "row", gap: 4, alignItems: "flex-end" }}>
          {summary.trend.map((d, i) => (
            <View key={d.date} style={{ flex: 1, minWidth: 0, borderRadius: 2,
              height: d.totalTokens ? Math.max(3, Math.round(18 * d.totalTokens / peak)) : 2,
              backgroundColor: d.totalTokens ? colors.accent : colors.foregroundMuted,
              opacity: d.totalTokens && i === summary.trend.length - 1 ? 1 : 0.38 }} />
          ))}
        </View>
      </View>}
    </View>
  );
}

// Leave the period visible when the model or account name needs to ellipsize.
function Period({ label, color, compact }: { label: string; color: string; compact?: boolean }) {
  const split = label.lastIndexOf("·");
  const prefix = split < 0 ? "" : label.slice(0, split).trim();
  const suffix = label.slice(split + 1).trim();
  const style = { color, fontSize: 12, lineHeight: 16 };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0, flexShrink: 1, gap: 3 }}>
      {prefix && !compact ? <Text numberOfLines={1} style={{ ...style, flexShrink: 1, minWidth: 0 }}>{prefix} ·</Text> : null}
      <Text numberOfLines={1} style={{ ...style, flexShrink: suffix.length > 6 ? 1 : 0, maxWidth: "100%" }}>{suffix}</Text>
    </View>
  );
}

function QuotaTile(props: Tile<Quota>) {
  const { item, colors, width } = props;
  const detail = width >= (item.pinned ? 220 : 264);
  const meter = item.remaining !== undefined && width >= (item.pinned ? 158 : 208);
  const hint = item.hint;
  const muted = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 };
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 5 }}>
        <Heading {...props} />
        {width >= 215 && item.reset ? <Text numberOfLines={1} style={{ ...muted, fontSize: width < 255 ? 11 : 12, flexShrink: 0, maxWidth: "60%" }}>{item.reset}</Text> : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: width < 140 ? 5 : 8 }}>
        <Value {...props} />
        {hint ? <Period label={hint} color={muted.color} compact={width < 142} /> : null}
        {meter && <View style={{ flex: 1, minWidth: 36, borderRadius: 3, height: 5, backgroundColor: colors.border, overflow: "hidden" }}>
          <View style={{ height: 5, borderRadius: 3, backgroundColor: item.color ?? colors.accent,
            width: `${Math.max(0, Math.min(100, item.remaining ?? 0))}%` }} />
        </View>}
        {detail && item.companion ? <View style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "39%" }}>
          <Period label={item.companion.label} color={muted.color} />
          <Text numberOfLines={1} style={{ ...muted, flexShrink: 0 }}>{item.companion.value}</Text>
        </View> : null}
      </View>
    </View>
  );
}

function ConnectionsTile(props: Tile<Connections>) {
  const { item, colors, width } = props;
  const { nodes } = item;
  const stacked = !!nodes && width < 194;
  const single = nodes?.length === 1;
  const muted = { fontSize: 12, color: colors.foregroundMuted, lineHeight: 16 };
  const valueColor = item.color ?? colors.foreground;
  const service = (node: Node) => node.services.map(s => s.label + (node.services.length > 1 ? " ×" + s.count : "")).join("  ·  ");
  const showCount = !!nodes && !stacked && width >= 305;
  const extra = nodes ? showCount && item.services : item.hint;
  return (
    <View style={{ flexDirection: stacked ? "column" : "row", alignItems: "stretch",
      justifyContent: "space-between", gap: stacked ? 2 : width < 300 ? 10 : 18 }}>
      <View style={{ gap: 3, minWidth: 0, flexShrink: nodes ? 0 : 1 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 3 }}>
          <Heading {...props} />
          {stacked && <Text numberOfLines={1} style={{ color: valueColor, lineHeight: 15, fontSize: 13, fontWeight: "600" }}>{item.value}</Text>}
        </View>
        {!stacked && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Value {...props} />
          {width >= 150 && extra ? <>
            <Text style={muted}>·</Text>
            <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>{extra}</Text>
          </> : null}
        </View>}
      </View>
      {nodes && <View style={{ flex: stacked ? undefined : 1, minWidth: 0, justifyContent: "center", gap: stacked ? 1 : 4 }}>
        {single && !stacked && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ ...muted, flex: 1 }}>{service(nodes[0])}</Text>
          {width >= 340 && item.measuredAt ? <Text style={muted}>{item.measuredAt}</Text> : null}
        </View>}
        {nodes.map(node => (
          <View key={node.name} style={{ flexDirection: "row", alignItems: "center", gap: stacked ? 4 : 8 }}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, minWidth: 0, color: colors.foreground, lineHeight: stacked ? 15 : 17, fontSize: stacked ? 11 : 12 }}>
              {node.name}
            </Text>
            {!single && width >= 394 && <Text numberOfLines={1} style={{ ...muted, width: "35%", fontSize: 11 }}>
              {node.services[0].label}{node.services.length > 1 ? " +" + (node.services.length - 1) : ""}
            </Text>}
            {(!single || node.connections !== Number(item.value)) && width >= 270 && <Text style={{ ...muted, fontSize: 11 }}>×{node.connections}</Text>}
            <Text numberOfLines={1} style={{ color: node.color, lineHeight: stacked ? 15 : 17, fontSize: stacked ? 11 : 12,
              fontWeight: "600", fontVariant: ["tabular-nums"], textAlign: "right", minWidth: stacked ? 0 : 48 }}>{node.delay}</Text>
          </View>
        ))}
      </View>}
      {!nodes && width >= 246 && item.detail && (
        <View style={{ justifyContent: "center", minWidth: 0, flexShrink: 1, gap: 4 }}>
          {item.services && <Text style={muted} numberOfLines={1}>{item.services}</Text>}
          <Text numberOfLines={1} style={{ ...muted, color: valueColor }}>{item.detail}</Text>
        </View>
      )}
    </View>
  );
}

export function SummaryTile({ item, colors, expanded, disabled, compact, narrow, first, toggle }: {
  item: Entry; colors: Colors; expanded: boolean; disabled: boolean; compact: boolean; narrow: boolean;
  first: boolean; toggle: () => void;
}) {
  const [measured, setMeasured] = useState(0);
  const padding = narrow ? 4 : compact ? 8 : 13;
  const width = measured - padding * 2;
  const tight = item.id === "proxy" && width < 194 && item.nodes?.length === 2;
  const flex = item.id === "proxy" ? (compact ? 1.28 : 1.33) : item.id === "quota" ? 1.12 : 1;
  const props = { colors, expanded, width };
  return (
    <View style={{ flex, minWidth: 0, paddingLeft: first ? 0 : 4, marginLeft: first ? 0 : 4,
      borderLeftWidth: first ? 0 : 1, borderColor: colors.border }}>
      <Pressable accessibilityRole="button" accessibilityLabel={item.title} aria-expanded={expanded}
        aria-busy={!!item.pending} disabled={disabled} onLayout={e => setMeasured(Math.floor(e.nativeEvent.layout.width))}
        onPress={toggle} style={({ pressed }) => ({ borderRadius: 8, paddingHorizontal: padding,
          minHeight: compact ? 56 : 60, paddingVertical: tight ? 3 : 6, justifyContent: "center",
          backgroundColor: pressed || expanded ? colors.surface2 : undefined })}>
        {item.id === "usage" ? <UsageTile item={item} {...props} />
          : item.id === "quota" ? <QuotaTile item={item} {...props} />
          : <ConnectionsTile item={item} {...props} />}
      </Pressable>
    </View>
  );
}
