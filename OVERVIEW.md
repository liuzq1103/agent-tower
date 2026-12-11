# AgentTower

AgentTower provides a single read-only Active screen for monitoring agent routing and orchestration in Paseo.

- Projects are listed separately. Within each project, active agent branches retain their ancestors, with idle siblings folded and recent activity retained during a grace period.
- Cards show the configured provider and model. Selecting a card opens the corresponding Paseo session.
- The optional Magpie switch enables local route matching. AgentTower reports a Magpie route when it can uniquely match a full session ID. The gateway aggregates do not provide actual per-request model or fallback decisions.

The plugin uses Paseo project, workspace, agent and timeline data. With Magpie enabled, it reads three fixed endpoints from the configured loopback port on the Paseo host. Magpie is off by default.
