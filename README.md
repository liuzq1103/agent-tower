# AgentTower

AgentTower is a standalone Paseo plugin for seeing which agents are active, how they are organized, and what route evidence is available for each project.

## Use

Open **AgentTower** in the Paseo sidebar or Command Center. Both open the same **Active** screen. A project appears while an agent or subagent is working or awaiting attention. Active branches retain their ancestors. Idle siblings fold behind **+N idle**, and recently idle agents can stay visible within an active project during the grace period. Clicking an agent card opens its Paseo session.

Cards show the configured provider and model. The **Magpie** switch on the Active screen enables optional route matching for the current Paseo host. A Magpie badge requires a unique full-ID match against a gateway usage session. The available gateway data does not identify the model that handled each request or the fallback decision.

**Subscription quota** shows a horizontal row of account cards. Each card shows the source, plan, remaining quota and reset time when available. Paseo usage is shown by default, including usage sources registered with Paseo. The Magpie switch adds subscription and plan windows from the local gateway. Readings from the two sources have separate labels. A past reset time is marked while the plugin waits for updated data.

## Install

From this checkout, run `npm install`, then `paseo plugin install .`. Open the sidebar entry after Paseo loads the plugin. The runtime ID is `agent-tower`.

## Data

AgentTower reads project, workspace, agent, timeline and native subscription data through Paseo. Magpie starts off. When enabled, AgentTower reads `/api/hello`, `/v1/models`, `/v1/magpie/usage` and `/v1/magpie/quotas?kept=1` from the loopback gateway on the selected Paseo host. The default port is 3425. The gateway session IDs and raw account identities stay on that host.

## Develop

```sh
npm run typecheck
npm test
paseo plugin reload agent-tower
```

Set `TOWER_E2E_URL` to the local daemon WebSocket URL and run `npx vitest run tests/tower-live.e2e.test.ts` to test both routing modes against the installed plugin. Set `TOWER_E2E_MAGPIE_PORT` when the gateway uses a different port. The test restores AgentTower's host settings.

AgentTower uses dashboard and agent-tree code from [paseo-agent-team](https://github.com/gyuha/paseo-agent-team), distributed under the MIT license.
