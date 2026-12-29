import {
  type PluginScreenProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Icon,
  ScrollView,
  TextInput,
  copyText,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import {
  deviceActionRpc,
  getScriptRpc,
  getStatusRpc,
  refreshDataRpc,
  rotatePairingRpc,
  testConnectionRpc,
} from "../../shared/widget/rpc";
import { subscriptionSettingsKey, subscriptionSources, towerSettings } from "../../shared/tower-settings";
import { towerSubscriptionsRpc } from "../../shared/tower-usage";
import { dashboardCards } from "../../shared/quota-layout";
import { providerIcon } from "../../shared/provider-icons";
import { phoneLayout, resolveWidgetPin, visibleWidgetCards, setWidgetCardVisible, reorderWidgetCards, widgetSelectionKey } from "../../shared/widget/selection";
import { applyOrderIds, computeDragTargetIndex, type DragItemLayout } from "../../shared/widget/drag";
import {
  followsDashboard, needsWidgetCloudReview, resolveEffectiveExtraFeeds, widgetSettings, withWidgetLayout,
  type WidgetSettings,
} from "../../shared/widget/settings";
import type {
  CloudProvider,
  ConnectionMode,
  LanguagePreference,
  RefreshStrategy,
  SubscriptionCard,
} from "../../shared/widget/types";
import { WidgetPreview } from "./WidgetPreview";
import { useWidgetI18n, type WidgetMessageKey } from "./i18n";

interface WidgetScreenProps extends PluginScreenProps {
  page: "connect" | "display";
  setPage: (page: "connect" | "display") => void;
  onOpenSettings?: () => void;
  onOpenDashboard?: () => void;
  onManageSources?: () => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ConnectionMode; labelKey: WidgetMessageKey }> = [
  { value: "tailscale", labelKey: "pairing.modeTailscale" },
  { value: "lan", labelKey: "pairing.modeLan" },
  { value: "custom", labelKey: "pairing.modeHttps" },
  { value: "cloud", labelKey: "pairing.modeCloud" },
];

const REFRESH_OPTIONS: ReadonlyArray<{ value: RefreshStrategy; labelKey: WidgetMessageKey }> = [
  { value: "smart", labelKey: "config.smart" },
  { value: "1m", labelKey: "config.m1" },
  { value: "2m", labelKey: "config.m2" },
  { value: "5m", labelKey: "config.m5" },
];

function formatClock(iso: string | null | undefined): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "-";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function WidgetScreen({ theme, host, layout, page, setPage, onOpenSettings, onOpenDashboard, onManageSources }: WidgetScreenProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(widgetSettings);
  const dashboard = useSettings(towerSettings);
  const readDashboard = useRpc(towerSubscriptionsRpc);
  const sourceKey = dashboard.status === "ready" ? subscriptionSettingsKey(dashboard.values) : null;
  const lastSourceKey = useRef(sourceKey);
  const dashboardRef = useRef(dashboard);
  dashboardRef.current = dashboard;
  const languagePref: LanguagePreference =
    settings.status === "ready" ? settings.values.language : "auto";
  const { t } = useWidgetI18n(languagePref);

  const fetchStatus = useRpc(getStatusRpc);
  const callRefresh = useRpc(refreshDataRpc);
  const callRotate = useRpc(rotatePairingRpc);
  const callDevice = useRpc(deviceActionRpc);
  const callTest = useRpc(testConnectionRpc);
  const callGetScript = useRpc(getScriptRpc);

  const [panelWidth, setPanelWidth] = useState(0);
  const [pickingCard, setPickingCard] = useState(false);
  const [showParameters, setShowParameters] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [manualToken, setManualToken] = useState<string>("");
  const [testBanner, setTestBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [customUrlDraft, setCustomUrlDraft] = useState<string | null>(null);
  const [gistIdDraft, setGistIdDraft] = useState<string | null>(null);
  const [gistFileDraft, setGistFileDraft] = useState<string | null>(null);
  const [webhookPushDraft, setWebhookPushDraft] = useState<string | null>(null);
  const [webhookPullDraft, setWebhookPullDraft] = useState<string | null>(null);
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameText, setEditingNameText] = useState<string>("");
  const [showInstallGuide, setShowInstallGuide] = useState<boolean>(false);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragDy, setDragDy] = useState<number>(0);
  const [dragHoverIndex, setDragHoverIndex] = useState<number | null>(null);
  useEffect(() => {
    if (lastSourceKey.current === sourceKey) return;
    lastSourceKey.current = sourceKey;
    void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
  }, [host.id, queryClient, sourceKey]);

  const cardLayoutsRef = useRef<Record<string, DragItemLayout>>({});
  const respondersRef = useRef<Map<string, ReturnType<typeof PanResponder.create>>>(new Map());
  const dragStateRef = useRef<{
    cards: SubscriptionCard[];
    activeId: string | null;
    fromIndex: number;
    hoverIndex: number;
    startPageY: number;
    draggedHeight: number;
    onReorder: (from: number, to: number) => void;
  }>({
    cards: [],
    activeId: null,
    fromIndex: -1,
    hoverIndex: -1,
    startPageY: NaN,
    draggedHeight: 120,
    onReorder: () => {},
  });

  // Serialized settings save queue + reload-on-conflict retry so edits across screens never get dropped
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const revWaitersRef = useRef<Array<() => void>>([]);
  const settingsRevision = settings.status === "ready" ? settings.revision : "";

  useEffect(() => {
    const waiters = revWaitersRef.current.splice(0);
    for (const resolve of waiters) resolve();
  }, [settingsRevision]);

  const queueSettingsPatch = (
    updater: (prev: WidgetSettings) => WidgetSettings,
    successText?: string,
    cardIds?: string[],
  ): Promise<boolean> => {
    const waitRevisionAdvance = (prevRev: string): Promise<void> =>
      new Promise<void>((resolve) => {
        if (settingsRef.current.status === "ready" && settingsRef.current.revision !== prevRev) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 600);
        revWaitersRef.current.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });

    const task = async (): Promise<boolean> => {
      if (cardIds?.length && !await ensureLayoutSeed(cardIds)) return false;
      let snap = settingsRef.current;
      if (snap.status !== "ready") {
        toast.error(t("status.settingsLoading"));
        return false;
      }
      const prevRev = snap.revision;
      let ok = await snap.save(updater(snap.values), prevRev);
      if (!ok) {
        await snap.reload();
        await waitRevisionAdvance(prevRev);
        snap = settingsRef.current;
        if (snap.status === "ready") {
          const retryRev = snap.revision;
          ok = await snap.save(updater(snap.values), retryRev);
          if (ok) await waitRevisionAdvance(retryRev);
        }
      } else {
        await waitRevisionAdvance(prevRev);
      }

      if (ok) {
        if (successText) toast.show(successText, { variant: "success" });
        void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
      } else {
        toast.error(settingsRef.current.saveError || t("status.saveRetryFailed"));
      }
      return ok;
    };

    const run = saveQueueRef.current.then(task, task);
    saveQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const statusQuery = useQuery({
    queryKey: ["agent-tower", "widget-status", host.id],
    queryFn: () => fetchStatus({}),
    gcTime: 0,
    refetchInterval: query => {
      const snapshot = query.state.data;
      return snapshot && (snapshot.overview.sources.quotas.state === "unavailable" ||
        (settings.status === "ready" && snapshot.followsDashboard !== undefined &&
          snapshot.followsDashboard !== followsDashboard(settings.values))) ? 5_000 : 30_000;
    },
  });

  const refreshMutation = useMutation({
    mutationFn: () => callRefresh({ forceQuotas: true }),
    onSuccess: (next) => {
      queryClient.setQueryData(["agent-tower", "widget-status", host.id], next);
      toast.show(t("status.refreshedToast"), { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const rotateMutation = useMutation({
    mutationFn: () => callRotate({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["agent-tower", "widget-status", host.id], next);
      toast.show(t("pairing.toastRotated"), { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const deviceMutation = useMutation({
    mutationFn: (input: { action: "create" | "revoke" | "delete"; id?: string; name?: string }) =>
      callDevice(input),
    onSuccess: (res, vars) => {
      if (vars.action === "create" && res.createdToken) {
        setManualToken(res.createdToken);
        toast.show(t("devices.toastTokenIssued"), { variant: "success" });
      } else {
        toast.show(t("devices.toastDevicesUpdated"), { variant: "info" });
      }
      void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const testMutation = useMutation({
    mutationFn: (target: "direct" | "cloud-push" | "cloud-pull") => callTest({ target }),
    onSuccess: (res) => {
      const msg = res.ok
        ? `${res.detail} (${res.latencyMs}ms)`
        : t("pairing.testErrorPrefix", { detail: res.detail, error: res.error || "Failed" });
      setTestBanner({ ok: res.ok, text: msg });
      if (res.ok) toast.show(msg, { variant: "success" });
      else toast.error(msg);
      void queryClient.invalidateQueries({ queryKey: ["agent-tower", "widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const copyScriptMutation = useMutation({
    mutationFn: async (input: { kind: "widget" | "setup"; embedConfig: boolean }) => {
      const res = await callGetScript(input);
      await copyText(res.content);
      return res;
    },
    onSuccess: (res) => {
      toast.show(
        res.containsSecret
          ? t("scripts.toastCopiedWidgetSecret", { file: res.filename })
          : t("scripts.toastCopiedWidget", { file: res.filename }),
        { variant: "success" },
      );
    },
    onError: () => toast.error(t("pairing.toastCopyFail")),
  });

  const compact = layout.compact || (panelWidth > 0 && panelWidth < 800);
  const styles = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: theme.colors.surface0,
        },
        container: {
          padding: compact ? 14 : 20,
          gap: 16,
        },
        toolbarAction: {
          minWidth: 40,
          minHeight: 40,
          paddingHorizontal: 10,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 5,
        },
        titleGroup: {
          flexShrink: 1,
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
        },
        statusPill: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        statusDot: {
          width: 7,
          height: 7,
          borderRadius: 4,
        },
        actionsRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
        },
        mainGrid: {
          flexDirection: (compact ? "column" : "row") as "column" | "row",
          gap: 16,
          alignItems: "flex-start",
        },
        primaryPane: {
          flex: compact ? undefined : 1.35,
          width: compact ? "100%" : undefined,
          minWidth: 0,
          gap: 14,
        },
        sideDock: {
          width: compact ? "100%" : 348,
          flexShrink: 0,
          gap: 14,
        },
        surfaceCard: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 12,
          padding: 14,
          gap: 12,
        },
        sectionHeader: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        sectionTitle: {
          color: theme.colors.foreground,
          fontSize: 15,
          fontWeight: "600",
        },
        controlRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        },
        controlLabel: {
          color: theme.colors.foregroundMuted,
          fontSize: 13,
          fontWeight: "500",
        },
        segmentedWrap: {
          maxWidth: "100%",
          flexDirection: "row",
          flexWrap: "wrap",
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          padding: 3,
          gap: 3,
        },
        segmentedItem: {
          minHeight: 36,
          justifyContent: "center",
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: 6,
        },
        segmentedItemActive: {
          backgroundColor: theme.colors.accent,
        },
        pill: {
          minHeight: 40,
          justifyContent: "center",
          maxWidth: "100%",
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          borderRadius: 999,
          paddingHorizontal: 11,
          paddingVertical: 5,
        },
        pillActive: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        subCard: {
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          paddingVertical: 4,
          backgroundColor: theme.colors.surface0,
        },
        cardsList: {
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        },
        subCardDragging: {
          backgroundColor: theme.colors.surface2,
          zIndex: 50,
          elevation: 6,
        },
        subTopRow: {
          flexDirection: "row",
          alignItems: "center",
        },
        subTitleRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flex: 1,
          minWidth: 0,
          minHeight: 40,
        },
        rowAction: {
          width: 40,
          height: 40,
          alignItems: "center",
          justifyContent: "center",
        },
        gripHandle: {
          alignItems: "center",
          justifyContent: "center",
          width: 32,
          height: 40,
          cursor: "pointer",
        },
        checkboxBox: {
          width: 18,
          height: 18,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          alignItems: "center",
          justifyContent: "center",
        },
        checkboxBoxChecked: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        renameBar: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          paddingTop: 8,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
        },
        textInput: {
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 136,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          fontSize: 13,
        },
        inputBlock: {
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          fontSize: 13,
        },
        btnPrimary: {
          minHeight: 40,
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 13,
          paddingVertical: 8,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        btnPrimaryText: {
          color: theme.colors.accentForeground,
          fontSize: 13,
          fontWeight: "600",
        },
        btnSecondary: {
          minHeight: 40,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        btnSecondaryText: {
          color: theme.colors.foreground,
          fontSize: 13,
          fontWeight: "500",
        },
        btnMini: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
        },
        btnMiniAccent: {
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
        },
        qrWrap: {
          backgroundColor: "#ffffff",
          padding: 12,
          borderRadius: 12,
          alignSelf: "center",
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        calloutWarn: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
          borderRadius: 8,
          padding: 10,
          gap: 6,
        },
        calloutOk: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusSuccess,
          borderRadius: 8,
          padding: 10,
          gap: 6,
        },
        calloutErr: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusDanger,
          borderRadius: 8,
          padding: 10,
          gap: 6,
        },
        deviceRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingTop: 10,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          gap: 8,
        },
        muted: {
          color: theme.colors.foregroundMuted,
          fontSize: 12,
        },
        bodyText: {
          color: theme.colors.foreground,
          fontSize: 13,
          lineHeight: 19,
        },
      }),
    [theme, compact],
  );

  const data = statusQuery.data;
  const readyValues = settings.status === "ready" ? settings.values : null;
  const activeMode: ConnectionMode = readyValues?.connectionMode || "tailscale";
  const directPort = readyValues?.directPort ?? data?.direct.port ?? 8792;
  const lanAddress = readyValues?.lanAddress ?? "";
  const effectiveCustomUrl = customUrlDraft ?? (readyValues?.customExternalUrl || "");
  const cloudEnabled = readyValues ? readyValues.cloudEnabled : Boolean(data?.cloud.enabled);
  const cloudProvider: CloudProvider =
    readyValues?.cloudProvider || data?.cloud.provider || "github-gist";
  const cloudPushIntervalSec =
    readyValues?.cloudPushIntervalSec ?? data?.cloud.pushIntervalSec ?? 180;
  const webhookMethod: "POST" | "PUT" = readyValues?.webhookMethod || "POST";
  const effectiveGistId = gistIdDraft ?? (readyValues?.gistId || data?.cloud.gistId || "");
  const effectiveGistFile =
    gistFileDraft ?? (readyValues?.gistFileName || data?.cloud.gistFileName || "paseo-usage-snapshot.json");
  const effectiveWebhookPush =
    webhookPushDraft ?? (readyValues?.webhookPushUrl || data?.cloud.webhookPushUrl || "");
  const effectiveWebhookPull =
    webhookPullDraft ?? (readyValues?.webhookPullUrl || data?.cloud.webhookPullUrl || "");
  const widgetMode =
    readyValues?.widgetMode || data?.overview.display.widgetMode || "remaining";
  const refreshStrategy: RefreshStrategy = readyValues?.refreshStrategy || "smart";
  const mirror = readyValues ? followsDashboard(readyValues) : true;
  const sources = dashboard.status === "ready" ? subscriptionSources(dashboard.values) : null;
  const sourceLabels = sources && [
    sources.paseo && "Paseo", sources.magpie && "Magpie", sources.external && t("nav.external"),
  ].filter(Boolean);
  const legacyFeeds = readyValues && resolveEffectiveExtraFeeds(readyValues).some(feed => !!feed.url.trim());
  const reviewCloud = readyValues && needsWidgetCloudReview(readyValues);
  // A settings change can arrive before the matching status response. A
  // direct parameter pasted into a cloud widget would never select a card.
  const awaitingLayout = (data?.followsDashboard !== undefined && data.followsDashboard !== mirror) ||
    data?.allSubscriptions.some(card => Boolean(card.parameterId) !== (activeMode === "cloud"));
  const serverCards = awaitingLayout ? [] : data?.allSubscriptions || [];
  const waitingForCards = statusQuery.isLoading || awaitingLayout ||
    (data?.overview.sources.quotas.state === "unavailable" && !serverCards.length && statusQuery.isFetching);
  const serverIdsKey = serverCards.map((c) => c.id).join(",");

  useEffect(() => {
    if (!optimisticOrder) return;
    if (mirror || optimisticOrder.join(",") === serverIdsKey) {
      setOptimisticOrder(null);
    }
  }, [serverIdsKey, optimisticOrder, mirror]);

  const allCards = useMemo(
    () => applyOrderIds(serverCards, optimisticOrder),
    [serverCards, optimisticOrder],
  );
  const phone = readyValues && !mirror ? phoneLayout(readyValues, allCards) : null;
  const followAll = !phone?.subscriptions.length || phone.subscriptions.includes("*");
  const customNames = phone?.names || {};
  const widgetCard = phone?.widgetCard ?? readyValues?.dashboardWidgetCard ?? data?.overview.display.widgetCard ?? "";
  const displayedLabel = (card: SubscriptionCard): string => {
    if (mirror) return card.label;
    const custom = customNames[card.id]?.trim();
    return custom || card.vendor || card.label;
  };

  const visibleCards = phone ? visibleWidgetCards(allCards, phone) : serverCards;
  const visibleIds = new Set(visibleCards.map(card => card.id));
  const distinguishSources = new Set(allCards.map(card => card.sourceName)).size > 1;
  const selectedCard = resolveWidgetPin(visibleCards, widgetCard);
  const smallCardLabel = selectedCard ? displayedLabel(selectedCard)
    : widgetCard && !waitingForCards ? t("nav.missingPin") : t("config.smallCardAuto");
  const preview = widgetCard ? selectedCard : visibleCards.find(card => card.usage?.today) ?? visibleCards[0];

  async function switchMode(nextMode: ConnectionMode) {
    setTestBanner(null);
    await queueSettingsPatch((prev) => ({
      ...prev,
      connectionMode: nextMode,
      followDashboard: followsDashboard(prev),
      cloudEnabled: nextMode === "cloud" && prev.cloudEnabled,
    }));
  }

  async function saveCustomExternalUrl() {
    const trimmed = effectiveCustomUrl.trim();
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, customExternalUrl: trimmed }),
      trimmed ? t("pairing.toastCustomSaved", { url: trimmed }) : t("pairing.toastCustomCleared"),
    );
    if (ok) setCustomUrlDraft(null);
  }

  async function saveGistConfig() {
    const nextId = effectiveGistId.trim();
    const nextFile = effectiveGistFile.trim() || "paseo-usage-snapshot.json";
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, gistId: nextId, gistFileName: nextFile }),
      nextId ? t("pairing.toastGistSaved", { id: nextId }) : t("pairing.toastGistAuto"),
    );
    if (ok) {
      setGistIdDraft(null);
      setGistFileDraft(null);
    }
  }

  async function saveWebhookConfig() {
    const nextPush = effectiveWebhookPush.trim();
    const nextPull = effectiveWebhookPull.trim();
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, webhookPushUrl: nextPush, webhookPullUrl: nextPull }),
      t("pairing.toastWebhookSaved"),
    );
    if (ok) {
      setWebhookPushDraft(null);
      setWebhookPullDraft(null);
    }
  }

  async function changeRefreshStrategy(strategy: RefreshStrategy) {
    const opt = REFRESH_OPTIONS.find((o) => o.value === strategy);
    await queueSettingsPatch(
      (prev) => ({ ...prev, refreshStrategy: strategy }),
      t("config.toastRefresh", { label: opt ? t(opt.labelKey) : strategy }),
    );
  }

  async function changeWidgetDirection(nextMode: "remaining" | "used") {
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetMode: nextMode }),
      t("config.toastDirection", {
        label: nextMode === "used" ? t("config.used") : t("config.remaining"),
      }),
    );
  }

  // The first phone edit can precede any dashboard customization. Persist the
  // same seed using a revision-checked write before storing an account ID.
  async function ensureLayoutSeed(ids: string[]) {
    const current = dashboardRef.current;
    if (current.status !== "ready" || current.saving) {
      toast.error(t("status.settingsLoading"));
      return false;
    }
    if (current.values.quotaLayoutSeed) return true;
    try {
      const quotas = await readDashboard({});
      const cards = dashboardCards(quotas, current.values.quotaLayout);
      if (quotas.layoutSeed && ids.every(id => cards.some(({ key }) => id.endsWith("@" + key))) &&
          await current.save({ ...current.values, quotaLayoutSeed: quotas.layoutSeed }, current.revision)) return true;
    } catch {
      // Do not commit selections against a different host revision or seed.
    }
    toast.error(t("status.saveRetryFailed"));
    return false;
  }

  async function copyParameterId(card: SubscriptionCard & { parameterId?: string }, mode?: "used" | "remaining") {
    if (!await ensureLayoutSeed([card.id])) return;
    const id = (card.parameterId ?? card.id) + (mode ? "|" + mode : "");
    try {
      await copyText(id);
      toast.show(t("cards.paramIdCopied", { id }), { variant: "success" });
    } catch {
      toast.error(t("pairing.toastCopyFail"));
    }
  }

  function saveLayout(
    update: (prev: WidgetSettings) => WidgetSettings, message: string,
    ids = allCards.map(card => card.id),
  ) {
    return queueSettingsPatch(prev => update(followsDashboard(prev) ? prev : phoneLayout(prev, allCards)), message, ids);
  }

  async function selectSmallWidgetCard(cardId: string) {
    const picked = allCards.find((c) => c.id === cardId);
    const name = picked ? displayedLabel(picked) : cardId;
    await saveLayout(
      (prev) => followsDashboard(prev) ? { ...prev, dashboardWidgetCard: cardId } : { ...prev, widgetCard: cardId },
      cardId ? t("config.toastSmallPicked", { name }) : t("config.toastSmallAuto"),
      cardId ? [cardId] : [],
    );
  }

  async function toggleFollowAll() {
    if (!allCards.length) return;
    await saveLayout(
      prev => ({
        ...prev,
        subscriptions: followAll ? visibleWidgetCards(allCards, prev).map(widgetSelectionKey) : ["*"],
      }),
      followAll ? t("cards.toastManualPick") : t("cards.toastFollowAll"),
    );
  }

  async function toggleCardVisibility(card: SubscriptionCard) {
    const shown = visibleIds.has(card.id);
    if (shown && visibleCards.length <= 1) {
      toast.error(t("cards.toastNeedOne"));
      return;
    }
    await saveLayout(
      prev => setWidgetCardVisible(prev, allCards, card, !shown),
      t(shown ? "cards.toastHidden" : "cards.toastShown", { name: displayedLabel(card) }),
    );
  }

  async function reorderCards(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    if (fromIndex >= allCards.length || toIndex >= allCards.length) return;

    const reordered = [...allCards];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    const nextOrder = reordered.map((c) => c.id);
    setOptimisticOrder(nextOrder);

    const ok = await saveLayout(prev => reorderWidgetCards(prev, nextOrder), t("cards.toastReordered"));
    if (!ok) {
      setOptimisticOrder(null);
    }
  }

  function startEditingName(card: SubscriptionCard) {
    if (editingNameId === card.id) {
      setEditingNameId(null);
      return;
    }
    setEditingNameId(card.id);
    setEditingNameText(customNames[card.id] || "");
  }

  async function saveCustomCardName(card: SubscriptionCard, rawValue: string) {
    const trimmed = rawValue.trim().slice(0, 32);
    const existing = (customNames[card.id] || "").trim();
    if (trimmed === existing) {
      setEditingNameId(null);
      return;
    }

    const ok = await saveLayout(
      (prev) => {
        const nextNames = { ...prev.names };
        if (trimmed) nextNames[card.id] = trimmed;
        else delete nextNames[card.id];
        return { ...prev, names: nextNames };
      },
      trimmed
        ? t("cards.toastRenamed", { from: card.label, to: trimmed })
        : t("cards.toastNameReset"),
    );
    if (ok) {
      setEditingNameId(null);
    }
  }

  dragStateRef.current.cards = allCards;
  dragStateRef.current.onReorder = (from: number, to: number) => {
    void reorderCards(from, to);
  };

  const getDragResponder = (cardId: string) => {
    let existing = respondersRef.current.get(cardId);
    if (existing) return existing;

    const finishDrag = (commit: boolean) => {
      const ds = dragStateRef.current;
      const from = ds.fromIndex;
      const to = ds.hoverIndex;
      ds.activeId = null;
      ds.fromIndex = -1;
      ds.hoverIndex = -1;
      ds.startPageY = NaN;
      setDraggingId(null);
      setDragDy(0);
      setDragHoverIndex(null);
      if (commit && from >= 0 && to >= 0 && to !== from) {
        ds.onReorder(from, to);
      }
    };

    existing = PanResponder.create({
      onStartShouldSetPanResponder: () => dragStateRef.current.cards.length > 1,
      onStartShouldSetPanResponderCapture: () => dragStateRef.current.cards.length > 1,
      onMoveShouldSetPanResponder: () => dragStateRef.current.cards.length > 1,
      onMoveShouldSetPanResponderCapture: () => dragStateRef.current.cards.length > 1,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (evt) => {
        const ds = dragStateRef.current;
        const idx = ds.cards.findIndex((c) => c.id === cardId);
        if (idx < 0 || ds.cards.length <= 1) return;
        const pageY = evt?.nativeEvent?.pageY;
        ds.activeId = cardId;
        ds.fromIndex = idx;
        ds.hoverIndex = idx;
        ds.startPageY = typeof pageY === "number" && Number.isFinite(pageY) ? pageY : NaN;
        ds.draggedHeight = cardLayoutsRef.current[cardId]?.height || 120;
        setDraggingId(cardId);
        setDragDy(0);
        setDragHoverIndex(idx);
      },
      onPanResponderMove: (evt, gs) => {
        const ds = dragStateRef.current;
        if (ds.activeId !== cardId || ds.fromIndex < 0) return;
        const pageY = evt?.nativeEvent?.pageY;
        const dy =
          typeof pageY === "number" && Number.isFinite(pageY) && Number.isFinite(ds.startPageY)
            ? pageY - ds.startPageY
            : gs.dy;
        const orderedIds = ds.cards.map((c) => c.id);
        const target = computeDragTargetIndex(orderedIds, cardLayoutsRef.current, ds.fromIndex, dy, 0);
        ds.hoverIndex = target;
        setDragDy(dy);
        setDragHoverIndex(target);
      },
      onPanResponderRelease: () => finishDrag(true),
      onPanResponderTerminate: () => finishDrag(false),
    });

    respondersRef.current.set(cardId, existing);
    return existing;
  };

  const wideControls = panelWidth >= 740;
  const displayControl = wideControls
    ? { flex: 1, minWidth: 0, gap: 6, alignItems: "flex-start" as const }
    : styles.controlRow;
  const statusReady =
    activeMode === "cloud" ? Boolean(data?.cloud.configured) : Boolean(data?.direct.running);
  const statusColor = statusReady ? theme.colors.statusSuccess : theme.colors.statusWarning;
  const statusText =
    activeMode === "cloud"
      ? data?.cloud.configured
        ? t("header.cloudReady")
        : t("header.cloudSetup")
      : data?.direct.running
        ? t("header.directReady")
        : t("header.directNotReady");

  return (
    <ScrollView
      scrollEnabled={draggingId === null}
      style={styles.root}
      onLayout={e => setPanelWidth(e.nativeEvent.layout.width)}
      contentContainerStyle={styles.container}
    >
      <View style={[styles.sectionHeader, { maxWidth: page === "display" ? 840 : undefined }]}>
        <View style={[styles.segmentedWrap, { minWidth: 0, flexShrink: 1, flexWrap: "nowrap" }]}>
          {(["connect", "display"] as const).map(id => (
            <Pressable key={id} accessibilityRole="tab" aria-selected={page === id}
              onPress={() => setPage(id)}
              style={[styles.segmentedItem, { minHeight: 38, flexShrink: 1 }, page === id && { backgroundColor: theme.colors.surface0 }]}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: page === id ? theme.colors.foreground : theme.colors.foregroundMuted }}>
                {t(id === "display" ? "nav.display" : panelWidth > 0 && panelWidth < 360 ? "nav.pairShort" : "nav.connect")}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 4 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("header.refresh")} disabled={refreshMutation.isPending}
            aria-busy={refreshMutation.isPending} onPress={() => refreshMutation.mutate()}
            style={[styles.toolbarAction, refreshMutation.isPending && { opacity: 0.5 }]}>
            <Icon name="RefreshCw" size={16} color={theme.colors.foreground} />
            {!compact && <Text style={styles.btnSecondaryText}>{t(refreshMutation.isPending ? "header.refreshing" : "header.refresh")}</Text>}
          </Pressable>
          {onOpenSettings && (
            <Pressable accessibilityRole="button" accessibilityLabel={t("header.settings")}
              style={styles.toolbarAction} onPress={onOpenSettings}>
              <Icon name="Settings" size={16} color={theme.colors.foreground} />
              {!compact && <Text style={styles.btnSecondaryText}>{t("header.settings")}</Text>}
            </Pressable>
          )}
        </View>
      </View>
      {page === "connect" && (
        <View style={styles.titleGroup}>
          <View style={styles.statusPill}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>{statusText}</Text>
          </View>
          <Text numberOfLines={1} style={[styles.muted, { flexShrink: 1 }]}>{host.label}</Text>
        </View>
      )}

      {statusQuery.isError && (
        <View style={styles.calloutErr}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            {t("status.readFailed", {
              error:
                statusQuery.error instanceof Error
                  ? statusQuery.error.message
                  : String(statusQuery.error),
            })}
          </Text>
        </View>
      )}

      {reviewCloud && (
        <View style={[styles.calloutWarn, { maxWidth: 840, gap: 8 }]}>
          <Text style={{ color: theme.colors.statusWarning, lineHeight: 19 }}>{t("nav.cloudReview")}</Text>
          <Pressable accessibilityRole="button" disabled={settings.saving || (page === "display" && !visibleCards.length)}
            onPress={() => page === "connect" ? setPage("display")
              : void queueSettingsPatch(prev => ({ ...prev, customCloudConfirmed: true }))}>
            <Text style={{ color: theme.colors.accent, fontWeight: "600" }}>
              {t(page === "connect" ? "nav.reviewCards" : "nav.confirmCloud")}
            </Text>
          </Pressable>
        </View>
      )}

      {page === "display" ? (
        <View style={{ gap: 14, width: "100%", maxWidth: 840 }}>
          <View style={{ gap: 6 }}>
            <View style={[styles.sectionHeader, { borderBottomWidth: 1, borderColor: theme.colors.border, paddingBottom: 6 }]}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 1 }}>
                {panelWidth >= 360 && <Text style={styles.controlLabel}>{t("nav.quotaSources")}</Text>}
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flexShrink: 1 }}>
                  {sourceLabels ? sourceLabels.join(" · ") || t("nav.noSource") : "…"}
                </Text>
              </View>
              {onManageSources && (
                <Pressable accessibilityRole="button" onPress={onManageSources}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 36 }}>
                  <Text style={{ color: theme.colors.accent, fontWeight: "600", fontSize: 13 }}>{t("nav.manageSources")}</Text>
                  <Icon name="ChevronRight" size={14} color={theme.colors.accent} />
                </Pressable>
              )}
            </View>
            {legacyFeeds && <Text style={styles.muted}>{t("nav.legacyHint")}</Text>}
            <View style={styles.sectionHeader}>
              <View style={styles.segmentedWrap}>
                {[true, false].map(follow => (
                  <Pressable accessibilityRole="button" key={String(follow)} disabled={!readyValues || settings.saving}
                    aria-selected={mirror === follow}
                    onPress={() => {
                      if (mirror === follow) return;
                      setShowPreview(false);
                      setPickingCard(false);
                      setEditingNameId(null);
                      void queueSettingsPatch(prev => withWidgetLayout(prev, follow));
                    }}
                    style={[styles.segmentedItem, mirror === follow && styles.segmentedItemActive]}>
                    <Text style={{ fontSize: 13, fontWeight: "600", color: mirror === follow ? theme.colors.accentForeground : theme.colors.foreground }}>
                      {t(follow ? "nav.mirror" : "nav.separate")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {mirror && onOpenDashboard && (
                <Pressable accessibilityRole="button" onPress={onOpenDashboard} style={{ justifyContent: "center", minHeight: 40 }}>
                  <Text style={{ color: theme.colors.accent, fontWeight: "600", fontSize: 13 }}>{t("nav.openTower")}</Text>
                </Pressable>
              )}
            </View>
            <Text style={styles.muted}>{t(mirror ? "nav.mirrorHint" : "nav.separateHint")}</Text>
          </View>
          <View style={styles.surfaceCard}>
            <View style={{ flexDirection: wideControls ? "row" : "column", gap: wideControls ? 20 : 12 }}>
              <View style={displayControl}>
                <Text style={styles.controlLabel}>{t("config.directionLabel")}</Text>
                <View style={styles.segmentedWrap}>
                  {(
                    [
                      { value: "remaining", label: t("config.remaining") },
                      { value: "used", label: t("config.used") },
                    ] as const
                  ).map((opt) => {
                    const active = widgetMode === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        accessibilityRole="button"
                        style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                        onPress={() => void changeWidgetDirection(opt.value)}
                      >
                        <Text
                          style={{
                            color: active ? theme.colors.accentForeground : theme.colors.foreground,
                            fontSize: 12,
                            fontWeight: active ? "600" : "500",
                          }}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={displayControl}>
                <Text style={styles.controlLabel}>{t("config.refreshLabel")}</Text>
                <View style={styles.segmentedWrap}>
                  {REFRESH_OPTIONS.map((opt) => {
                    const active = refreshStrategy === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        accessibilityRole="button"
                        style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                        onPress={() => void changeRefreshStrategy(opt.value)}
                      >
                        <Text
                          style={{
                            color: active ? theme.colors.accentForeground : theme.colors.foreground,
                            fontSize: 12,
                            fontWeight: active ? "600" : "500",
                          }}
                        >
                          {t(opt.labelKey)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={displayControl}>
                <Text style={styles.controlLabel}>{t("config.smallCardLabel")}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%" }}>
                  <Pressable accessibilityRole="button" aria-expanded={pickingCard}
                    accessibilityLabel={t("config.smallCardLabel") + " · " + smallCardLabel}
                    onPress={() => setPickingCard(value => !value)}
                    disabled={!visibleCards.length && !widgetCard}
                    style={[styles.toolbarAction, { flexShrink: 1, backgroundColor: theme.colors.surface2 }]}>
                    <Text numberOfLines={1} style={[styles.btnSecondaryText, { flexShrink: 1 }]}>
                      {smallCardLabel}
                    </Text>
                    <Icon name={pickingCard ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
                  </Pressable>
                  {preview && <Pressable accessibilityRole="button" aria-expanded={showPreview}
                    onPress={() => setShowPreview(value => !value)} style={styles.toolbarAction}>
                    <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.accent }}>
                      {t(showPreview ? "cards.hidePreview" : "cards.preview")}
                    </Text>
                  </Pressable>}
                </View>
              </View>
            </View>
            {pickingCard && (
              <View style={styles.actionsRow}>
                {[null, ...visibleCards].map(card => {
                  const active = card ? card === selectedCard : !widgetCard;
                  return (
                    <Pressable key={card?.id ?? ""} accessibilityRole="button" aria-selected={active}
                      disabled={settings.saving} style={[styles.pill, active && styles.pillActive]}
                      onPress={() => { setPickingCard(false); void selectSmallWidgetCard(card?.id ?? ""); }}>
                      <Text numberOfLines={1} style={{ color: active ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 12 }}>
                        {card ? displayedLabel(card) : t("config.smallCardAuto")}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            {preview && showPreview &&
              <WidgetPreview t={t} colors={theme.colors} card={{ ...preview, label: displayedLabel(preview),
                stale: preview.stale || statusQuery.isError || data?.overview.sources.quotas.state === "stale" }} used={widgetMode === "used"} />}
            <Pressable accessibilityRole="button" aria-expanded={showParameters}
              onPress={() => setShowParameters(value => !value)}
              style={[styles.actionsRow, { minHeight: 40 }]}>
              <Icon name={showParameters ? "ChevronUp" : "ChevronDown"} size={15} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.accent, fontSize: 13, flexShrink: 1, fontWeight: "600" }}>{t("cards.multiSmall")}</Text>
            </Pressable>
            {showParameters && <View style={{ gap: 10 }}>
              <Text style={styles.muted}>{t("cards.multiGuide")}</Text>
              {visibleCards.map(card => (
                <View key={card.id} style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10, gap: 5 }}>
                  <Text style={styles.btnSecondaryText}>{[displayedLabel(card), card.plan, card.sourceName].filter(Boolean).join(" · ")}</Text>
                  {dashboard.status === "ready" && dashboard.values.quotaLayoutSeed &&
                    <Text selectable style={styles.muted}>{card.parameterId ?? card.id}</Text>}
                  <View style={styles.actionsRow}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("cards.copyId") + " · " + displayedLabel(card)}
                      style={styles.btnSecondary} onPress={() => void copyParameterId(card)}>
                      <Icon name="Copy" size={14} color={theme.colors.accent} />
                      <Text style={styles.btnSecondaryText}>{t("cards.copyId")}</Text>
                    </Pressable>
                    {card.windows.some(w => w.remainingPercent !== null) && (["remaining", "used"] as const).map(mode => (
                      <Pressable key={mode} accessibilityRole="button"
                        accessibilityLabel={t(mode === "remaining" ? "cards.copyRemaining" : "cards.copyUsed") + " · " + displayedLabel(card)}
                        onPress={() => void copyParameterId(card, mode)} style={styles.toolbarAction}>
                        <Text style={{ color: theme.colors.accent, fontSize: 12 }}>{t(mode === "remaining" ? "cards.copyRemaining" : "cards.copyUsed")}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ))}
              {!waitingForCards && visibleCards.length < 2 && <Text style={[styles.muted, { color: theme.colors.statusWarning }]}>{t("cards.needTwo")}</Text>}
              <Text style={styles.muted}>{t("cards.parameterNote")}</Text>
            </View>}
          </View>
          {waitingForCards ? <Text style={styles.muted}>{t("cards.loading")}</Text> : !mirror && <>
          <View style={{ gap: 4 }}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{t("cards.title")}</Text>
              <Text style={styles.muted}>{t("cards.shownCount", { shown: visibleCards.length, total: allCards.length })}</Text>
            </View>
            <Text style={styles.muted}>{t("cards.scopeSubtitle")}</Text>
            {allCards.length > 0 && !visibleCards.length && (
              <Text accessibilityLiveRegion="polite" style={[styles.muted, { color: theme.colors.statusWarning }]}>
                {t("cards.selectedMissing")}
              </Text>
            )}
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>{t("cards.autoAdd")}</Text>
              <Switch accessibilityLabel={t("cards.autoAdd")} value={followAll} disabled={settings.saving || !allCards.length || (followAll && !visibleCards.length)}
                onValueChange={() => void toggleFollowAll()} />
            </View>
          </View>

          {allCards.length ? (
            <View style={styles.cardsList}>
              {allCards.map((card, idx) => {
                const shown = visibleIds.has(card.id);
                const titleText = displayedLabel(card);
                const savedCustom = (customNames[card.id] || "").trim();
                const isEditingName = editingNameId === card.id;
                const dragResponder = getDragResponder(card.id);
                const isDragging = draggingId === card.id;
                const dragFrom = dragStateRef.current.fromIndex;
                const shiftUnit = dragStateRef.current.draggedHeight;
                let siblingShift = 0;
                if (draggingId && !isDragging && dragFrom >= 0 && dragHoverIndex !== null) {
                  if (dragFrom < dragHoverIndex && idx > dragFrom && idx <= dragHoverIndex) {
                    siblingShift = -shiftUnit;
                  } else if (dragFrom > dragHoverIndex && idx < dragFrom && idx >= dragHoverIndex) {
                    siblingShift = shiftUnit;
                  }
                }

                const icon = providerIcon(card.provider);
                return (
                  <View
                    key={card.id}
                    onLayout={(e) => {
                      const { y, height } = e.nativeEvent.layout;
                      if (height > 20) {
                        cardLayoutsRef.current[card.id] = { y, height };
                      }
                    }}
                    style={[
                      styles.subCard,
                      isDragging
                        ? [styles.subCardDragging, { transform: [{ translateY: dragDy }] }]
                        : siblingShift !== 0
                          ? { transform: [{ translateY: siblingShift }] }
                          : null,
                    ]}
                  >
                    <View style={styles.subTopRow}>
                      <View {...dragResponder.panHandlers} style={styles.gripHandle}>
                        <Icon name="GripVertical" size={16} color={theme.colors.foregroundMuted} />
                      </View>
                      <Pressable accessibilityRole="checkbox" accessibilityLabel={titleText}
                        aria-checked={shown} style={styles.subTitleRow}
                        onPress={() => void toggleCardVisibility(card)}>
                        <View style={[styles.checkboxBox, shown && styles.checkboxBoxChecked]}>
                          {shown && <Icon name="Check" size={13} color={theme.colors.accentForeground} />}
                        </View>
                        {!compact && (icon.kind === "svg" ? <Icon icon={{ svg: icon.svg }} size={16} color={theme.colors.foreground} />
                          : <Text style={{ color: theme.colors.foreground }}>{icon.letter}</Text>)}
                        <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                          <Text numberOfLines={1} style={{ color: shown ? theme.colors.foreground : theme.colors.foregroundMuted,
                            fontSize: 14, fontWeight: "500" }}>{titleText}</Text>
                          {distinguishSources && card.sourceName && (
                            <Text numberOfLines={1} style={styles.muted}>
                              {card.sourceName === "External" ? t("nav.external") : card.sourceName}
                            </Text>
                          )}
                        </View>
                      </Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={t("cards.renameBtn") + " · " + titleText}
                        aria-expanded={isEditingName} style={styles.rowAction}
                        onPress={() => startEditingName(card)}>
                        <Icon name="Pencil" size={15} color={isEditingName ? theme.colors.accent : theme.colors.foregroundMuted} />
                      </Pressable>
                      {([-1, 1] as const).map(offset => {
                        const disabled = !allCards[idx + offset] || settings.saving;
                        return (
                          <Pressable key={offset} accessibilityRole="button" disabled={disabled}
                            accessibilityLabel={t(offset < 0 ? "cards.moveUp" : "cards.moveDown") + " · " + titleText}
                            accessibilityState={{ disabled }} style={[styles.rowAction, disabled && { opacity: 0.3 }]}
                            onPress={() => void reorderCards(idx, idx + offset)}>
                            <Icon name={offset < 0 ? "ArrowUp" : "ArrowDown"} size={16} color={theme.colors.foreground} />
                          </Pressable>
                        );
                      })}
                    </View>
                    {isEditingName && (
                      <Pressable accessibilityRole="button" style={{ alignSelf: "flex-start", minHeight: 36, justifyContent: "center" }}
                        onPress={() => void copyParameterId(card)}>
                        <Text style={{ fontSize: 12, color: theme.colors.accent }}>{t("cards.copyId")}</Text>
                      </Pressable>
                    )}

                    {card.error ? (
                      <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                        {card.error}
                        {card.provider === "codex" && /fetch failed/i.test(card.error)
                          ? ` ${t("cards.codexProxyHint")}`
                          : ""}
                      </Text>
                    ) : null}

                    {isEditingName ? (
                      <View style={styles.renameBar}>
                        <TextInput
                          style={styles.textInput}
                          value={editingNameText}
                          maxLength={32}
                          autoFocus
                          placeholder={t("cards.renamePlaceholder", { defaultName: card.vendor || card.label })}
                          placeholderTextColor={theme.colors.foregroundMuted}
                          returnKeyType="done"
                          onChangeText={setEditingNameText}
                          onSubmitEditing={() => void saveCustomCardName(card, editingNameText)}
                        />
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMiniAccent}
                          onPress={() => void saveCustomCardName(card, editingNameText)}
                        >
                          <Text
                            style={{
                              color: theme.colors.accentForeground,
                              fontSize: 12,
                              fontWeight: "600",
                            }}
                          >
                            {t("cards.saveBtn")}
                          </Text>
                        </Pressable>
                        {savedCustom ? (
                          <Pressable
                            accessibilityRole="button"
                            style={styles.btnMini}
                            onPress={() => void saveCustomCardName(card, "")}
                          >
                            <Text style={styles.muted}>{t("cards.resetNameBtn")}</Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => setEditingNameId(null)}
                        >
                          <Text style={styles.muted}>{t("cards.cancelBtn")}</Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={styles.surfaceCard}>
              <Text style={styles.muted}>{t("cards.emptyState")}</Text>
            </View>
          )}
          </>}
        </View>
      ) : (
        <View style={styles.mainGrid}>
          <View style={styles.primaryPane}>
          {/* Pairing Card */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>{t("pairing.title")}</Text>

            <View style={styles.segmentedWrap}>
              {MODE_OPTIONS.map((opt) => {
                const active = activeMode === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    style={[
                      styles.segmentedItem,
                      { flex: 1, alignItems: "center" },
                      active && styles.segmentedItemActive,
                    ]}
                    onPress={() => void switchMode(opt.value)}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: active ? "600" : "500",
                      }}
                    >
                      {t(opt.labelKey)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeMode === "tailscale" && (
              <Text style={styles.muted}>
                {data?.direct.tailscale.connected
                  ? `${data.direct.tailscale.ip}:${directPort}${
                      data.direct.tailscale.dnsName ? ` · ${data.direct.tailscale.dnsName}` : ""
                    }`
                  : data?.direct.tailscale.error || t("pairing.tailscaleWait", { port: directPort })}
              </Text>
            )}

            {activeMode === "lan" && (
              <View style={{ gap: 8 }}>
                <Text style={styles.controlLabel}>{t("pairing.lanNicLabel", { port: directPort })}</Text>
                <View style={styles.actionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.pill, !lanAddress && styles.pillActive]}
                    onPress={() =>
                      void queueSettingsPatch(
                        (prev) => ({ ...prev, lanAddress: "" }),
                        t("pairing.toastLanAuto"),
                      )
                    }
                  >
                    <Text
                      style={{
                        color: !lanAddress ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: !lanAddress ? "600" : "500",
                      }}
                    >
                      {t("pairing.lanAuto")}
                    </Text>
                  </Pressable>
                  {(data?.direct.lanCandidates || []).flatMap((iface) =>
                    iface.addresses.map((addr) => {
                      const active = lanAddress === addr;
                      return (
                        <Pressable
                          key={`${iface.name}-${addr}`}
                          accessibilityRole="button"
                          style={[styles.pill, active && styles.pillActive]}
                          onPress={() =>
                            void queueSettingsPatch(
                              (prev) => ({ ...prev, lanAddress: addr }),
                              t("pairing.toastLanPicked", { addr }),
                            )
                          }
                        >
                          <Text
                            style={{
                              color: active ? theme.colors.accentForeground : theme.colors.foreground,
                              fontSize: 12,
                              fontWeight: active ? "600" : "500",
                            }}
                          >
                            {addr}
                          </Text>
                        </Pressable>
                      );
                    }),
                  )}
                </View>
              </View>
            )}

            {activeMode === "custom" && (
              <View style={{ gap: 6 }}>
                <View style={styles.actionsRow}>
                  <TextInput
                    style={styles.textInput}
                    value={effectiveCustomUrl}
                    placeholder={t("pairing.customUrlPlaceholder")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                    onChangeText={setCustomUrlDraft}
                    onSubmitEditing={() => void saveCustomExternalUrl()}
                  />
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMiniAccent}
                    onPress={() => void saveCustomExternalUrl()}
                  >
                    <Text
                      style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}
                    >
                      {t("pairing.saveBtn")}
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.muted}>{t("pairing.customUrlHint", { port: directPort })}</Text>
              </View>
            )}

            {activeMode === "cloud" && (
              <View style={{ gap: 10 }}>
                <View style={styles.controlRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.pill, cloudEnabled && !reviewCloud && styles.pillActive]}
                    onPress={() =>
                      void queueSettingsPatch(
                        (prev) => ({ ...prev, followDashboard: followsDashboard(prev), cloudEnabled: !prev.cloudEnabled,
                          customCloudConfirmed: !prev.cloudEnabled }),
                        !cloudEnabled ? t("pairing.toastCloudOn") : t("pairing.toastCloudOff"),
                      )
                    }
                  >
                    <Text
                      style={{
                        color: cloudEnabled && !reviewCloud ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {reviewCloud ? t("nav.stopCloud") : cloudEnabled ? t("pairing.cloudEnabled") : t("pairing.cloudPaused")}
                    </Text>
                  </Pressable>

                  <View style={styles.segmentedWrap}>
                    {(
                      [
                        { sec: 60, labelKey: "pairing.interval1m" },
                        { sec: 180, labelKey: "pairing.interval3m" },
                        { sec: 300, labelKey: "pairing.interval5m" },
                        { sec: 600, labelKey: "pairing.interval10m" },
                      ] as const
                    ).map((opt) => {
                      const active = cloudPushIntervalSec === opt.sec;
                      const lbl = t(opt.labelKey);
                      return (
                        <Pressable
                          key={opt.sec}
                          accessibilityRole="button"
                          style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                          onPress={() =>
                            void queueSettingsPatch(
                              (prev) => ({ ...prev, cloudPushIntervalSec: opt.sec }),
                              t("pairing.toastCloudInterval", { label: lbl }),
                            )
                          }
                        >
                          <Text
                            style={{
                              color: active
                                ? theme.colors.accentForeground
                                : theme.colors.foreground,
                              fontSize: 12,
                              fontWeight: active ? "600" : "500",
                            }}
                          >
                            {lbl}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.segmentedWrap}>
                  {(
                    [
                      { value: "github-gist", labelKey: "pairing.providerGist" },
                      { value: "webhook", labelKey: "pairing.providerWebhook" },
                    ] as const
                  ).map((prov) => {
                    const active = cloudProvider === prov.value;
                    const lbl = t(prov.labelKey);
                    return (
                      <Pressable
                        key={prov.value}
                        accessibilityRole="button"
                        style={[
                          styles.segmentedItem,
                          { flex: 1, alignItems: "center" },
                          active && styles.segmentedItemActive,
                        ]}
                        onPress={() =>
                          void queueSettingsPatch(
                            (prev) => ({ ...prev, cloudProvider: prov.value }),
                            t("pairing.toastCloudProvider", { label: lbl }),
                          )
                        }
                      >
                        <Text
                          style={{
                            color: active
                              ? theme.colors.accentForeground
                              : theme.colors.foreground,
                            fontSize: 12,
                            fontWeight: active ? "600" : "500",
                          }}
                        >
                          {lbl}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {cloudProvider === "github-gist" ? (
                  <View style={{ gap: 8 }}>
                    <Text style={styles.muted}>{t("pairing.gistNotice")}</Text>
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveGistId}
                      placeholder={t("pairing.gistIdPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setGistIdDraft}
                    />
                    <View style={styles.actionsRow}>
                      <TextInput
                        style={styles.textInput}
                        value={effectiveGistFile}
                        placeholder={t("pairing.gistFilePlaceholder")}
                        placeholderTextColor={theme.colors.foregroundMuted}
                        onChangeText={setGistFileDraft}
                        onSubmitEditing={() => void saveGistConfig()}
                      />
                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMiniAccent}
                        onPress={() => void saveGistConfig()}
                      >
                        <Text
                          style={{
                            color: theme.colors.accentForeground,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("pairing.saveBtn")}
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={styles.muted}>
                        {t("pairing.githubTokenStatus", {
                          state: data?.cloud.hasPushToken
                            ? t("pairing.savedStatus")
                            : t("pairing.unsetStatus"),
                        })}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                            {t("pairing.configTokenBtn")}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                ) : (
                  <View style={{ gap: 8 }}>
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveWebhookPush}
                      placeholder={t("pairing.webhookPushPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPushDraft}
                    />
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveWebhookPull}
                      placeholder={t("pairing.webhookPullPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPullDraft}
                    />
                    <View style={styles.controlRow}>
                      <View style={styles.segmentedWrap}>
                        {(["POST", "PUT"] as const).map((m) => {
                          const active = webhookMethod === m;
                          return (
                            <Pressable
                              key={m}
                              accessibilityRole="button"
                              style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                              onPress={() =>
                                void queueSettingsPatch(
                                  (prev) => ({ ...prev, webhookMethod: m }),
                                  t("pairing.toastWebhookMethod", { method: m }),
                                )
                              }
                            >
                              <Text
                                style={{
                                  color: active
                                    ? theme.colors.accentForeground
                                    : theme.colors.foreground,
                                  fontSize: 12,
                                  fontWeight: active ? "600" : "500",
                                }}
                              >
                                {m}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMiniAccent}
                        onPress={() => void saveWebhookConfig()}
                      >
                        <Text
                          style={{
                            color: theme.colors.accentForeground,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("pairing.saveBtn")}
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={styles.muted}>
                        {t("pairing.webhookTokenStatus", {
                          push: data?.cloud.hasPushToken
                            ? t("pairing.tokenOk")
                            : t("pairing.tokenUnset"),
                          pull: data?.cloud.hasPullToken
                            ? t("pairing.tokenOk")
                            : t("pairing.tokenUnset"),
                        })}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                            {t("pairing.configTokenBtn")}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                )}
              </View>
            )}

            {data?.qrSvg ? (
              <View style={styles.qrWrap}>
                <Icon icon={{ svg: data.qrSvg }} size={168} />
              </View>
            ) : (
              <View style={styles.calloutWarn}>
                <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                  {data?.qrTargetLabel || t("pairing.qrNotReady")}
                </Text>
                {activeMode === "cloud" &&
                  cloudProvider === "github-gist" &&
                  !data?.cloud.hasPushToken &&
                  onOpenSettings && (
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnPrimary, { alignSelf: "flex-start" }]}
                      onPress={onOpenSettings}
                    >
                      <Text style={styles.btnPrimaryText}>{t("pairing.goSetTokenBtn")}</Text>
                    </Pressable>
                  )}
              </View>
            )}

            {data?.qrSvg && data.qrTargetLabel ? (
              <Text selectable numberOfLines={2} style={styles.muted}>
                {data.qrTargetLabel}
                {activeMode !== "cloud" && data.direct.pairingCodeExpiresInSec > 0
                  ? ` · ${Math.floor(data.direct.pairingCodeExpiresInSec / 60)}:${String(
                      data.direct.pairingCodeExpiresInSec % 60,
                    ).padStart(2, "0")}`
                  : ""}
              </Text>
            ) : null}

            {data?.qrContainsSecret ? (
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                {t("pairing.qrSecretWarn")}
              </Text>
            ) : null}

            <View style={styles.actionsRow}>
              {activeMode !== "cloud" ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => rotateMutation.mutate()}
                  >
                    <Icon name="QrCode" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {t("pairing.rotateBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => testMutation.mutate("direct")}
                  >
                    <Icon name="Activity" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {t("pairing.testBtn")}
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMiniAccent}
                    onPress={() => testMutation.mutate("cloud-push")}
                  >
                    <Icon name="UploadCloud" size={13} color={theme.colors.accentForeground} />
                    <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>
                      {t("pairing.pushNowBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => testMutation.mutate("cloud-pull")}
                  >
                    <Icon name="DownloadCloud" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {t("pairing.testPullBtn")}
                    </Text>
                  </Pressable>
                </>
              )}

              {data?.pairingPayload ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnMini}
                  onPress={() =>
                    void copyText(data.pairingPayload)
                      .then(() => toast.show(t("pairing.toastCopiedLink"), { variant: "success" }))
                      .catch(() => toast.error(t("pairing.toastCopyFail")))
                  }
                >
                  <Icon name="Copy" size={13} color={theme.colors.foreground} />
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                    {t("pairing.copyLinkBtn")}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {testBanner && (
              <View style={testBanner.ok ? styles.calloutOk : styles.calloutErr}>
                <Text
                  style={{
                    color: testBanner.ok ? theme.colors.statusSuccess : theme.colors.statusDanger,
                    fontSize: 12,
                  }}
                >
                  {testBanner.text}
                </Text>
              </View>
            )}
          </View>

          </View>
          <View style={styles.sideDock}>
          {/* Scriptable scripts and paired devices */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>{t("scripts.title")}</Text>
            <Pressable
              accessibilityRole="button"
              style={styles.btnPrimary}
              onPress={() => copyScriptMutation.mutate({ kind: "widget", embedConfig: true })}
            >
              <Icon name="Copy" size={14} color={theme.colors.accentForeground} />
              <Text style={styles.btnPrimaryText}>{t("scripts.copyWidgetBtn")}</Text>
            </Pressable>
            <View style={styles.actionsRow}>
              <Pressable
                accessibilityRole="button"
                style={[styles.btnSecondary, { flex: 1 }]}
                onPress={() => copyScriptMutation.mutate({ kind: "setup", embedConfig: false })}
              >
                <Icon name="FileCode" size={13} color={theme.colors.foreground} />
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                  {t("scripts.copySetupBtn")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.btnSecondary}
                onPress={() => setShowInstallGuide((prev) => !prev)}
              >
                <Text style={styles.muted}>
                  {showInstallGuide ? t("scripts.hideSteps") : t("scripts.showSteps")}
                </Text>
              </Pressable>
            </View>

            {showInstallGuide && <Text style={styles.bodyText}>{t("scripts.guideBody")}</Text>}
          </View>

          {/* Devices or Cloud status card */}
          <View style={styles.surfaceCard}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                {activeMode === "cloud" ? t("devices.cloudStatusTitle") : t("devices.title")}
              </Text>
              {activeMode !== "cloud" && (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnMini}
                  onPress={() => deviceMutation.mutate({ action: "create", name: "iPhone" })}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                    {t("devices.issueTokenBtn")}
                  </Text>
                </Pressable>
              )}
            </View>

            {activeMode === "cloud" ? (
              <View style={{ gap: 6 }}>
                <Text style={styles.bodyText}>
                  {data?.cloud.provider === "github-gist"
                    ? t("devices.cloudStatusGist")
                    : t("devices.cloudStatusWebhook")}
                </Text>
                <Text style={styles.muted}>
                  {t("devices.lastPush", {
                    time: data?.cloud.lastPushAt
                      ? formatClock(data.cloud.lastPushAt)
                      : t("devices.notPushedYet"),
                  })}
                  {data?.cloud.lastPushOk === true
                    ? t("devices.pushOk")
                    : data?.cloud.lastPushOk === false
                      ? t("devices.pushFail", { error: data.cloud.lastPushError })
                      : ""}
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {manualToken ? (
                  <View style={styles.calloutOk}>
                    <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "600" }}>
                      {t("devices.newTokenTitle")}
                    </Text>
                    <Text selectable style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {manualToken}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnMini, { alignSelf: "flex-start" }]}
                      onPress={() =>
                        void copyText(manualToken).then(() =>
                          toast.show(t("devices.toastTokenCopied"), { variant: "success" }),
                        )
                      }
                    >
                      <Text style={styles.muted}>{t("devices.copyTokenBtn")}</Text>
                    </Pressable>
                  </View>
                ) : null}

                {data?.devices.length ? (
                  data.devices.map((dev) => (
                    <View key={dev.id} style={styles.deviceRow}>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: dev.revokedAt ? theme.colors.foregroundMuted : theme.colors.foreground,
                            fontSize: 13,
                            fontWeight: "500",
                          }}
                        >
                          {dev.name} {dev.revokedAt ? t("devices.revokedTag") : ""}
                        </Text>
                        <Text style={styles.muted}>
                          {t("devices.devMeta", {
                            created: formatClock(dev.createdAt),
                            last: formatClock(dev.lastAccessAt),
                          })}
                        </Text>
                      </View>
                      {!dev.revokedAt ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => deviceMutation.mutate({ action: "revoke", id: dev.id })}
                        >
                          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                            {t("devices.revokeBtn")}
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => deviceMutation.mutate({ action: "delete", id: dev.id })}
                        >
                          <Text style={styles.muted}>{t("devices.deleteBtn")}</Text>
                        </Pressable>
                      )}
                    </View>
                  ))
                ) : (
                  <Text style={styles.muted}>{t("devices.nonePaired")}</Text>
                )}
              </View>
            )}
          </View>
          </View>
        </View>
      )}
    </ScrollView>
  );
}
