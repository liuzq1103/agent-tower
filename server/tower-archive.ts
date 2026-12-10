import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { DashboardAgent } from "../shared/agent-tree";
import { LABEL } from "../shared/cleanup";
import { ARCHIVE_TIMELINE_KIND, archiveTimelineSchema, canEndAndArchive, type ArchiveRecord, type towerArchiveRpc, type towerArchivesRpc } from "../shared/tower-archive";

type Paseo = PluginHandlerContext["paseo"];
type ArchiveResult = RpcOutput<typeof towerArchiveRpc>;
const pending = new Map<string, Promise<ArchiveResult>>();

function modelCode(value: string | null | undefined) {
  return value && value.length <= 100 && /^[a-z0-9_.+\[\]-]+(?:\/[a-z0-9_.+\[\]-]+)*$/i.test(value) && !/\bsk-|\bgh[pousr]_/i.test(value) ? value : null;
}

const tokens = (value: number | undefined) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function archiveMetadata(agent: DashboardAgent): ArchiveRecord | null {
  const at = Date.parse(agent.archivedAt ?? "");
  if (!Number.isFinite(at) || agent.subagent) return null;
  const job = agent.labels[LABEL];
  return {
    archivedAt: new Date(at).toISOString(),
    kind: job === "planner" || job === "orchestrator" ? job : agent.labels.role ? "role" : "agent",
    provider: modelCode(agent.provider),
    model: modelCode(agent.model),
    inputTokens: tokens(agent.lastUsage?.inputTokens),
    outputTokens: tokens(agent.lastUsage?.outputTokens),
  };
}

async function restoreUsage(paseo: Paseo, agentId: string, record: ArchiveRecord): Promise<ArchiveRecord> {
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 20 });
    for (const { item } of [...page.entries].reverse()) {
      if (item.type !== "plugin" || item.pluginId !== "agent-tower" || item.kind !== ARCHIVE_TIMELINE_KIND || item.version !== 1) continue;
      const result = archiveTimelineSchema.safeParse(item.data);
      if (result.success) return { ...record, ...result.data };
    }
  } catch {
    // Native archive metadata is still available if the provider's timeline cannot be read.
  }
  return record;
}

async function archive(paseo: Paseo, agentId: string): Promise<ArchiveResult> {
  try {
    const handle = paseo.agents.ref(agentId);
    const current = await handle.refresh();
    if (!current || current.agent.internal) return { ok: false, reason: "missing" };
    const agent = current.agent;
    const existing = archiveMetadata(agent);
    if (existing) return { ok: true, record: await restoreUsage(paseo, agentId, existing) };
    if (!canEndAndArchive(agent)) return { ok: false, reason: "busy" };

    // Paseo unloads the live agent on archive and retains its timeline.
    await handle.timeline.append({
      type: "plugin",
      id: randomUUID(),
      kind: ARCHIVE_TIMELINE_KIND,
      version: 1,
      data: { inputTokens: tokens(agent.lastUsage?.inputTokens), outputTokens: tokens(agent.lastUsage?.outputTokens) },
    });
    try {
      const { archivedAt } = await handle.archive();
      const record = archiveMetadata({ ...agent, archivedAt });
      return record ? { ok: true, record } : { ok: false, reason: "unavailable" };
    } catch {
      const refreshed = await handle.refresh();
      if (!refreshed) return { ok: false, reason: "missing" };
      const record = archiveMetadata(refreshed.agent);
      if (record) return { ok: true, record: await restoreUsage(paseo, agentId, record) };
      return { ok: false, reason: canEndAndArchive(refreshed.agent) ? "unavailable" : "busy" };
    }
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export function archiveAgent({ agentId }: RpcInput<typeof towerArchiveRpc>, { paseo }: PluginHandlerContext): Promise<ArchiveResult> {
  const existing = pending.get(agentId);
  if (existing) return existing;
  const request = archive(paseo, agentId).finally(() => { pending.delete(agentId); });
  pending.set(agentId, request);
  return request;
}

export async function listArchives(
  { workspaceIds, offset = 0, limit }: RpcInput<typeof towerArchivesRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof towerArchivesRpc>> {
  if (!workspaceIds.length) return { records: [], hasMore: false };
  const scope = new Set(workspaceIds);
  const records = new Map<string, ArchiveRecord>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.agents.list({
      filter: { includeArchived: true },
      page: { limit: 100, cursor },
    });
    for (const { agent } of entries) {
      if (agent.internal || !agent.workspaceId || !scope.has(agent.workspaceId)) continue;
      const record = archiveMetadata(agent);
      if (record) records.set(agent.id, record);
    }
    cursor = pageInfo.nextCursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error("Archive pagination did not advance");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  const sorted = [...records].sort(([idA, a], [idB, b]) => b.archivedAt.localeCompare(a.archivedAt) || idA.localeCompare(idB));
  const slice = sorted.slice(offset, offset + limit);
  const results: ArchiveRecord[] = [];
  for (let i = 0; i < slice.length; i += 10) {
    results.push(...await Promise.all(slice.slice(i, i + 10).map(([id, record]) => restoreUsage(paseo, id, record))));
  }
  return { records: results, hasMore: sorted.length > offset + limit };
}
