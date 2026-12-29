import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { SubscriptionCard } from "../../shared/widget/types";
import type { WidgetMessageKey } from "./i18n";

export function WidgetPreview({ colors, t, card, used = false }: {
  colors: PluginSurfaceProps["theme"]["colors"];
  t: (key: WidgetMessageKey) => string;
  card?: SubscriptionCard;
  used?: boolean;
}) {
  const primary = card?.windows[0];
  const expired = primary?.expired || !!(primary?.resetsAt && Date.parse(primary.resetsAt) <= Date.now());
  const remaining = card ? primary?.remainingPercent : 74;
  const pct = expired ? null : used ? primary?.usedPercent : remaining;
  const valueLabel = !expired && primary?.valueLabel;
  const cached = card && (card.stale || card.usageStale || card.status !== "available");
  const note = expired ? t("nav.expired") : pct == null && !valueLabel ? t("nav.noQuota") : cached ? t("nav.cached") : null;
  const tone = remaining == null || expired || cached ? colors.foregroundMuted
    : remaining <= 10 ? colors.statusDanger : remaining <= 25 ? colors.statusWarning : colors.accent;
  const total = card ? card.usage?.today.totalTokens : 126400;
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  return (
    <View style={{ alignItems: "center", gap: 8 }}>
      <View style={{ backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border,
        borderRadius: 24, width: 176, maxWidth: "100%", minHeight: 164, padding: 16, gap: 12, justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: "700", flexShrink: 1 }}>{card?.label ?? "Codex"}</Text>
          <Text numberOfLines={1} style={{ ...muted, maxWidth: "45%" }}>{card ? primary?.label : "5h"}</Text>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={muted}>{t(used && !valueLabel ? "config.used" : "config.remaining").replace(/\s*%$/, "")}</Text>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: tone, fontSize: 30, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {valueLabel || (pct == null ? "—" : Math.round(pct) + "%")}
          </Text>
          {!valueLabel && <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.surface2 }}>
            <View style={{ height: 5, borderRadius: 3, backgroundColor: tone, width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }} />
          </View>}
        </View>
        <Text numberOfLines={1} style={muted}>{t("nav.today")} {total == null ? "—" : total.toLocaleString()} Token</Text>
      </View>
      <Text style={[muted, note && { color: colors.statusWarning }]}>{note ?? t(card ? "nav.preview" : "nav.sample")}</Text>
    </View>
  );
}
