import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { DeviceSummarySchema, WidgetStatusPayloadSchema, UsageMetricsSchema, TrendPointSchema, RankingRowSchema } from "./types";

// The dashboard never needs the widget pairing payload, addresses or credentials.
export const tokenSummaryRpc = defineRpc({
  name: "tower.tokens.read",
  input: z.object({}),
  output: z.object({
    observedAt: z.string(),
    today: UsageMetricsSchema,
    week: UsageMetricsSchema,
    trend: z.array(TrendPointSchema),
    models: z.array(RankingRowSchema),
  }).nullable(),
});
export type TokenSummary = NonNullable<z.output<typeof tokenSummaryRpc.output>>;

export const getStatusRpc = defineRpc({
  name: "widget.status",
  input: z.object({}),
  output: WidgetStatusPayloadSchema,
});

export const refreshDataRpc = defineRpc({
  name: "widget.refresh",
  input: z.object({
    forceQuotas: z.boolean().optional(),
  }),
  output: WidgetStatusPayloadSchema,
});

export const rotatePairingRpc = defineRpc({
  name: "widget.pairing.rotate",
  input: z.object({}),
  output: WidgetStatusPayloadSchema,
});

export const deviceActionRpc = defineRpc({
  name: "widget.device.action",
  input: z.object({
    action: z.enum(["create", "rename", "revoke", "delete"]),
    id: z.string().optional(),
    name: z.string().optional(),
  }),
  output: z.object({
    devices: z.array(DeviceSummarySchema),
    createdToken: z.string().optional(),
  }),
});

export const setSecretsRpc = defineRpc({
  name: "widget.secrets.set",
  input: z.object({
    githubToken: z.string().nullable().optional(),
    webhookPushToken: z.string().nullable().optional(),
    webhookPullToken: z.string().nullable().optional(),
    extraQuotaToken: z.string().nullable().optional(),
    extraQuotaFeedId: z.string().max(32).optional(),
    removeExtraQuotaFeedId: z.string().max(32).optional(),
    clearLegacyQuotaTokens: z.literal(true).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    hasPushToken: z.boolean(),
    hasPullToken: z.boolean(),
    hasExtraFeedToken: z.boolean(),
    feedTokenIds: z.array(z.string()).optional(),
  }),
});

export const testConnectionRpc = defineRpc({
  name: "widget.test",
  input: z.object({
    target: z.enum(["direct", "cloud-push", "cloud-pull", "extra-quota"]),
    feedId: z.string().max(32).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    latencyMs: z.number(),
    detail: z.string(),
    error: z.string().optional(),
    gistId: z.string().optional(),
  }),
});

export const getScriptRpc = defineRpc({
  name: "widget.script.get",
  input: z.object({
    kind: z.enum(["widget", "setup"]),
    embedConfig: z.boolean().default(true),
  }),
  output: z.object({
    filename: z.string(),
    content: z.string(),
    containsSecret: z.boolean(),
  }),
});
