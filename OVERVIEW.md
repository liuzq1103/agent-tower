# AgentTower

AgentTower provides a single read-only Active screen for monitoring agent routing and orchestration in Paseo.

- Subscription cards show the account, source, remaining percentage and reset time. Use Edit cards to rename or reorder them. Automatic mode combines matching Paseo and Magpie quotas. Source selection also supports a user-configured external JSON feed.
- Active projects sit below the quotas, arranged in up to three columns. Their diagrams map working agents and permission requests to their originating agent and the available model routes. Stopped errors drop out of the view.
- The optional Magpie switch adds live gateway calls matched by full session ID. AgentTower shows the request state, the serving model where known, and measured or estimated tokens. A return animation marks observed completions.
- Opening a reply preview reads a short assistant excerpt from the corresponding Paseo session.

AgentTower requires Paseo 0.13.0 or later. Paseo supplies project, workspace, agent, timeline and subscription data by default. Magpie is off by default. Optional requests use the host's loopback gateway or the configured HTTPS or loopback quota feed. These requests use GET without credentials or redirects.

Settings are saved per Paseo host and include language, account visibility, card names and order, animation, the Magpie loopback port and route refresh interval, and the external feed URL. Custom card names remain visible when account names are hidden.
