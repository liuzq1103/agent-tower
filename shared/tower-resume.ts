import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const defaultResumePrompt = "Continue the unfinished task interrupted by the usage limit. Check what has already completed, avoid repeating side effects and keep the original instructions and permission requirements.";
export const maxDelayMinutes = 1440;
export const maxPromptLength = 2000;
export const delaySchema = z.number().int().min(0).max(maxDelayMinutes);
export const promptSchema = z.string().trim().max(maxPromptLength);
export const projectRule = z.object({
  projectId: z.string().min(1).max(512),
  enabled: z.boolean(),
  delayMinutes: delaySchema,
  prompt: promptSchema,
  revision: z.number().int().nonnegative(),
});
export type ProjectRule = z.output<typeof projectRule>;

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
  state: z.enum(["available", "scheduled", "skipped", "external", "unconfirmed"]),
  delayMinutes: delaySchema.optional(),
  prompt: promptSchema.optional(),
  automatic: z.boolean().optional(),
  revision: z.number().int().nonnegative().optional(),
});

export type QuotaStop = z.output<typeof stop>;
export const resumeListRpc = defineRpc({
  name: "tower.resume.list",
  input: z.object({}),
  output: z.object({ stops: z.array(stop), rules: z.array(projectRule) }),
});
const selection = identity.extend({
  enabled: z.boolean(),
  delayMinutes: delaySchema.optional(),
  prompt: promptSchema.optional(),
  revision: z.number().int().nonnegative().optional(),
});
export type ResumeSelection = z.output<typeof selection>;
export const resumeSetRpc = defineRpc({
  name: "tower.resume.set",
  input: selection,
  output: z.object({ changed: z.boolean() }),
});
const projectSelection = projectRule.extend({ include: z.array(identity).max(500) });
export type ProjectSelection = z.output<typeof projectSelection>;
export const resumeProjectRpc = defineRpc({
  name: "tower.resume.project",
  input: projectSelection,
  output: z.object({ changed: z.boolean() }),
});
