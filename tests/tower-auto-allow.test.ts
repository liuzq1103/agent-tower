import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createAutoAllow } from "../server/tower-auto-allow";
import { defaultTowerSettings } from "../shared/tower-settings";
import { codexProgress } from "./codex-mcp-fixture";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tower-allow-"));
  file = join(root, "index.ts");
  await writeFile(file, "test");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function fixture(patch: Record<string, unknown> = {}) {
  const request = { provider: "claude", id: "req", kind: "tool", name: "Read", input: { file_path: file },
    detail: { type: "read", filePath: file }, ...patch };
  const agent = { id: "a", workspaceId: "w", provider: request.provider, cwd: root };
  const snapshot = { agent: { ...agent, persistence: { sessionId: "thread" },
    activeTurn: { turnId: "t", startedAt: null }, createdAt: new Date().toISOString(),
    labels: {}, status: "running", pendingPermissions: [request] } };
  const refresh = vi.fn(async () => snapshot);
  const respondToPermission = vi.fn(async () => {});
  const workspace = { id: "w", projectId: "p", workspaceDirectory: root };
  const list = vi.fn(async () => ({ entries: [workspace], pageInfo: { nextCursor: null } }));
  const policy = vi.fn(async (scope: "files" | "progress") => scope === "files" ? ["p"] : []);
  const service = createAutoAllow(policy);
  const paseo = { workspaces: { list }, agents: { ref: () => ({ refresh, respondToPermission }) } };
  const run = () => service.handle({ agent, request }, { paseo } as unknown as Parameters<typeof service.handle>[1]);
  return { run, service, request, policy, refresh, list, snapshot, workspace, respondToPermission };
}

describe("project auto-allow", () => {
  it("keeps existing file permissions separate from new progress grants", async () => {
    expect(defaultTowerSettings.autoAllowProgressProjects).toEqual([]);
    const old = fixture({ ...codexProgress, detail: undefined });
    await old.run();
    expect(old.respondToPermission).not.toHaveBeenCalled();
    const progressOnly = async (scope: "files" | "progress") => scope === "progress" ? ["p"] : [];
    const fileRead = fixture();
    fileRead.policy.mockImplementation(progressOnly);
    await fileRead.run();
    expect(fileRead.respondToPermission).not.toHaveBeenCalled();
    const f = fixture({ ...codexProgress, detail: undefined });
    f.policy.mockImplementation(progressOnly);
    await Promise.all([f.run(), f.run()]);
    expect(f.policy.mock.calls).toEqual([["progress"], ["progress"]]);
    expect(f.respondToPermission.mock.calls).toEqual([[{
      requestId: "req", response: { behavior: "allow", selectedActionId: "allow_once" },
    }]]);
  });
  it.each([
    { name: "paseo.progress_finish", mcp: { server: "paseo", tool: "progress_finish" } },
    { mcp: { server: "other", tool: "progress_show" } },
    { metadata: { ...codexProgress.metadata, threadId: "other" } },
    { description: "Read progress in another workspace" },
    { actions: codexProgress.actions.slice(0, 3) },
    { input: { ...codexProgress.input, requestedSchema: { type: "object", properties: { answer: {} } } } },
    { input: { ...codexProgress.input, url: "https://example.com" } },
  ])("never auto-allows other tools, forms or mismatched sessions %j", async change => {
    const f = fixture({ ...codexProgress, detail: undefined, ...change });
    f.policy.mockResolvedValue(["p"]);
    await f.run();
    expect(f.respondToPermission).not.toHaveBeenCalled();
  });
  it("checks progress permission again immediately before responding", async () => {
    const f = fixture({ ...codexProgress, detail: undefined });
    f.policy.mockResolvedValueOnce(["p"]).mockResolvedValue([]);
    await f.run();
    expect(f.respondToPermission).not.toHaveBeenCalled();
  });
  it("defaults off and never replays an old event when later enabled", async () => {
    expect(defaultTowerSettings.autoAllowProjects).toEqual([]);
    const f = fixture();
    f.policy.mockResolvedValueOnce([]);
    await f.run();
    await f.run();
    expect(f.list).not.toHaveBeenCalled();
    expect(f.respondToPermission).not.toHaveBeenCalled();
  });
  it("allows a single native Read once without saving suggestions, including duplicate events", async () => {
    const f = fixture({ suggestions: [{ type: "addRules" }] });
    await Promise.all([f.run(), f.run()]);
    expect(f.respondToPermission.mock.calls).toEqual([[{ requestId: "req", response: { behavior: "allow" } }]]);
  });
  it("selects the one-time AGY action from the live request", async () => {
    const f = fixture({ provider: "better-paseo-antigravity", name: "view_file", input: { AbsolutePath: file },
      actions: [{ id: "allow_once", behavior: "allow", label: "Allow once" },
        { id: "allow_always", behavior: "allow", label: "Always" }, { id: "reject_once", behavior: "deny", label: "Reject" }] });
    await f.run();
    expect(f.respondToPermission).toHaveBeenCalledWith({ requestId: "req", response: { behavior: "allow", selectedActionId: "allow_once" } });
  });
  it.each([{ name: "Bash" }, { name: "Write" }, { name: "mcp__ctx_execute" }, { kind: "question" }, { kind: "plan" },
    { provider: "codex" }, { mcp: { server: "other" } }, { detail: { type: "shell" } }, { detail: { type: "read", filePath: "different" } },
    { actions: [{ id: "allow_always", behavior: "allow" }] }])("leaves non-read or ambiguous requests pending %j", async patch => {
    const f = fixture(patch);
    await f.run();
    expect(f.respondToPermission).not.toHaveBeenCalled();
  });
  it("does not approve paths outside the workspace, secrets, links or extra arguments", async () => {
    const sub = join(root, "src");
    await mkdir(sub);
    await writeFile(join(sub, "safe.ts"), "test");
    const alias = join(root, "alias");
    await symlink(sub, alias, "junction");
    const hard = join(root, "hard.ts");
    await link(file, hard);
    for (const name of [".env", "credentials.json", "secret.txt", "rsa.pem"]) await writeFile(join(root, name), "test");
    for (const path of [join(root, "..", "index.ts"), "index.ts", join(alias, "safe.ts"), hard, sub,
      ...[".env", "credentials.json", "secret.txt", "rsa.pem"].map(name => join(root, name))]) {
      const f = fixture({ input: { file_path: path }, detail: undefined });
      await f.run();
      expect(f.respondToPermission).not.toHaveBeenCalled();
    }
    const f = fixture({ input: { file_path: join(sub, "safe.ts"), command: "other" }, detail: undefined });
    await f.run();
    expect(f.respondToPermission).not.toHaveBeenCalled();
  });
  it.each(["disabled", "other", "moved", "new turn", "archived", "disposed", "request replaced"])(
    "checks policy, ownership and request again before dispatch (%s)", async change => {
      const f = fixture();
      if (change === "other") f.policy.mockResolvedValue(["other"]);
      if (change === "disabled") f.policy.mockResolvedValueOnce(["p"]).mockResolvedValue([]);
      if (change === "moved") f.list.mockResolvedValueOnce({ entries: [f.workspace], pageInfo: { nextCursor: null } })
        .mockResolvedValue({ entries: [{ ...f.workspace, projectId: "other" }], pageInfo: { nextCursor: null } });
      if (change === "archived") Object.assign(f.snapshot.agent, { archivedAt: "today" });
      if (change === "disposed") f.service.dispose();
      if (change === "new turn" || change === "request replaced") {
        const changed = structuredClone(f.snapshot);
        if (change === "new turn") changed.agent.activeTurn.turnId = "next";
        else changed.agent.pendingPermissions[0].name = "Write";
        f.refresh.mockResolvedValueOnce(f.snapshot).mockResolvedValue(changed);
      }
      await f.run();
      expect(f.respondToPermission).not.toHaveBeenCalled();
    });
  it("does not retry uncertain delivery", async () => {
    const f = fixture();
    f.respondToPermission.mockRejectedValueOnce(new Error("uncertain"));
    await expect(f.run()).rejects.toThrow("uncertain");
    await f.run();
    expect(f.respondToPermission).toHaveBeenCalledOnce();
  });
});
