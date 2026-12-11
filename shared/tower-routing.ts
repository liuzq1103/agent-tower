import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const towerRoutingRpc = defineRpc({
  name: "tower.routing.read",
  input: z.object({}),
  output: z.object({
    status: z.enum(["off", "offline", "partial", "ready"]),
    groups: z.array(z.string()),
    matchedAgentIds: z.array(z.string()),
  }),
});

export type TowerRouting = z.output<typeof towerRoutingRpc.output>;
