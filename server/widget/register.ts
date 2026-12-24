import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import os from "node:os";
import path from "node:path";
import {
  deviceActionRpc,
  getScriptRpc,
  getStatusRpc,
  refreshDataRpc,
  rotatePairingRpc,
  setSecretsRpc,
  testConnectionRpc,
} from "../../shared/widget/rpc";
import {
  followsDashboard,
  WidgetSettingsSchema,
  resolveEffectiveExtraFeeds,
  widgetSettings,
  type WidgetSettings,
} from "../../shared/widget/settings";
import type { WidgetStatusPayload } from "../../shared/widget/types";
import { CloudSnapshotPusher, buildCloudStatus } from "./cloudPush";
import {
  UsageCollector,
  displayFromSettings,
  orderAllCards,
  type CollectorDeps,
  type LiveProviderActivity,
} from "./collector";
import { DirectHttpController } from "./httpServer";
import { renderQrSvg } from "./qr";
import { fetchExternalQuotaFeed, normalizeProviderFamily, type PaseoServerApi } from "./quotas";
import {
  addDevice,
  deleteDevice,
  deviceList,
  ensureState,
  newToken,
  readJsonFile,
  renameDevice,
  resolveFeedToken,
  resolvePluginDataDir,
  revokeDevice,
  rotatePairing,
  writeAtomicJson,
  type PluginPersistedState,
} from "./state";
import { detectTailscale, type TailscaleDetection } from "./tailnet";
import { renderSetupUsageWidgetScript } from "./templates/setupUsageWidget";
import { renderUsageWidgetScript, type PairedEmbedConfig } from "./templates/usageWidget";
import { inferProviderFamilyFromModel } from "./tokens";

const TAILNET_REFRESH_MS = 5 * 60_000;

type TowerIntegration = Pick<CollectorDeps, "scanTokens" | "readDashboard"> & {
  subscribe: (listener: () => void) => () => void;
};

export function registerWidget(server: PluginServerContext, tower?: TowerIntegration) {
  const settingsHandle = server.registerSettings(widgetSettings);
  const dataDir = resolvePluginDataDir();
  const stateFile = path.join(dataDir, "state.json");
  const snapshotFile = path.join(dataDir, "snapshot.json");
  const tokenCacheFile = path.join(dataDir, "token-cache.json");

  let activeSettings: WidgetSettings = WidgetSettingsSchema.parse({});
  let daemonApi: PaseoServerApi | null = null;
  const activeTurns = new Map<string, { family: string; model: string | null; startedAt: number }>();
  let state: PluginPersistedState | null = null;
  let tailnet: TailscaleDetection = {
    installed: false,
    connected: false,
    ip: "",
    dnsName: "",
    iosPeers: [],
    error: "Detecting Tailscale...",
  };
  let disposed = false;

  const getStateSync = (): PluginPersistedState => {
    if (!state) {
      throw new Error("Plugin state is still initializing");
    }
    return state;
  };

  const saveState = async (): Promise<void> => {
    if (!state) return;
    await writeAtomicJson(stateFile, state);
  };

  const readListenHint = async (): Promise<string> => {
    if (daemonApi) {
      try {
        const cfg = await daemonApi.config.get();
        const listen = (cfg.config as { daemon?: { listen?: unknown } })?.daemon?.listen;
        if (typeof listen === "string") return listen;
      } catch {}
    }
    const paseoHome = process.env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo");
    const diskCfg = await readJsonFile<{ daemon?: { listen?: string } }>(path.join(paseoHome, "config.json"));
    return typeof diskCfg?.daemon?.listen === "string" ? diskCfg.daemon.listen : "";
  };

  const resolveAgentFamily = (provider: string, model: string | null): string => {
    const cleanModel = (model || "").trim();
    if (cleanModel) {
      const fromModel = inferProviderFamilyFromModel(cleanModel, "");
      if (fromModel) return fromModel;
    }
    return normalizeProviderFamily(provider || "custom").family;
  };

  const readLiveAgentActivity = async (): Promise<Record<string, LiveProviderActivity>> => {
    const now = Date.now();
    for (const [id, entry] of activeTurns.entries()) {
      if (now - entry.startedAt > 30 * 60_000) {
        activeTurns.delete(id);
      }
    }

    const byFamily = new Map<string, { runningCount: number; lastMs: number; model: string | null }>();
    const bump = (family: string, running: boolean, tsMs: number, model: string | null) => {
      const cur = byFamily.get(family) || { runningCount: 0, lastMs: 0, model: null };
      if (running) cur.runningCount += 1;
      if (tsMs > cur.lastMs) {
        cur.lastMs = tsMs;
        if (model) cur.model = model;
      } else if (running && model && !cur.model) {
        cur.model = model;
      }
      byFamily.set(family, cur);
    };

    if (daemonApi?.agents?.list) {
      try {
        const res = await daemonApi.agents.list({ scope: "active" });
        for (const row of res.entries || []) {
          const agent = row.agent;
          if (!agent) continue;
          const model = agent.model || null;
          const family = resolveAgentFamily(agent.provider, model);
          const running = agent.status === "running" || agent.status === "initializing";
          const tsMs = Math.max(
            Date.parse(agent.updatedAt || "") || 0,
            Date.parse(agent.lastUserMessageAt || "") || 0,
            Date.parse(agent.activeTurn?.startedAt || "") || 0,
          );
          bump(family, running, tsMs, model);
          if (running && agent.id) {
            activeTurns.set(agent.id, { family, model, startedAt: tsMs || now });
          } else if (agent.id && agent.status && !running) {
            activeTurns.delete(agent.id);
          }
        }
      } catch {
        // Ignore transient daemon list failure and fall back to hook state
      }
    }

    for (const entry of activeTurns.values()) {
      const cur = byFamily.get(entry.family);
      if (!cur || cur.runningCount === 0) {
        bump(entry.family, true, entry.startedAt, entry.model);
      }
    }

    const out: Record<string, LiveProviderActivity> = {};
    for (const [family, info] of byFamily.entries()) {
      out[family] = {
        runningCount: info.runningCount,
        lastActiveAt: info.lastMs > 0 ? new Date(info.lastMs).toISOString() : null,
        activeModel: info.model,
      };
    }
    return out;
  };

  const collector = new UsageCollector({
    snapshotFile,
    tokenCacheFile,
    scanTokens: tower?.scanTokens,
    readDashboard: tower?.readDashboard,
    getPaseoApi: () => daemonApi,
    getSettings: () => activeSettings,
    getSecrets: () => getStateSync().secrets,
    getLiveActivity: readLiveAgentActivity,
    onUpdated: () => {
      if (running && activeSettings.cloudEnabled) {
        void cloudPusher.push(false);
      }
    },
  });

  const httpController = new DirectHttpController({
    getSettings: () => activeSettings,
    getState: getStateSync,
    saveState,
    getTailnet: () => tailnet,
    ensureOverview: async () => {
      assertRunning();
      return collector.ensureFresh();
    },
  });

  const cloudPusher = new CloudSnapshotPusher({
    getSettings: () => activeSettings,
    getSecrets: () => getStateSync().secrets,
    getCloudMeta: () => getStateSync().cloudMeta,
    saveCloudMeta: async (patch) => {
      const current = getStateSync();
      current.cloudMeta = { ...current.cloudMeta, ...patch };
      await saveState();
    },
    getOverview: () => collector.projectOverview(),
  });

  const capturePaseo = (paseo: PaseoServerApi | null | undefined) => {
    if (paseo && !daemonApi && running) {
      daemonApi = paseo;
      if (tower && followsDashboard(activeSettings)) {
        collector.invalidateCards();
        void collector.refresh(false);
      }
    }
  };

  let running = false;
  let tailnetTimer: ReturnType<typeof setInterval> | undefined;
  let startError: unknown;
  const assertRunning = () => {
    if (startError) throw startError;
    if (disposed || !running) throw new Error("Enable the iPhone widget in AgentTower settings first.");
  };

  const refreshTailnet = async () => {
    const hint = await readListenHint();
    const detected = await detectTailscale(hint);
    if (disposed || !running) return;
    tailnet = detected;
    await httpController.syncBinding();
  };

  const stop = async () => {
    running = false;
    clearInterval(tailnetTimer);
    collector.stop();
    cloudPusher.stop();
    activeTurns.clear();
    daemonApi = null;
    await httpController.stop();
  };

  const applySettings = async (values: WidgetSettings) => {
    const prev = activeSettings;
    activeSettings = values;
    startError = undefined;
    if (!values.enabled || disposed) return stop();
    if (!running) {
      state ??= await ensureState(stateFile);
      if (Date.parse(state.pairing.expiresAt) <= Date.now()) {
        rotatePairing(state);
        await saveState();
      }
      await collector.load();
      if (disposed) return;
      running = true;
      await refreshTailnet();
      if (disposed) return;
      collector.start();
      cloudPusher.start();
      tailnetTimer = setInterval(() => { void enqueue(refreshTailnet); }, TAILNET_REFRESH_MS);
      tailnetTimer.unref?.();
      void collector.refresh(false);
      return;
    }
    const linked = followsDashboard(values);
    const changedFeeds = !linked && (prev.extraQuotaUrl !== values.extraQuotaUrl ||
      JSON.stringify(prev.extraQuotaFeeds) !== JSON.stringify(values.extraQuotaFeeds));
    const changedSource = followsDashboard(prev) !== linked || changedFeeds;
    // Clear old cards before a listener or push timer can observe the new settings.
    if (changedSource) collector.invalidateCards();
    collector.reschedule();
    cloudPusher.reschedule();
    await httpController.syncBinding();
    if (changedSource) {
      void collector.refresh(false);
      return;
    }
    if (!linked && JSON.stringify(prev.sourcePreference) !== JSON.stringify(values.sourcePreference)) {
      collector.remerge();
    }
    if (activeSettings.cloudEnabled) {
      void cloudPusher.push(false);
    }
  };

  // Serialize changes with network detection so a slow bind cannot outlive a disable.
  let transition = Promise.resolve();
  function enqueue(work: () => Promise<void>) {
    transition = transition.then(work).catch(async (error) => {
      startError = error;
      await stop();
      console.error("[agent-tower] iPhone widget startup failed", error);
    });
    return transition;
  }
  void enqueue(async () => {
    const initial = await settingsHandle.read();
    if (initial.status === "ready") await applySettings(initial.values);
  });
  const unsubSettings = settingsHandle.subscribe(next =>
    enqueue(() => next.status === "ready" ? applySettings(next.values) : stop()),
  );

  const unsubscribeTower = tower?.subscribe(() => {
    if (!running || disposed || !followsDashboard(activeSettings)) return;
    collector.invalidateCards();
    void collector.refresh(false);
  });

  type AgentEvent = { agent: { id: string; provider: string } };
  const onStart = (payload: AgentEvent, ctx: PluginHandlerContext) => {
    if (!running) return;
    capturePaseo(ctx.paseo);
    const family = normalizeProviderFamily(payload.agent.provider || "custom").family;
    activeTurns.set(payload.agent.id, { family, model: null, startedAt: Date.now() });
  };
  const onEnd = (payload: AgentEvent, ctx: PluginHandlerContext) => {
    if (!running) return;
    capturePaseo(ctx.paseo);
    activeTurns.delete(payload.agent.id);
  };
  const modern = server as PluginServerContext & {
    addHook?: (name: string, handler: typeof onStart) => () => void;
  };
  const unhooks = modern.addHook ? [
    modern.addHook("agent.turn.before", onStart),
    modern.addHook("agent.turn.after", onEnd),
    modern.addHook("agent.close.after", onEnd),
    modern.addHook("agent.archive.after", onEnd),
  ] : [
    server.on("agent.turn_started", onStart),
    server.on("agent.turn_ended", onEnd),
    server.on("agent.closed", onEnd),
    server.on("agent.archived", onEnd),
  ];

  const buildCloudQrPayload = (): {
    pairingPayload: string;
    targetLabel: string;
    containsSecret: boolean;
  } => {
    const current = getStateSync();
    const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
    if (cloud.provider === "github-gist") {
      if (!cloud.gistId || !current.secrets.githubToken) {
        const missing: string[] = [];
        if (!current.secrets.githubToken) missing.push("在「插件设置」填入 GitHub Token");
        if (!cloud.gistId) missing.push("点击下方「立即推送快照」自动创建 Gist ID");
        return {
          pairingPayload: "",
          targetLabel: missing.join("，再") || "配置云端快照",
          containsSecret: false,
        };
      }
      const cfg: PairedEmbedConfig = {
        mode: "gist",
        gistId: cloud.gistId,
        fileName: cloud.gistFileName,
        token: current.secrets.githubToken,
      };
      const encoded = Buffer.from(JSON.stringify(cfg), "utf8").toString("base64url");
      return {
        pairingPayload: `scriptable:///run?scriptName=SetupUsageWidget&cfg=${encoded}`,
        targetLabel: `GitHub Secret Gist (unlisted: ${cloud.gistId})`,
        containsSecret: true,
      };
    }

    const pullUrl = cloud.webhookPullUrl || cloud.webhookPushUrl;
    if (!pullUrl) {
      return {
        pairingPayload: "",
        targetLabel: "请在上方填写并保存 HTTPS Webhook Push / Pull URL",
        containsSecret: false,
      };
    }
    const token = (current.secrets.webhookPullToken || current.secrets.webhookPushToken || "").trim();
    const cfg: PairedEmbedConfig = {
      mode: "webhook",
      pullUrl,
      token,
    };
    const encoded = Buffer.from(JSON.stringify(cfg), "utf8").toString("base64url");
    return {
      pairingPayload: `scriptable:///run?scriptName=SetupUsageWidget&cfg=${encoded}`,
      targetLabel: pullUrl,
      containsSecret: Boolean(token),
    };
  };

  const buildStatusPayload = async (): Promise<WidgetStatusPayload> => {
    assertRunning();
    const current = getStateSync();
    const direct = httpController.status();
    const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);

    let pairingPayload = "";
    let qrTargetLabel = "";
    let qrContainsSecret = false;

    if (activeSettings.connectionMode === "cloud") {
      const cloudQr = buildCloudQrPayload();
      pairingPayload = cloudQr.pairingPayload;
      qrTargetLabel = cloudQr.targetLabel;
      qrContainsSecret = cloudQr.containsSecret;
    } else {
      pairingPayload = direct.pairingUrl;
      qrTargetLabel = direct.pairingUrl || direct.error || "Direct listener not ready";
      qrContainsSecret = Boolean(pairingPayload);
    }

    const overview = collector.projectOverview();
    const allOrdered = orderAllCards(
      collector.allSubscriptions(),
      displayFromSettings(activeSettings),
    );
    return {
      overview,
      followsDashboard: followsDashboard(activeSettings),
      allSubscriptions: allOrdered,
      shownIds: overview.subscriptions.map((card) => card.id),
      direct,
      cloud,
      extraQuota: collector.extraQuotaStatus(),
      devices: deviceList(current),
      qrSvg: pairingPayload ? renderQrSvg(pairingPayload) : "",
      qrTargetLabel,
      qrContainsSecret,
      pairingPayload,
    };
  };

  const withPaseo = async <T>(
    ctx: PluginHandlerContext,
    fn: () => Promise<T>,
  ): Promise<T> => {
    await transition;
    assertRunning();
    capturePaseo(ctx.paseo);
    return fn();
  };

  server.handle(getStatusRpc, (_input, ctx) =>
    withPaseo(ctx, async () => {
      await collector.ensureFresh();
      return buildStatusPayload();
    }),
  );

  server.handle(refreshDataRpc, ({ forceQuotas }, ctx) =>
    withPaseo(ctx, async () => {
      await enqueue(refreshTailnet);
      assertRunning();
      await collector.refresh(Boolean(forceQuotas));
      return buildStatusPayload();
    }),
  );

  server.handle(rotatePairingRpc, (_input, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      rotatePairing(current);
      httpController.resetPairingBudget();
      await saveState();
      return buildStatusPayload();
    }),
  );

  server.handle(deviceActionRpc, (input, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      if (input.action === "create") {
        const token = newToken();
        addDevice(current, { name: input.name || "iPhone", token });
        await saveState();
        return { devices: deviceList(current), createdToken: token };
      }
      if (!input.id) throw new Error("Device id is required.");
      if (input.action === "delete") {
        const found = current.devices.find((d) => d.id === input.id);
        if (!found) throw new Error("Device not found.");
        if (!found.revokedAt) throw new Error("Revoke device before deleting.");
        deleteDevice(current, input.id);
      } else if (input.action === "revoke") {
        if (!revokeDevice(current, input.id)) throw new Error("Device not found.");
      } else if (input.action === "rename") {
        if (!renameDevice(current, input.id, input.name || "iPhone")) throw new Error("Device not found.");
      }
      await saveState();
      return { devices: deviceList(current) };
    }),
  );

  server.handle(setSecretsRpc, (input, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      if (input.githubToken !== undefined) {
        if (input.githubToken === null || !input.githubToken.trim()) delete current.secrets.githubToken;
        else current.secrets.githubToken = input.githubToken.trim();
      }
      if (input.webhookPushToken !== undefined) {
        if (input.webhookPushToken === null || !input.webhookPushToken.trim()) {
          delete current.secrets.webhookPushToken;
        } else {
          current.secrets.webhookPushToken = input.webhookPushToken.trim();
        }
      }
      if (input.webhookPullToken !== undefined) {
        if (input.webhookPullToken === null || !input.webhookPullToken.trim()) {
          delete current.secrets.webhookPullToken;
        } else {
          current.secrets.webhookPullToken = input.webhookPullToken.trim();
        }
      }
      if (input.extraQuotaToken !== undefined) {
        if (input.extraQuotaFeedId) {
          current.secrets.extraQuotaTokens = { ...(current.secrets.extraQuotaTokens || {}) };
          if (input.extraQuotaToken === null || !input.extraQuotaToken.trim()) {
            delete current.secrets.extraQuotaTokens[input.extraQuotaFeedId];
            if (input.extraQuotaFeedId === "legacy") delete current.secrets.extraQuotaToken;
          } else {
            const cleaned = input.extraQuotaToken.trim();
            current.secrets.extraQuotaTokens[input.extraQuotaFeedId] = cleaned;
            if (input.extraQuotaFeedId === "legacy") current.secrets.extraQuotaToken = cleaned;
          }
        } else if (input.extraQuotaToken === null || !input.extraQuotaToken.trim()) {
          delete current.secrets.extraQuotaToken;
        } else {
          current.secrets.extraQuotaToken = input.extraQuotaToken.trim();
        }
      }
      if (input.removeExtraQuotaFeedId && current.secrets.extraQuotaTokens) {
        delete current.secrets.extraQuotaTokens[input.removeExtraQuotaFeedId];
        if (input.removeExtraQuotaFeedId === "legacy") delete current.secrets.extraQuotaToken;
      }
      await saveState();
      const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
      const extraQuota = collector.extraQuotaStatus();
      return {
        ok: true,
        hasPushToken: cloud.hasPushToken,
        hasPullToken: cloud.hasPullToken,
        hasExtraFeedToken: extraQuota.hasExtraFeedToken,
        feedTokenIds: Object.keys(current.secrets.extraQuotaTokens || {}),
      };
    }),
  );

  server.handle(testConnectionRpc, ({ target, feedId }, ctx) =>
    withPaseo(ctx, async () => {
      if (target === "cloud-push") {
        await collector.refresh(false);
        return cloudPusher.push(true);
      }
      if (target === "cloud-pull") {
        return cloudPusher.testPull();
      }
      if (target === "extra-quota") {
        const startedAt = Date.now();
        const current = getStateSync();
        const feeds = resolveEffectiveExtraFeeds(activeSettings);
        try {
          if (feedId) {
            const feed = feeds.find((f) => f.id === feedId);
            if (!feed || !feed.url.trim()) {
              return {
                ok: false,
                latencyMs: Date.now() - startedAt,
                detail: "External quota feed URL is empty.",
                error: "Please enter a valid URL before testing.",
              };
            }
            const token = resolveFeedToken(current.secrets, feed.id, feeds.length === 1);
            const cards = await fetchExternalQuotaFeed(feed.url, token);
            await collector.refresh(false);
            const labels = cards.map((c) => c.label).join(", ");
            const prefix = feed.name.trim() ? `${feed.name.trim()}: ` : "";
            return {
              ok: true,
              latencyMs: Date.now() - startedAt,
              detail: cards.length
                ? `${prefix}Fetched ${cards.length} card(s): ${labels}`
                : `${prefix}Feed reachable, but returned 0 cards.`,
            };
          }

          const enabledFeeds = feeds.filter((f) => f.enabled && f.url.trim());
          if (enabledFeeds.length === 0) {
            return {
              ok: false,
              latencyMs: Date.now() - startedAt,
              detail: "No enabled external quota feeds configured.",
              error: "Add and enable at least one feed URL.",
            };
          }
          const fetched = await Promise.all(
            enabledFeeds.map(async (feed) => {
              const token = resolveFeedToken(current.secrets, feed.id, feeds.length === 1);
              return fetchExternalQuotaFeed(feed.url, token);
            }),
          );
          await collector.refresh(false);
          const all = fetched.flat();
          const labels = all.map((c) => c.label).join(", ");
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            detail: all.length
              ? `Fetched ${all.length} card(s) across ${enabledFeeds.length} source(s): ${labels}`
              : "Feeds reachable, but returned 0 cards.",
          };
        } catch (error) {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            detail: "External quota feed check failed.",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      // target === "direct"
      const startedAt = Date.now();
      const status = httpController.status();
      if (!status.running || !status.listenHost || !status.port) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          detail: "Direct HTTP listener is not running.",
          error: status.error || "Check Tailscale or LAN configuration.",
        };
      }
      const probeHost = status.listenHost.includes(":") ? `[${status.listenHost}]` : status.listenHost;
      const probeUrl = `http://${probeHost}:${status.port}/health`;
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 5_000);
        try {
          const res = await fetch(probeUrl, { signal: ac.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as { service?: string; version?: string };
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            detail: `${probeUrl} -> ${json.service || "ok"} (v${json.version || "1.5.1"})`,
          };
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          detail: `Probe failed at ${probeUrl}`,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );

  server.handle(getScriptRpc, ({ kind, embedConfig }, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      const direct = httpController.status();
      if (kind === "setup") {
        return {
          filename: "SetupUsageWidget.js",
          content: renderSetupUsageWidgetScript(direct.port || activeSettings.directPort),
          containsSecret: false,
        };
      }

      if (!embedConfig) {
        return {
          filename: "UsageWidget.js",
          content: renderUsageWidgetScript(null),
          containsSecret: false,
        };
      }

      if (activeSettings.connectionMode === "cloud") {
        const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
        if (cloud.provider === "github-gist" && cloud.gistId && current.secrets.githubToken) {
          return {
            filename: "UsageWidget.js",
            content: renderUsageWidgetScript({
              mode: "gist",
              gistId: cloud.gistId,
              fileName: cloud.gistFileName,
              token: current.secrets.githubToken,
            }),
            containsSecret: true,
          };
        }
        const pullUrl = cloud.webhookPullUrl || cloud.webhookPushUrl;
        if (cloud.provider === "webhook" && pullUrl) {
          const token = (current.secrets.webhookPullToken || current.secrets.webhookPushToken || "").trim();
          return {
            filename: "UsageWidget.js",
            content: renderUsageWidgetScript({
              mode: "webhook",
              pullUrl,
              token,
            }),
            containsSecret: Boolean(token),
          };
        }
        return {
          filename: "UsageWidget.js",
          content: renderUsageWidgetScript(null),
          containsSecret: false,
        };
      }

      const paired: PairedEmbedConfig | null =
        direct.pairingUrl && current.pairing.code
          ? { mode: "direct", baseURL: direct.serviceUrl, code: current.pairing.code }
          : null;
      return {
        filename: "UsageWidget.js",
        content: renderUsageWidgetScript(paired),
        containsSecret: Boolean(paired),
      };
    }),
  );

  const dispose = async () => {
    disposed = true;
    unsubscribeTower?.();
    unsubSettings();
    for (const unhook of unhooks) unhook();
    await enqueue(stop);
  };
  return Object.assign(dispose, { capturePaseo });
}
