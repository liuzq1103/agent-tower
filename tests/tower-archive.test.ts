import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { archiveAgent, archiveMetadata, listArchives } from "../server/tower-archive";
import type { DashboardAgent } from "../shared/agent-tree";
import { canEndAndArchive, towerArchiveRpc, towerArchivesRpc } from "../shared/tower-archive";

type Paseo = PluginHandlerContext["paseo"];
const archivedAt = "2026-01-02T03:04:05.000Z";
const agent = (overrides: Partial<DashboardAgent> = {}): DashboardAgent => ({
  id: "agent-1",
  workspaceId: "workspace-1",
  provider: "codex",
  model: "gpt-6.2-sol",
  title: "Private title that must not be archived",
  status: "idle",
  labels: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsage: { inputTokens: 12, outputTokens: 7 },
  ...overrides,
});

function paseoWith(target: DashboardAgent, archive = vi.fn(async () => ({ archivedAt }))) {
  const refresh = vi.fn(async () => ({ agent: target, project: null }));
  const append = vi.fn(async () => ({ seq: 1, epoch: "fixture" }));
  const refetch = vi.fn(async () => ({
    entries: append.mock.calls.length ? [{ item: { type: "plugin", pluginId: "agent-tower", kind: "agent-tower-archive", version: 1, data: { inputTokens: 12, outputTokens: 7 } } }] : [],
  }));
  return {
    paseo: { agents: { ref: vi.fn(() => ({ refresh, archive, timeline: { refetch, append } })) } } as unknown as Paseo,
    archive,
    refresh,
    append,
  };
}

describe("end and archive", () => {
  it("offers the action only to inactive sessions that need no permission", () => {
    expect(canEndAndArchive(agent())).toBe(true);
    expect(canEndAndArchive(agent({ status: "error" }))).toBe(true);
    expect(canEndAndArchive(agent({ status: "closed" }))).toBe(true);
    for (const blocked of [
      { status: "running" },
      { pendingPermissions: [{}] },
      { requiresAttention: true, attentionReason: "permission" },
      { archivedAt },
      { subagent: true },
    ] satisfies Partial<DashboardAgent>[]) expect(canEndAndArchive(agent(blocked))).toBe(false);
  });

  it("stores structure only and classifies roles", () => {
    const record = archiveMetadata(agent({ labels: { role: "reviewer" }, archivedAt }))!;
    expect(record).toEqual({
      archivedAt,
      kind: "role",
      provider: "codex",
      model: "gpt-6.2-sol",
      inputTokens: 12,
      outputTokens: 7,
    });
    expect(JSON.stringify(record)).not.toContain("Private title");
    expect(archiveMetadata(agent({ archivedAt, model: "sk-private-value" }))?.model).toBeNull();
    expect(archiveMetadata(agent({ archivedAt, subagent: true }))).toBeNull();
    expect(archiveMetadata(agent({ archivedAt, labels: { "workspace-agents": "planner" } }))?.kind).toBe("planner");
  });

  it("archives an idle agent once and is idempotent afterwards", async () => {
    const { paseo, archive, refresh, append } = paseoWith(agent());
    const [first, concurrent] = await Promise.all([
      archiveAgent({ agentId: "agent-1" }, { paseo }),
      archiveAgent({ agentId: "agent-1" }, { paseo }),
    ]);
    expect(concurrent).toEqual(first);
    expect(first).toEqual({ ok: true, record: expect.objectContaining({ kind: "agent", inputTokens: 12 }) });
    expect(archive).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ kind: "agent-tower-archive", data: { inputTokens: 12, outputTokens: 7 } }));
    expect(append.mock.invocationCallOrder[0]).toBeLessThan(archive.mock.invocationCallOrder[0]!);
    expect(towerArchiveRpc.output.safeParse(first).success).toBe(true);

    refresh.mockResolvedValue({ agent: agent({ archivedAt, lastUsage: null }), project: null });
    const again = await archiveAgent({ agentId: "agent-1" }, { paseo });
    expect(again).toEqual(first);
    expect(archive).toHaveBeenCalledTimes(1);
  });

  it("refuses running or hidden agents without archiving", async () => {
    const running = paseoWith(agent({ status: "running" }));
    expect(await archiveAgent({ agentId: "agent-1" }, { paseo: running.paseo })).toEqual({ ok: false, reason: "busy" });
    expect(running.archive).not.toHaveBeenCalled();

    const hidden = paseoWith({ ...agent(), internal: true } as DashboardAgent);
    expect(await archiveAgent({ agentId: "agent-1" }, { paseo: hidden.paseo })).toEqual({ ok: false, reason: "missing" });
    expect(hidden.archive).not.toHaveBeenCalled();
  });

  it("reports an unavailable archive as a typed failure", async () => {
    const { paseo } = paseoWith(agent(), vi.fn(async () => { throw new Error("provider refused"); }));
    expect(await archiveAgent({ agentId: "agent-1" }, { paseo })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("leaves the session available to retry when the usage snapshot cannot be saved", async () => {
    const { paseo, archive, append } = paseoWith(agent());
    append.mockRejectedValue(new Error("timeline unavailable"));
    expect(await archiveAgent({ agentId: "agent-1" }, { paseo })).toEqual({ ok: false, reason: "unavailable" });
    expect(archive).not.toHaveBeenCalled();
  });
});

describe("archive list", () => {
  const page = (entries: DashboardAgent[], nextCursor: string | null = null) => ({ entries: entries.map((value) => ({ agent: value })), pageInfo: { nextCursor } });

  it("scans every page, scopes workspaces, sorts newest first and limits records", async () => {
    const list = vi.fn()
      .mockResolvedValueOnce(page([
        agent({ id: "old", archivedAt: "2026-01-01T00:00:00.000Z" }),
        agent({ id: "other-workspace", workspaceId: "workspace-2", archivedAt: "2026-01-04T00:00:00.000Z" }),
        agent({ id: "internal", archivedAt: "2026-01-05T00:00:00.000Z", internal: true } as Partial<DashboardAgent>),
      ], "next"))
      .mockResolvedValueOnce(page([
        agent({ id: "new", archivedAt: "2026-01-03T00:00:00.000Z", labels: { "workspace-agents": "orchestrator" } }),
        agent({ id: "subagent", archivedAt: "2026-01-06T00:00:00.000Z", subagent: true }),
        agent({ id: "live" }),
      ]));
    const paseo = { agents: { list } } as unknown as Paseo;
    const result = await listArchives({ workspaceIds: ["workspace-1"], limit: 1 }, { paseo });
    expect(list).toHaveBeenNthCalledWith(1, { filter: { includeArchived: true }, page: { limit: 100, cursor: undefined } });
    expect(list).toHaveBeenNthCalledWith(2, { filter: { includeArchived: true }, page: { limit: 100, cursor: "next" } });
    expect(result).toEqual({ records: [{ archivedAt: "2026-01-03T00:00:00.000Z", kind: "orchestrator", provider: "codex", model: "gpt-6.2-sol", inputTokens: 12, outputTokens: 7 }], hasMore: true });
    expect(towerArchivesRpc.output.safeParse(result).success).toBe(true);
    expect(await listArchives({ workspaceIds: [], limit: 50 }, { paseo })).toEqual({ records: [], hasMore: false });
  });

  it("stops when pagination repeats a cursor", async () => {
    const list = vi.fn().mockResolvedValue(page([], "same"));
    const paseo = { agents: { list } } as unknown as Paseo;
    await expect(listArchives({ workspaceIds: ["workspace-1"], limit: 50 }, { paseo })).rejects.toThrow("did not advance");
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("enriches listed archived agents from their structural timeline rows", async () => {
    const record = archiveMetadata(agent({ archivedAt }))!;
    const list = vi.fn().mockResolvedValue(page([agent({ archivedAt, lastUsage: null })]));
    const paseo = {
      agents: {
        list,
        ref: () => ({ timeline: { refetch: async () => ({ entries: [
          { item: { type: "plugin", pluginId: "agent-tower", kind: "agent-tower-archive", version: 1, data: { inputTokens: 12, outputTokens: 7 } } },
          { item: { type: "plugin", pluginId: "agent-tower", kind: "agent-tower-archive", version: 1, data: { inputTokens: -1, outputTokens: null } } },
          { item: { type: "plugin", pluginId: "other-plugin", kind: "agent-tower-archive", version: 1, data: { inputTokens: 99, outputTokens: 99 } } },
        ] }) } }),
      },
    } as unknown as Paseo;
    expect((await listArchives({ workspaceIds: ["workspace-1"], limit: 50 }, { paseo })).records).toEqual([record]);
  });
});
