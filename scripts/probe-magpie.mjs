// Probes a local Magpie gateway and prints only status codes and the *shape* of responses
// (key names and value types). Never prints values. Local addresses only.
const host = process.env.MAGPIE_HOST ?? "127.0.0.1";
const port = Number(process.env.MAGPIE_PORT ?? 3425);
if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("local hosts only");
const paths = process.argv.slice(2).length ? process.argv.slice(2) : ["/api/hello", "/v1/models", "/api/quotas?kept=1"];

function shape(v, depth = 0) {
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1), `len=${v.length}`] : [];
  if (v && typeof v === "object") {
    if (depth > 4) return "{…}";
    return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, shape(x, depth + 1)]));
  }
  return typeof v;
}

for (const path of paths) {
  try {
    const res = await fetch(`http://${host}:${port}${path}`, { signal: AbortSignal.timeout(3000) });
    const text = await res.text();
    let body;
    try { body = shape(JSON.parse(text)); } catch { body = `non-json(${text.length}b)`; }
    console.log(path, res.status, JSON.stringify(body));
  } catch (error) {
    console.log(path, "ERR", error.cause?.code ?? error.name);
  }
}
