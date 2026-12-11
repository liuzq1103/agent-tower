# AgentTower

AgentTower provides a single read-only Active screen for monitoring agent routing and orchestration in Paseo.

- The dashboard opens on animated orchestration diagrams, with active projects arranged in up to three columns. Each card maps active branches to their originating agent and the available model routes.
- Subscription cards show the account, source, remaining percentage and reset time. Automatic mode combines matching Paseo and Magpie quotas. Source selection also supports a user-configured external JSON feed.
- The optional Magpie switch adds live gateway calls matched by full session ID. AgentTower shows the request state, the serving model where known, and measured or estimated tokens. A return animation marks observed completions.
- Opening a reply preview reads a short assistant excerpt from the corresponding Paseo session.

Settings are saved per Paseo host and include language, account visibility, animation, the Magpie loopback port and route refresh interval, and an external quota feed URL. Paseo supplies project, workspace, agent, timeline and subscription data by default. Magpie is off by default.
