import type { PluginTimelineItemProps, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { towerArchivesRpc, type archiveTimelineSchema } from "../shared/tower-archive";
import type { z } from "zod";
import { messages } from "./i18n";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

export function ArchiveAction({ colors, pending, failure, onConfirm }: {
  colors: Colors;
  pending: boolean;
  failure?: "busy" | "unavailable";
  onConfirm: () => void;
}) {
  const { t } = useTranslation(messages);
  const [confirm, setConfirm] = useState(false);
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable accessibilityRole="button" disabled={pending}
          onPress={() => {
            if (confirm) {
              setConfirm(false);
              onConfirm();
            } else setConfirm(true);
          }}
          style={{ paddingHorizontal: 6, paddingVertical: 4, opacity: pending ? 0.5 : 1, borderWidth: 1, borderRadius: 6, borderColor: confirm ? colors.statusDanger : colors.border }}>
          <Text style={{ color: confirm ? colors.statusDanger : colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            {t(confirm ? "tower.archiveConfirm" : "tower.archive")}
          </Text>
        </Pressable>
        {confirm ? (
          <Pressable accessibilityRole="button" onPress={() => setConfirm(false)} style={{ paddingVertical: 4 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("tower.archiveCancel")}</Text>
          </Pressable>
        ) : null}
      </View>
      {failure ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 11 }}>
        {t(failure === "busy" ? "tower.archiveBusy" : "archiveFailed")}
      </Text> : null}
    </View>
  );
}

export function ArchivesToggle({ colors, open, toggle }: { colors: Colors; open: boolean; toggle: () => void }) {
  const { t } = useTranslation(messages);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={toggle}
      style={{ alignSelf: "flex-start", paddingVertical: 5, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: open ? colors.accent : colors.border, backgroundColor: colors.surface1 }}>
      <Text style={{ color: open ? colors.accent : colors.foreground, fontSize: 12, fontWeight: "600" }}>{t("tower.archives")}</Text>
    </Pressable>
  );
}

const PAGE_SIZE = 20;

export function TowerArchives({ hostId, workspaceIds, colors }: { hostId: string; workspaceIds: string[]; colors: Colors }) {
  const { t } = useTranslation(messages);
  const read = useRpc(towerArchivesRpc);
  const archives = useInfiniteQuery({
    queryKey: ["agent-tower", "archives", hostId, workspaceIds],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => read({ workspaceIds, offset: pageParam, limit: PAGE_SIZE }),
    getNextPageParam: (page, pages) => page.hasMore ? pages.length * PAGE_SIZE : undefined,
  });
  const rows = archives.data?.pages.flatMap((page) => page.records) ?? [];
  const secondary = { color: colors.foregroundMuted, fontSize: 12 };
  return (
    <View style={{ padding: 12, gap: 8, borderRadius: 8, borderColor: colors.border, borderWidth: 1, backgroundColor: colors.surface1 }}>
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }}>{t("tower.archives")}</Text>
      {archives.isLoading ? <Text style={secondary}>{t("loading")}</Text> : null}
      {archives.isError ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("dashboardError")}</Text> : null}
      {archives.isSuccess && rows.length === 0 ? <Text style={secondary}>{t("tower.archivesEmpty")}</Text> : null}
      {rows.map((record, i) => {
        const kind = record.kind === "agent" ? t("tower.archiveAgentKind") : record.kind === "role" ? t("tower.archiveRoleKind") : t(record.kind);
        return (
          <View key={i} style={{ paddingTop: 6, gap: 3, borderTopWidth: 1, borderTopColor: colors.border }}>
            <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 12 }} numberOfLines={2}>
              {[kind, record.provider, record.model].filter(Boolean).join(" · ")}
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
              <Text style={secondary}>{new Date(record.archivedAt).toLocaleString()}</Text>
              {record.inputTokens !== null || record.outputTokens !== null ? <Text style={secondary}>
                {t("tower.tokens", {
                  input: record.inputTokens?.toLocaleString() ?? t("tower.metricUnknown"),
                  output: record.outputTokens?.toLocaleString() ?? t("tower.metricUnknown"),
                })}
              </Text> : null}
            </View>
          </View>
        );
      })}
      {archives.hasNextPage ? (
        <Pressable accessibilityRole="button" disabled={archives.isFetchingNextPage} onPress={() => void archives.fetchNextPage()} style={{ alignSelf: "flex-start", paddingVertical: 6 }}>
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{t(archives.isFetchingNextPage ? "loading" : "tower.moreArchives")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function ArchiveTimelineItem({ item, theme }: PluginTimelineItemProps<z.output<typeof archiveTimelineSchema>>) {
  const { t } = useTranslation(messages);
  const { inputTokens, outputTokens } = item.data;
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
      {[t("tower.archiveSnapshot"), inputTokens !== null || outputTokens !== null ? t("tower.tokens", {
        input: inputTokens?.toLocaleString() ?? t("tower.metricUnknown"),
        output: outputTokens?.toLocaleString() ?? t("tower.metricUnknown"),
      }) : null].filter(Boolean).join(" · ")}
    </Text>
  );
}
