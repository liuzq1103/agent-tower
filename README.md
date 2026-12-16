# AgentTower

AgentTower is a standalone Paseo plugin for reviewing tool requests and monitoring active agents, model routes and subscription quotas across projects.

![AgentTower Active screen showing sample subscriptions and project routes](images/active.png)

## Use

Open **AgentTower** in the Paseo sidebar or Command Center. Active projects follow the subscription quotas with their orchestration diagrams expanded. Projects use one column on narrow layouts, two when there is room, and up to three on wide displays. Active work is grouped under the Paseo agent that started the branch, including when that agent is idle.

**Needs review** appears inside each task or subtask with pending requests. For provider-managed subtasks, AgentTower uses an explicit subagent ID to match a running child. Unmatched requests stay with the owning session. Long requests start with a four-line preview. **Allow once** and **Deny** are available directly from the preview and apply to the entire request. Choose **Review full request** to inspect all details. This includes Better Paseo Antigravity commands with recognized single-use actions.

AgentTower refreshes the owning session and checks that the same turn, request and options are pending before sending a decision. It never applies suggested permission rules. Use **Open session** for questions, plans, ambiguous choices, missing or oversized details, sensitive requests or uncertain delivery.

Requests can show commands, file contents and paths. Detection of sensitive values is best effort. Turn off **Show approval requests and decisions** in AgentTower settings to hide these details and buttons before sharing your screen. Decisions and request details go only through the selected Paseo host. Magpie is optional.

Use **Awaiting** to find tasks with pending requests. **All**, **Working** and search by project, agent, provider or model also filter the requests with their tasks. **This turn** measures time since the reported start of the current turn, including time waiting for input.

Working sessions, permission requests and recognized quota stops keep a project visible. Other stopped errors drop out of Active. A successful response can remain visible for eight seconds. Old gateway requests cannot keep a stopped session active.

### Resume a paused task

Use **Quota paused** to find affected projects. Select **Auto-resume once** on each task you want to continue. Each reservation is independent. A quota card reaching zero does not schedule anything. The original session receives one continue message, which can restart tool use under the session's existing permissions. Choose **Cancel auto-resume** before dispatch to withdraw it.

AgentTower checks recent top-level sessions for an explicit usage limit in a failure or the final timeline item. This includes `better-paseo-antigravity`. It looks back 24 hours for new stops and leaves closed, archived, active and approval-blocked tasks alone. If a reset time is available, it waits for that time and checks the matching native windows for any remaining blocks. Otherwise it waits for a fresh Paseo usage report with positive remaining quota in the matching windows. A missing or ambiguous report can leave a task waiting. Check the original session if the provider reports no usable time or usage data.

The daemon checks reservations every 30 seconds while awake. Reopen AgentTower after a daemon restart to reattach the scheduler, or let a turn finish on that host. Reservations expire after eight days. A new user message, changed workspace, model or provider, or an approval request invalidates a reservation. Unconfirmed sends are never retried automatically.

The host stores reservation IDs, a one-way request fingerprint, times and delivery state in `plugin-data/agent-tower/resumes.json`. When present, the local Usage Auto Resume v1 jobs file is checked read-only for matching agent IDs. Manage those tasks in the original plugin. The plugins have no shared transactional lock, so avoid scheduling the same task in both. No external plugin or new account credentials are required.

### Routes and quotas

The **Magpie** switch enables live calls for the current Paseo host. A row links a gateway request to an agent only when the full session ID matches uniquely. It shows the responding provider, model version where known, request state and measured or estimated token counts. Motion travels toward the model during a request and back toward the agent during a reply. Reply previews read a short assistant excerpt from that Paseo session on demand. With Magpie disabled, the diagram uses Paseo's agent activity and configured models. The layout and edge motion were inspired by [React Flow examples](https://reactflow.dev/examples) and [Animating Edges](https://next.reactflow.dev/examples/edges/animating-edges).

**Subscription quota** shows the account name when provided, plus plan, remaining quota and reset time. Email addresses are shortened to the part before `@`. Turn off **Show account names** for anonymous account aliases. Choose the source above the quota cards or in **Settings → Plugins → AgentTower**.

Windows are sorted from shortest to longest within each model group, including **5h** before **7d** for Antigravity. **Refresh quotas** requests the current data immediately and bypasses AgentTower's feed caches. The Paseo host can still return cached provider data. Check the timestamp on each card.

- **Automatic merge** reads Paseo and, if live Magpie routing is enabled, Magpie. It merges matching accounts or one unambiguous matching subscription window. Two anonymous MiniMax readings can differ in percentage when their periods and reset times match uniquely. A MiniMax `Interval` can match a 4-hour or 5-hour reading when the scope matches and reset times are within one minute. General and video quotas stay separate. The usable, unexpired reading wins per window, followed by the newer reading and then Paseo if timestamps tie. Unique windows, balances and separate accounts are retained. A configured external feed is displayed alongside these sources.
- **Paseo only** reads subscriptions from the current Paseo host.
- **Magpie only** reads subscriptions from the configured Magpie port. The live routing switch can be off.
- **Paseo + Magpie separately** shows both sets of cards for comparison.
- **External only** reads the URL set under Advanced settings.

Choose **Edit cards** beside Subscription quota, enter display names, move cards with the arrows and select **Save**. Clear a name to use its default. **Restore defaults** resets the visible cards before saving. A subscription with more than two windows opens with every window shown. Use **Show less** to fold it down to its first two, or **Show all** to open it again. Indistinguishable anonymous subscriptions from the same provider and source follow their reporting order.

AgentTower settings are saved per Paseo host. Card preferences use opaque identifiers and a random salt. Custom names remain visible when account names are hidden. Set the interface to follow Paseo, use English or use Simplified Chinese. The animation follows system reduced-motion preferences and can also be disabled in AgentTower. Advanced settings control the Magpie loopback port, live-route refresh interval and external quota URL.

## Install

Install from GitHub or npm, then open the sidebar entry after Paseo loads the plugin. The runtime ID is `agent-tower`.

```sh
paseo plugin add git:liuzq1103/agent-tower
paseo plugin add npm:@liuzq1103/agent-tower
```

From a checkout, run `npm install`, then `paseo plugin install .`.

## Data

AgentTower reads project, workspace, agent, timeline and native subscription data through Paseo. Magpie starts off. Live routing reads `/api/hello`, `/v1/models`, `/v1/magpie/usage` and `/v1/magpie/trace`. A Magpie quota source reads `/v1/magpie/quotas?kept=1`. These requests use the loopback gateway on the selected Paseo host. The default port is 3425. Gateway session IDs and full account addresses stay on that host.

For CC Switch or another tool, supply a compatible read-only quota feed. CC Switch's [usage query](https://github.com/farion1231/cc-switch-website/blob/main/public/docs/en/2-providers/2.5-usage-query.md) is app-local. The CC Switch proxy port alone cannot supply subscription quotas. AgentTower can read a compatible bridge and continues to get orchestration from Paseo. Enter an HTTPS URL or an HTTP loopback URL as seen by the Paseo daemon. The request uses GET without credentials or redirects. The feed accepts an array or an object with a `subscriptions`, `providers` or `data` array. A minimal response is:

```json
{
  "subscriptions": [{
    "provider": "codex",
    "name": "ChatGPT",
    "plan": "Plus",
    "account": { "label": "example-user" },
    "windows": [{ "label": "7d", "remainingPct": 42, "resetsAt": "2027-01-01T12:00:00Z" }]
  }]
}
```

Windows also accept `usedPct` and `unlimited`. For a balance-based feed, supply `balance` with `remaining` and `unit`.

## Develop

```sh
npm run typecheck
npm test
paseo plugin reload agent-tower
```

Set `TOWER_E2E_URL` to the local daemon WebSocket URL and run `npx vitest run tests/tower-live.e2e.test.ts` to test both routing modes and an external quota fixture against the installed plugin. Set `TOWER_E2E_MAGPIE_PORT` when the gateway uses a different port. The test restores AgentTower's host settings.

AgentTower uses dashboard and agent-tree code from [paseo-agent-team](https://github.com/gyuha/paseo-agent-team), distributed under the MIT license.
