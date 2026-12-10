import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { DashboardAgent } from "./agent-tree";

export const archiveRecord = z.object({
  archivedAt: z.iso.datetime(),
  kind: z.enum(["agent", "orchestrator", "planner", "role"]),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  inputTokens: z.number().nonnegative().nullable(),
  outputTokens: z.number().nonnegative().nullable(),
});

export const towerArchiveRpc = defineRpc({
  name: "tower.archive.agent",
  input: z.object({ agentId: z.string().min(1).max(256) }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), record: archiveRecord }),
    z.object({ ok: z.literal(false), reason: z.enum(["busy", "missing", "unavailable"]) }),
  ]),
});

export const towerArchivesRpc = defineRpc({
  name: "tower.archive.list",
  input: z.object({
    workspaceIds: z.array(z.string().min(1)),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(200).default(20),
  }),
  output: z.object({ records: z.array(archiveRecord), hasMore: z.boolean() }),
});

export const ARCHIVE_TIMELINE_KIND = "agent-tower-archive";
/** The native archive clears lastUsage, so the plugin keeps this one structural row in the provider timeline. */
export const archiveTimelineSchema = z.object({
  inputTokens: z.number().nonnegative().nullable(),
  outputTokens: z.number().nonnegative().nullable(),
});

export type ArchiveRecord = z.output<typeof archiveRecord>;

export function canEndAndArchive(agent: DashboardAgent) {
  return !agent.subagent && !agent.archivedAt && (agent.status === "idle" || agent.status === "error" || agent.status === "closed") &&
    !agent.pendingPermissions?.length && !(agent.requiresAttention && agent.attentionReason === "permission");
}
