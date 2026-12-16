import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const identity = z.object({
  agentId: z.string().min(1).max(256),
  token: z.string().regex(/^[a-f0-9]{64}$/),
});

const stop = identity.extend({
  workspaceId: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  lastUserMessageAt: z.string(),
  dueAt: z.number().nullable(),
  state: z.enum(["available", "scheduled", "external", "unconfirmed"]),
});

export type QuotaStop = z.output<typeof stop>;
export const resumeListRpc = defineRpc({
  name: "tower.resume.list",
  input: z.object({}),
  output: z.object({ stops: z.array(stop) }),
});
export const resumeSetRpc = defineRpc({
  name: "tower.resume.set",
  input: identity.extend({ enabled: z.boolean() }),
  output: z.object({ changed: z.boolean() }),
});
