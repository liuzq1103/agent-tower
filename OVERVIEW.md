# AgentTower

AgentTower brings tool approvals, active projects, agent routing and subscription quotas together on one Paseo screen.

- View active sessions across connected Paseo hosts and enabled remote hosts registered with the daemon. Filter by host or search by name, then hide rarely used hosts in settings. Each project keeps its own host for session navigation, reply previews and approvals. Quotas, Magpie and automatic recovery use the host running AgentTower.
- Review requests inside each task or subtask. Allow once or deny directly from a long request's preview, or expand it to inspect the full details. Questions, plans and ambiguous choices open in the original session.
- Find quota-paused tasks across projects, including Better Paseo Antigravity. Schedule one recovery or enable ongoing recovery per project. Customize the message, set a delay after reset or skip one interruption. Resume settings also covers idle projects.
- Filter working and waiting agents, search by project, agent or model, and see elapsed time for turns with a known start.
- Subscription cards show the account, source, remaining percentage and reset time. Use the eye button to hide account names, Edit cards to rename or reorder them, and Refresh quotas for an immediate read. Automatic refresh is configurable. Automatic mode combines matching Paseo and Magpie quotas. Source selection also supports a user-configured external JSON feed.
- Refresh quotas on demand. Each model group shows short windows before long ones. Native readings can still reflect the host cache.
- Active projects sit below the quotas, arranged in up to three columns. Their diagrams show working agents, permission requests and quota stops. Other stopped errors drop out of the view.
- The optional Magpie switch adds live gateway calls matched by full session ID. AgentTower shows the request state, the serving model where known, and measured or estimated tokens. A return animation marks observed completions.
- Opening a reply preview reads a short assistant excerpt from the corresponding Paseo session.

AgentTower requires Paseo 0.13.0 or later. Paseo supplies project, workspace, agent, timeline and subscription data by default. Magpie is off by default. Optional requests use the host's loopback gateway or the configured HTTPS or loopback quota feed. These requests use GET without credentials or redirects.

Inline review is enabled by default and can display commands, paths and file contents. Turn it off in host settings before sharing your screen. AgentTower checks the current request before sending a decision to the selected Paseo host. It does not forward request contents to quota services.

Auto-allow is off by default. Enable it per trusted project on the current host to allow individual Claude Read and Better Paseo Antigravity view_file requests for workspace files. Only new requests qualify. Commands, writes and suspicious paths still need review. The server checks file metadata and issues single-use decisions even when the dashboard is closed. The eye button hides account names on both subscription cards and matched Magpie calls.

Auto-resume checks recent session errors and final timeline notices. It stores project rules, custom messages and reservations locally and checks the local Usage Auto Resume jobs file for existing reservations when present. The daemon must be awake. After restart, opening AgentTower or finishing a turn reconnects the scheduler. Timing depends on provider reset notices and matching native quota reports. Reservations expire after eight days plus the chosen delay.

Settings are saved per Paseo host and include language, account visibility, card names and order, animation, the Magpie loopback port and route refresh interval, and the external feed URL. Custom card names remain visible when account names are hidden.
