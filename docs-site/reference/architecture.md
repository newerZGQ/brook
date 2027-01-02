---
title: Architecture
source: docs/README-FULL.md#architecture
---

# Architecture

```text
apps/
  server/                  Fastify API, SSE, Attempt Tool API, Agent conversation manager/MCP
                           bridge, coordinator/worker roles
  web/                     React + Vite SPA (English-first)
packages/
  contracts/               Zod schemas and shared types (workflows, agents, state, events, API)
  core/                    Agent, workflow, blueprint, skill, and MCP libraries and validation, state machine,
                           ProjectActor, journal, projections, scheduler, worker manager, Attempt Tool API
                           tools, files
  agent-runtime/           AgentRuntime + conversation SPI, protocol version, registry
  agent-adapter-kit/       Shared adapter helpers: prompt sections, env allowlists, MCP probe/preflight, health cache
  adapters/
    fake/                  Deterministic fake agent for development/tests
    dsh/                   DSH SDK adapter (@deepseek-ai/dsh-sdk-client) + worker/chat profiles
    codex/                 Codex SDK adapter (@openai/codex-sdk) + bundled MCP question server
                           and conversation MCP/tool configuration
    dsh-worker-plugin/     DSH profile plugin exposing workflow_* tools and workflow_ask_user
deploy/
  adapters/dsh/            Optional worker-profile pre-provision/verification script
  config.dsh.example.yaml  Example DSH deployment binding
  config.codex.example.yaml Example Codex deployment binding
e2e/                       Playwright specs (browser binary is a separate install)
```

Core rules implemented:

- Five agent states: `not_run`, `running`, `paused`, `passed`, `failed` (`paused` means the
  project was paused — a paused agent is not failed); `round` is a separate numeric field;
  `running` agents have a `phase`.
- The single recovery action is `retry(agentId, note?)`. It resets the target and every
  reachable descendant that has run, aborts their active attempts, leaves not-yet-run
  descendants alone, and re-executes through normal dependency gating. Parallel branches
  outside the target subtree are untouched. A manual retry clears human decision locks and
  coordinator budgets for affected agents.
- `Reject` fails the agent with reason `rejected` and does not advance downstream agents.
- Each workflow has one workflow-level coordinator, not a DAG agent. It runs automatically
  when any agent enters `failed` and, within its per-agent call budget, may retry an eligible
  target in its segment or take no action. Per-agent budgets default to three coordinator calls
  and reset on pass or owner retry.
  Human Reject, Stop agent, and Cancel waiting lock that agent and its ancestors from
  coordinator retries until the owner retries manually.
- There are no automatic agent attempt retries and no max-rounds limit. Timeout, automation
  failure, and restart loss fail the agent after its single attempt for that round.
- Attempts read and write workspace files directly; a failed attempt can leave partial
  changes. After AI/script automation succeeds, Brook checks that every declared output
  exists and fails the agent with `missing_outputs` when one is absent.
- The service is the only writer of `progress/`; owner API, AI completion, watcher input
  unlocks, and recovery run through one serial `ProjectActor` per project. Mutations use
  agent/project/workflow revisions for optimistic concurrency.
- Every state change is journaled (`progress/runtime/journal/`), appended to
  `progress/events.jsonl` with a sequence number (deduplicated on replay), and written
  atomically. Startup replays unfinished journals, rebuilds inbox and record projections,
  and treats interrupted attempts as failed attempts (`agent_lost_on_restart`).
- Per-project AI attempts are serialized (one attempt per project); the global cap is
  `ai.concurrency` (default 1), editable in **Settings** and applied to the running
  coordinator without a restart.
- File edits never pass/fail/retry an agent. Workspace edits remain possible while an
  automation runs and may be overwritten by a successful attempt. Records are read-only
  through the API.
- Workflow, agent, blueprint, skill, and MCP libraries live in the application-level data
  directory and reference each other by id. Project creation resolves those references
  into one frozen `progress/workflow.yaml`, copies selected skills into `progress/skills/`
  and MCP definitions into `progress/mcp-servers/`, and records the workflow SHA-256;
  later library edits do not affect existing projects.
  Tampering with the copied workflow makes the project read-only (digest mismatch).
- Worker dispatch preserves the single project attempt rule. An agent waits for its named
  worker without starting an execution timeout. Remote workspace files stay in the
  worker-local project workspace instead of being returned to the coordinator.

Project layout:

```text
workspace/
  ...            # arbitrary workspace paths, including agent parameter files
  records/       # system-generated records (read-only through the API)
progress/
  project.yaml
  workflow.yaml
  loops.yaml
  skills/<skill-id>.yaml
  mcp-servers/<server-id>.yaml
  agents/<agent-id>/agent.yaml
  comments/<agent-id>.json
  inbox/inbox.json
  events.jsonl
  runtime/
    journal/
    attempts/<attempt-id>/{manifest.json,...}
    dsh/sessions/...
```

There is no `runs/`, no artifact versions, no participant/role/reviewer list, and no @mention
subsystem. Optional external notifications live in the current workspace's data directory
(`notifications/deliveries.jsonl` and `notifications/state.json`) — the `app-data` root in a
legacy single-workspace layout — and never inside a project.

The product has its own Node/TypeScript service and React SPA. DeepSeek Harness (DSH) and
OpenAI Codex are AI execution and conversation runtimes behind a versioned Agent Runtime SPI,
not the product UI or workflow engine. Both adapters use their official SDK clients
(`@deepseek-ai/dsh-sdk-client` and `@openai/codex-sdk`).
