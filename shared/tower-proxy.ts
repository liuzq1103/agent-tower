import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const proxyEndpoints = new Map([
  ["api.openai.com", "OpenAI API"], ["chatgpt.com", "ChatGPT"], ["api.anthropic.com", "Anthropic"],
  ["api.minimax.io", "MiniMax"], ["api.minimaxi.com", "MiniMax"], ["api.minimax.chat", "MiniMax"],
  ["cloudcode-pa.googleapis.com", "Google Cloud Code"], ["daily-cloudcode-pa.googleapis.com", "Google Cloud Code"],
  ["generativelanguage.googleapis.com", "Gemini"], ["aiplatform.googleapis.com", "Vertex AI"],
  ["open.bigmodel.cn", "GLM"], ["api.z.ai", "GLM"], ["api.deepseek.com", "DeepSeek"],
  ["api.githubcopilot.com", "GitHub Copilot"], ["openrouter.ai", "OpenRouter"],
  ["api.moonshot.cn", "Kimi"], ["api.moonshot.ai", "Kimi"], ["api.kimi.com", "Kimi"],
  ["dashscope.aliyuncs.com", "Qwen"], ["dashscope-intl.aliyuncs.com", "Qwen"],
]);
export const proxyServices = [...new Set(proxyEndpoints.values())];
export function testableNode(name: string | null): name is string {
  return !!name && !["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", ".", ".."].includes(name)
    && !/[\\/]/.test(name);
}

export const towerProxyRpc = defineRpc({
  name: "tower.proxy.read",
  input: z.object({}),
  output: z.object({
    status: z.enum(["off", "available", "unavailable", "auth"]),
    routes: z.array(z.object({
      service: z.string(), node: z.string().max(80).nullable(), count: z.number().int().positive(),
      client: z.enum(["Codex", "Magpie"]).optional(),
      delay: z.object({ ms: z.number().int().nonnegative(), at: z.number() }).optional(),
    })),
  }),
});
export type ProxyReport = z.output<typeof towerProxyRpc.output>;
export const PROXY_DELAY_TTL = 15 * 60_000;

export function proxySummary(routes: ProxyReport["routes"], now: number) {
  // A node may carry several services. Show it once, with its latest fresh sample.
  const byNode = new Map<string, { connections: number; services: Map<string, number>; delay?: NodeDelay }>();
  const services = new Set<string>();
  let connections = 0, blocked = false;
  for (const { count, node, delay, service, client } of routes) {
    connections += count;
    services.add(service);
    if (node === "REJECT" || node === "REJECT-DROP") blocked = true;
    if (!testableNode(node)) continue;
    const entry = byNode.get(node) ?? { connections: 0, services: new Map<string, number>(), delay: undefined };
    entry.connections += count;
    const label = client ? client + " · " + service : service;
    entry.services.set(label, (entry.services.get(label) ?? 0) + count);
    if (delay && now - delay.at <= PROXY_DELAY_TTL && (!entry.delay || entry.delay.at < delay.at)) entry.delay = delay;
    byNode.set(node, entry);
  }
  const readings = [...byNode].map(([name, entry]) => ({
    name, ms: entry.delay?.ms, measuredAt: entry.delay?.at, connections: entry.connections,
    services: [...entry.services].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
  }));
  return {
    connections,
    serviceCount: services.size,
    nodes: readings.length,
    readings,
    blocked: blocked || readings.some(({ ms }) => ms === 0),
    slow: readings.some(({ ms }) => ms !== undefined && ms > 400),
  };
}

export type NodeDelay = NonNullable<ProxyReport["routes"][number]["delay"]>;

// Separate write-only RPC. Never include a credential in shared host settings.
const port = z.number().int().min(1).max(65535);
export const towerProxyTestRpc = defineRpc({
  name: "tower.proxy.test",
  input: z.object({ port, node: z.string().min(1).max(80).refine(testableNode) }).strict(),
  output: towerProxyRpc.output,
});
export const proxySecretValue = z.string().trim().min(1).max(1024).regex(/^[\x21-\x7e]+$/);
export const proxySecretStatusRpc = defineRpc({
  name: "tower.proxy.secret.status",
  input: z.object({}),
  output: z.object({
    source: z.enum(["empty", "saved", "environment", "error"]),
    port: port.nullable(), revision: z.string().nullable(),
  }),
});
export const proxySecretWriteRpc = defineRpc({
  name: "tower.proxy.secret.write",
  input: z.object({ port, revision: z.string().uuid().nullable(), secret: proxySecretValue.nullable() }),
  output: z.object({ changed: z.boolean() }),
});
export type ProxySecretUpdate = z.output<typeof proxySecretWriteRpc.input>;
