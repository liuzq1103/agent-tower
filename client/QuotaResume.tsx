import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import type { DashboardAgent } from "../shared/agent-tree";
import {
  defaultResumePrompt, maxDelayMinutes, maxPromptLength, resumeListRpc, resumeProjectRpc, resumeSetRpc,
  type ProjectRule, type QuotaStop,
} from "../shared/tower-resume";
import { useTowerTranslation } from "./i18n";
import { agentLabel } from "./ProjectActivity";

type Colors = PluginScreenProps["theme"]["colors"];
type Preferences = Pick<ProjectRule, "delayMinutes" | "prompt">;
type ResumeProps = { hostId: string; colors: Colors; rule?: ProjectRule };
export const resumeKey = (hostId: string) => ["agent-tower", "quota-stops", hostId];
const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 } as const;

export function useQuotaStops(hostId: string) {
  const read = useRpc(resumeListRpc);
  const query = useQuery({
    queryKey: resumeKey(hostId),
    queryFn: () => read({}),
    refetchInterval: 15000,
    retry: false,
  });
  const stops = useMemo(() => new Map(query.data?.stops?.map(stop => [stop.agentId, stop])), [query.data]);
  const rules = useMemo(() => new Map(query.data?.rules?.map(rule => [rule.projectId, rule])), [query.data]);
  return { stops, rules, recent: query.data?.recent ?? [], ready: query.isSuccess, error: query.isError };
}

function useSave(hostId: string, close: () => void) {
  const client = useQueryClient();
  const busy = useRef(false);
  const [state, setState] = useState<"ready" | "saving" | "failed">("ready");
  const save = async (change: () => Promise<{ changed: boolean }>) => {
    if (busy.current) return;
    busy.current = true;
    setState("saving");
    let changed = false;
    try {
      changed = (await change()).changed;
    } catch {
      changed = false;
    } finally {
      await client.invalidateQueries({ queryKey: resumeKey(hostId) });
      busy.current = false;
      setState(changed ? "ready" : "failed");
      if (changed) close();
    }
  };
  return { saving: state === "saving", failed: state === "failed", save };
}

export function Action({ label, colors, onPress, primary, disabled }: {
  label: string; colors: Colors; onPress: () => void; primary?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={{ opacity: disabled ? 0.55 : 1, paddingHorizontal: 10, paddingVertical: 9, maxWidth: "100%",
        borderRadius: 8, backgroundColor: primary ? colors.accent : colors.surface2 }}>
      <Text style={{ color: primary ? colors.accentForeground : colors.foreground, fontSize: 12, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function Options({ colors, initial, submitLabel, onSubmit, close, saving, blocked }: {
  colors: Colors; initial: Preferences; submitLabel: string; onSubmit: (value: Preferences) => void;
  close: () => void; saving: boolean; blocked?: boolean;
}) {
  const { t } = useTowerTranslation();
  const [minutes, setMinutes] = useState(String(initial.delayMinutes));
  const [prompt, setPrompt] = useState(initial.prompt || defaultResumePrompt);
  const valid = /^\d+$/.test(minutes) && Number(minutes) <= maxDelayMinutes;
  const input = { color: colors.foreground, backgroundColor: colors.surface0, fontSize: 13, padding: 9,
    borderRadius: 8, borderWidth: 1, borderColor: colors.border };
  const label = { color: colors.foreground, fontSize: 13, fontWeight: "600" } as const;
  return (
    <View style={{ gap: 8 }}>
      <Text style={label}>{t("tower.resumeDelay")}</Text>
      <View style={row}>
        <TextInput accessibilityLabel={t("tower.resumeDelay")} keyboardType="number-pad" value={minutes}
          onChangeText={setMinutes} editable={!saving} style={{ ...input, width: 66 }} />
        {[0, 10, 30, 60].map(value => (
          <Action key={value} label={t("tower.minutes", { count: value })} colors={colors}
            primary={valid && Number(minutes) === value} disabled={saving} onPress={() => setMinutes(String(value))} />
        ))}
      </View>
      {!valid ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
        {t("tower.resumeInvalid", { max: maxDelayMinutes })}
      </Text> : null}
      <View style={{ ...row, justifyContent: "space-between" }}>
        <Text style={label}>{t("tower.resumePrompt")}</Text>
        <Action colors={colors} label={t("tower.resumeDefault")} disabled={saving} onPress={() => setPrompt(defaultResumePrompt)} />
      </View>
      <TextInput accessibilityLabel={t("tower.resumePrompt")} multiline value={prompt} maxLength={maxPromptLength}
        editable={!saving} onChangeText={setPrompt} style={{ ...input, height: 108, textAlignVertical: "top" }} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("tower.resumeHint")}</Text>
      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Action label={t("review.cancel")} colors={colors} disabled={saving} onPress={close} />
        <Action label={saving ? t("loading") : submitLabel} colors={colors} primary
          disabled={blocked || saving || !valid || !prompt.trim()} onPress={() => onSubmit({
            delayMinutes: Number(minutes), prompt: prompt.trim() === defaultResumePrompt ? "" : prompt.trim(),
          })} />
      </View>
    </View>
  );
}

export function ProjectResumeEditor({ projectId, agents, rule: current, hostId, colors, close, unavailable }: ResumeProps & {
  projectId: string; agents: DashboardAgent[]; close: () => void; unavailable: boolean;
}) {
  const { t } = useTowerTranslation();
  const change = useRpc(resumeProjectRpc);
  const { saving, failed, save } = useSave(hostId, close);
  const [rule] = useState(current);
  const changed = rule?.revision !== current?.revision;
  const [enabled, setEnabled] = useState(rule?.enabled ?? false);
  const [selected, setSelected] = useState<string[]>([]);
  const available = agents.flatMap(agent => agent.quotaStop?.state === "available"
    ? [{ stop: agent.quotaStop, name: agentLabel(agent) }] : []);
  const submit = (options: Preferences) => {
    const include = enabled && !rule?.enabled ? available.filter(({ stop }) => selected.includes(stop.token))
      .map(({ stop }) => ({ agentId: stop.agentId, token: stop.token })) : [];
    void save(() => change({ projectId, enabled, ...options, revision: rule?.revision ?? 0, include }));
  };
  return (
    <View style={{ gap: 14 }}>
      <View style={{ backgroundColor: colors.surface1, borderRadius: 12, gap: 6, padding: 12 }}>
        <View style={{ ...row, flexWrap: "nowrap" }}>
          <Text style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{t("tower.resumeEvery")}</Text>
          <Switch accessibilityLabel={t("tower.resumeEvery")} value={enabled} disabled={saving} onValueChange={setEnabled} />
        </View>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("tower.resumePolicy")}</Text>
      </View>
      {enabled && !rule?.enabled && available.length ? <>
        <Text style={{ color: colors.foreground, fontSize: 13 }}>{t("tower.resumeInclude")}</Text>
        {available.map(({ name, stop }) => (
          <View key={stop.token} style={{ ...row, flexWrap: "nowrap" }}>
            <Switch accessibilityLabel={name} disabled={saving} value={selected.includes(stop.token)}
              onValueChange={checked => setSelected(tokens => checked ? [...tokens, stop.token] : tokens.filter(token => token !== stop.token))} />
            <Text numberOfLines={2} style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{name}</Text>
          </View>
        ))}
      </> : null}
      <Options colors={colors} initial={rule ?? { delayMinutes: 0, prompt: "" }} submitLabel={t("tower.save")}
        onSubmit={submit} saving={saving} close={close} blocked={unavailable || changed} />
      {changed && !saving ? <Text accessibilityRole="alert" style={{ color: colors.statusWarning }}>{t("tower.resumeChanged")}</Text> : null}
      {failed ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("tower.resumeFailed")}</Text> : null}
    </View>
  );
}

export function QuotaResume({ stop, hostId, colors, rule }: ResumeProps & { stop: QuotaStop }) {
  const { t } = useTowerTranslation();
  const change = useRpc(resumeSetRpc);
  const [editing, setEditing] = useState(false);
  const close = () => setEditing(false);
  const { saving, failed, save } = useSave(hostId, close);
  const scheduled = stop.state === "scheduled";
  const options = scheduled ? { delayMinutes: stop.delayMinutes ?? 0, prompt: stop.prompt ?? "" }
    : rule ?? { delayMinutes: 0, prompt: "" };
  const update = (enabled: boolean, value: Preferences) => void save(() => change({
    agentId: stop.agentId, token: stop.token, revision: stop.revision ?? 0, enabled,
    delayMinutes: value.delayMinutes, prompt: value.prompt,
  }));
  const status = scheduled ? (stop.automatic ? "tower.resumeAutomatic" : "tower.resumeScheduled")
    : stop.state === "skipped" ? "tower.resumeSkipped" : rule?.enabled ? "tower.resumePending" : null;
  return (
    <View style={{ gap: 7, padding: 10, borderRadius: 8, backgroundColor: colors.surface1 }}>
      {stop.state === "external" || stop.state === "unconfirmed" ? (
        <Text style={{ color: colors.statusWarning, fontSize: 13 }}>
          {t(stop.state === "external" ? "tower.resumeExternal" : "tower.resumeUnconfirmed")}
        </Text>
      ) : <>
        <View style={row}>
          {status ? <Text style={{ color: scheduled ? colors.accent : colors.foregroundMuted, fontSize: 12 }}>{t(status)}</Text> : null}
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {stop.dueAt ? t(scheduled ? "tower.resumeDue" : "tower.resumeAt",
              { time: new Date(stop.dueAt).toLocaleString() }) : t("tower.resumeUnknown")}
          </Text>
          {options.delayMinutes && !(scheduled && stop.dueAt) ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            +{t("tower.minutes", { count: options.delayMinutes })}
          </Text> : null}
        </View>
        {!editing ? <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {options.prompt || defaultResumePrompt}
        </Text> : null}
        <View style={row}>
          {!editing && !scheduled ? <Action label={t("tower.resumeOnce")} colors={colors} primary
            disabled={saving} onPress={() => update(true, options)} /> : null}
          {!editing ? <Action label={t("tower.resumeEdit")} colors={colors} disabled={saving} onPress={() => setEditing(true)} /> : null}
          {scheduled || (rule?.enabled && stop.state === "available") ? (
            <Action label={t("tower.resumeSkip")} colors={colors} disabled={saving} onPress={() => update(false, options)} />
          ) : null}
        </View>
        {editing ? <Options colors={colors} initial={options} saving={saving} close={close}
          submitLabel={t(scheduled ? "tower.resumeSave" : "tower.resumeOnce")} onSubmit={value => update(true, value)} /> : null}
        {failed ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{t("tower.resumeFailed")}</Text> : null}
      </>}
    </View>
  );
}
