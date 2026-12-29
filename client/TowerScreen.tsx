import type { PaseoApi } from "./activity-hosts";
import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import { projectActivity, taskReviews, type ActivityFilter } from "../shared/tower-review";
import {
  ReviewInlineNotice,
  ReviewModal,
  ReviewQueue,
  collectReviewEntries,
  useReviewDecisions,
  type ReviewEntry,
} from "./ReviewQueue";
import { ResumeSettings } from "./ResumeSettings";
import { RecentSessions } from "./RecentSessions";
import type { ProjectSection } from "./resume-projects";
import { QuotaResume, useQuotaStops } from "./QuotaResume";
import type { ProjectRule } from "../shared/tower-resume";
import { agentActivity, type DashboardAgent } from "../shared/agent-tree";
import { activeRows, isInFlight, orchestrationGroups, paseoModel, PROJECT_GAP, projectColumns, towerCallsRpc, type TowerCall } from "../shared/tower-calls";
import { useDashboardData } from "./AgentDashboard";
import { useHostProjects, useRemoteActivity } from "./RemoteActivity";
import { TowerLanguage, useTowerTranslation } from "./i18n";
import { AgentActivityRow, agentLabel, useOrchestrationMotion } from "./ProjectActivity";
import { DashboardOverview } from "./DashboardOverview";

export const TOWER_SCREEN_ID = "tower-active";

type ActivityRow = { agent: DashboardAgent; parent?: DashboardAgent; calls: TowerCall[] };

const noCalls = new Map<string, TowerCall[]>();

function ProjectCard({ project, editResume, rule, rows, width, colors, compact, showGateway, animate, open, hostId, hostLabel, paseo, now, reviewEntries, onInspectReview }: {
  paseo: PaseoApi;
  hostLabel?: string;
  editResume?: () => void;
  rule?: ProjectRule;
  reviewEntries?: ReadonlyMap<string, ReviewEntry[]>;
  onInspectReview?: (entry: ReviewEntry) => void;
  now: number;
  hostId: string;
  project: ProjectSection;
  rows: ActivityRow[];
  width?: number;
  colors: PluginScreenProps["theme"]["colors"];
  compact: boolean;
  showGateway: boolean;
  animate: boolean;
  open?: (id: string) => void;
}) {
  const [showTree, setShowTree] = useState(true);
  const { t } = useTowerTranslation();
  const groups = useMemo(() => orchestrationGroups(rows, project.agents), [project.agents, rows]);
  const wide = (width ?? 0) >= 800;
  const working = rows.filter(({ agent }) => agentActivity(agent) === "working").length;
  const awaiting = rows.filter(({ agent }) => agentActivity(agent) === "awaiting").length;
  return (
    <View style={{ width: width ?? "100%", maxWidth: "100%", minWidth: 0, gap: 8, padding: compact ? 12 : 16,
      borderWidth: 1, borderColor: colors.border, borderRadius: 14, backgroundColor: colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <View style={{ flex: 1, gap: 5, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <Text accessibilityRole="header" numberOfLines={2} style={{ maxWidth: "100%", minWidth: 0, color: colors.foreground, fontSize: 16, fontWeight: "700" }}>{project.name}</Text>
            {hostLabel ? <Text numberOfLines={1} style={{ maxWidth: "100%", fontSize: 12, color: colors.accent,
              backgroundColor: colors.surface2, borderRadius: 6, paddingVertical: 4, paddingHorizontal: 8 }}>{hostLabel}</Text> : null}
            {working && (!showTree || rows.length > 1) ? <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>{t("tower.workingCount", { count: working })}</Text> : null}
            {awaiting ? <Text style={{ color: colors.statusWarning, fontSize: 12 }}>{t("tower.awaitingCount", { count: awaiting })}</Text> : null}
            {!working && !awaiting ? <Text style={{ color: colors.statusSuccess, fontSize: 12 }}>{t("tower.recentlyReturned")}</Text> : null}
          </View>
        </View>
        {editResume ? <Pressable accessibilityRole="button" onPress={editResume} hitSlop={4} style={{ paddingVertical: 6, paddingHorizontal: 8,
            borderRadius: 7, backgroundColor: colors.surface2 }}>
          <Text style={{ color: rule?.enabled ? colors.accent : colors.foregroundMuted, fontSize: 12 }}>
            {t(rule?.enabled ? "tower.resumeOn" : "tower.resumeOff")}
          </Text>
        </Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={t(showTree ? "tower.hideTree" : "tower.showTree") + " · " + project.name}
          aria-expanded={showTree} onPress={() => setShowTree(value => !value)}
          hitSlop={4} style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
          <Icon name={showTree ? "ChevronUp" : "ChevronDown"} size={16} color={colors.foregroundMuted} />
        </Pressable>
      </View>
      {showTree ? groups.map(({ leader, rows: members }) => {
        const delegates = members.some(({ agent }) => agent.id !== leader.id);
        const live = members.find(({ agent }) => agent.id === leader.id)?.calls.filter(isInFlight);
        const primary = live?.length === 1 ? live[0] : undefined;
        const native = paseoModel(leader);
        const model = primary?.model || native.model;
        const inProgress = members.some(({ agent, calls }) => agentActivity(agent) === "working" || calls.some(isInFlight));
        return (
          <View key={leader.id} style={{ flexDirection: wide && delegates ? "row" : "column", alignItems: "stretch" }}>
            {delegates ? (
              <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "center" : "stretch",
                width: wide ? "24%" : undefined }}>
                <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 4, padding: 11, borderRadius: 10,
                  backgroundColor: colors.surface2 }}>
                  <Text style={{ color: inProgress ? colors.accent : colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>{t("tower.flowParent")}</Text>
                  <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13 }} numberOfLines={2}>{agentLabel(leader)}</Text>
                  {model ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={3}>
                    {t(primary?.model ? primary.modelSource === "served" ? "tower.servedModel" : "tower.targetModel" : native.source)} · {model}
                  </Text> : null}
                  {primary?.accountName ? <Text numberOfLines={1} ellipsizeMode="middle"
                    style={{ color: colors.accent, fontSize: 11 }}>{primary.accountName}</Text> : null}
                </View>
                {wide ? <View style={{ width: 16, height: 2, backgroundColor: colors.border }} /> : null}
              </View>
            ) : null}
            <View style={{ flex: wide && delegates ? 1 : undefined, minWidth: 0, marginLeft: delegates && !wide ? 14 : 0 }}>
              {members.map(({ agent, parent, calls }, index) => (
                <View key={agent.id} style={{ flexDirection: "row", alignItems: "stretch" }}>
                  {delegates ? <View style={{ width: 18 }}>
                    {index || !wide ? <View style={{ position: "absolute", top: 0, bottom: "50%", width: 2, backgroundColor: colors.border }} /> : null}
                    {index < members.length - 1 ? <View style={{ position: "absolute", top: "50%", bottom: 0, width: 2, backgroundColor: colors.border }} /> : null}
                    <View style={{ position: "absolute", top: "50%", width: 18, height: 2, backgroundColor: colors.border }} />
                    <View style={{ position: "absolute", top: "50%", marginTop: -2, left: -2, width: 6, height: 6, borderRadius: 3,
                      backgroundColor: agentActivity(agent) === "working" ? colors.accent : colors.border }} />
                  </View> : null}
                  <View style={{ flex: 1, minWidth: 0, paddingTop: delegates && (!wide || index) ? 9 : 0 }}>
                    <AgentActivityRow hostId={hostId} paseo={paseo} agent={agent} now={now} parent={parent?.id === leader.id ? undefined : parent}
                      shownCalls={calls} colors={colors} showGateway={showGateway} animate={animate}
                      split={(width ?? 0) >= (delegates ? 960 : 760)} open={open}>
                      {agent.quotaStop ? <QuotaResume key={agent.quotaStop.token + ":" + agent.quotaStop.revision}
                        rule={rule} stop={agent.quotaStop} hostId={hostId} colors={colors} />
                        : onInspectReview && reviewEntries?.has(JSON.stringify([hostId, agent.id])) ? (
                          <ReviewInlineNotice entries={reviewEntries.get(JSON.stringify([hostId, agent.id]))!}
                            colors={colors} onInspect={onInspectReview} />
                        ) : null}
                    </AgentActivityRow>
                  </View>
                </View>
              ))}
            </View>
          </View>
        );
      }) : null}
    </View>
  );
}

export function TowerSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow icon="Network" label="AgentTower" active={currentScreen?.screenId === TOWER_SCREEN_ID}
      onPress={() => openScreen({ screenId: TOWER_SCREEN_ID })} />
  );
}

type TowerScreenProps = PluginScreenProps & { openSettings: () => void; openWidget: () => void };

export function TowerScreen(props: TowerScreenProps) {
  return <HostDashboard key={props.host.id} {...props} />;
}

function HostDashboard(props: TowerScreenProps) {
  const data = useDashboardData(props.host.id);
  return <TowerLanguage.Provider value={data.routing.config.language}><TowerScreenContent {...props} data={data} /></TowerLanguage.Provider>;
}

function TowerScreenContent({ theme, host, layout, navigation, params, openSettings, openWidget, data }: TowerScreenProps & { data: ReturnType<typeof useDashboardData> }) {
  const { t } = useTowerTranslation();
  const { colors } = theme;
  const { settings, config, status } = data.routing;
  const animate = useOrchestrationMotion(config.animate);
  const readCalls = useRpc(towerCallsRpc);
  const { stops, rules, recent, ready: resumeReady, error: resumeError } = useQuotaStops(host.id);
  const [showSearch, setShowSearch] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  const [resumePanel, setResumePanel] = useState<{ host: string; projectId?: string }>();
  const [allowPanel, setAllowPanel] = useState(false);
  const [modalReview, setModalReview] = useState<ReviewEntry | null>(null);
  const allowProjects = useMemo(() => [...new Set([...config.autoAllowProjects, ...config.autoAllowProgressProjects])],
    [config.autoAllowProjects, config.autoAllowProgressProjects]);
  const trace = useQuery({
    queryKey: ["agent-tower", "calls", host.id, config.magpiePort, config.showAccountNames],
    queryFn: () => readCalls({}),
    enabled: config.magpieEnabled,
    refetchInterval: config.refreshSeconds * 1_000,
    staleTime: Math.min(2_000, config.refreshSeconds * 1_000),
    retry: false,
  });
  const traceReady = config.magpieEnabled && !trace.isError && trace.data?.status === "available";
  const byAgent = useMemo(() => {
    const calls = new Map<string, TowerCall[]>();
    if (traceReady) for (const call of trace.data?.calls ?? []) {
      const own = calls.get(call.agentId) ?? [];
      own.push(config.showAccountNames ? call : { ...call, accountName: undefined });
      calls.set(call.agentId, own);
    }
    return calls;
  }, [traceReady, trace.data, config.showAccountNames]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [search, setSearch] = useState("");
  const [width, setWidth] = useState(0);
  const sections = useHostProjects(data, stops);
  const { hosts, feeds, monitors } = useRemoteActivity(host.id, data.paseo, config.ignoredHosts);
  const [selectedHost, setSelectedHost] = useState<string>();
  const loading = data.agents.isLoading || data.workspaces.isLoading;
  const error = data.agents.isError || data.workspaces.isError;
  const sources = [
    { id: host.id, label: host.label || host.id, state: error ? "failed" : loading ? "loading" : "ready",
      feed: loading || error ? undefined : { paseo: data.paseo, sections, refresh: data.agents.refetch } },
    ...hosts.map(remote => {
      const feed = feeds.get(remote.id);
      const state = remote.route === "offline" ? "offline" : remote.route === "connecting" ? "loading"
        : feed === null ? "failed" : feed ? "ready" : "loading";
      return { id: remote.id, label: remote.label, state, feed: state === "ready" ? feed : undefined };
    }),
  ];
  const selected = sources.find(source => source.id === selectedHost);
  const labelCounts = new Map<string, number>();
  for (const { label } of sources) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  for (const source of sources) {
    if (labelCounts.get(source.label)! > 1) source.label = source.label + " · " + source.id;
  }
  const scope = selected ? [selected] : sources;
  const localScope = !selected || selected.id === host.id;
  const pending = scope.some(source => source.state === "loading");
  const multiple = sources.length > 1;
  const enabledRules = [...rules.values()].filter(rule => rule.enabled).length;
  const showApprovals = config.showApprovals && settings.status === "ready";
  useEffect(() => {
    if (!showApprovals) setModalReview(null);
  }, [showApprovals]);
  const tasks = useMemo(() => {
    const index = new Map<string, ReturnType<typeof prepare>>();
    function prepare(projects: [string, ProjectSection][]) {
      return projects.flatMap(([id, project]) => {
        if (!project.agents.length) return [];
        const review = showApprovals ? taskReviews(project.agents) : undefined;
        return [{ id, project: review ? { ...project, agents: review.agents } : project, reviews: review?.items }];
      });
    }
    index.set(host.id, prepare(sections));
    for (const [serverId, feed] of feeds) if (feed) index.set(serverId, prepare(feed.sections));
    return index;
  }, [sections, feeds, host.id, showApprovals]);
  const active = scope.flatMap(({ id: serverId, label, feed }) => {
    if (!feed) return [];
    const local = serverId === host.id;
    return (tasks.get(serverId) ?? []).flatMap(section => {
      const rows = activeRows(section.project.agents, local ? byAgent : noCalls, now);
      return rows.length ? [{ ...section, serverId, label, local, feed, rows }] : [];
    });
  });
  const { counts, visible } = projectActivity(active, filter, search);
  const openAgentSession = navigation
    ? (agentId: string, serverId: string) => navigation.openAgent({ agentId, serverId })
    : undefined;
  const scopedReviews = collectReviewEntries(active, {
    multipleHosts: multiple,
    agentName: agentLabel,
    openSession: openAgentSession,
  });
  const visibleReviews = collectReviewEntries(visible, {
    multipleHosts: multiple,
    agentName: agentLabel,
    openSession: openAgentSession,
  });
  const liveReviewSignature = scopedReviews.entries.map((entry) => entry.key).join("\n");
  const liveReviewKeys = useMemo(
    () => new Set(liveReviewSignature ? liveReviewSignature.split("\n") : []),
    [liveReviewSignature],
  );
  const reviewDecisions = useReviewDecisions(liveReviewKeys);
  // Keep the filter strip stable when a different host or search has no matches.
  const showLimited = counts.limited > 0 || filter === "limited" ||
    sections.some(([, project]) => project.agents.some(agent => agent.quotaStop));
  const filters = [
    ["all", t("screen.filterAll", { count: counts.all })],
    ["working", t("tower.workingCount", { count: counts.working })],
    ["awaiting", t("tower.awaitingCount", { count: counts.awaiting })],
    ...showLimited ? [["limited", t("tower.limitedCount", { count: counts.limited })] as const] : [],
  ] as const;
  const gap = PROJECT_GAP;
  const columns = projectColumns(visible.length, width);
  // Leave a subpixel of tolerance for onLayout rounding at fractional display scales.
  const cardWidth = width ? Math.floor((width - (columns - 1) * gap - 0.5) / columns) : undefined;
  const compact = width ? width < 670 : layout.compact;
  const searchable = multiple || active.length > 0 || !!search || filter !== "all";
  const toolbar = width >= (filters.length === 4 ? 1200 : 1090);
  const searchControls = searchable ? (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", flexGrow: toolbar ? 1 : undefined, minWidth: 0 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {filters.map(([id, label]) => (
          <Pressable key={id} accessibilityRole="button" aria-selected={filter === id}
            onPress={() => setFilter(id)} style={{ minHeight: 40, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8,
              backgroundColor: filter === id ? colors.accent : colors.surface1 }}>
            <Text style={{ fontSize: 12, fontWeight: "600", color: filter === id ? colors.accentForeground
              : id === "awaiting" ? colors.statusWarning : colors.foreground }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {(!compact || showSearch || search) ? <View style={{ flexDirection: "row", flexGrow: 1, flexBasis: compact ? "100%" : toolbar ? 192 : 240, flexShrink: 1, maxWidth: compact ? "100%" : toolbar ? 300 : 360, alignItems: "center", marginLeft: "auto",
        borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
        <TextInput autoFocus={compact && showSearch} accessibilityLabel={t("tower.searchActivity")} value={search} onChangeText={setSearch}
          placeholder={t("tower.searchActivity")} placeholderTextColor={colors.foregroundMuted} autoCapitalize="none"
          style={{ flex: 1, minWidth: 0, padding: 9, fontSize: 13, color: colors.foreground }} />
        {search ? <Pressable accessibilityRole="button" accessibilityLabel={t("tower.clearSearch")} onPress={() => setSearch("")}
          style={{ paddingHorizontal: 12, paddingVertical: 6 }}><Text style={{ color: colors.foreground }}>×</Text></Pressable> : null}
      </View> : null}
    </View>
  ) : null;
  // The tools row also sets the height of the project header on medium screens.
  const projectTools = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, maxWidth: "100%", minHeight: multiple && !compact && !toolbar ? 32 : undefined }}>
      {resumeReady && localScope && (sections.length || enabledRules) ? <Pressable accessibilityRole="button"
        onPress={() => setResumePanel({ host: host.id })} style={{ padding: 8, borderRadius: 8, backgroundColor: colors.surface1 }}>
        <Text style={{ fontSize: 12, lineHeight: 16, color: colors.foreground }}>{t("tower.resumeSettings")}{enabledRules ? " · " + enabledRules : ""}</Text>
      </Pressable> : null}
      {resumeReady && localScope && recent.length > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => setShowRecent(true)}
          style={{ padding: 8, borderRadius: 8, backgroundColor: colors.surface1 }}>
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.foreground }}>{t("tower.recentSessions")} · {recent.length}</Text>
        </Pressable>
      ) : null}
      {settings.status === "ready" && localScope && (sections.length || allowProjects.length) ? (
        <Pressable accessibilityRole="button" onPress={() => setAllowPanel(true)}
          style={{ padding: 8, borderRadius: 8, backgroundColor: colors.surface1 }}>
          <Text style={{ fontSize: 12, lineHeight: 16, color: allowProjects.length ? colors.accent : colors.foreground }}>
            {t("tower.autoAllow")}{allowProjects.length ? " · " + allowProjects.length : ""}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
  const routeLabel = status === "off" ? "tower.magpieOff" : status === "offline" ? "tower.magpieOffline"
    : status === "partial" ? "tower.magpiePartial" : status === "loading" ? "loading" : "tower.magpieReady";
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ paddingHorizontal: layout.compact ? 12 : 20, paddingVertical: 12, gap: 12 }}>
      {monitors}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "center", paddingBottom: 8,
            width: 32, height: 32, borderRadius: 9, backgroundColor: colors.accent, gap: 3 }}>
            {[9, 18, 13].map((height) => <View key={height} style={{ height, width: 4, borderRadius: 2, backgroundColor: colors.accentForeground }} />)}
          </View>
          <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 21, fontWeight: "700" }}>AgentTower</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, maxWidth: "100%" }}>
          {!compact && <>
            <Text style={{ flexShrink: 1, color: status === "offline" || status === "partial" ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
              {t(routeLabel)}
            </Text>
            <Switch accessibilityLabel={t("tower.magpieEnabled")} value={config.magpieEnabled}
              disabled={settings.status !== "ready" || settings.saving}
              onValueChange={(magpieEnabled) => {
                if (settings.status === "ready") void settings.save({ ...config, magpieEnabled }, settings.revision);
              }} />
          </>}
          {(["Smartphone", "Settings"] as const).map(icon => (
            <Pressable key={icon} accessibilityRole="button" onPress={icon === "Settings" ? openSettings : openWidget}
              accessibilityLabel={t(icon === "Settings" ? "tower.preferences" : "tower.iphoneWidget")}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40, minWidth: 40,
                justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
              <Icon name={icon} size={16} color={colors.foreground} />
              {!compact && <Text style={{ color: colors.foreground, fontSize: 13 }}>
                {t(icon === "Settings" ? "tower.preferences" : "tower.iphone")}
              </Text>}
            </Pressable>
          ))}
        </View>
      </View>
      {settings.status === "ready" && <DashboardOverview host={host} colors={colors} config={config} settings={settings}
        width={width} initialQuota={params.view === "subscriptions"} local={localScope} />}
      {settings.saveError || settings.status === "invalid" || settings.status === "error" ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{t("tower.settingsError")}</Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: compact ? "nowrap" : "wrap", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={{ color: colors.foreground, fontSize: 16, fontWeight: "700",
          flexShrink: compact ? 1 : 0, minWidth: 0 }}>{t("tower.activeProjects")}</Text>
        {scope.some(source => source.feed) ? <Text style={{ color: colors.foregroundMuted, backgroundColor: colors.surface2, borderRadius: 9,
          paddingHorizontal: 7, paddingVertical: 2, fontSize: 12 }}>{visible.length}</Text> : null}
        {toolbar && searchable ? searchControls : <View style={{ flex: 1 }} />}
        {compact && searchable && (
          <Pressable accessibilityRole="button" accessibilityLabel={t("tower.searchActivity")}
            aria-expanded={showSearch || !!search}
            onPress={() => { setShowSearch(!(showSearch || search)); if (search) setSearch(""); }}
            style={{ minWidth: 40, minHeight: 40, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Search" color={showSearch || search ? colors.accent : colors.foregroundMuted} size={18} />
          </Pressable>
        )}
        {compact && localScope && !!(sections.length || recent.length || enabledRules || allowProjects.length) && (
          <Pressable accessibilityRole="button" onPress={() => setShowTools(value => !value)}
            aria-expanded={showTools} accessibilityLabel={t("tower.projectTools")} style={{ minHeight: 40,
              flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8 }}>
            <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>{t(width < 350 ? "tower.toolsShort" : "tower.projectTools")}</Text>
            <Icon name={showTools ? "ChevronUp" : "ChevronDown"} size={14} color={colors.accent} />
          </Pressable>
        )}
        {!compact && projectTools}
      </View>
      {!toolbar && searchControls}
      {multiple ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {[{ id: undefined, label: t("tower.allHosts"), state: "ready" }, ...sources].map(source => {
          const chosen = source.id === selected?.id;
          const suffix = source.state === "offline" ? t("tower.hostOffline") : source.state === "failed" ? t("tower.hostFailed")
            : source.state === "loading" ? t("loading") : "";
          return <Pressable key={source.id ?? ""} accessibilityRole="button" aria-selected={chosen}
            onPress={() => setSelectedHost(source.id)} style={{ maxWidth: "100%", borderWidth: 1, borderRadius: 8,
              borderColor: chosen ? colors.accent : colors.border, paddingHorizontal: 10, paddingVertical: 7 }}>
            <Text numberOfLines={1} style={{ fontSize: 12, color: chosen ? colors.accent : colors.foregroundMuted }}>
              {source.label}{suffix ? " · " + suffix : ""}
            </Text>
          </Pressable>;
        })}
      </View> : null}
      {compact && showTools && localScope && projectTools}
      {showRecent && localScope ? <RecentSessions hostId={host.id} colors={colors}
        sessions={recent} sections={sections} unavailable={!resumeReady} close={() => setShowRecent(false)}
        open={navigation ? agentId => navigation.openAgent({ agentId, serverId: host.id }) : undefined} /> : null}
      {resumePanel?.host === host.id ? <ResumeSettings hostId={host.id} colors={colors} sections={sections}
        rules={rules} initialProject={resumePanel.projectId} unavailable={resumeError || error} close={() => setResumePanel(undefined)} /> : null}
      {allowPanel && settings.status === "ready" ? <ResumeSettings hostId={host.id} colors={colors} sections={sections}
        rules={rules} unavailable={error || loading} close={() => setAllowPanel(false)}
        autoAllow={{ ids: allowProjects, files: config.autoAllowProjects, progress: config.autoAllowProgressProjects,
          saving: settings.saving, save: (scope, ids) => settings.save({ ...config,
            [scope === "files" ? "autoAllowProjects" : "autoAllowProgressProjects"]: ids }, settings.revision) }} /> : null}
      {showApprovals && <ReviewModal pinned={modalReview} liveEntries={scopedReviews.entries} colors={colors}
        decisions={reviewDecisions} close={() => setModalReview(null)} />}
      {pending && !visible.length ? <Loading /> : null}
      {resumeError ? <Text accessibilityRole="alert" style={{ color: colors.statusWarning, fontSize: 12 }}>{t("tower.resumeUnavailable")}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("dashboardError")}</Text> : null}
      {config.magpieEnabled && (trace.isError || trace.data?.status === "unavailable") ? (
        <Text style={{ color: colors.statusWarning, fontSize: 12 }}>{t("tower.traceUnavailable")}</Text>
      ) : null}
      {!pending && scope.some(source => source.feed) && visible.length === 0 ? <Text style={{ color: colors.foregroundMuted }}>
        {t(active.length ? "screen.noMatchingAgents" : "tower.noActiveProjects")}
      </Text> : null}
      {showApprovals && <ReviewQueue entries={visibleReviews.entries} colors={colors} compact={compact}
        decisions={reviewDecisions} onInspect={setModalReview} />}
      <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        style={{ alignSelf: "stretch", flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap }}>
        {visible.map(({ id, serverId, label, local, feed, project, rows }) => (
          <ProjectCard key={JSON.stringify([serverId, id])} hostId={serverId} hostLabel={multiple ? label : undefined}
            paseo={feed.paseo} project={project} rows={rows} now={now} width={cardWidth} colors={colors}
            editResume={local && resumeReady ? () => setResumePanel({ host: host.id, projectId: id }) : undefined}
            rule={local ? rules.get(id) : undefined} reviewEntries={visibleReviews.byTarget} onInspectReview={setModalReview}
            compact={layout.compact || columns > 1} showGateway={local && traceReady} animate={animate}
            open={navigation ? agentId => navigation.openAgent({ agentId, serverId }) : undefined} />
        ))}
      </View>
    </ScrollView>
  );
}
