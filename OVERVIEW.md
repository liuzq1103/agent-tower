# AgentTower

AgentTower provides a single read-only Active screen for monitoring agent routing and orchestration in Paseo.

- Projects with working or awaiting sessions are listed separately. Active branches retain their ancestors, and idle siblings can be expanded.
- Subscription cards show the data source, remaining percentage and reset time. Sources registered with Paseo appear by default. The optional Magpie feed adds subscriptions and plan windows.
- Cards show the configured provider and model. Selecting a card opens the corresponding Paseo session.
- The optional Magpie switch enables local route matching. AgentTower reports a Magpie route when it can uniquely match a full session ID. The gateway aggregates do not provide actual per-request model or fallback decisions.

The plugin uses Paseo project, workspace, agent, timeline and subscription data. With Magpie enabled, it reads fixed endpoints from the configured loopback port on the Paseo host. Magpie is off by default.
