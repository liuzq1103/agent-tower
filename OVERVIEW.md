# AgentTower

AgentTower provides a single read-only Active screen for monitoring agent routing and orchestration in Paseo.

- Active projects are arranged in up to three columns. Each project shows active agents and their routes. The orchestration tree opens inside the card.
- Subscription cards show the source, remaining percentage and reset time. Matching accounts or unambiguous subscription windows are merged. The freshest usable reading wins per window.
- The optional Magpie switch adds live gateway calls matched by full session ID. AgentTower shows the request state, the serving model where known, and measured or estimated tokens. A return animation marks observed completions.
- Opening a reply preview reads a short assistant excerpt from the corresponding Paseo session.

The plugin uses Paseo project, workspace, agent, timeline and subscription data. With Magpie enabled, it reads fixed endpoints from the configured loopback port on the Paseo host. Magpie is off by default.
