import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { proxySecretValue, type ProxySecretUpdate } from "../shared/tower-proxy";

const stored = z.object({
  port: z.number().int().min(1).max(65535), secret: proxySecretValue, revision: z.string().uuid(),
});

export function createProxySecretStore(home = process.env.PASEO_HOME || join(homedir(), ".paseo"), env = process.env) {
  const folder = join(home, "plugin-data", "agent-tower");
  const file = join(folder, "mihomo-secret.json");
  async function read() {
    if (env.AGENT_TOWER_MIHOMO_SECRET) {
      const port = Number(env.AGENT_TOWER_MIHOMO_PORT ?? 9090);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid controller port");
      return { source: "environment" as const, port, revision: null, secret: env.AGENT_TOWER_MIHOMO_SECRET };
    }
    try {
      const data = stored.parse(JSON.parse(await readFile(file, "utf8")));
      return { source: "saved" as const, ...data };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { source: "empty" as const, port: null, revision: null, secret: undefined };
      }
      throw new Error("Controller credential unavailable");
    }
  }
  let queue = Promise.resolve();
  function write(input: ProxySecretUpdate) {
    const next = queue.then(async () => {
      const current = await read();
      if (current.source === "environment" || current.revision !== input.revision) return { changed: false };
      if (input.secret === null) {
        if (current.source !== "saved") return { changed: false };
        await unlink(file);
      } else {
        const data = stored.parse({ ...input, revision: randomUUID() });
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const temp = join(folder, data.revision + ".tmp");
        try {
          await writeFile(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
          await rename(temp, file);
        } finally {
          await unlink(temp).catch(() => {});
        }
      }
      return { changed: true };
    }).catch(() => ({ changed: false }));
    queue = next.then(() => {});
    return next;
  }
  return {
    read, write,
    async status() {
      try {
        const { source, port, revision } = await read();
        return { source, port, revision };
      } catch {
        return { source: "error" as const, port: null, revision: null };
      }
    },
  };
}
