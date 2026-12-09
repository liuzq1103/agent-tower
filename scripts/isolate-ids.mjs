// One-off: isolate this fork from the upstream paseo-agent-team plugin (id, RPC names, panel/screen ids, titles).
import { readFileSync, writeFileSync } from "node:fs";

const edit = (file, pairs) => {
  let text = readFileSync(file, "utf8");
  for (const [from, to] of pairs) {
    if (!text.includes(from) && !(from instanceof RegExp)) throw new Error(`${file}: missing ${from}`);
    text = text.replaceAll(from, to);
  }
  writeFileSync(file, text);
};

edit("paseo-plugin.json", [['"id": "paseo-agent-team"', '"id": "agent-tower"'], ['"name": "Paseo Agent Team"', '"name": "Agent Tower"']]);
edit("package.json", [['"name": "paseo-agent-team"', '"name": "agent-tower"']]);
edit("shared/rpc.ts", [['name: "team.', 'name: "tower.team.']]);
edit("client/TeamScreen.tsx", [['SCREEN_ID = "team"', 'SCREEN_ID = "tower-team"']]);
edit("index.client.tsx", [
  ['id: "agent-dashboard"', 'id: "tower-dashboard"'],
  ['addWorkspacePanel({ id: "team"', 'addWorkspacePanel({ id: "tower-team"'],
  ['addSidebarHeaderItem({ id: "team"', 'addSidebarHeaderItem({ id: "tower-team"'],
  ['    id: "team",', '    id: "tower-team",'],
  ['client.openPanel("team"', 'client.openPanel("tower-team"'],
  ['openPanel("team")', 'openPanel("tower-team")'],
]);
edit("shared/messages.ts", [
  ['dashboardTitle: "Agent dashboard"', 'dashboardTitle: "Agent Tower"'],
  ['dashboardTitle: "에이전트 대시보드"', 'dashboardTitle: "Agent Tower"'],
  ['dashboardTitle: "エージェントダッシュボード"', 'dashboardTitle: "Agent Tower"'],
  ['dashboardTitle: "智能体仪表盘"', 'dashboardTitle: "Agent Tower 指挥塔"'],
]);
console.log("ok");
