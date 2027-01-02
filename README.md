# Brook

[![Node >=24.22.3](https://img.shields.io/badge/node-%3E%3D24.22.3-5FA04E?logo=nodedotjs&logoColor=white)](package.json)
[![pnpm 12.29.0](https://img.shields.io/badge/pnpm-12.29.0-F69220?logo=pnpm&logoColor=white)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Docs: GitHub Pages](https://img.shields.io/badge/docs-newerzgq.github.io%2Fbrook-2f6feb?logo=github&logoColor=white)](https://newerzgq.github.io/brook/)

**English** · [简体中文](./README.zh-CN.md)

Brook is a local, single-owner execution system that turns the experience an enterprise already
has into reusable, human-readable **assets** — Skills, MCP servers, Agents, Workflows and
Blueprints — and then lets workflows and multiple AI agents actually do the work. It is not a
single-prompt chat assistant: a project compiles those assets into a frozen workflow and runs it
through AI agents, deterministic scripts, file transfers and accountable human gates, for days or
weeks at a time.

## System overview

```mermaid
flowchart TB
  web["apps/web<br/>React + Vite SPA"]
  subgraph server["apps/server"]
    api["Fastify API + SSE"]
    roles["coordinator / worker roles"]
  end
  core["packages/core<br/>ProjectActor, journal, projections<br/>scheduler, workers, triggers"]
  contracts["packages/contracts<br/>Zod schemas"]
  spi["packages/agent-runtime<br/>Agent Runtime SPI"]
  kit["packages/agent-adapter-kit"]
  fake["packages/adapters/fake<br/>id = 'fake'"]
  dsh["packages/adapters/dsh<br/>id = 'dsh' + dsh-worker-plugin"]
  codex["packages/adapters/codex<br/>id = 'codex'"]
  deploy["deploy/<br/>runtime bindings, local run"]
  docs["docs/ + docs-site/<br/>documentation sources"]

  web -->|"HTTP / SSE"| api
  api --> core
  roles --> core
  core --> contracts
  core --> spi
  spi --> fake
  spi --> dsh
  spi --> codex
  dsh --> kit
  codex --> kit
  deploy -.->|"binds runtime profiles"| dsh
```

Text version: the browser SPA in `apps/web` talks HTTP/SSE to `apps/server`, which drives
`packages/core` (ProjectActor, journal, projections, scheduler, workers, triggers). `core`
depends on `packages/contracts` (Zod schemas) and on the Agent Runtime SPI in
`packages/agent-runtime`; the SPI is implemented by `packages/adapters/fake`, `…/dsh` (plus
`…/dsh-worker-plugin`) and `…/codex`, which share `packages/agent-adapter-kit`. `deploy/` binds
runtime profiles; `docs/` and `docs-site/` hold the documentation sources.

## Core features

- **Asset libraries.** Skills hold instructions, MCP servers hold external tool connections
  (stdio / Streamable HTTP, explicit per-Agent tool grants), Agents hold one step's inputs,
  outputs, string parameters, prompt, automation, runtime, model, limits and worker, Workflows
  hold agent references, edges, one coordinator and an optional loop, and Blueprints compose
  several workflows into one reusable project flow. Assets are referenced by id, never copied.
- **Projects as frozen snapshots.** Creating a project compiles the referenced assets into one
  `progress/workflow.yaml` plus skill and MCP snapshots with recorded hashes. Library edits reach
  future projects only; an existing project keeps its own frozen copy and stays auditable.
- **Pass methods and automation.** Every Agent declares a `pass_method` (`owner_submit`,
  `ai_ready`, or `review`) and may carry AI, TypeScript script, push, or pull automation; see the table in
  "Agents: states, phases, and automation" below.
- **Human gates stay human.** Owner submit and review gates hold approval; AI Agents can also
  ask the owner bounded free-text questions (`ask_user_level`), with the attempt timeout paused
  while it waits. Questions, answers and review comments live in project files.
- **Recovery by design.** One manual `retry(agentId, note?)` resets the agent and everything
  reachable downstream that has already run. A per-workflow coordinator runs automatically when
  an agent fails and decides `retry`, `noop`, or `proceed` within a per-agent budget
  (`DEFAULT_COORDINATOR_MAX_CALLS = 3`, overridable by `budget.max_calls`). There are no silent
  automatic attempt retries and no round limit; see "Agent lifecycle and retry" below.
- **Multi-machine workers.** Automated agents can be dispatched to registered workers; remote
  attempts keep their files worker-local, and transfer agents move them where they are needed.
- **Agent conversations.** A built-in conversation assistant authors and edits the libraries,
  manages the workspace's Triggers and operates projects through Brook tools, with the same
  validation and state machine as the UI. Its Trigger tools are `brook_trigger_list`,
  `brook_trigger_get`, `brook_trigger_create`, `brook_trigger_update`, `brook_trigger_delete`,
  `brook_trigger_set_enabled`, `brook_trigger_run_now` and `brook_trigger_activity`; they only
  reach the conversation's own workspace and share the `/api/triggers` schemas, revisions and
  error semantics. Every tool call is recorded in `conversations/<id>/actions.jsonl` (one line
  per call with a sha256 argument digest, never the arguments themselves), and
  `brook_trigger_delete` is gated on the server: until the owner approves that exact call in
  the conversation, it changes nothing and returns a structured `needs_confirmation` result.
  One approval covers one call and expires. Pausing or resuming a Trigger still applies in one
  call with no server-side confirmation step, so the assistant asks the owner in the
  conversation first; nothing here can be undone.
- **Temporary workflow variants.** For a one-off change to a library Workflow (add or remove an
  agent or edge, patch the coordinator/loop/worker, override an Agent's `inputs`/`outputs`/
  `pass_method`/`ai.prompt`/`ai.ask_user_level`) the assistant can create a session-scoped
  variant with `brook_workflow_variant`. It is validated by the same validator as the library,
  lives only in `conversations/<id>/variants/<variantId>.yaml`, never creates a library
  revision, and can start a project directly (`brook_project_start` with `variantId`). The
  project source records the base workflow plus the server-computed diff
  (`source.segments[].variant`). Gate / pass / loop changes (`gate_affected`) require an
  explicit `confirmGateChange: true` after explaining the impact. A variant can later be saved
  as a new library workflow revision 1 (`brook_save_variant_as_workflow`; overridden Agents are
  created as new library Agents r1, the base workflow and its Agents are never modified).
- **Owner attention in one place.** An Inbox lists everything that needs the owner, and optional
  external notifications (off by default, e.g. QQ email) send one-way alerts with a deep link
  back to Brook.
- **Triggers.** A schedule (cron + time zone) or GitHub event can fire a Workflow or Blueprint,
  creating and starting a project through the same path as a manual start. Triggers can also be
  listed, created, edited, paused or resumed, run now, inspected and deleted from an agent
  conversation.
- **Many isolated workspaces per deployment.** Each workspace owns its configuration, asset
  libraries, projects, conversations and runtime profiles.

## Assets

Assets are referenced by id, never copied.

| Asset | What it holds | Key fields | Schema |
|---|---|---|---|
| Skill | Reusable instructions for AI agents | `name`, `instructions`, `revision`, `description` | `skill/v1` (`packages/contracts/src/skill.ts`) |
| MCP server | Connection to an external tool server | `transport` (`stdio` / `streamable-http`), `command` / `args` / `env`, `url` / `headers`, `revision` | `mcp-server/v1` (`packages/contracts/src/mcp.ts`) |
| Agent | One step's reusable configuration | `pass_method`, `inputs`, `outputs`, `string_params`, `ai`, `script`, `push`, `pull`, `worker` | `agent/v1` (`packages/contracts/src/workflow.ts`) |
| Workflow | References Agents and wires them into a DAG | `agents`, `edges`, `coordinator`, `loop`, `worker` | `workflow-definition/v2` (`packages/contracts/src/workflow.ts`) |
| Blueprint | Composes several workflow segments | `segments`, `handoffs` | `blueprint/v2` (`packages/contracts/src/blueprint.ts`) |

Workflow library entries store `agents` as Agent ids (`workflowLibraryEntrySchema`). Resolving an
entry inlines the Agent definitions into a project workflow (`workflowDefinitionSchema`), whose
schema is `workflow-definition/v1`.

`Context` is **not** an entry in the asset libraries: it is the instance-level single view
(`contextViewSchema`, `schema: 'context/v2'`, `packages/contracts/src/context.ts`) holding the
instance prompt, the accessible paths and the application data directory.

### Applying approved asset proposals (dry-run / apply)

Library asset update proposals (`asset-patches.json`) are applied to a workspace library only by an
explicit owner action. The CLI entry defaults to a read-only dry-run that prints each proposal's
current / base revision, applicability and field-level change summary without writing any file. On
confirmation, the `apply` subcommand with proposal ids writes through the library's schema
validation, revision guard and atomic write, backs up the target file first, and appends an apply
record to the workspace's `asset-proposals/applied.jsonl`.

```sh
# Read-only preview: show each proposal's diff and whether it applies
pnpm proposals:apply dry-run --patch-source /path/to/asset-patches.json --app-data ./app-data --workspace ws_default

# Explicitly apply selected proposals; without apply it always stays a dry-run
pnpm proposals:apply apply --patch-source /path/to/asset-patches.json --app-data ./app-data --workspace ws_default --prop PROP-1
```

## Agents: states, phases, and automation

| Status | Meaning | Leaves this status when |
|---|---|---|
| `not_run` | The agent has not run in this round | an owner start or retry reaches it (`running`) |
| `running` | An attempt or a wait is in progress, with a `phase` | the step passes (`passed`), fails (`failed`), or the project is paused (`paused`) |
| `paused` | The project was paused; a paused agent is **not** failed (`agentPausedInfoSchema`) | the project resumes (`running`, same round) |
| `passed` | The step was accepted | `retry(agentId, note?)` resets it to `not_run` |
| `failed` | The step failed with a `failure_reason` (`rejected`, `aborted_by_owner`, `dispatch_cancelled`, `missing_inputs`, `missing_outputs`, `agent_failed`, `loop_stopped`) | `retry(agentId, note?)` resets it to `not_run` |

While `running`, `phase` is one of `agentPhaseSchema` — `ai_drafting` (AI drafting),
`waiting_for_worker` (Waiting for worker), `awaiting_answer` (Awaiting answer), `human_work`
(Human work), `awaiting_review` (Awaiting review), `awaiting_gate` (Awaiting coordinator) — shown
with the labels from `phaseLabels`. `round` is a separate execution counter
(`agentStateSchema.round`); editing files never passes, fails, or retries an agent.

| `pass_method` | Meaning | Automation requirement |
|---|---|---|
| `owner_submit` | the owner submits the step | no automation spec needed |
| `ai_ready` | AI, script, or transfer automation makes the step ready | **at least one** of `ai` / `script` / `push` / `pull` (otherwise validation error `ai_ready_without_ai`, `packages/core/src/workflow.ts`) |
| `review` | the owner reviews and approves | no automation spec needed |

| Automation spec | Runs | Key fields | Constraints |
|---|---|---|---|
| `ai` | a registered agent runtime (`ai.agent` is the runtime id) | `agent`, `model`, `provider`, `prompt`, `timeout_seconds`, `ask_user_level` | timeout defaults to `DEFAULT_AI_TIMEOUT_SECONDS = 1800` |
| `script` | a deterministic script | `scriptSpecSchema` (`language: 'typescript'`) | — |
| `push` | copies files from the worker to the coordinator path | `transferSpecSchema` (`source`, `target`) | **must** use `pass_method: ai_ready` (error `transfer_pass_method`) |
| `pull` | copies files from the coordinator to the worker | same | same; a file/directory mismatch reports `transfer_kind_mismatch` |

Coordinator behaviour is budget-based: `DEFAULT_COORDINATOR_MAX_CALLS = 3`, overridable through
`coordinatorSpecSchema.budget.max_calls` (`coordinatorBudgetSchema`); decisions are `retry`,
`noop`, or `proceed` (`coordinatorDecisionSchema`). The completion gate has its own
`DEFAULT_GATE_MAX_RETURNS = 3` / `MAX_GATE_RETURNS = 20` (`coordinatorGateSchema`).

## Agent lifecycle and retry

```mermaid
stateDiagram-v2
  [*] --> not_run
  not_run --> running: attempt starts
  running --> passed: round accepted
  running --> failed: failure_reason
  running --> paused: project paused
  paused --> running: project resumed
  passed --> not_run: retry(agentId, note?)
  failed --> not_run: retry(agentId, note?)
  not_run --> running: coordinator retry (calls < max_calls)
```

Text version: `agentStatusSchema` has five states — `not_run`, `running`, `paused`, `passed`,
`failed`. Only `running` carries a `phase` (`agentPhaseSchema`: `ai_drafting`,
`waiting_for_worker`, `awaiting_answer`, `human_work`, `awaiting_review`, `awaiting_gate`);
`round` counts executions and is separate from the status. `paused` means the project was paused —
a paused agent is not failed. `retry(agentId, note?)` resets the target and every already-run
reachable descendant to `not_run`; `note` is passed only to the target's next attempt. When an
agent fails, the workflow coordinator decides `retry` / `noop` / `proceed` within a budget
(`DEFAULT_COORDINATOR_MAX_CALLS = 3`, overridable by `budget.max_calls`), counted per triggering
agent and reset when the agent passes or the owner retries.

## Runtimes

| Runtime id | Package | Where the attempt runs | Credentials |
|---|---|---|---|
| `fake` | `@brook/adapter-fake` | in the coordinator process, deterministic | none — the built-in workflow runs with it out of the box |
| `dsh` | `@brook/adapter-dsh` (+ `@brook/dsh-worker-plugin`) | DeepSeek Harness via `@deepseek-ai/dsh-sdk-client`, `workflow-worker` profile | deployment `DSH_HOME/.credentials.yaml` (`DEEPSEEK_API_KEY` and other providers) |
| `codex` | `@brook/adapter-codex` | a Codex SDK thread via `@openai/codex-sdk` | `CODEX_HOME`, `CODEX_API_KEY` / `OPENAI_API_KEY` |

`packages/adapters/dsh-worker-plugin` is a DSH worker plugin, not a runtime. Runtime credentials
and endpoints are edited in **Settings** (`<app-data>/config.yaml`), never inside a project.

## Architecture

```mermaid
flowchart LR
  lib["library assets<br/>Skill · MCP server · Agent · Workflow · Blueprint"]
  compile["project creation compiles the referenced assets"]
  wf["progress/workflow.yaml"]
  skillSnap["skill snapshots<br/>projectSkillSnapshotSchema"]
  mcpSnap["MCP snapshots<br/>projectMcpSnapshotSchema"]
  later["later library edits"]
  future["future projects only"]
  lib --> compile
  compile --> wf
  compile --> skillSnap
  compile --> mcpSnap
  later --> future
```

Text version: creating a project compiles the referenced assets into one `progress/workflow.yaml`
plus skill and MCP snapshots (`projectSkillSnapshotSchema`, `projectMcpSnapshotSchema`) with
recorded hashes; the project keeps that frozen copy, and later library edits only reach future
projects.

```text
apps/
  server/        Fastify API, SSE, attempt tool API, agent-conversation manager, coordinator/worker roles
  web/           React + Vite SPA
packages/
  contracts/     Zod schemas and shared types (agents, workflows, state, events, API)
  core/          libraries + validation, state machine, ProjectActor, journal, projections,
                 scheduler, workers, triggers, notifications, attention
  agent-runtime/ AgentRuntime + conversation SPI and registry
  agent-adapter-kit/  shared adapter helpers (prompts, env allowlists, MCP preflight)
  adapters/      fake, dsh, codex, dsh-worker-plugin
deploy/          example deployment bindings and local run scripts
e2e/             Playwright specs
docs/            principles, product vision, PRDs and technical designs
```

## Quick start

Requires Node.js 24.22.3+ and pnpm 12+.

```sh
pnpm install
pnpm build
pnpm start
```

Open <http://127.0.0.1:8787>. The first start creates `./app-data` with configuration, the default
workspace and its libraries. The built-in workflow uses the bundled `fake` runtime, so the whole
flow runs without any model credentials; configure DSH or Codex in **Settings** for real work.

## Screenshots

![Brook project board with the agent list](docs/assets/screenshots/project-board.png)

![Brook agent drawer with the agent automation settings](docs/assets/screenshots/agent-drawer.png)

![Brook Inbox listing what needs the owner](docs/assets/screenshots/inbox.png)

![Brook triggers page with a schedule trigger](docs/assets/screenshots/triggers.png)

## Documentation

| Document | Language | Audience | Where |
|---|---|---|---|
| Documentation site | English, 简体中文 | users and deployers | <https://newerzgq.github.io/brook/> |
| `README.md` | English | first-time visitors | [README.md](README.md) |
| `README.zh-CN.md` | 简体中文 | first-time visitors | [README.zh-CN.md](README.zh-CN.md) |
| `docs/README-FULL.md` | English | single-file reference (now split into the documentation site) | [docs/README-FULL.md](docs/README-FULL.md) |
| `docs/PRINCIPLES.md` | 简体中文 (source) | the four core principles and their boundaries | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) |
| `docs/PRODUCT-VISION.md` | 简体中文 (source) | product purpose, operating loop and positioning | [docs/PRODUCT-VISION.md](docs/PRODUCT-VISION.md) |
| `CONTRIBUTING.md` | English | contributors | [CONTRIBUTING.md](CONTRIBUTING.md) |
| `SECURITY.md` | English | vulnerability reporters | [SECURITY.md](SECURITY.md) |

`docs/` also keeps the historical design records for traceability; the user-facing documentation
is this README, the documentation site, and the single-file reference.

## Scope

| Area | Limitation |
|---|---|
| Accounts and roles | local single owner: no login, accounts, multi-user roles or permissions |
| Realtime collaboration | none; one owner, one machine |
| Artifact versions | no artifact or definition version history, diff or rollback |
| Reminders and escalation | none |
| External notifications | off by default, one-way only (a channel such as QQ email sends a deep link back to Brook) |
| MCP scope | stdio and Streamable HTTP with pre-provisioned environment tokens; no interactive OAuth, resource/prompt templates or connection pools |
| Agent conversations | no durable turn/tool audit, no enforced approval UI, no rename or delete |
| Asset library location | local to the application data directory |
| Workers | trusted private network only, and workers have no authentication |
| Blueprints | no history and no nested blueprints; duplicating one keeps an old composition |

The full list of limitations is in [`docs/README-FULL.md`](docs/README-FULL.md#scope).

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2027 Brook contributors.
