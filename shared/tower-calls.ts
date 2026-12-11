import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { agentActivity, parentOf, type DashboardAgent } from "./agent-tree";

const callSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  provider: z.string(),
  requestedModel: z.string().nullable(),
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

const RETURN_WINDOW_MS = 8_000;

export function callsForAgent(calls: readonly TowerCall[], agent: DashboardAgent, now: number): TowerCall[] {
  const running = calls.filter(isInFlight);
  const last = calls.find((call) => !isInFlight(call));
  if (!last) return running;
  const endsAt = last.completedAt ?? last.startedAt;
  const turn = Date.parse(agent.activeTurn?.startedAt ?? "");
  const fresh = endsAt <= now + 2_000 && now - endsAt < RETURN_WINDOW_MS;
  if (fresh || (!running.length && agentActivity(agent) === "working" && Number.isFinite(turn) && endsAt >= turn)) return [...running, last];
  return running;
}

export function projectColumns(projectCount: number, width: number): number {
  return Math.max(1, Math.min(projectCount, width >= 1510 ? 3 : width >= 990 ? 2 : 1));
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
