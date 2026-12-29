import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const timestamp = z.string().nullable();
const amount = z.number().finite().nullable();
const status = z.enum(["available", "unavailable", "error"]);
const windowSchema = z.object({
  label: z.string(),
  remainingPct: amount,
  resetsAt: timestamp,
  runsOutAt: timestamp,
  unlimited: z.boolean(),
  source: z.enum(["Paseo", "Magpie", "External"]).optional(),
});
const balanceSchema = z.object({
  label: z.string(),
  remaining: amount,
  unit: z.string(),
});
const quotaSchema = z.object({
  id: z.string(),
  layoutId: z.string().optional(),
  provider: z.string(),
  label: z.string(),
  plan: z.string().nullable(),
  account: z.string().nullable(),
  accountName: z.string().nullable().optional(),
  status,
  // Send only a safe category. Gateway errors can contain credentials.
  issue: z.enum(["signIn", "inactive", "noReading"]).optional(),
  fetchedAt: timestamp,
  windows: z.array(windowSchema),
  balances: z.array(balanceSchema),
  sources: z.array(z.enum(["Paseo", "Magpie", "External"])).optional(),
});
const quotaSourceSchema = z.object({ status, quotas: z.array(quotaSchema) });

export const towerSubscriptionsRpc = defineRpc({
  name: "tower.subscriptions.read",
  input: z.object({ forceRefresh: z.boolean().optional() }),
  output: z.object({
    layoutSeed: z.string().optional(),
    native: quotaSourceSchema,
    magpie: quotaSourceSchema.extend({ status: z.enum(["off", "available", "unavailable", "error"]) }),
    external: quotaSourceSchema.extend({ status: z.enum(["off", "available", "unavailable", "error"]) }),
  }),
});

export type TowerSubscriptions = z.output<typeof towerSubscriptionsRpc.output>;

const sessionSchema = z.object({
  agentId: z.string(),
  calls: z.number().nonnegative(),
  input: amount,
  output: amount,
  cachedInput: amount,
  errors: amount,
  retries: amount,
});

export const towerUsageRpc = defineRpc({
  name: "tower.usage.read",
  input: z.object({}),
  output: z.object({
    native: quotaSourceSchema,
    magpie: z.object({
      status: z.enum(["off", "offline", "partial", "ready"]),
      quotas: z.array(quotaSchema),
      models: z.array(z.object({ id: z.string(), label: z.string(), group: z.boolean() })),
      sessions: z.array(sessionSchema),
      sessionCount: amount,
    }),
  }),
});

export type TowerUsage = z.output<typeof towerUsageRpc.output>;
export type TowerQuota = z.output<typeof quotaSchema>;
export type LinkedSession = z.output<typeof sessionSchema>;
