import { agentActivity, type DashboardAgent } from "./agent-tree";

export type ActivityFilter = "all" | "working" | "awaiting";
export type Decision = "allow" | "deny";
type Activity = { agent: DashboardAgent; calls: readonly { model?: string | null; requestedModel?: string | null }[] };

export function filterActivity<Row extends Activity>(rows: Row[], project: string, filter: ActivityFilter, search: string) {
  const query = search.trim().toLowerCase();
  return rows.filter(({ agent, calls }) => {
    if (filter !== "all" && agentActivity(agent) !== filter) return false;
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

function requestDetails(request: Record<string, unknown>) {
  const input = record(request.input);
  const detail = record(request.detail);
  const command = text(input.command) || text(detail.command);
  if (command && (!detail.type || detail.type === "shell") && (!detail.command || detail.command === command)
    && Object.keys(input).every(key => ["command", "description", "cwd"].includes(key))
    && (!input.cwd || !detail.cwd || input.cwd === detail.cwd)) {
    const cwd = text(detail.cwd) || text(input.cwd);
    return [cwd && `cwd: ${cwd}`, command].filter(Boolean).join("\n");
  }
  const hasInput = Object.keys(input).length > 0;
  if (!hasInput && (!detail.type || detail.type === "unknown")) return "";
  return JSON.stringify(hasInput && detail.type === "unknown" ? input : { input: request.input, detail: request.detail }, null, 2);
}

export function reviewItems(agent: DashboardAgent) {
  if (agent.subagent || agentActivity(agent) !== "awaiting") return [];
  const requests = agent.pendingPermissions?.length ? agent.pendingPermissions.map(record) : [record(null)];
  return requests.map(request => {
    const requestId = text(request.id);
    const name = text(request.name);
    const title = text(request.title);
    const description = text(request.description) || text(record(request.input).description);
    const details = requestDetails(request);
    const privateRequest = [name, title, description, details].some(value => sensitive.test(value));
    const actionable = request.kind === "tool" && Boolean(name.trim() && requestId.trim() && details.trim())
      && !/askuserquestion|request_user_input|exitplanmode|enterplanmode|elicitation/i.test(name)
      && (request.actions == null || (Array.isArray(request.actions) && !request.actions.length))
      && requests.filter(other => other.id === requestId).length === 1
      && details.length <= 12000 && !privateRequest;
    return {
      agent, requestId, name: privateRequest ? "" : [name, title !== name && title].filter(Boolean).join(" · "),
      description: privateRequest ? "" : description,
      details: actionable ? details : "", actionable,
      identity: JSON.stringify([agent.id, agent.workspaceId, agent.provider, agent.activeTurn?.turnId, request]),
    };
  });
}

export type ReviewItem = ReturnType<typeof reviewItems>[number];
type Handle = {
  refresh(): Promise<{ agent: DashboardAgent } | null>;
  respondToPermission(options: { requestId: string; response: { behavior: Decision } }): Promise<void>;
};

export async function respondOnce(handle: Handle, item: ReviewItem, behavior: Decision, active = () => true) {
  if (!item.actionable) return "stale";
  const current = await handle.refresh();
  if (!active() || !current || !reviewItems(current.agent).some(row => row.actionable && row.identity === item.identity)) return "stale";
  await handle.respondToPermission({ requestId: item.requestId, response: { behavior } });
  return "sent";
}
