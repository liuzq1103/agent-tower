import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { DEFAULT_GRACE_MINUTES, GRACE_MAX_MINUTES, GRACE_MIN_MINUTES } from "./tower";

export const quotaSources = ["auto", "paseo", "magpie", "both", "external"] as const;
export const languages = ["auto", "zh", "en"] as const;

export function externalQuotaUrl(value: string): URL | null {
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.hash) return null;
    if (parsed.protocol === "https:") return parsed;
    if (parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) return parsed;
  } catch {
    return null;
  }
  return null;
}

export const towerSettings = defineSettings({
  id: "tower",
  scope: "host",
  version: 1,
  schema: z.object({
    graceMinutes: z.number().int().min(GRACE_MIN_MINUTES).max(GRACE_MAX_MINUTES).default(DEFAULT_GRACE_MINUTES),
    magpieEnabled: z.boolean().default(false),
    proxyEnabled: z.boolean().default(false),
    proxyPort: z.number().int().min(1).max(65535).default(9090),
    magpiePort: z.number().int().min(1).max(65535).default(3425),
    quotaRefreshSeconds: z.number().int().min(15).max(300).default(30),
    language: z.enum(languages).default("auto"),
    quotaSource: z.enum(quotaSources).default("auto"),
    quotaLayout: z.array(z.object({
      key: z.string().min(1).max(160),
      name: z.string().trim().max(48),
      hidden: z.boolean().optional(),
    })).default([]),
    pinnedQuota: z.object({
      key: z.string().min(1).max(160),
      window: z.string().min(1).max(100).optional(),
    }).optional(),
    quotaLayoutSeed: z.string().regex(/^[0-9a-f]{32}$/).optional(),
    showTokenUsage: z.boolean().default(true),
    showAccountNames: z.boolean().default(true),
    showApprovals: z.boolean().default(true),
    autoAllowProjects: z.array(z.string().min(1).max(512)).default([]),
    autoAllowProgressProjects: z.array(z.string().min(1).max(512)).default([]),
    animate: z.boolean().default(true),
    refreshSeconds: z.number().int().min(2).max(30).default(3),
    ignoredHosts: z.array(z.string().trim().min(1).max(256)).max(100).default([]),
    externalQuotaFeed: z.string().trim().max(2048).refine((value) => !value || externalQuotaUrl(value) !== null).default(""),
  }),
});

export type TowerSettings = z.output<typeof towerSettings.schema>;
export const defaultTowerSettings = towerSettings.schema.parse({});

// Keep the iPhone source summary and the actual requests in agreement.
export function subscriptionSources(settings: TowerSettings) {
  const mode = settings.quotaSource;
  return {
    paseo: mode === "auto" || mode === "paseo" || mode === "both",
    magpie: mode === "magpie" || mode === "both" || (mode === "auto" && settings.magpieEnabled),
    external: mode === "auto" || mode === "external" ? externalQuotaUrl(settings.externalQuotaFeed) : null,
  };
}

export function subscriptionSettingsKey(settings: TowerSettings) {
  const sources = subscriptionSources(settings);
  return JSON.stringify([settings.quotaSource, sources.magpie && settings.magpiePort,
    sources.external?.href, settings.quotaLayoutSeed, settings.quotaLayout]);
}
