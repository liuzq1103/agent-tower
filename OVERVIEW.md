# AgentTower

AgentTower brings tool approvals, active projects, agent routing and subscription quotas together on one Paseo screen.

- Review requests inside each active task or subtask. Allow once or deny an operation directly on its card, including supported Better Paseo Antigravity commands. Questions, plans and ambiguous choices open in the original session.
- Filter working and waiting agents, search by project, agent or model, and see elapsed time for turns with a known start.
- Subscription cards show the account, source, remaining percentage and reset time. Use Edit cards to rename or reorder them. Automatic mode combines matching Paseo and Magpie quotas. Source selection also supports a user-configured external JSON feed.
- Active projects sit below the quotas, arranged in up to three columns. Their diagrams map working agents and permission requests to their originating agent and the available model routes. Stopped errors drop out of the view.
- The optional Magpie switch adds live gateway calls matched by full session ID. AgentTower shows the request state, the serving model where known, and measured or estimated tokens. A return animation marks observed completions.
- Opening a reply preview reads a short assistant excerpt from the corresponding Paseo session.

AgentTower requires Paseo 0.13.0 or later. Paseo supplies project, workspace, agent, timeline and subscription data by default. Magpie is off by default. Optional requests use the host's loopback gateway or the configured HTTPS or loopback quota feed. These requests use GET without credentials or redirects.

Inline review is enabled by default and can display commands, paths and file contents. Turn it off in host settings before sharing your screen. AgentTower checks the current request before sending a decision to the selected Paseo host. It does not save permission rules or forward request contents to quota services.

Settings are saved per Paseo host and include language, account visibility, card names and order, animation, the Magpie loopback port and route refresh interval, and the external feed URL. Custom card names remain visible when account names are hidden.
