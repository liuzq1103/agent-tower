# AgentTower

AgentTower is a standalone Paseo plugin for seeing which agents are active, how they are organized, and what route evidence is available for each project.

## Use

Open **AgentTower** in the Paseo sidebar or Command Center. Both open the same **Active** screen. Each project has its own tree and working and awaiting counts. Active branches retain their ancestors. Idle siblings fold behind **+N idle**, and recently idle agents stay on screen during the grace period. Clicking an agent card opens its Paseo session.

Cards show the configured provider and model. The **Magpie** switch on the Active screen enables optional route matching for the current Paseo host. A Magpie badge requires a unique full-ID match against a gateway usage session. The available gateway data does not identify the model that handled each request or the fallback decision.

## Install

From this checkout, run `npm install`, then `paseo plugin install .`. Open the sidebar entry after Paseo loads the plugin. The runtime ID is `agent-tower`.

## Data

AgentTower reads project, workspace, agent and timeline data through Paseo. Magpie starts off. When enabled, AgentTower reads `/api/hello`, `/v1/models` and `/v1/magpie/usage` from the loopback gateway on the selected Paseo host. The default port is 3425. Request and account identifiers stay on that host. AgentTower operates on existing sessions and leaves team files and agent lifecycle operations to their respective Paseo features.

## Develop

```sh
npm run typecheck
npm test
paseo plugin reload agent-tower
```

Set `TOWER_E2E_URL` to the local daemon WebSocket URL and run `npx vitest run tests/tower-live.e2e.test.ts` to test both routing modes against the installed plugin. Set `TOWER_E2E_MAGPIE_PORT` when the gateway uses a different port. The test restores AgentTower's host settings.

AgentTower uses dashboard and agent-tree code from [paseo-agent-team](https://github.com/gyuha/paseo-agent-team), distributed under the MIT license.
