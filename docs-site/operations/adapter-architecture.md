---
title: Agent adapter architecture
source: docs/README-FULL.md#agent-adapter-architecture
---

# Agent adapter architecture

The product core only knows the adapter SPI in `@brook/agent-runtime` and the generic
`agentRuntimes` configuration; legacy `agentProfiles` entries are still accepted as
compatibility aliases for old project workflow copies:

```text
core (workflow, scheduler, storage)
  └─ AgentAdapter  (kind + createRuntime(config))
       ├─ @brook/adapter-fake
       ├─ @brook/adapter-dsh  → @deepseek-ai/dsh-sdk-client + worker profile plugin
       └─ @brook/adapter-codex → @openai/codex-sdk + bundled MCP question server
```

Each SDK adapter exports one `adapter` manifest and keeps its own pieces in
`packages/adapters/<sdk>/src/`:

- `config.ts` — deployment option types;
- `binary.ts` / `env.ts` — SDK executable and child environment;
- `prompt.ts` — SDK-specific prompt rendering using `@brook/agent-adapter-kit`;
- `runtime.ts` — attempt lifecycle, health and result mapping;
- SDK-specific artifacts (for example `dsh/src/profile.ts` and `codex/src/mcp/`).

`@brook/agent-adapter-kit` holds SDK-independent prompt sections, environment filtering,
and health-cache helpers. The server loads adapters through one
`AgentAdapterCatalog` (adapter id → adapter package), so adding an SDK does not touch
core state, workflows, or the scheduler.
