import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { agentActivity, isHidden, parentOf, type DashboardAgent } from "./agent-tree";

const callSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  provider: z.string(),
  accountName: z.string().max(36).optional(),
  requestedModel: z.string().nullable(),
  modelSource: z.enum(["served", "target"]).optional(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  state: z.enum(["requesting", "answering", "completed", "failed"]),
  startedAt: z.number(),
  completedAt: z.number().nullable(),
  tokens: z.number().nonnegative().nullable(),
  outputTokens: z.number().nonnegative().nullable(),
  estimatedOutput: z.number().nonnegative().nullable(),
});

export const towerCallsRpc = defineRpc({
  name: "tower.calls.read",
  input: z.object({}),
  output: z.object({
    status: z.enum(["off", "available", "unavailable"]),
    calls: z.array(callSchema),
  }),
});
export type TowerCall = z.output<typeof callSchema>;
export type TowerCalls = z.output<typeof towerCallsRpc.output>;

export const isInFlight = (call: TowerCall) => call.state === "requesting" || call.state === "answering";

export function paseoModel(agent: DashboardAgent) {
  const info = agent.runtimeInfo;
  if (typeof info?.model === "string" && info.model.trim() &&
      (!info.provider || info.provider === agent.provider) &&
      (!info.sessionId || !agent.persistence?.sessionId || info.sessionId === agent.persistence.sessionId)) {
    return { model: info.model.trim(), source: "tower.runtimeModel" as const };
  }
  return { model: agent.model || null, source: agent.subagent ? "tower.childModel" as const : "tower.configuredRoute" as const };
}

export function activityFlow(agent: DashboardAgent, calls: readonly TowerCall[]) {
  if (agentActivity(agent) !== "working") return "static";
  return calls.some(isInFlight) ? "gateway" : "agent";
}

const RETURN_WINDOW_MS = 8_000;

export function callsForAgent(calls: readonly TowerCall[], agent: DashboardAgent, now: number): TowerCall[] {
  if (isHidden(agent) || agent.status === "error") return [];
  const activity = agentActivity(agent);
  if (activity === "awaiting" || (activity === "idle" && agent.attentionReason === "error")) return [];
  const turn = Date.parse(agent.activeTurn?.startedAt ?? "");
  return calls.filter((call) => {
    if (Number.isFinite(turn) && call.startedAt < turn - 2_000) return false;
    if (isInFlight(call)) return activity === "working";
    if (activity === "idle" && call.state !== "completed") return false;
    const endsAt = call.completedAt ?? call.startedAt;
    return endsAt <= now + 2_000 && now - endsAt < RETURN_WINDOW_MS;
  });
}

export function activeRows(agents: readonly DashboardAgent[], byAgent: ReadonlyMap<string, TowerCall[]>, now: number) {
  const index = new Map(agents.map((agent) => [agent.id, agent]));
  return agents.flatMap((agent) => {
    const calls = callsForAgent(byAgent.get(agent.id) ?? [], agent, now);
    if (!calls.length && agentActivity(agent) === "idle") return [];
    return [{ agent, parent: index.get(parentOf(agent) ?? ""), calls }];
  });
}

// The narrow project card already uses a stacked route and wrapping controls.
// Share the same gap with the view so column selection and actual layout agree.
export const PROJECT_GAP = 12;
const MIN_PROJECT_WIDTH = 288;

export function projectColumns(projectCount: number, width: number): number {
  const fit = Math.floor((width + PROJECT_GAP) / (MIN_PROJECT_WIDTH + PROJECT_GAP));
  return Math.max(1, Math.min(projectCount, 3, fit));
}

export function orchestrationGroups<Row extends { agent: DashboardAgent }>(rows: readonly Row[], agents: readonly DashboardAgent[]) {
  const index = new Map(agents.map((agent) => [agent.id, agent]));
  const groups = new Map<string, { leader: DashboardAgent; rows: Row[] }>();
  for (const row of rows) {
    let leader = row.agent;
    const seen = new Set([leader.id]);
    while (true) {
      const parent = index.get(parentOf(leader) ?? "");
      if (!parent || seen.has(parent.id)) break;
      leader = parent;
      seen.add(parent.id);
    }
    const group = groups.get(leader.id) ?? { leader, rows: [] };
    group.rows.push(row);
    groups.set(leader.id, group);
  }
  return [...groups.values()];
}
