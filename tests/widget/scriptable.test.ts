import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "vitest";
import vm from "node:vm";
import { renderQrSvg } from "../../server/widget/qr";
import { SETUP_USAGE_WIDGET_SOURCE, renderSetupUsageWidgetScript } from "../../server/widget/templates/setupUsageWidget";
import { USAGE_WIDGET_SOURCE, renderUsageWidgetScript } from "../../server/widget/templates/usageWidget";

test("Scriptable files match server templates byte-for-byte", () => {
  const usageDisk = readFileSync(path.join(process.cwd(), "scriptable", "UsageWidget.js"), "utf8");
  const setupDisk = readFileSync(path.join(process.cwd(), "scriptable", "SetupUsageWidget.js"), "utf8");

  assert.equal(USAGE_WIDGET_SOURCE, usageDisk);
  assert.equal(SETUP_USAGE_WIDGET_SOURCE, setupDisk);
  assert.equal(usageDisk.toLowerCase().includes("magpie"), false);
  assert.equal(setupDisk.toLowerCase().includes("magpie"), false);
  assert.match(usageDisk, /resolveCard/);
  assert.match(usageDisk, /"Cache-Control": "no-cache"/);
});

test("renderUsageWidgetScript injects direct, gist, and webhook configs cleanly", () => {
  const direct = renderUsageWidgetScript({
    mode: "direct",
    baseURL: "http://100.64.0.12:8792",
    code: "PAIR123",
  });
  assert.match(direct, /let PAIRED = \{"mode":"direct","baseURL":"http:\/\/100\.64\.0\.12:8792","code":"PAIR123"\};/);
  assert.doesNotThrow(() => new Function(`return (async () => {\n${direct}\n});`));

  const gist = renderUsageWidgetScript({
    mode: "gist",
    gistId: "abc123",
    fileName: "paseo-usage-snapshot.json",
    token: "ghp_sample",
  });
  assert.match(gist, /"mode":"gist"/);
  assert.match(gist, /"gistId":"abc123"/);

  const setup = renderSetupUsageWidgetScript(9123);
  assert.match(setup, /const DEFAULT_PORT = 9123;/);
  assert.equal(setup.includes("fm.writeString"), false);
  assert.equal(setup.includes("/scriptable/UsageWidget.js"), false);
  assert.match(setup, /queryParameters\.pair/);
  assert.doesNotThrow(() => new Function(`return (async () => {\n${setup}\n});`));
});

test("renderQrSvg generates compact valid SVG below Paseo limit", () => {
  const svg = renderQrSvg("http://100.64.0.12:8792/p/PAIRCODE123");
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(Buffer.byteLength(svg, "utf8") < 64 * 1024);
});

async function scriptableFixture() {
  const usageDisk = readFileSync(path.join(process.cwd(), "scriptable", "UsageWidget.js"), "utf8");
  const texts: Array<{ value: string; minimumScaleFactor: number; lineLimit: number }> = [];
  const makeNode = () => {
    const node: Record<string, unknown> = {
      addStack: () => makeNode(),
      addSpacer: () => {},
      centerAlignContent: () => {},
      topAlignContent: () => {},
      layoutHorizontally: () => {},
      layoutVertically: () => {},
      setPadding: () => {},
      addText: (val: unknown) => {
        const el = { value: String(val), minimumScaleFactor: 1, lineLimit: 0, textColor: null, font: null };
        texts.push(el);
        return el;
      },
    };
    return node;
  };

  let createdWidget: unknown = null;
  const mockOverview = {
    schemaVersion: 1,
    source: "paseo",
    generatedAt: new Date().toISOString(),
    timezone: "Asia/Shanghai",
    hostLabel: "test-pc",
    sources: {
      quotas: { state: "ok", observedAt: new Date().toISOString() },
      today: { state: "ok", observedAt: new Date().toISOString() },
      week: { state: "ok", observedAt: new Date().toISOString() },
    },
    display: {
      subscriptions: ["*"],
      subscriptionHidden: [],
      subscriptionOrder: [],
      widgetMode: "remaining",
      widgetCard: "",
      names: {},
    },
    subscriptions: [
      { id: "codex", provider: "codex", vendor: "Codex", label: "Codex", account: null, plan: "plus", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 100, usedPercent: 0, resetsAt: null }], usage: null },
      {
        id: "antigravity",
        provider: "antigravity",
        vendor: "Antigravity",
        label: "Antigravity",
        account: null,
        plan: "",
        status: "available",
        stale: false,
        updatedAt: null,
        windows: [
          { id: "gemini-5h", label: "Gemini 5h", remainingPercent: 100, usedPercent: 0, resetsAt: null },
          { id: "gemini-weekly", label: "Gemini 7d", remainingPercent: 100, usedPercent: 0, resetsAt: null },
        ],
        usage: null,
      },
      { id: "minimax", provider: "minimax", vendor: "MiniMax", label: "MiniMax", account: null, plan: "", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 84, usedPercent: 16, resetsAt: null }], usage: null },
      { id: "glm", provider: "glm", vendor: "GLM", label: "GLM", account: null, plan: "max", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 95, usedPercent: 5, resetsAt: null }], usage: null },
      { id: "claude", provider: "claude", vendor: "Claude", label: "Claude", account: null, plan: "max", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 91, usedPercent: 9, resetsAt: null }], usage: null },
    ],
    usage: { today: { totalTokens: 1234, requests: 2 }, week: { totalTokens: 5678, requests: 9 } },
  };

  const sandbox = {
    config: { widgetFamily: "medium", runsInWidget: true },
    args: { widgetParameter: "" },
    Device: { name: () => "iPhone", screenSize: () => ({ width: 393, height: 852 }) },
    FileManager: {
      local: () => ({
        documentsDirectory: () => "/tmp",
        joinPath: (a: string, b: string) => `${a}/${b}`,
        fileExists: () => false,
        readString: () => "",
        writeString: () => {},
      }),
    },
    Keychain: {
      get: () => JSON.stringify({ mode: "direct", baseURL: "http://127.0.0.1:8792", token: "tok" }),
      set: () => {},
    },
    Request: class {
      headers = {};
      timeoutInterval = 10;
      async loadJSON() {
        return mockOverview;
      }
    },
    Color: class {
      static dynamic(a: unknown) { return a; }
    },
    Font: {
      systemFont: (s: number) => ({ size: s, weight: "regular" }),
      mediumSystemFont: (s: number) => ({ size: s, weight: "medium" }),
    },
    Size: class {
      constructor(public width: number, public height: number) {}
    },
    ListWidget: class {
      constructor() {
        Object.assign(this, makeNode());
      }
    },
    Script: {
      setWidget: (w: unknown) => { createdWidget = w; },
      complete: () => {},
    },
    Intl,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Set,
    Map,
    encodeURIComponent,
  };

  const wrapped = `(async () => {\n${usageDisk}\n})()`;
  const run = async () => {
    texts.length = 0;
    createdWidget = null;
    await vm.runInNewContext(wrapped, sandbox);
    assert.ok(createdWidget);
    return texts.map((t) => t.value);
  };
  return { run, sandbox, mockOverview };
}

test("UsageWidget renders Gemini 5h and 100% completely in medium widget", async () => {
  const { run, mockOverview } = await scriptableFixture();
  const renderedValues = await run();
  // 5 cards in medium 3-col dense layout: 100% must appear intact alongside compact G 5h (not raw overlapping Gemini 5h)
  const pct100Count = renderedValues.filter((v) => v === "100%").length;
  assert.equal(pct100Count, 2);
  assert.equal(renderedValues.some((v) => v.includes("100…")), false);

  // Also test 4-card non-dense medium layout where Gemini 5h + Gemini 7d 100% are rendered
  mockOverview.subscriptions = mockOverview.subscriptions.slice(0, 4);
  const nonDenseValues = await run();
  assert.ok(nonDenseValues.includes("100%"));
  assert.ok(nonDenseValues.some((v) => v.endsWith("100%") && !v.includes("…%")));
});

test("the small widget never substitutes a live sibling when a pinned card is missing", async () => {
  const { run, sandbox, mockOverview } = await scriptableFixture();
  sandbox.config.widgetFamily = "small";
  mockOverview.display.widgetCard = "@unavailable";
  const missing = await run();
  assert.ok(missing.includes("暂无该套餐"));
  assert.ok(!missing.some(v => /Codex|100%|@unavailable/.test(v)));
  mockOverview.display.widgetCard = "";
  const automatic = await run();
  assert.ok(automatic.includes("Codex"));
  assert.ok(automatic.includes("100%"));
});

test("the small widget shows actual balances and unlimited quotas in either direction", async () => {
  const { run, sandbox, mockOverview } = await scriptableFixture();
  sandbox.config.widgetFamily = "small";
  for (const mode of ["used", "remaining"]) {
    mockOverview.display.widgetMode = mode;
    for (const valueLabel of ["∞", "0", "42.15"]) {
      Object.assign(mockOverview.subscriptions[0].windows[0], { valueLabel, remainingPercent: null, usedPercent: null });
      const texts = await run();
      assert.ok(texts.includes(valueLabel));
      assert.ok(!texts.includes("0%"));
    }
  }
});

test("two small widgets select independent account IDs and directions even after reordering", async () => {
  const { run, sandbox, mockOverview } = await scriptableFixture();
  sandbox.config.widgetFamily = "small";
  const first = mockOverview.subscriptions[0];
  const second = mockOverview.subscriptions[1];
  Object.assign(first, { id: "codex@native:111111111111111111111111:0", label: "Home" });
  Object.assign(second, { id: "codex@magpie:222222222222222222222222:0", provider: "codex", label: "Work" });
  Object.assign(first.windows[0], { usedPercent: 10, remainingPercent: 90 });
  Object.assign(second.windows[0], { usedPercent: 35, remainingPercent: 65 });
  mockOverview.display.widgetCard = second.id;
  for (const cloud of [false, true]) {
    if (cloud) {
      first.id = "codex#11111111111111111111";
      second.id = "codex#22222222222222222222";
      mockOverview.display.widgetCard = second.id;
    }
    sandbox.args.widgetParameter = first.id + "|remaining";
    const a = await run();
    assert.ok(a.includes("Home") && a.includes("90%") && !a.includes("Work"));
    mockOverview.subscriptions.reverse();
    sandbox.args.widgetParameter = second.id + "|used";
    const b = await run();
    assert.ok(b.includes("Work") && b.includes("35%") && !b.includes("Home"));
    sandbox.args.widgetParameter = "";
    assert.ok((await run()).includes("Work"));
    sandbox.args.widgetParameter = "codex";
    assert.ok((await run()).includes("暂无该套餐"));
    sandbox.args.widgetParameter = "codex@native:missing:0";
    assert.ok((await run()).includes("暂无该套餐"));
  }
});

test("the DeepSeek small widget renders money and never invents a reset time or spent percentage", async () => {
  const { run, sandbox, mockOverview } = await scriptableFixture();
  sandbox.config.widgetFamily = "small";
  const card = mockOverview.subscriptions[0];
  Object.assign(card, { provider: "deepseek", id: "deepseek@magpie:123:0", label: "DeepSeek API" });
  Object.assign(card.windows[0], { label: "API", valueLabel: "¥42.10", remainingPercent: null, usedPercent: null });
  sandbox.args.widgetParameter = "deepseek|used";
  const rendered = await run();
  assert.ok(rendered.includes("¥42.10") && rendered.includes("可用余额"));
  assert.ok(!rendered.some(t => /%|重置/.test(t)));
});
