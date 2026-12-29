import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import {
  CloudProviderSchema,
  ConnectionModeSchema,
  ExternalQuotaFeedConfigSchema,
  type ExternalQuotaFeedConfig,
  LanguagePreferenceSchema,
  RefreshStrategySchema,
  SourcePreferenceSchema,
  WidgetModeSchema,
} from "./types";

export const DEFAULT_DIRECT_PORT = 8792;
export const DEFAULT_GIST_FILENAME = "paseo-usage-snapshot.json";

export const WidgetSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  followDashboard: z.boolean().optional(),
  connectionMode: ConnectionModeSchema.default("tailscale"),
  directPort: z.number().int().min(1024).max(65535).default(DEFAULT_DIRECT_PORT),
  lanAddress: z.string().default(""),
  customExternalUrl: z.string().default(""),
  refreshStrategy: RefreshStrategySchema.default("smart"),
  widgetMode: WidgetModeSchema.default("remaining"),
  language: LanguagePreferenceSchema.default("auto"),
  dashboardWidgetCard: z.string().default(""),
  widgetCard: z.string().default(""),
  subscriptions: z.array(z.string()).default(["*"]),
  subscriptionHidden: z.array(z.string()).default([]),
  subscriptionOrder: z.array(z.string()).default([]),
  names: z.record(z.string(), z.string()).default({}),
  sourcePreference: z.record(z.string(), SourcePreferenceSchema).default({}),
  cloudEnabled: z.boolean().default(false),
  customCloudConfirmed: z.boolean().optional(),
  cloudProvider: CloudProviderSchema.default("github-gist"),
  gistId: z.string().default(""),
  gistFileName: z.string().default(DEFAULT_GIST_FILENAME),
  webhookPushUrl: z.string().default(""),
  webhookPullUrl: z.string().default(""),
  webhookMethod: z.enum(["POST", "PUT"]).default("POST"),
  cloudPushIntervalSec: z.number().int().min(60).max(3600).default(180),
  extraQuotaUrl: z.string().default(""),
  extraQuotaFeeds: z.array(ExternalQuotaFeedConfigSchema).default([]),
});

export type WidgetSettings = z.infer<typeof WidgetSettingsSchema>;

// Existing independent layouts, private feeds and scheduled exports stay opt-in.
export function followsDashboard(s: WidgetSettings): boolean {
  return s.followDashboard ?? (!s.cloudEnabled && !s.extraQuotaUrl && !s.extraQuotaFeeds.length &&
    !s.widgetCard && !s.subscriptionOrder.length && !s.subscriptionHidden.length &&
    !Object.keys(s.names).length && !Object.keys(s.sourcePreference).length &&
    s.subscriptions.length === 1 && s.subscriptions[0] === "*");
}

// Opting into the old phone feed did not authorize publishing the host's
// additional sources. Review only existing custom scheduled exports.
export function needsWidgetCloudReview(s: WidgetSettings) {
  return s.cloudEnabled && !(s.customCloudConfirmed ?? followsDashboard(s));
}

// A layout change alone must never resume a scheduled export that is
// waiting for consent, even if the new layout follows the whole dashboard.
export function withWidgetLayout(s: WidgetSettings, followDashboard: boolean): WidgetSettings {
  return {
    ...s, followDashboard,
    ...(needsWidgetCloudReview(s) && { customCloudConfirmed: false }),
  };
}

export function resolveEffectiveExtraFeeds(
  settings: Pick<WidgetSettings, "extraQuotaFeeds" | "extraQuotaUrl">,
): ExternalQuotaFeedConfig[] {
  if (settings.extraQuotaFeeds.length > 0) {
    return settings.extraQuotaFeeds;
  }
  const legacyUrl = settings.extraQuotaUrl.trim();
  if (legacyUrl) {
    return [{ id: "legacy", name: "", url: legacyUrl, enabled: true }];
  }
  return [];
}

export const widgetSettings = defineSettings({
  id: "widget",
  scope: "host",
  version: 1,
  schema: WidgetSettingsSchema,
});
