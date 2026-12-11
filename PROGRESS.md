# AgentTower — PROGRESS

Fork of `gyuha/paseo-agent-team` (MIT) developed locally as an independent Paseo plugin.

## Status

- [x] M0 Recon, init, feasibility gate (PASSED)
- [x] M1 Layer 1 (active filter, grace state machine, tree keep-alive, `+N idle` fold, title fix)
- [x] M2 Server aggregation engine (DataSourceAdapter, Layer 2, Layer 3 + linking)
- [x] M3 Area A UI (model/route badges, hover reasons, detail layer)
- [x] M4 Area B quota panel + linking
- [x] M5 Archive + end-to-end + history review

**Current checkpoint:** The single AgentTower screen opens with subscription quotas at the top and expanded project orchestration below. Paseo Settings holds host-specific language, animation, account visibility and data source preferences. The M0–M5 notes below record the earlier multi-page implementation.

**First step on resume:** Inspect AgentTower on a desktop with working GUI access. Check the initial diagram at one, two and three project columns, the completion animation, and the Settings link. The live routing and external quota smoke test is `tests/tower-live.e2e.test.ts`. README documents how to run it.

## Verified facts

- Repo root: `<repo-root>` = the workspace folder itself (it was empty, so cloned in place). Plugin entry: `index.server.ts`, `index.client.tsx`; code in `client/`, `server/`, `shared/`, tests in `tests/` (vitest).
- Platform: Windows, PowerShell 5.1, Node v24, git 2.46, Paseo CLI 0.20.3 at final verification. Paseo bundles TypeScript on plugin reload.
- License: MIT (fork allowed; keep LICENSE).
- Install: `paseo plugin install <repo-root>` → `agent-tower running`, coexisting with `paseo-agent-team running`.
- Hot reload: `paseo plugin reload agent-tower` exists and works (verified).
- Node state: agent snapshot `status` (`running`/`idle`/`closed`/`error`) plus `pendingPermissions`/`requiresAttention` → upstream `agentActivity()` already yields working / awaiting / idle.
- Usage in snapshots: `lastUsage` = `{inputTokens, cachedInputTokens, outputTokens, totalCostUsd, contextWindowMaxTokens, contextWindowUsedTokens}` (all optional).
- Layer 2 source: `paseo.providers.listUsage()` → `{fetchedAt, providers:[{providerId, displayName, status, planLabel, windows:[{id,label,shortLabel,usedPct,remainingPct,resetsAt,runsOutAt,tone}], balances?, error?}]}`. Daemon-provided; no credential files touched by the plugin.
- Server SDK: `server.handle(rpc, handler(input, {paseo}))`, `registerSettings({id, scope:"host", version, schema})`. Server must not import `@getpaseo/client` (types derived from `PluginHandlerContext`).
- Magpie: config at `~/.config/magpie/settings.json` exists but contains **no host/port field** → default `127.0.0.1:3425`. Probed without any credential:
  - `GET /api/hello` 200 `{name, version}` (online check)
  - `GET /v1/models` 200 `{data:[{id, display_name, owned_by, type, context_window, …}]}` (model set; all `type: model`, no group entries seen)
  - `GET /v1/magpie/quotas[?kept=1]` 200 `{data:[{provider, name, kind, plan, user, windows:[{name, used, remaining, resetsAt}], readAt, lastServedAt}]}` (`user` stays server-side; the UI receives a pseudonym that is stable for the plugin process)
  - `GET /v1/magpie/usage` 200 aggregate stats incl. `sessions[{id, agent, calls, errors, retried, …}]`, `models[]`, `accounts[]`.
  - `/api/quotas?kept=1` → 404 (assumption was wrong; real path is `/v1/magpie/quotas`).
  - No auth required for the above on this machine.

## Unverified assumptions

| # | Assumption | Status |
|---|---|---|
| A1 | Magpie exposes per-request routing decisions (fallback vs cache-sticky, reason) | Not found among probed endpoints; treat as unavailable unless discovered |
| A2 | Magpie routing groups appear in `/v1/models` | Not observed (no groups configured locally) |
| A3 | Magpie usage `sessions[].id` matches Paseo agent/provider session ids | Verified for exact, unique matches on the local host |
| A4 | `paseo plugin reload` | Verified ✔ |

## Modified files

- `paseo-plugin.json`, `package.json`: id `agent-tower`, name "Agent Tower".
- `shared/rpc.ts`: RPC names prefixed `tower.`; `index.client.tsx`, `client/TeamScreen.tsx`: panel/screen/sidebar ids prefixed `tower-`; `shared/messages.ts`: dashboard title.
- Removed upstream author tool hook configs (`.codex/hooks.json`, `.cursor/hooks.json`, `.gemini/settings.json`, `.grok/hooks/impeccable.json`) — they contained the upstream author's absolute home paths and would run foreign hooks.
- Added `scripts/scan-staged.mjs` (+ `.githooks/pre-commit`, `core.hooksPath=.githooks`), `scripts/probe-magpie.mjs` (shape-only prober), `scripts/isolate-ids.mjs`.

## Design decisions

- **Plugin id**: the brief names both "Agent Tower" and `agent-team-enhanced`; chose id `agent-tower` / display name "Agent Tower" (matches workspace name). Changing later = edit `paseo-plugin.json` only.
- Agent label `workspace-agents` kept unchanged on purpose: it tags team agents, not plugin storage, and both plugins must recognise the same team agents.
- Tag `upstream-base` marks the fork point; `scan-staged.mjs --history` scans only commits after it (upstream history is third-party and cannot be rewritten).

## Execution notes

- 2026-12-09: Single model throughout; no sub-agents.
- M1: Both dashboard entry points default to Active. A five-minute grace period starts at the observed transition to idle. Opened idle branches retain their original order. Prompt-based title hints are clipped client-side and kept in memory for the lifetime of the displayed card query. Timeline pagination is bounded and uses the other title fallbacks when the beginning is unavailable.
- M2: Native provider quota is always available as a source. Optional Magpie uses only the configured IPv4 loopback port and four verified GET endpoints. The adapter uses short timeouts, a bounded response body and a 30-second single-flight cache. Session counters link only through a unique full ID match, and no account or provider session identifiers leave the server. Claude MiniMax completed a read-only design review.
- M3: Both dashboard entry points display route evidence beside configured models. Hover and expandable details distinguish last-turn Paseo data from cumulative Magpie session data. Routing groups appear only when explicitly typed by the catalog. No actual model, fallback or cache-sticky reason is inferred from separate aggregates.
- M4: Host settings expose a five-to-ten-minute grace period, opt-in Magpie integration and a loopback port. The quota panel displays native windows and balances, anonymous Magpie quota accounts and linked Magpie sessions. Card-to-panel links select the correct source, and panel selections highlight matching cards and can open their native sessions.
- M5: End & archive requires confirmation and an inactive session. Paseo unloads the live agent on archive and clears its last-turn usage fields. Agent Tower writes the two numeric counts to a versioned Paseo timeline item before archiving, then joins them with native archive metadata in the history view. Historic sessions without a saved count remain readable.
- M5 verification: 514 default tests passed. The two live smoke tests checked zero gateway connections with the integration off, native usage with an unreachable integration, live sanitized quota and full-ID matches with the integration on, restoration of host settings and archive idempotence with non-null token counts. The local Magpie service and its settings were left alone. The desktop UI could not be inspected because the Windows computer-use pipe was unavailable.
- 2026-12-11 scope correction: AgentTower now has one Active route from both sidebar and Command Center. It groups native Paseo sessions by project, shows active trees and configured models, and optionally overlays exact Magpie route matches. The installed client package exposes exactly one screen. Team management, quotas and archive UI and RPCs are no longer registered. The runtime ID remains `agent-tower` to reuse the existing installation and host preferences.
- Scope correction verification: TypeScript, local reload and 519 tests passed, including the installed client catalog, both routing modes and rejection of the retired RPCs. The Windows desktop inspection was blocked by the unavailable computer-use pipe.
- Dashboard refinement: Only projects with a working or awaiting agent or subagent are shown. The subscription strip reads Paseo usage sources and supplements them with optional loopback Magpie subscription and plan windows. Quota cards distinguish sources, hide full account identities and mark readings past their reset time. The presentation was informed by the quota handling in the local iPhone Token Widget project.
- Live request refinement: The gateway root advertises `/v1/magpie/trace`, which confirmed full-ID matches and current request states. Projects use measured-width columns and per-agent call rows, with an optional orchestration tree. Confirmed duplicate subscription windows are merged without dropping unrelated accounts or specialized windows.
- Live request verification: TypeScript, plugin reload, 529 tests and a read of the installed RPC passed. The local subscriptions merged the Codex and MiniMax duplicates, and the call feed returned in-flight and completed requests. Desktop visual inspection remained blocked by the unavailable Windows computer-use connection.
- Orchestration and settings refinement: Active project diagrams open expanded. They use horizontal root and route lanes on wide cards, stacked lanes on narrow cards, and moving indicators inspired by the React Flow edge examples. Quota source selection supports automatic, Paseo, Magpie, separate Paseo and Magpie, and external. Short account names can be hidden. The external JSON adapter follows the feed conventions from the local iPhone Token Widget project and can read data from a compatible CC Switch bridge.
- Verification: TypeScript, local plugin reload and 532 tests passed, including the installed bundle catalog, both routing modes, local ChatGPT account labels, and an external loopback JSON feed. The test restored AgentTower host settings. The desktop automation pipe was unavailable, so visual verification remains open.
