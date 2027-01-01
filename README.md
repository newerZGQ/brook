# Brook

Brook is a local, single-owner execution system that turns the experience an enterprise already
has into reusable, human-readable **assets** — Skills, MCP servers, Agents, Workflows and
Blueprints — and then lets workflows and multiple AI agents actually do the work. It is not a
single-prompt chat assistant: a project compiles those assets into a frozen workflow and runs it
through AI agents, deterministic scripts, file transfers and accountable human gates, for days or
weeks at a time.

## Core features

- **Asset libraries.** Skills hold instructions, MCP servers hold external tool connections
  (stdio / Streamable HTTP, explicit per-Agent tool grants), Agents hold one step's inputs,
  outputs, string parameters, prompt, automation, runtime, model, limits and worker, Workflows
  hold agent references, edges, one coordinator and an optional loop, and Blueprints compose
  several workflows into one reusable project flow. Assets are referenced by id, never copied.
- **Projects as frozen snapshots.** Creating a project compiles the referenced assets into one
  `progress/workflow.yaml` plus skill and MCP snapshots with recorded hashes. Library edits reach
  future projects only; an existing project keeps its own frozen copy and stays auditable.
- **Three automation kinds.** Each Agent runs AI (DSH, Codex, or another registered runtime),
  a TypeScript script, or a push/pull file transfer, or is a manual step waiting for the owner.
  Runtime credentials, models and worker placement are chosen per Agent.
- **Human gates stay human.** Owner submit and review gates hold approval; AI Agents can also
  ask the owner bounded free-text questions (`ask_user_level`), with the attempt timeout paused
  while it waits. Questions, answers and review comments live in project files.
- **Recovery by design.** One manual `retry(agentId, note?)` resets the agent and everything
  reachable downstream that has already run; a per-workflow coordinator runs automatically when
  an agent fails and may request one retry in its segment. There are no silent automatic attempt
  retries and no round limit.
- **Multi-machine workers.** Automated agents can be dispatched to registered workers; remote
  attempts keep their files worker-local, and transfer agents move them where they are needed.
- **Agent conversations.** A built-in conversation assistant authors and edits the libraries,
  manages the workspace's Triggers and operates projects through Brook tools, with the same
  validation and state machine as the UI. Its Trigger tools are `brook_trigger_list`,
  `brook_trigger_get`, `brook_trigger_create`, `brook_trigger_update`, `brook_trigger_delete`,
  `brook_trigger_set_enabled`, `brook_trigger_run_now` and `brook_trigger_activity`; they only
  reach the conversation's own workspace and share the `/api/triggers` schemas, revisions and
  error semantics. The tools have no built-in confirmation step: a delete or pause applies in
  one call and cannot be undone, so the assistant asks the owner in the conversation first.
- **Owner attention in one place.** An Inbox lists everything that needs the owner, and optional
  external notifications (off by default, e.g. QQ email) send one-way alerts with a deep link
  back to Brook.
- **Triggers.** A schedule (cron + time zone) or GitHub event can fire a Workflow or Blueprint,
  creating and starting a project through the same path as a manual start. Triggers can also be
  listed, created, edited, paused or resumed, run now, inspected and deleted from an agent
  conversation.
- **Many isolated workspaces per deployment.** Each workspace owns its configuration, asset
  libraries, projects, conversations and runtime profiles.

## Core design

The four non-negotiable principles live in [`docs/PRINCIPLES.md`](docs/PRINCIPLES.md):

1. **Everything is a file.** Files are the single source of truth: project content is plain
   Markdown, YAML, JSON and JSONL under `workspace/` and `progress/`. The UI, API, Inbox and
   notification pipeline are projections that can be rebuilt from those files.
2. **Capture, execute, improve.** Know-how is written down once as an asset, executed by
   workflows and agents, and improved from what real projects produce.
3. **Assets are assembled, not hand-wired.** Context, Skills, MCP servers, Agents, Workflows and
   Blueprints are managed resources that the AI can assemble into an executable target from the
   owner's stated goal.
4. **Long-horizon projects.** Recoverable, waitable, auditable, handoff-ready and bounded: the
   project state, not the model context, carries the work forward.

Mechanics behind those principles:

- One serial `ProjectActor` per project is the only writer of `progress/`; every mutation carries
  agent / project / workflow revisions for optimistic concurrency.
- Every state change is journaled under `progress/runtime/journal/` and appended to
  `progress/events.jsonl` with a sequence number. Startup replays unfinished journals, rebuilds
  projections, and treats interrupted attempts as failed (`agent_lost_on_restart`).
- A project has one active automation attempt at a time; agents declare their inputs and
  outputs, and a successful attempt that misses a declared output fails with `missing_outputs`.
- Four agent states (`not_run`, `running`, `passed`, `failed`) with a separate round counter and
  a `phase` while running; edits to files never pass, fail or retry an agent.
- Agent runtimes sit behind a versioned Agent Runtime SPI, so DSH and Codex are pluggable
  runtimes rather than part of the workflow engine.

## Architecture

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

## Documentation

| Document | What it covers |
|---|---|
| [`docs/README-FULL.md`](docs/README-FULL.md) | Full reference: environment variables, asset formats, automation, coordinator, loops, questions, conversations, workers, MCP, triggers, notifications, API, testing, scope |
| [`docs/PRINCIPLES.md`](docs/PRINCIPLES.md) | The four core principles and their current boundaries |
| [`docs/PRODUCT-VISION.md`](docs/PRODUCT-VISION.md) | Product purpose, operating loop and positioning |
| [`docs/UI-INTERACTION-SPEC-v1.0.md`](docs/UI-INTERACTION-SPEC-v1.0.md) | UI interaction spec for the multi-agent workbench |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Development setup, commands, commit conventions |
| [`SECURITY.md`](SECURITY.md) | Private vulnerability reporting and deployment constraints |

`docs/` also keeps the historical PRDs and technical designs, kept for traceability; the current
product and usage are described in this README and `docs/README-FULL.md`.

## Scope

Brook is a local single-owner product: no accounts or multi-user roles, no realtime
collaboration, no artifact versions or rollback, no reminders or escalation, and workers assume a
trusted private network. External notifications are off by default and one-way only. The full
list of limitations is in [`docs/README-FULL.md`](docs/README-FULL.md#scope).

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2027 Brook contributors.
