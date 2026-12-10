import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { settingsRpc } from "@getpaseo/plugin";
import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { towerArchiveRpc, towerArchivesRpc } from "../shared/tower-archive";
import { towerSettings } from "../shared/tower-settings";
import { towerUsageRpc } from "../shared/tower-usage";

// Run only against a local daemon with the updated Agent Tower installed.
// An optional archive target must be an inactive disposable test agent.
const url = process.env.TOWER_E2E_URL;
const archiveAgentId = process.env.TOWER_E2E_AGENT_ID;
const archiveWorkspaceId = process.env.TOWER_E2E_WORKSPACE_ID;
const settings = settingsRpc(towerSettings.id);

describe.skipIf(!url)("installed Agent Tower", () => {
  let client: DaemonClient;
  const invoke = (name: string, input: unknown = {}) => client.invokePluginRpc("agent-tower", name, input);
  const readUsage = async () => {
    const raw = await invoke(towerUsageRpc.name);
    const parsed = towerUsageRpc.output.parse(raw);
    expect(raw).toEqual(parsed);
    return parsed;
  };

  beforeAll(async () => {
    client = new DaemonClient({ url: url!, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: 5_000 });
    await client.connect();
  });
  afterAll(async () => {
    await client?.close();
  });

  it("keeps native mode local, reads the live Magpie source on opt-in, and restores host settings", async () => {
    const original = settings.read.output.parse(await invoke(settings.read.name));
    if (original.status !== "ready") throw new Error("Agent Tower settings must be valid");
    const values = towerSettings.schema.parse(original.values);
    let revision = original.revision;
    let wrote = false;
    const save = async (changes: typeof values) => {
      const result = settings.write.output.parse(await invoke(settings.write.name, { revision, values: changes }));
      if (result.status !== "saved") throw new Error(`Agent Tower settings write returned ${result.status}`);
      revision = result.revision;
      wrote = true;
    };
    let connections = 0;
    const probe = createServer((socket) => { connections++; socket.destroy(); });
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", resolve);
    });
    try {
      const port = (probe.address() as AddressInfo).port;
      await save({ ...values, magpieEnabled: false, magpiePort: port });
      const off = await readUsage();
      expect(off.native.status).toBe("available");
      expect(off.magpie.status).toBe("off");
      expect(connections).toBe(0);

      await save({ ...values, magpieEnabled: true, magpiePort: port });
      const unavailable = await readUsage();
      expect(unavailable.magpie.status).toBe("offline");
      expect(unavailable.native.status).toBe(off.native.status);
      expect(connections).toBeGreaterThan(0);

      await save({ ...values, magpieEnabled: true, magpiePort: Number(process.env.TOWER_E2E_MAGPIE_PORT ?? 3425) });
      const enabled = await readUsage();
      expect(enabled.magpie.status).toBe("ready");
      expect(enabled.magpie.quotas.length).toBeGreaterThan(0);
      expect(enabled.magpie.models.length).toBeGreaterThan(0);
      expect(enabled.magpie.sessionCount).not.toBeNull();
      expect(enabled.magpie.quotas.every(({ account }) => /^account-[a-f0-9]{10}$/.test(account ?? ""))).toBe(true);
      console.info(`Live Magpie returned ${enabled.magpie.quotas.length} sanitized quota rows, ${enabled.magpie.models.length} catalog entries and ${enabled.magpie.sessions.length} unique session matches.`);
    } finally {
      try {
        if (wrote) await save(values);
      } finally {
        await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
      }
    }
    const restored = settings.read.output.parse(await invoke(settings.read.name));
    expect(restored.status === "ready" && towerSettings.schema.parse(restored.values)).toEqual(values);
  }, 30_000);

  it.skipIf(!archiveAgentId || !archiveWorkspaceId)("archives the test session idempotently and lists structural records", async () => {
    const raw = await invoke(towerArchiveRpc.name, { agentId: archiveAgentId });
    const archived = towerArchiveRpc.output.parse(raw);
    expect(raw).toEqual(archived);
    expect(archived.ok).toBe(true);
    if (!archived.ok) return;

    if (process.env.TOWER_E2E_EXPECT_USAGE === "1") {
      expect(archived.record.inputTokens !== null || archived.record.outputTokens !== null).toBe(true);
    }
    const listed = await invoke(towerArchivesRpc.name, { workspaceIds: [archiveWorkspaceId], limit: 50 });
    const records = towerArchivesRpc.output.parse(listed);
    expect(listed).toEqual(records);
    expect(records.records).toContainEqual(archived.record);
    expect(await invoke(towerArchiveRpc.name, { agentId: archiveAgentId })).toEqual(archived);
  }, 30_000);
});
