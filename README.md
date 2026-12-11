# AgentTower

AgentTower is a standalone Paseo plugin for seeing which agents are active, how they are organized, and what route evidence is available for each project.

## Use

Open **AgentTower** in the Paseo sidebar or Command Center. Both open the same **Active** screen. Projects fit into one, two or three columns according to available width. Each card shows current agents and their delegates. Expand orchestration to inspect the full tree. Projects with a recently returned Magpie call stay visible briefly so the response can be seen.

The **Magpie** switch enables live calls for the current Paseo host. A row links a gateway request to an agent only when the full session ID matches uniquely. It shows the responding provider, model version where known, request state and measured or estimated token counts. When a displayed request completes, a dot moves toward the requesting agent. Reply previews read a short assistant excerpt from that Paseo session on demand.

**Subscription quota** shows a horizontal row of account cards with plan, remaining quota and reset time. Paseo usage is available by default. With Magpie enabled, AgentTower merges duplicates when the account matches or the two sources have one unambiguous matching subscription window. It prefers a usable, unexpired reading, then the newer reading and then Paseo if timestamps tie. Windows available from only one source are retained. Separate accounts remain separate.

## Install

From this checkout, run `npm install`, then `paseo plugin install .`. Open the sidebar entry after Paseo loads the plugin. The runtime ID is `agent-tower`.

## Data

AgentTower reads project, workspace, agent, timeline and native subscription data through Paseo. Magpie starts off. When enabled, AgentTower reads `/api/hello`, `/v1/models`, `/v1/magpie/usage`, `/v1/magpie/trace` and `/v1/magpie/quotas?kept=1` from the loopback gateway on the selected Paseo host. The default port is 3425. The gateway session IDs and raw account identities stay on that host.

## Develop

```sh
npm run typecheck
npm test
paseo plugin reload agent-tower
```

Set `TOWER_E2E_URL` to the local daemon WebSocket URL and run `npx vitest run tests/tower-live.e2e.test.ts` to test both routing modes against the installed plugin. Set `TOWER_E2E_MAGPIE_PORT` when the gateway uses a different port. The test restores AgentTower's host settings.

AgentTower uses dashboard and agent-tree code from [paseo-agent-team](https://github.com/gyuha/paseo-agent-team), distributed under the MIT license.
