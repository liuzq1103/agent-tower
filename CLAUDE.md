# AgentTower development

`agent-tower` is a standalone Paseo plugin with a single project-scoped Active screen. The sidebar and global command open that screen. It reads existing project, agent and orchestration metadata from Paseo and can opt into loopback Magpie route matching.

Run `npm run typecheck` and `npm test` before `paseo plugin reload agent-tower`. The updated bundle loads from this checkout on reload.

`index.client.tsx` registers the Active screen. `index.server.ts` registers host settings and the read-only routing RPC. Server code uses types from the plugin SDK, client UI uses React Native primitives, and shared modules stay runtime-independent. Add new UI messages to every locale in `shared/messages.ts`.

Keep the Paseo agent labels and exact-session matching compatible with existing sessions. The plugin has its own runtime ID and can coexist with the upstream team plugin.
