import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { collectPages } from "../shared/tower-pages";
import { respondOnce, reviewItems } from "../shared/tower-review";

type Paseo = PluginHandlerContext["paseo"];
type Event = { agent: { id: string; workspaceId: string | null; provider: string; cwd: string }; request: unknown };
type ReadPolicy = (scope: "files" | "progress") => Promise<readonly string[]>;

const line = z.number().int().nonnegative().optional();
const claudeRead = z.strictObject({ file_path: z.string(), offset: line, limit: line, pages: z.string().optional() });
const gravityRead = z.strictObject({ AbsolutePath: z.string(), StartLine: line, EndLine: line, toolSummary: z.string().optional() });
const requestSchema = z.object({
  id: z.string().min(1), provider: z.string(), kind: z.literal("tool"), name: z.string(), input: z.unknown(),
  mcp: z.null().optional(), detail: z.object({ type: z.literal("read"), filePath: z.string() }).nullable().optional(),
});

const progressRequest = z.object({
  id: z.string().min(1), provider: z.literal("codex"), kind: z.literal("tool"),
  name: z.literal("paseo.progress_show"),
  mcp: z.strictObject({ server: z.literal("paseo"), tool: z.literal("progress_show") }),
  metadata: z.object({ serverName: z.literal("paseo"), threadId: z.string().min(1) }),
  description: z.literal('Allow the paseo MCP server to run tool "progress_show"?'),
});

function readTarget(raw: unknown, provider: string) {
  if (provider === "codex") {
    const parsed = progressRequest.safeParse(raw);
    if (parsed.success) return { scope: "progress" as const, id: parsed.data.id, threadId: parsed.data.metadata.threadId };
    return;
  }
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success || parsed.data.provider !== provider) return;
  const { id, name, input, detail } = parsed.data;
  const path = provider === "claude" && name === "Read" ? claudeRead.safeParse(input).data?.file_path
    : provider === "better-paseo-antigravity" && name === "view_file" ? gravityRead.safeParse(input).data?.AbsolutePath : undefined;
  if (!path || (detail && detail.filePath !== path)) return;
  return { scope: "files" as const, id, path };
}

const sensitive = /(?:^\.|secret|password|passwd|token|credential|private|api[-_]?key|^id_(rsa|ed25519)|^node_modules$|^env$|\.env(?:\.|$)|\.(?:key|pem|pfx|p12|keystore|kdbx|jks|crt|der)$)/i;
function local(path: string) {
  return isAbsolute(path) && !/^[\\/]{2}|[\x00-\x1f]|(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(path)
    && !path.slice(parse(path).root.length).includes(":");
}

async function regularProjectFile(root: string, path: string) {
  if (!local(root) || !local(path) || resolve(root) === parse(root).root) return false;
  const child = relative(root, path);
  const parts = child.split(sep);
  if (!child || isAbsolute(child) || parts.some(part => sensitive.test(part) || /[. ]$|~\d/.test(part))) return false;
  let cursor = root;
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part);
    const info = await lstat(cursor);
    if (info.isSymbolicLink() || (index === parts.length - 1 && (!info.isFile() || info.nlink !== 1))) return false;
  }
  return relative(await realpath(root), await realpath(path)) === child;
}

// Observe new permission events only. Never sweep old requests when a rule is enabled.
export function createAutoAllow(readPolicy: ReadPolicy) {
  const seen = new Set<string>();
  let disposed = false;
  async function handle({ agent, request }: Event, { paseo }: { paseo: Paseo }) {
    const target = readTarget(request, agent.provider);
    if (disposed || !target || !agent.workspaceId) return;
    const key = JSON.stringify([agent.id, target.id]);
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 2048) seen.delete(seen.values().next().value!);
    const policy = await readPolicy(target.scope);
    if (!policy.length || disposed) return;
    const workspaces = async () => (await collectPages(cursor => paseo.workspaces.list({ page: { limit: 100, cursor } })))
      .find(item => item.id === agent.workspaceId && !item.archivingAt && !item.background && !item.internal);
    const workspace = await workspaces();
    if (!workspace || !policy.includes(workspace.projectId) || !local(agent.cwd)
      || resolve(workspace.workspaceDirectory) !== resolve(agent.cwd)) return;
    const ref = paseo.agents.ref(agent.id);
    const snapshot = (await ref.refresh())?.agent;
    if (!snapshot || snapshot.id !== agent.id || snapshot.provider !== agent.provider || snapshot.archivedAt ||
        snapshot.workspaceId !== agent.workspaceId || snapshot.cwd !== agent.cwd || !snapshot.activeTurn?.turnId) return;
    const pending = snapshot.pendingPermissions?.find(candidate => candidate.id === target.id);
    const verified = readTarget(pending, agent.provider);
    if (!verified || verified.scope !== target.scope || verified.path !== target.path) return;
    if (target.scope === "progress" && (verified.threadId !== target.threadId ||
        snapshot.persistence?.sessionId !== target.threadId)) return;
    const item = reviewItems(snapshot).find(entry => entry.requestId === target.id);
    if (!item?.actionable || (agent.provider !== "claude" && !item.actions?.allow)) return;
    if (target.scope === "files" && !await regularProjectFile(workspace.workspaceDirectory, target.path)) return;
    const current = await workspaces();
    if (current?.projectId !== workspace.projectId || current.workspaceDirectory !== workspace.workspaceDirectory) return;
    await respondOnce({
      refresh: async () => {
        const live = await ref.refresh();
        if (!live || live.agent.cwd !== agent.cwd || live.agent.archivedAt ||
            (target.scope === "progress" && live.agent.persistence?.sessionId !== target.threadId) ||
            !(await readPolicy(target.scope)).includes(workspace.projectId)) return null;
        return live;
      },
      respondToPermission: options => ref.respondToPermission(options),
    }, item, "allow", () => !disposed);
  }
  return { handle, dispose() { disposed = true; } };
}

export function registerAutoAllow(server: PluginServerContext, policy: ReadPolicy) {
  const service = createAutoAllow(policy);
  const handler = async (event: Event, context: { paseo: Paseo }) => {
    try { await service.handle(event, context); }
    catch { console.warn("[agent-tower] Auto-allow could not verify or confirm a request"); }
  };
  type Hooks = { addHook?: (name: "agent.permission.before", callback: typeof handler) => () => void };
  const modern = server as PluginServerContext & Hooks;
  const detach = modern.addHook ? modern.addHook("agent.permission.before", handler)
    : server.on("agent.permission_requested", handler);
  return () => { service.dispose(); detach(); };
}
