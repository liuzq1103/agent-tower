import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import type { ProjectRule } from "../shared/tower-resume";
import { useTowerTranslation } from "./i18n";
import { ProjectResumeEditor } from "./QuotaResume";
import { projectPage, resumeProjects, type ProjectSection, type ResumeFilter } from "./resume-projects";

type Props = {
  hostId: string;
  colors: PluginScreenProps["theme"]["colors"];
  sections: [string, ProjectSection][];
  rules: Map<string, ProjectRule>;
  initialProject?: string;
  unavailable: boolean;
  autoAllow?: { ids: string[]; files: string[]; progress: string[]; saving: boolean;
    save: (scope: "files" | "progress", ids: string[]) => Promise<boolean> };
  close: () => void;
};

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

export function ResumeSettings({ hostId, colors, sections, rules, initialProject, unavailable, close, autoAllow }: Props) {
  const { t } = useTowerTranslation();
  const projects = useMemo(() => resumeProjects(sections, rules, autoAllow?.ids), [sections, rules, autoAllow?.ids]);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(initialProject);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ResumeFilter>("all");
  const [page, setPage] = useState(1);
  const { counts, items, current, pages } = useMemo(() => projectPage(projects, search, filter, page),
    [projects, search, filter, page]);
  const project = projects.find(item => item.id === editing);
  const leaveEditor = () => initialProject ? close() : setEditing(undefined);
  const find = (value: string) => {
    setSearch(value);
    setPage(1);
  };
  const muted = { fontSize: 12, color: colors.foregroundMuted };
  const pager = (label: string, target: number) => {
    const disabled = target < 1 || target > pages;
    return <Pressable accessibilityRole="button" disabled={disabled} onPress={() => setPage(target)}
      style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, backgroundColor: colors.surface2, opacity: disabled ? 0.45 : 1 }}>
      <Text style={{ fontSize: 13, color: colors.foreground }}>{label}</Text>
    </Pressable>;
  };
  return (
    <Modal open title={t(autoAllow ? "tower.autoAllow" : "tower.resumeSettings")} onOpenChange={open => { if (!open) close(); }}>
      <Modal.Content key={editing ?? "list"} contentContainerStyle={{ padding: 16, gap: 12 }}>
        {unavailable ? <Text accessibilityRole="alert" style={{ color: colors.statusWarning }}>{t(autoAllow ? "dashboardError" : "tower.resumeUnavailable")}</Text> : null}
        {autoAllow && !editing ? <Text style={muted}>{t("tower.autoAllowScope")}</Text> : null}
        {editing ? <>
          <View style={row}>
            {!initialProject ? <Pressable accessibilityRole="button" onPress={leaveEditor} hitSlop={6}
              style={{ ...row, gap: 3, paddingVertical: 6 }}>
              <Icon name="ChevronLeft" size={15} color={colors.accent} />
              <Text style={{ color: colors.accent, fontSize: 13 }}>{t("tower.resumeProjects")}</Text>
            </Pressable> : null}
            <Text accessibilityRole="header" numberOfLines={2} style={{ color: colors.foreground, fontSize: 16, fontWeight: "700", flex: 1 }}>
              {project?.name ?? editing}
            </Text>
          </View>
          {project?.duplicate ? <Text style={muted}>{project.id}</Text> : null}
          {project && autoAllow ? <>
            {(["files", "progress"] as const).map(scope => {
              const ids = autoAllow[scope];
              const enabled = ids.includes(project.id);
              const label = t(scope === "files" ? "tower.autoAllowFiles" : "tower.autoAllowProgress");
              return <View key={scope} style={{ ...row, padding: 12, borderRadius: 9, backgroundColor: colors.surface1 }}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
                  <Text style={{ ...muted, lineHeight: 18 }}>{scope === "files"
                    ? "Claude · Read / Better Paseo Antigravity · view_file" : "Codex · paseo.progress_show"}</Text>
                </View>
                <Switch accessibilityLabel={label} value={enabled} disabled={autoAllow.saving || (unavailable && !enabled)}
                  onValueChange={async value => {
                    if (value === enabled || autoAllow.saving || (value && unavailable)) return;
                    setFailed(false);
                    const next = value ? [...ids, project.id] : ids.filter(id => id !== project.id);
                    if (!await autoAllow.save(scope, next).catch(() => false)) setFailed(true);
                  }} />
              </View>;
            })}
            <Text style={{ ...muted, lineHeight: 18 }}>{t("tower.autoAllowLimits")}</Text>
            {failed ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("tower.settingsError")}</Text> : null}
          </> : project ? <ProjectResumeEditor key={project.id} projectId={project.id} agents={project.agents} rule={project.rule}
            colors={colors} hostId={hostId} close={leaveEditor} unavailable={unavailable} />
            : <Text style={{ color: colors.statusWarning }}>{t("tower.resumeChanged")}</Text>}
        </> : <>
          <View style={{ ...row, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
            borderRadius: 10, paddingHorizontal: 11 }}>
            <Icon name="Search" size={16} color={colors.foregroundMuted} />
            <TextInput accessibilityLabel={t("tower.resumeSearch")} placeholder={t("tower.resumeSearch")} autoCapitalize="none"
              autoCorrect={false} placeholderTextColor={colors.foregroundMuted} value={search} onChangeText={find}
              style={{ flex: 1, minWidth: 0, fontSize: 14, color: colors.foreground, paddingVertical: 11 }} />
            {search ? <Pressable accessibilityRole="button" accessibilityLabel={t("tower.clearSearch")} onPress={() => find("")} hitSlop={8}>
              <Icon name="X" size={16} color={colors.foregroundMuted} />
            </Pressable> : null}
          </View>
          <View style={{ ...row, flexWrap: "wrap", gap: 6 }}>
            {(["all", "enabled", "disabled"] as const).map(value => {
              const selected = filter === value;
              const label = value === "all" ? t("screen.filterAll", { count: counts.all })
                : t(value === "enabled" ? "tower.resumeEnabled" : "tower.resumeDisabled") + " " + counts[value];
              return <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected }}
                onPress={() => { setFilter(value); setPage(1); }}
                style={{ borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: selected ? colors.accent : colors.surface2 }}>
                <Text style={{ fontWeight: "600", fontSize: 12, color: selected ? colors.accentForeground : colors.foreground }}>{label}</Text>
              </Pressable>;
            })}
          </View>
          <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: "hidden" }}>
            {items.length === 0 ? <Text style={{ ...muted, padding: 20, textAlign: "center" }}>{t("tower.resumeNoMatches")}</Text> : null}
            {items.map(({ id, name, rule, enabled, duplicate }, index) => (
              <Pressable key={id} accessibilityRole="button" onPress={() => { setFailed(false); setEditing(id); }}
                style={({ pressed }) => ({ ...row, paddingHorizontal: 12, paddingVertical: 10, minHeight: 52,
                  borderTopWidth: index ? 1 : 0, borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Text numberOfLines={1} style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>{name}</Text>
                  {duplicate ? <Text numberOfLines={1} ellipsizeMode="middle" style={muted}>{id}</Text> : null}
                  {rule?.enabled ? <Text style={muted}>{rule.delayMinutes
                    ? t("tower.resumeAfter", { count: rule.delayMinutes }) : t("tower.resumeImmediate")}</Text> : null}
                </View>
                <View style={{ ...row, gap: 5 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: enabled ? colors.accent : colors.foregroundMuted }} />
                  <Text style={{ ...muted, color: enabled ? colors.accent : colors.foregroundMuted }}>
                    {t(enabled ? "tower.resumeEnabled" : "tower.resumeDisabled")}
                  </Text>
                </View>
                <Icon name="ChevronRight" size={15} color={colors.foregroundMuted} />
              </Pressable>
            ))}
          </View>
          {pages > 1 ? <View style={{ ...row, justifyContent: "space-between" }}>
            {pager(t("tower.resumePrevious"), current - 1)}
            <Text style={muted}>{current} / {pages}</Text>
            {pager(t("tower.resumeNext"), current + 1)}
          </View> : null}
        </>}
      </Modal.Content>
    </Modal>
  );
}
