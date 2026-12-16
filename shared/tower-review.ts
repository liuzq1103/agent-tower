import { agentActivity, type DashboardAgent } from "./agent-tree";
import { dashboardId } from "./subagents";

export type ActivityFilter = "all" | "working" | "awaiting" | "limited";
export type Decision = "allow" | "deny";
type Activity = { agent: DashboardAgent; calls: readonly { model?: string | null; requestedModel?: string | null }[] };

export function filterActivity<Row extends Activity>(rows: Row[], project: string, filter: ActivityFilter, search: string) {
  const query = search.trim().toLowerCase();
  return rows.filter(({ agent, calls }) => {
    if (filter === "limited" ? !agent.quotaStop : filter !== "all" && agentActivity(agent) !== filter) return false;
    return !query || [project, agent.title, agent.labels.role, agent.provider, agent.model,
      ...calls.flatMap(call => [call.model, call.requestedModel])].some(value => value?.toLowerCase().includes(query));
  });
}

export function elapsedTurn(agent: DashboardAgent, now: number) {
  const start = Date.parse(agent.activeTurn?.startedAt ?? "");
  if (!Number.isFinite(start) || start > now || agentActivity(agent) === "idle") return null;
  const seconds = Math.floor((now - start) / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const minutes = pad(Math.floor(seconds / 60) % 60);
  return `${seconds >= 3600 ? Math.floor(seconds / 3600) + ":" : ""}${minutes}:${pad(seconds % 60)}`;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" ? value : "";
const sensitive = /[\u202a-\u202e\u2066-\u2069]|\bbearer\s+\S+|\b(?:password|passwd|api[_-]?key|access[_-]?token|secret|authorization|token)["']?\s*[:=]|\bsk-[\w-]{10,}|-----BEGIN [\w ]*PRIVATE KEY-----/i;

function singleActions(request: Record<string, unknown>) {
  if (request.actions == null) return {};
  if (!Array.isArray(request.actions)) return null;
  if (!request.actions.length) return {};
  const ids = new Set<string>();
  const selected: Partial<Record<Decision, string>> = {};
  for (const raw of request.actions) {
    const { id, label, behavior, intent } = record(raw);
    if (typeof id !== "string" || !id.trim() || ids.has(id) || intent != null
      || (behavior !== "allow" && behavior !== "deny")) return null;
    ids.add(id);
    const key = id.toLowerCase();
    if (/^(allow|reject|deny)_always$/.test(key)) continue;
    const allow = behavior === "allow";
    const once = allow ? key === "allow_once" : /^(reject|deny)_once$/.test(key);
    const gravity = request.provider === "better-paseo-antigravity"
      && (allow ? /^(allow|yes)$/.test(key) : /^(deny|reject|no)$/.test(key));
    const caption = text(label).trim().toLowerCase();
    if ((!once && !gravity) || selected[behavior]
      || !(allow ? /^allow( once)?$/ : /^(deny|reject)( once)?$/).test(caption)) return null;
    selected[behavior] = id;
  }
  return selected.allow && selected.deny ? selected : null;
}

function requestDetails(request: Record<string, unknown>) {
  const input = record(request.input);
  const detail = record(request.detail);
  const gravity = request.provider === "better-paseo-antigravity" && request.name === "run_command";
  const commands = [input.command, input.CommandLine, detail.command].filter(value => value != null);
  const command = text(commands[0]);
  if ((gravity && !command.trim()) || (commands.length > 1 && commands.some(value => value !== command))) return "";
  const cwd = text(detail.cwd) || text(input.cwd) || text(input.Cwd);
  const fields = gravity ? ["CommandLine", "Cwd", "WaitMsBeforeAsync", "toolSummary", "SafeToAutoRun"] : ["command", "description", "cwd"];
  if (command && (!detail.type || detail.type === "shell")
    && Object.keys(input).every(key => fields.includes(key))
    && (!input.cwd || input.cwd === cwd) && (!input.Cwd || input.Cwd === cwd)) {
    return [cwd && `cwd: ${cwd}`, command].filter(Boolean).join("\n");
  }
  const hasInput = Object.keys(input).length > 0;
  if (!hasInput && !command && (!detail.type || detail.type === "unknown")) return "";
  return JSON.stringify({ input: request.input, detail: request.detail }, null, 2);
}

export function reviewItems(agent: DashboardAgent) {
  if (agent.subagent || agent.quotaStop || agentActivity(agent) !== "awaiting") return [];
  const requests = agent.pendingPermissions?.length ? agent.pendingPermissions.map(record) : [record(null)];
  return requests.map(request => {
    const requestId = text(request.id);
    const name = text(request.name);
    const title = text(request.title);
    const input = record(request.input);
    const description = text(request.description) || text(input.description) || text(input.toolSummary);
    const details = requestDetails(request);
    const actions = singleActions(request);
    const privateRequest = [name, title, description, details].some(value => sensitive.test(value));
    const actionable = request.kind === "tool" && Boolean(name.trim() && requestId.trim() && details.trim())
      && !/askuserquestion|request_user_input|exitplanmode|enterplanmode|elicitation/i.test(name)
      && actions !== null
      && requests.filter(other => other.id === requestId).length === 1
      && details.length <= 12000 && !privateRequest;
    return {
      agent, requestId, name: privateRequest ? "" : [name, title !== name && !details.includes(title) && title].filter(Boolean).join(" · "),
      description: privateRequest || details.includes(description) || description === title ? "" : description,
      details: actionable ? details : "", actionable,
      actions, subagentId: text(record(request.metadata).subagentId) || text(request.subagentId),
      identity: JSON.stringify([agent.id, agent.workspaceId, agent.provider, agent.activeTurn?.turnId, request]),
    };
  });
}

export type ReviewItem = ReturnType<typeof reviewItems>[number];

export function compactReview(item: Pick<ReviewItem, "name" | "description" | "details">) {
  const content = [item.name, item.description, item.details].filter(Boolean).join("\n");
  return content.length > 200 || content.split(/\r\n?|\n/).length > 5;
}

export function taskReviews(agents: DashboardAgent[]) {
  const items = new Map<string, ReviewItem[]>();
  const running = new Map(agents.filter(agent => agent.subagent && agent.status === "running").map(agent => [agent.id, agent]));
  const delegated = new Set<string>();
  for (const agent of agents) {
    for (const item of reviewItems(agent)) {
      const child = item.subagentId ? running.get(dashboardId(agent.id, item.subagentId)) : undefined;
      const target = child && child.workspaceId === agent.workspaceId && child.provider === agent.provider ? child : agent;
      if (target !== agent) delegated.add(agent.id);
      const rows = items.get(target.id) ?? [];
      rows.push(item);
      items.set(target.id, rows);
    }
  }
  const display = agents.map(agent => {
    if (agent.subagent && items.has(agent.id)) return { ...agent, requiresAttention: true, attentionReason: "permission" };
    if (delegated.has(agent.id) && !items.has(agent.id)) return { ...agent, pendingPermissions: [], requiresAttention: false };
    return agent;
  });
  return { agents: display, items };
}

type Handle = {
  refresh(): Promise<{ agent: DashboardAgent } | null>;
  respondToPermission(options: { requestId: string; response: { behavior: Decision; selectedActionId?: string } }): Promise<void>;
};

export async function respondOnce(handle: Handle, item: ReviewItem, behavior: Decision, active = () => true) {
  if (!item.actionable) return "stale";
  const current = await handle.refresh();
  const live = current && reviewItems(current.agent).find(row => row.actionable && row.identity === item.identity);
  if (!active() || !live) return "stale";
  const selectedActionId = live.actions?.[behavior];
  await handle.respondToPermission({ requestId: live.requestId, response: selectedActionId ? { behavior, selectedActionId } : { behavior } });
  return "sent";
}
