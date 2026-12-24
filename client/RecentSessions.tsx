import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { maxPromptLength, continueSessionRpc, resumeSetRpc, type RecentSession } from "../shared/tower-resume";
import { useTowerTranslation } from "./i18n";
import { Action, resumeKey } from "./QuotaResume";
import type { ProjectSection } from "./resume-projects";

type Props = {
  hostId: string;
  colors: PluginScreenProps["theme"]["colors"];
  sections: [string, ProjectSection][];
  sessions: RecentSession[];
  unavailable: boolean;
  close: () => void;
  open?: (agentId: string) => void;
};

const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 } as const;
const size = 5;

export function RecentSessions({ hostId, colors, sections, sessions, unavailable, close, open }: Props) {
  const { t } = useTowerTranslation();
  const client = useQueryClient();
  const send = useRpc(continueSessionRpc);
  const change = useRpc(resumeSetRpc);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState<RecentSession>();
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<"sent" | "stale" | "unconfirmed" | "failed">();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const projects = new Map(sections);
  const name = (item: RecentSession) => projects.get(item.projectId)?.name || item.projectId;
  const search = query.trim().toLowerCase();
  const matches = sessions.filter(item => [name(item), item.title, item.model, item.agentId, item.projectId]
    .some(value => value.toLowerCase().includes(search)));
  const pages = Math.max(1, Math.ceil(matches.length / size));
  const current = Math.min(page, pages);
  const items = draft ? [draft] : matches.slice((current - 1) * size, current * size);
  const stale = draft && !sessions.some(item => item.token === draft.token && item.state === "available");
  const muted = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  const input = { borderRadius: 8, borderWidth: 1, borderColor: colors.border, color: colors.foreground,
    padding: 10, backgroundColor: colors.surface1, fontSize: 14 };
  const submit = async (item: RecentSession) => {
    if (busy.current || unavailable) return;
    busy.current = true;
    setSaving(true);
    setResult(undefined);
    try {
      if (item.reservation) {
        const { agentId, token, revision } = item.reservation;
        if (!(await change({ agentId, token, revision, enabled: false })).changed) setResult("stale");
      } else if (draft && !stale && draft.token === item.token && prompt.trim()) {
        setResult((await send({ agentId: item.agentId, token: item.token, prompt: prompt.trim() })).state);
      }
    } catch {
      setResult(item.reservation ? "failed" : "unconfirmed");
    } finally {
      await client.invalidateQueries({ queryKey: resumeKey(hostId) });
      setSaving(false);
      busy.current = false;
    }
  };
  return <Modal open title={t("tower.recentSessions")} onOpenChange={value => { if (!value) close(); }}>
    <Modal.Content key={draft?.token ?? "list"} contentContainerStyle={{ padding: 16, gap: 12 }}>
      <Text style={muted}>{t("tower.recentInfo")}</Text>
      {unavailable ? <Text style={{ color: colors.statusWarning }}>{t("tower.resumeUnavailable")}</Text> : null}
      {!draft ? <TextInput accessibilityLabel={t("tower.recentSearch")} placeholder={t("tower.recentSearch")}
        placeholderTextColor={colors.foregroundMuted} value={query} autoCapitalize="none" autoCorrect={false}
        onChangeText={value => { setQuery(value); setPage(1); }} style={input} /> : null}
      {!items.length ? <Text style={muted}>{t("tower.recentEmpty")}</Text> : null}
      {items.map(item => <View key={item.token} style={{ borderRadius: 10, padding: 12, gap: 6, backgroundColor: colors.surface1 }}>
        <Text numberOfLines={draft ? undefined : 1} style={{ ...muted, color: colors.accent }}>{name(item)} · {item.model}</Text>
        <Text numberOfLines={draft ? undefined : 2} style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{item.title}</Text>
        <Text style={muted}>{t(item.status === "idle" ? "tower.sessionIdle" : "tower.sessionClosed")} · {t("tower.recentLast", { time: new Date(item.updatedAt).toLocaleString() })}</Text>
        {item.hasError ? <Text style={{ ...muted, color: colors.statusWarning }}>{t("tower.recentError")}</Text> : null}
        {item.state !== "available" ? <Text style={{ ...muted, color: colors.statusWarning }}>
          {item.state === "scheduled" ? item.reservation?.dueAt
            ? t("tower.resumeDue", { time: new Date(item.reservation.dueAt).toLocaleString() }) : t("tower.resumeUnknown")
            : t(item.state === "external" ? "tower.resumeExternal" : item.state === "sent" ? "tower.recentSent" : "tower.resumeUnconfirmed")}
        </Text> : null}
        <View style={row}>
          {open ? <Action colors={colors} label={t("tower.openSession")} disabled={saving}
            onPress={() => { close(); open(item.agentId); }} /> : null}
          {!draft && item.state === "available" ? <Action colors={colors} label={t("tower.recentContinue")} disabled={saving || unavailable}
            onPress={() => { setResult(undefined); setPrompt(t("tower.recentPrompt")); setDraft(item); }} /> : null}
          {item.reservation ? <Action colors={colors} label={t("tower.resumeSkip")} disabled={saving || unavailable}
            onPress={() => void submit(item)} /> : null}
        </View>
      </View>)}
      {draft && !result && !stale ? <>
        <Text style={{ ...muted, color: colors.statusWarning }}>{t("tower.recentWarning")}</Text>
        <TextInput multiline accessibilityLabel={t("tower.resumePrompt")} maxLength={maxPromptLength} value={prompt}
          onChangeText={setPrompt} editable={!saving} style={{ ...input, height: 104, textAlignVertical: "top" }} />
      </> : null}
      {result || stale ? <Text accessibilityRole="alert" style={{ color: result === "sent" ? colors.accent : colors.statusWarning }}>
        {t(result === "sent" ? "tower.recentSent" : result === "unconfirmed" ? "tower.resumeUnconfirmed"
          : result === "failed" ? "tower.resumeFailed" : "tower.recentStale")}
      </Text> : null}
      {draft ? <View style={{ ...row, justifyContent: "flex-end" }}>
        <Action colors={colors} label={t(result || stale ? "tower.recentSessions" : "review.cancel")} disabled={saving}
          onPress={() => { setDraft(undefined); setResult(undefined); }} />
        {!result && !stale ? <Action colors={colors} label={saving ? t("loading") : t("tower.recentConfirm")} primary
          disabled={saving || unavailable || !prompt.trim()} onPress={() => void submit(draft)} /> : null}
      </View> : pages > 1 ? <View style={{ ...row, justifyContent: "space-between" }}>
        <Action colors={colors} label={t("tower.resumePrevious")} disabled={current === 1} onPress={() => setPage(current - 1)} />
        <Text style={muted}>{current} / {pages}</Text>
        <Action colors={colors} label={t("tower.resumeNext")} disabled={current === pages} onPress={() => setPage(current + 1)} />
      </View> : null}
    </Modal.Content>
  </Modal>;
}
