// Paseo's Codex MCP confirmation has a dismiss action, two optional
// persistent choices and a single-request allow action.
export const codexProgress = {
  id: "req", provider: "codex", kind: "tool", name: "paseo.progress_show",
  title: "MCP approval: paseo", description: 'Allow the paseo MCP server to run tool "progress_show"?',
  input: { mode: "form", requestedSchema: { type: "object" }, url: null },
  mcp: { server: "paseo", tool: "progress_show" },
  metadata: { serverName: "paseo", turnId: "t", threadId: "thread", elicitationId: "call" },
  actions: [
    { id: "deny", label: "Deny", behavior: "deny", intent: "dismiss" },
    { id: "mcp_persist_session", label: "Allow for this session", behavior: "allow" },
    { id: "mcp_persist_always", label: "Always allow", behavior: "allow" },
    { id: "allow_once", label: "Allow once", behavior: "allow" },
  ],
};
