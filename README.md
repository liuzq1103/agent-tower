# AgentTower

AgentTower is a standalone Paseo plugin for reviewing tool requests and monitoring active agents, model routes and subscription quotas across projects.

![AgentTower Active screen showing sample subscriptions and project routes](images/active.png)

## Use

Open **AgentTower** in the Paseo sidebar or Command Center. Active projects follow the subscription quotas with their orchestration diagrams expanded. Projects use one column on narrow layouts, two when there is room, and up to three on wide displays. Active work is grouped under the Paseo agent that started the branch, including when that agent is idle.

**All hosts** combines active sessions from the current host, online hosts connected in the Paseo app and enabled online hosts registered with the current daemon. A direct connection takes priority when both lists contain the same server. Remote hosts only need to provide Paseo session data. Select a host to narrow the list, or search by host name. Settings can hide hosts that are rarely used, such as another household PC. Offline hosts keep a status label and their sessions return on reconnection.

Each project card shows its host when several hosts are configured. Opening sessions, previewing replies and reviewing tools use the card's host. The approval visibility setting for this screen applies to all cards. Subscription quotas, Magpie calls, quota stops and resume settings apply only to the host running this screen.

**Needs review** appears inside each task or subtask with pending requests. For provider-managed subtasks, AgentTower uses an explicit subagent ID to match a running child. Unmatched requests stay with the owning session. Long requests start with a four-line preview. **Allow once** and **Deny** are available directly from the preview and apply to the entire request. Choose **Review full request** to inspect all details. This includes Better Paseo Antigravity commands with recognized single-use actions.

AgentTower refreshes the owning session and checks that the same turn, request and options are pending before sending a decision. It never applies suggested permission rules. Use **Open session** for questions, plans, ambiguous choices, missing or oversized details, sensitive requests or uncertain delivery.

Requests can show commands, file contents and paths. Detection of sensitive values is best effort. Turn off **Show approval requests and decisions** in AgentTower settings to hide these details and buttons before sharing your screen. Each decision goes to the Paseo session that requested it. Magpie is optional.

Use **Awaiting** to find tasks with pending requests. **All**, **Working** and search by project, agent, provider or model also filter the requests with their tasks. **This turn** measures time since the reported start of the current turn, including time waiting for input.

Working sessions, permission requests and recognized quota stops keep a project visible. Other stopped errors drop out of Active. A successful response can remain visible for eight seconds. Old gateway requests cannot keep a stopped session active.

### Auto-allow file reads

Open **Auto-allow** beside **Resume settings**, search for a project and select **Enable for this project**. The count shows how many projects are enabled on this host. All projects start off. Disable a project in the same dialog. The server handles new requests while the dashboard is closed. Hiding review controls does not change this setting or approve existing requests.

Each decision allows one Claude `Read` or Better Paseo Antigravity `view_file` for a regular file inside that session's workspace. AgentTower checks the project, turn, request and current setting before responding. Commands (including `ctx_execute`), writes, other providers, missing details, links, hidden paths and likely credential files stay manual. Filename checks cannot detect every secret. Enable this only for trusted workspaces.

### Resume a paused task

Use **Quota paused** to find affected tasks. Choose **Auto-resume once** for a single stop, or open **Delay & message** to review the full message and change this reservation. **Skip this stop** withdraws a reservation before dispatch and keeps this interruption paused until you schedule it again. A quota card reaching zero alone never schedules a message.

Open **Auto-resume off** on a project card to enable ongoing recovery across its workspaces. Select any already paused tasks you also want to schedule, then save. Each new quota interruption can trigger one message to its original session. The feature starts off for every project.

**Resume settings** beside Active projects opens a dialog that includes idle projects. Its count shows how many projects have ongoing recovery enabled. Search by project name or ID, filter by enabled status, and browse six projects per page. Enabled projects appear first. Select one to edit its rule. Returning to the list keeps the search and page.

Project defaults apply to new reservations. Edit an existing reservation on its task. Turning off a project cancels pending reservations created by its rule and keeps manual reservations. Delay presets are 0, 10, 30 and 60 minutes. You can enter any whole number from 0 to 1440. The delay starts at reset, or when availability is verified if no reset time is known. Setting a new delay after reset starts the wait from that edit. Repeated automatic attempts on one session are at least five minutes apart.

Custom messages replace the entire default message and can restart tool use under the original permissions. **Restore default** brings back the following text before you save.

> Continue the unfinished task interrupted by the usage limit. Check what has already completed, avoid repeating side effects and keep the original instructions and permission requirements.

AgentTower checks recent top-level sessions for an explicit usage limit in a failure or the final timeline item. This includes `better-paseo-antigravity`. It looks back 24 hours for new stops and leaves closed, archived, active and approval-blocked tasks alone. If a reset time is available, it waits for that time and checks the matching native windows for any remaining blocks. Otherwise it waits for a fresh Paseo usage report with positive remaining quota in the matching windows. A missing or ambiguous report can leave a task waiting. Check the original session if the provider reports no usable time or usage data.

Detection depends on the reported stop and provider. For example, a Claude session routed through MiniMax can resume from a recognized timed stop. Without a reset time, a separate MiniMax usage card cannot confirm availability for a session reported to Paseo as Claude. Subagents are never resumed independently.

The daemon checks reservations every 30 seconds while awake. Reopen AgentTower after a daemon restart to reattach the scheduler, or let a turn finish on that host. Reservations expire after eight days plus their delay. A new user message, changed workspace, model or provider, or an approval request invalidates a reservation. An idle runtime can disappear while a reservation waits. AgentTower keeps the reservation if only the temporary usage scope disappears, and checks the original session and any known scope again before sending. It never retries unconfirmed sends or reactivates skipped reservations automatically.

The host stores project rules, custom messages (up to 2000 characters), reservation IDs, a one-way request fingerprint, times and delivery state in `plugin-data/agent-tower/resumes.json`. Custom messages are visible to users of the host. Keep secrets out of them. When present, the local Usage Auto Resume v1 jobs file is checked read-only for matching agent IDs. Manage those tasks in the original plugin. The plugins have no shared transactional lock, so avoid scheduling the same task in both. No external plugin or new account credentials are required.

### Routes and quotas

The **Magpie** switch is optional. When enabled, a row links a gateway request to an agent only when the full session ID matches uniquely. It shows the responding provider, model version where known, request state and measured or estimated token counts. When the last routing attempt uniquely identifies an email account, the row shows the part before the @ sign. The eye button on subscription cards also hides these names in orchestration. Motion travels toward the model during a request and back toward the agent during a reply. With Magpie disabled, AgentTower remains compatible with Paseo's native activity, configured models and other routing tools. The animation describes request direction and completion state. It does not control or delay the task.

**Subscription quota** shows the account name when provided, plus plan, remaining quota and reset time. Email addresses are shortened to the part before `@`. Turn off **Show account names** for anonymous account aliases. Choose the source above the quota cards or in **Settings → Plugins → AgentTower**.

Windows are sorted from shortest to longest within each model group, including **5h** before **7d** for Antigravity. The eye button in the quota header hides or shows account names. **Refresh quotas** requests the current data immediately and bypasses AgentTower's feed caches. Automatic refresh runs every 30 seconds by default and can be adjusted in Advanced settings. The Paseo host can still return cached provider data. Check the timestamp on each card.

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
