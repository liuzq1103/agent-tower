import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { DEFAULT_GRACE_MINUTES, GRACE_MAX_MINUTES, GRACE_MIN_MINUTES } from "./tower";

export const towerSettings = defineSettings({
  id: "tower",
  scope: "host",
  version: 1,
  schema: z.object({
    graceMinutes: z.number().int().min(GRACE_MIN_MINUTES).max(GRACE_MAX_MINUTES).default(DEFAULT_GRACE_MINUTES),
    magpieEnabled: z.boolean().default(false),
    magpiePort: z.number().int().min(1).max(65535).default(3425),
  }),
});

export type TowerSettings = z.output<typeof towerSettings.schema>;
export const defaultTowerSettings = towerSettings.schema.parse({});
