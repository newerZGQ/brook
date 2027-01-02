---
title: Codex SDK worker setup
source: docs/README-FULL.md#codex-sdk-worker-setup
---

# Codex SDK worker setup

Codex support is built in (`@brook/adapter-codex`) and uses the official
`@openai/codex-sdk`. Codex runs as a per-attempt SDK thread directly in the agent
workspace with `workspace-write`, no network, no web search, and no approval prompts.
Workspace files are read and written in place; `records/` is read-only. Configured
Read/write `context.paths` are passed to the thread as `--add-dir` directories. An
Agent's selected MCP servers are added per attempt: stdio servers go through a small
launcher that passes only the mapped environment variables, and HTTP credential headers use
Codex `env_http_headers` backed by process variables set for that attempt. Codex applies
the explicit tool list through `enabled_tools`.

```yaml
agentRuntimes:
  codex:
    adapter: "builtin:codex"
    options:
      sandboxMode: "workspace-write"
      # Optional model used when an agent or conversation leaves model blank.
      defaultModel: "gpt-6.2-sol"
```

An agent configures Codex directly:

```yaml
ai:
  agent: codex
  model: "gpt-5-codex"
  reasoningEffort: "high"
  prompt: "..."
```

Credentials stay in the deployment layer: the adapter passes a filtered environment
(including `CODEX_HOME`, `CODEX_API_KEY`/`OPENAI_API_KEY`, and `OPENAI_BASE_URL` when
set) and never copies credentials into project files. The Settings page can also store a
Codex API key/base URL in `config.yaml`; stored secrets are never returned by the API. A
stored API key is shown as `********`: entering a new value replaces it, and clearing the
field and saving removes the stored key. The shared environment and DSH credential files are
not modified by that removal. Use
`deploy/config.codex.example.yaml` as a starting point. Each workflow agent or reusable agent selects its
agent runtime directly, so one workflow can mix DSH-backed and Codex-backed agents (for
example a Codex agent for implementation and a DSH agent for specification drafts). Existing
projects whose workflow copies still contain legacy profile ids continue to resolve through
`agentProfiles` when no runtime with that id exists.
