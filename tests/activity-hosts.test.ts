import type { PaseoApi } from "@getpaseo/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectSections, remoteHosts, watchRemote } from "../client/activity-hosts";
import { activeRows } from "../shared/tower-calls";
import { respondOnce, taskReviews } from "../shared/tower-review";

const direct = { serverId: "remote", label: "Desktop", status: "online" } as const;
const registered = { ...direct, enabled: true, label: "Gateway" };
const routed = { id: "remote", route: "routed" } as const;
const api = (client = vi.fn()) => ({ hosts: { client }, dispose: vi.fn(async () => {}) } as unknown as PaseoApi);

describe("remote host discovery and ownership", () => {
  afterEach(() => vi.useRealTimers());

  it("deduplicates online connections and skips self, disabled and unidentified registrations", () => {
    expect(remoteHosts("self", [direct, { ...direct, serverId: "self" }], [
      registered, { ...registered, serverId: "self" }, { ...registered, serverId: null },
      { ...registered, serverId: "disabled", enabled: false },
      { ...registered, serverId: "another", label: null },
    ])).toEqual([{ id: "remote", label: "Desktop", route: "direct" },
      { id: "another", label: "another", route: "routed" }]);
  });

  it("tracks offline, routed fallback and direct reconnection", () => {
    const offline = { ...direct, status: "offline" } as const;
    expect(remoteHosts("self", [offline], [])[0].route).toBe("offline");
    expect(remoteHosts("self", [offline], [registered])[0].route).toBe("routed");
    expect(remoteHosts("self", [direct], [registered])[0].route).toBe("direct");
    expect(remoteHosts("self", [], [])).toEqual([]);
  });

  it("omits hosts disabled in AgentTower settings", () => {
    expect(remoteHosts("self", [direct, { serverId: "unused", label: "Unused PC", status: "online" }], [], ["unused"]))
      .toEqual([{ id: "remote", label: "Desktop", route: "direct" }]);
  });

  it("retries a failed direct lookup without disposing the borrowed client", async () => {
    vi.useFakeTimers();
    const client = api();
    const report = vi.fn();
    const borrow = vi.fn(() => client).mockImplementationOnce(() => { throw new Error("offline"); });
    const release = watchRemote({ id: "remote", route: "direct" }, api(), borrow, report);
    expect(report).toHaveBeenCalledWith(null);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(report).toHaveBeenLastCalledWith(client);
    expect(borrow).toHaveBeenCalledWith("remote");
    release();
    expect(client.dispose).not.toHaveBeenCalled();
  });

  it("releases routed clients even if removed during acquisition", async () => {
    const client = api();
    const report = vi.fn();
    const connect = vi.fn().mockResolvedValue(client);
    const release = watchRemote(routed, api(connect), vi.fn(), report);
    release();
    await Promise.resolve();
    expect(connect).toHaveBeenCalledWith("remote");
    expect(report).not.toHaveBeenCalled();
    expect(client.dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps one routed client until removal and cancels pending retries", async () => {
    vi.useFakeTimers();
    const client = api();
    const connect = vi.fn().mockResolvedValueOnce(client).mockRejectedValue(new Error("offline"));
    const report = vi.fn();
    const release = watchRemote(routed, api(connect), vi.fn(), report);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(report).toHaveBeenCalledWith(client);
    expect(connect).toHaveBeenCalledTimes(1);
    release();
    expect(client.dispose).toHaveBeenCalledTimes(1);
    const stop = watchRemote(routed, api(connect), vi.fn(), report);
    await vi.advanceTimersByTimeAsync(1);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connect).toHaveBeenCalledTimes(2);
  });
});

it("isolates identical project, workspace, agent and permission IDs across hosts", async () => {
  const workspace = { id: "workspace", projectId: "project", projectDisplayName: "Demo" };
  const source = (command: string) => {
    const agent = { id: "agent", labels: {}, workspaceId: workspace.id, status: "running", createdAt: "",
      provider: "claude", pendingPermissions: [{ kind: "tool", name: "Bash", id: "request", input: { command } }] };
    const sections = projectSections([], [workspace, { ...workspace, id: "old", archivingAt: "now" }],
      [agent, { ...agent, workspaceId: "old" }]);
    expect(sections[0][1].agents).toEqual([agent]);
    const review = taskReviews(sections[0][1].agents);
    expect(activeRows(review.agents, new Map(), Date.now())).toHaveLength(1);
    return { item: review.items.get(agent.id)![0], refresh: async () => ({ agent }), respondToPermission: vi.fn() };
  };
  const first = source("npm test");
  const second = source("npm run typecheck");
  expect(await respondOnce(first, second.item, "allow")).toBe("stale");
  expect(first.respondToPermission).not.toHaveBeenCalled();
  expect(await respondOnce(second, second.item, "deny")).toBe("sent");
  expect(second.respondToPermission).toHaveBeenCalledTimes(1);
});
