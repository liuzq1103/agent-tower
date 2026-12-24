# AgentTower

AgentTower is a standalone Paseo plugin for reviewing tool requests and monitoring active agents, model routes and subscription quotas across projects.

![AgentTower dashboard with example token usage, quota, connections and three active projects](images/active.png)

## Use

Open **AgentTower** in the Paseo sidebar or Command Center. The top row summarizes today’s local tokens, the lowest remaining subscription quota and optional AI connections. Select a metric to open its details. Select it again to close it, or choose a different metric to switch panels.

Active projects appear just below the summary with their diagrams expanded. The grid uses the width left after the sidebar and page margins. Two cards fit at 588 px and three at 888 px. A narrower panel uses one column. Active work is grouped under the Paseo agent that started the branch, including when that agent is idle.

On narrow screens, tap the search icon to find a session. Open the quota summary and swipe horizontally to browse subscription cards. **Project tools** groups recovery settings, recent sessions and read approvals. The Magpie switch is also available under Advanced settings.

**All hosts** combines active sessions from the current host, online hosts connected in the Paseo app and enabled online hosts registered with the current daemon. A direct connection takes priority when both lists contain the same server. Remote hosts only need to provide Paseo session data. Select a host to narrow the list, or search by host name. Settings can hide hosts that are rarely used, such as another household PC. Offline hosts keep a status label and their sessions return on reconnection.

Each project card shows its host when several hosts are configured. Opening sessions, previewing replies and reviewing tools use the card's host. The approval visibility setting for this screen applies to all cards. Subscription quotas, Magpie calls, quota stops and resume settings apply only to the host running this screen.

**Needs review** appears inside each task or subtask with pending requests. For provider-managed subtasks, AgentTower uses an explicit subagent ID to match a running child. Unmatched requests stay with the owning session. Long requests start with a four-line preview. **Allow once** and **Deny** are available directly from the preview and apply to the entire request. Choose **Review full request** to inspect all details. This includes Better Paseo Antigravity commands with recognized single-use actions.

AgentTower refreshes the owning session and checks that the same turn, request and options are pending before sending a decision. It never applies suggested permission rules. Use **Open session** for questions, plans, ambiguous choices, missing or oversized details, sensitive requests or uncertain delivery.

Requests can show commands, file contents and paths. Detection of sensitive values is best effort. Turn off **Show approval requests and decisions** in AgentTower settings to hide these details and buttons before sharing your screen. Each decision goes to the Paseo session that requested it. Magpie is optional.

Use **Awaiting** to find tasks with pending requests. **All**, **Working** and search by project, agent, provider or model also filter the requests with their tasks. **This turn** measures time since the reported start of the current turn, including time waiting for input.

Working sessions, permission requests and recognized quota stops keep a project visible. Other stopped errors drop out of Active. A successful response can remain visible for eight seconds. Old gateway requests cannot keep a stopped session active.

Codex MCP confirmations with an empty form show **Allow once** and **Deny** even when Codex also offers session and permanent grants. AgentTower never selects those broader grants. Open the original session for forms with fields, links or ambiguous options.

### Auto-allow reads by project

Open **Auto-allow reads** beside **Resume settings** and search for a project. File reads and Paseo progress checks have separate switches. Both start off and each change saves immediately. The count includes each enabled project once. The server handles new requests while the dashboard is closed. Hiding review controls does not change these settings or approve existing requests.

File access covers individual Claude `Read` or Better Paseo Antigravity `view_file` requests for regular files in the session's workspace. Progress access covers only Codex `paseo.progress_show` confirmations for the same thread. Existing file grants do not enable progress access. AgentTower checks the project, turn, request and current setting before each one-time response. Commands (including `ctx_execute`), writes, other MCP tools, links, hidden paths and likely credential files stay manual. Filename checks cannot detect every secret. Enable these options only for trusted workspaces.

### Find a recent session

**Recent sessions** shows idle and closed persistent main sessions with activity in the last seven days on this host. Search by project, title or model. The timestamp shows the last activity. Paseo can release idle runtimes and does not report the precise reason or time of closure in the snapshot. Idle sessions with a verified quota stop use the separate quota controls.

Open the session to check previous work, especially after a cancellation or rewind. **Continue manually** lets you edit a message before **Send and continue** sends it once under the original permissions. This may restart tools. A pending reservation must be cancelled first. Check the original session if delivery is uncertain. The plugin records a fingerprint and delivery status locally and does not save the manual message in its reservation file.

### Resume a paused task

Use **Quota paused** to find affected tasks. Choose **Auto-resume once** for a single stop, or open **Delay & message** to review the full message and change this reservation. **Skip this stop** withdraws a reservation before dispatch and keeps this interruption paused until you schedule it again. A quota card reaching zero alone never schedules a message.

Open **Auto-resume off** on a project card to enable ongoing recovery across its workspaces. Select any already paused tasks you also want to schedule, then save. Each new quota interruption can trigger one message to its original session. The feature starts off for every project.

**Resume settings** beside Active projects opens a dialog that includes idle projects. Its count shows how many projects have ongoing recovery enabled. Search by project name or ID, filter by enabled status, and browse six projects per page. Enabled projects appear first. Select one to edit its rule. Returning to the list keeps the search and page.

Project defaults apply to new reservations. Edit an existing reservation on its task. Turning off a project cancels pending reservations created by its rule and keeps manual reservations. Delay presets are 0, 10, 30 and 60 minutes. You can enter any whole number from 0 to 1440. The delay starts at reset, or when availability is verified if no reset time is known. Setting a new delay after reset starts the wait from that edit. Repeated automatic attempts on one session are at least five minutes apart.

Custom messages replace the entire default message and can restart tool use under the original permissions. **Restore default** brings back the following text before you save.

> Continue the unfinished task interrupted by the usage limit. Check what has already completed, avoid repeating side effects and keep the original instructions and permission requirements.

AgentTower checks recent top-level sessions for an explicit usage limit in a failure or the final timeline item. This includes `better-paseo-antigravity`. It looks back 24 hours for new stops and leaves closed, archived, active and approval-blocked tasks alone. If a reset time is available, it waits for that time and checks the matching native windows for any remaining blocks. Otherwise it waits for a fresh Paseo usage report with positive remaining quota in the matching windows. A missing or ambiguous report can leave a task waiting. Check the original session if the provider reports no usable time or usage data.

Detection depends on the reported stop and provider. For example, a Claude session routed through MiniMax can resume from a recognized timed stop. Without a reset time, a separate MiniMax usage card cannot confirm availability for a session reported to Paseo as Claude. Subagents are never resumed independently.

The daemon checks reservations every 30 seconds while awake. Reopen AgentTower after a daemon restart to reattach the scheduler, or let a turn finish on that host. Reservations expire after eight days plus their delay. A new user message, changed workspace, model or provider, or an approval request invalidates a reservation. A temporary usage scope can disappear during idle collection. If Paseo also marks the session closed, an existing idle reservation can proceed only when the original persistent session, activity timestamp and final quota notice still match. A closed session never creates a new automatic reservation. AgentTower never retries unconfirmed sends or reactivates skipped reservations automatically.

The host stores project rules, custom messages (up to 2000 characters), reservation IDs, a one-way request fingerprint, times and delivery state in `plugin-data/agent-tower/resumes.json`. Custom messages are visible to users of the host. Keep secrets out of them. When present, the local Usage Auto Resume v1 jobs file is checked read-only for matching agent IDs. Manage those tasks in the original plugin. The plugins have no shared transactional lock, so avoid scheduling the same task in both. No external plugin or new account credentials are required.

### Routes and quotas

### Understand an agent's route

Open **Route details** on an activity row. Paseo provides agents, delegation and session models without Magpie. AgentTower prefers the matching runtime model over the configured model. A provider-managed child with no model of its own shows **Model unknown**. A runtime model can still refer to a gateway alias.

The optional **Magpie** switch links a request to an agent only when the full session ID matches uniquely. **Target model** identifies an attempted destination. **Served model** requires a reported response model. The row shows request state and measured or estimated token counts. When the last attempt uniquely identifies an email account, the row shows the part before the @ sign. The eye button on subscription cards also hides these names in orchestration.

A moving dot indicates a working agent, including between calls. With live gateway data it travels toward the model during a request and back during a reply. Completed responses can briefly remain on screen while the agent keeps working. Waiting tasks stay still. System reduced motion and the animation setting take precedence.

### Optional AI proxy nodes

Enable **Show AI proxy nodes** in AgentTower settings and save the Mihomo / FlClash External Controller port (default 9090). No browser extension or Magpie installation is required. This starts disabled. While the local dashboard is visible, the server reads `/connections` every five seconds and caches the `/proxies` catalog for 30 seconds. For missing subscription nodes it also checks `/providers/proxies`. These are GET requests to `127.0.0.1` with redirects disabled.

The **Connections** summary counts matching connections and shows up to two distinct node names and their recent latencies inline. With three or more nodes, select the summary for the full list. Services using the same node share a single entry. Select the summary to see all nodes, services, measurement times and test controls. The panel groups connections by endpoint, recognized client and node. Known browsers are excluded. For `chatgpt.com`, only connections attributed to Codex or Magpie are included. If process identification is unavailable these connections are hidden. Magpie can serve multiple clients, and a Codex process may be running as an app server. Connection counts cannot identify a particular session, terminal or model request. Other API endpoints can include connections from other applications. An empty panel does not imply direct routing. Process paths and raw connection records stay on the host.

The displayed latency comes from the most recent Mihomo health check. Samples older than 15 minutes are marked old. **Test** asks Mihomo to probe `https://www.gstatic.com/generate_204` through a single currently observed node with a five-second timeout. This measures network latency to the test endpoint. Model response times can differ. No probes run automatically. Direct, blocked and unknown routes have no test button.

For a protected controller, enter the **Mihomo secret** below the port and choose **Save**. Omit the Bearer prefix. Leave the field blank to keep an existing secret or switch on **Clear the saved secret on save** to remove it. Turning off the indicator retains the credential. A port change requires re-entering or clearing the secret.

The dedicated write RPC stores the secret in a separate plaintext file at `$PASEO_HOME/plugin-data/agent-tower/mihomo-secret.json` (default home `~/.paseo`). Protect access to that folder. The settings document and status response never contain the secret. The optional daemon environment variable `AGENT_TOWER_MIHOMO_SECRET` takes precedence and disables editing. The environment credential is pinned to `AGENT_TOWER_MIHOMO_PORT` or 9090 by default.

### Local token usage

The **Today’s tokens** total comes from local session logs on the Paseo host running AgentTower. It uses the host's calendar day, even when the project list combines several hosts. The total can differ from provider billing and excludes activity missing from those logs. Select the total to see exact input, output, cache reads, the seven-day trend and a breakdown by model. Select a bar for that day’s exact total and request count.

The dashboard requests totals once a minute while open. Turn off **Settings → General → Show local token usage** to stop these requests. The optional iPhone service can still collect usage when enabled. Both views share a scan and a local cache at `$PASEO_HOME/plugin-data/agent-tower/token-cache.json`. Opening the dashboard alone does not start a listener or upload snapshots.

### Subscription cards

By default, the summary shows the lowest remaining percentage across available, unexpired windows, including folded windows. Unknown and unlimited readings are excluded. Select the summary to open **Subscription quota**. If the lowest reading is at or below 25%, the initial view brings that card into sight without changing your order. Each card shows the account name when provided, plus plan, remaining quota and reset time. Email addresses are shortened to the part before `@`. Turn off **Show account names** for anonymous account aliases. Select the current source beside the heading to change it or in **Settings → Plugins → AgentTower**.

Select the pin on a card to keep that subscription in the top row. For cards with several windows, choose **Lowest** or a period such as **5h** or **7d** under **Show on dashboard**. The selection survives restarts, renaming and reordering. If the selected reading expires or disappears, the summary waits for it to return. Select the pin again or choose **Show lowest quota** to resume automatic selection. This setting is independent of the small iPhone widget.

Windows are sorted from shortest to longest within each model group, including **5h** before **7d** for Antigravity. The eye button in the quota header hides or shows account names. **Refresh quotas** requests the current data immediately and bypasses AgentTower's feed caches. Automatic refresh runs every 30 seconds by default and can be adjusted in Advanced settings. The Paseo host can still return cached provider data. Check the timestamp on each card.

- **Automatic merge** reads Paseo and, if live Magpie routing is enabled, Magpie. It merges matching accounts or one unambiguous matching subscription window. Two anonymous MiniMax readings can differ in percentage when their periods and reset times match uniquely. A MiniMax `Interval` can match a 4-hour or 5-hour reading when the scope matches and reset times are within one minute. General and video quotas stay separate. The usable, unexpired reading wins per window, followed by the newer reading and then Paseo if timestamps tie. Unique windows, balances and separate accounts are retained. A configured external feed is displayed alongside these sources.
- **Paseo only** reads subscriptions from the current Paseo host.
- **Magpie only** reads subscriptions from the configured Magpie port. The live routing switch can be off.
- **Paseo + Magpie separately** shows both sets of cards for comparison.
- **External only** reads the URL set under Advanced settings.

Choose **Edit cards** beside Subscription quota, enter display names, move cards with the arrows and select **Save**. Clear a name to use its default. **Restore defaults** resets the visible cards before saving. Cards initially show up to two windows. Use **Show all** to inspect additional windows and **Show less** to collapse them. Indistinguishable anonymous subscriptions from the same provider and source follow their reporting order.

AgentTower settings are saved per Paseo host. Card preferences use opaque identifiers and a random salt. Custom names remain visible when account names are hidden. Set the interface to follow Paseo, use English or use Simplified Chinese. The animation follows system reduced-motion preferences and can also be disabled in AgentTower. Advanced settings control the Magpie loopback port, live-route refresh interval and external quota URL.

## iPhone widget

Select **iPhone** in the dashboard header, open **Settings → Plugins → AgentTower → iPhone widget**, or search for the widget in the Command Center. The service starts off. **Pairing and devices** manages connections, Scriptable installation and device access. **Display** controls the layout. Choose **Preview** beside the small widget selector to see its current values.

New setups use **Follow dashboard**. Select **Edit on dashboard** to open the quota panel and change the source, order or custom labels. The phone receives those labels and omits account names. Avoid using personal information in custom labels. Choose **Custom layout** for separate card selection, order, labels or private feeds. Check the cards to include, drag or use the arrows to reorder, and select the pencil to rename a card or copy its parameter ID. These rows show configuration only. If every selected card is offline, the widget waits for one to return. You can select another card at any time. Switching between modes preserves the independent layout. Existing built-in configurations with custom cards, feeds or scheduled cloud sync retain their independent settings.

If you already run **iPhone Token Widget**, disable that plugin before enabling the built-in service. Both use port 8792 by default. AgentTower keeps its own settings and device records, so pair again and re-enter any optional feed or cloud credentials. You can switch back by disabling the built-in service and re-enabling the standalone plugin. No files are migrated or removed.

1. Enable the widget on the host that has your coding sessions. Choose Tailscale, a trusted private LAN or a custom HTTPS reverse proxy. Tailscale is the default. The custom proxy forwards to loopback. LAN traffic uses plain HTTP.
2. Install Scriptable on the iPhone. Copy the configured **UsageWidget.js** from the widget page into a script named **UsageWidget** and run it once. For QR setup, also install **SetupUsageWidget.js** as **SetupUsageWidget** and follow the pairing page. Refresh an expired pairing code before scanning. Add a Scriptable widget to the Home Screen and select **UsageWidget**.
3. In **Display**, choose used or remaining percentages, pin a small-widget card and set the refresh cadence. iOS controls actual refresh times. Open **Advanced** for the widget language and port. A custom layout also supports separate external feeds and credentials. Revoke lost devices from the pairing page.

When enabled, the service reads Paseo usage and scans local coding session files for token totals and model activity. It saves cached totals, device token hashes and any configured feed or cloud credentials in the `iphone-widget/` subdirectory of `$PASEO_HOME/plugin-data/agent-tower/` (default home `~/.paseo`). Credentials are stored in plaintext on the host. Treat pairing links, QR codes and configured scripts as private.

For optional cloud sync, explicitly enable **Scheduled Push** to send usage snapshots to a GitHub secret Gist or HTTPS webhook. Snapshots remove account fields and host names but may retain custom labels, model names and usage totals. Anyone with a secret Gist link can read it. Cloud QR codes and configured scripts can include a GitHub token or webhook credentials. Use a dedicated token or a separate read-only webhook credential. Turning the widget off stops its listener and scheduled work and retains its configuration.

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
