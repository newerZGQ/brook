# Brook — Long-Run Collaborative Workflow v0.4

A local, single-owner workflow product for fixed long-running processes with AI workers,
human gates, explicit rounds, and file-based state. This repository implements the v0.4
single-owner core described in:

- `docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md`
- `docs/TECH-DESIGN-Long-Run-Collaborative-Workflow-v0.4.md`

The product has its own Node/TypeScript service and React SPA. DeepSeek Harness (DSH) is
an internal worker runtime behind a versioned Agent Runtime SPI, not the product UI or
workflow engine.

## Quick start (fake agent, no credentials)

Requires Node.js 22+ and pnpm 12+.

```sh
pnpm install
pnpm build
pnpm start
```

Open <http://127.0.0.1:8787>. The first start creates `./app-data/config.yaml` and
`./app-data/projects.json`. The generated config binds `product-writer` and `engineering`
to the built-in fake agent so the whole flow works without a model provider.

Useful environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `BROOK_APP_DATA` | `./app-data` | Application-level data root (config, template library, projects registry, projects) |
| `BROOK_HOST` | config `server.host` | Bind host; default `127.0.0.1` |
| `BROOK_PORT` | config `server.port` | Bind port; default `8787` |
| `BROOK_WEB_DIST` | `apps/web/dist` | Built SPA directory |

Development with both Vite and the API server:

```sh
pnpm dev          # builds workspace packages, then runs server + web dev concurrently
```

Vite serves the SPA on `http://127.0.0.1:5173` and proxies `/api` and `/internal` to the
server on port 8787.

## Docker (run on the Docker host)

The repository includes a multi-stage `Dockerfile`, `docker-compose.yml`, and a publish
script for running the product on a Docker host (for example the NAS hosting this
workspace). It exposes the app on host port 18787 by default, so it is reachable from
another machine without needing the container's private IP.

```sh
# Build the image, run it, wait for health, and print the URLs
bash deploy/docker/run.sh up --port 18787

# Or use Compose
docker compose up -d --build
```

Then open `http://<docker-host-ip>:18787/` (for example
`http://192.0.2.10:18787/`). Useful script actions:

```sh
bash deploy/docker/run.sh build
bash deploy/docker/run.sh logs
bash deploy/docker/run.sh down
```

The container stores application data in the `brook-data` volume mounted at `/data`
(config, templates, projects, and project session traces). The image is built with
`pnpm install` and `pnpm build` inside Docker. By default it uses the built-in fake agent
profiles, so no model credentials are needed. Real DSH remains a deployment-layer runtime:
the image does not bundle the DSH installation or credentials; see
[deploy/README.md](/home/node/brook/deploy/README.md) and `deploy/config.dsh.example.yaml`.
The server accepts same-origin browser requests through a host port mapping/reverse proxy
(the Origin must match the request Host); foreign origins are still rejected.

## First run

1. Create a project from the `Requirements Development` template. The project is `not_run`
   until you click **Start project**.
2. On **Files**, upload or create the required input (`inputs/requirement-notes.md`) and
   the intake output (`artifacts/requirement-brief.md`).
3. Open **Requirement Intake** and click **Submit**. `PRD Draft` enters `Running` and the
   AI worker drafts automatically — there is no Generate button.
4. Review and **Approve**, **Request changes**, or **Reject**. Request changes requires a
   comment and sends work back to the template's rework target; the review node waits for
   new content and then starts its own next round.
5. Review record files appear under `workspace/records/`. They are generated and read-only,
   and are overwritten on the next decision (no version history).
6. A passed node can be **Reopen**ed. The UI first shows the affected passed downstream
   nodes and their new rounds; confirmation is bound to an impact token.

The built-in Requirements Development workflow is: Requirement Intake → PRD Draft → PRD
Review → Technical Design → Technical Review → Final Approval.

## Real DSH worker setup

The DSH adapter is built in (`@brook/adapter-dsh`). The deployment layer owns the DSH
installation, worker profile, plugins, and credentials; the project only holds copied
workflow state and its own session logs.

```sh
pnpm --filter @brook/dsh-worker-plugin build
DSH_HOME=/path/to/dsh-home node deploy/adapters/dsh/install-profile.mjs
```

`install-profile.mjs` creates a dedicated `workflow-worker` profile based on
`@deepseek-ai/dsh-sdk-minimal` and:

- disables `persistent-bash`, `persistent-pwsh`, and `tool-fs`;
- mounts `@brook/dsh-worker-plugin`, which exposes exactly four tools through the per-attempt
  Worker Tool API (`workflow_list_inputs`, `workflow_read_input`,
  `workflow_read_artifact`, `workflow_write_artifact`) and denies every other tool name;
- mounts `@deepseek-ai/dsh-credentials-local` so the worker resolves deployment-layer
  credentials from `DSH_HOME/.credentials.yaml`;
- uses no interactive answerer, subagents, Web search, MCP servers, or skills.

Then bind the template's agent profiles to the DSH runtime in `<app-data>/config.yaml`.
See `deploy/config.dsh.example.yaml` and `deploy/README.md`. Minimal example:

```yaml
agentRuntimes:
  dsh:
    adapter: "builtin:dsh"
    options:
      executable: "dsh"
      workerProfile: "workflow-worker"
agentProfiles:
  product-writer:
    runtime: dsh
    options:
      provider: "deepseek-official"
      model: "deepseek-flash"
```

The DSH adapter starts one worker process per attempt with:

```text
dsh --profile workflow-worker --patch <project>/progress/runtime/attempts/<attempt>/dsh-launch.patch.yml
```

The launch patch points the DSH JSONL session root at
`<project>/progress/runtime/dsh/sessions`. The attempt token and Worker Tool API location
are passed only through the child environment; neither is written to project files or
logs. On timeout/abort the token is revoked and the worker process is terminated
(SIGTERM, then SIGKILL after a grace period).

The model id comes from the installed DSH DeepSeek adapter catalog (`deepseek-flash` and
`deepseek-v4-pro` in DSH 0.3.x). Adjust the profile binding if your deployment exposes a
different model route.

## Architecture

```text
apps/
  server/                  Fastify API, SSE, Worker Tool API, recovery, workspace watcher
  web/                     React + Vite SPA (English-first)
packages/
  contracts/               Zod schemas and shared types (templates, state, events, API)
  core/                    Template validation, state machine, ProjectActor, journal,
                           projections, scheduler, Worker Tool API tools, files
  agent-runtime/           AgentRuntime SPI, protocol version, registry
  adapters/
    fake/                  Deterministic fake agent for development/tests
    dsh/                   DSH process/JSON-RPC adapter
    dsh-worker-plugin/     DSH profile plugin exposing workflow_* tools
deploy/
  adapters/dsh/            Worker-profile installer (deployment layer)
  config.dsh.example.yaml  Example deployment binding
e2e/                       Playwright specs (browser binary is a separate install)
```

Core rules implemented:

- Four top-level node states: `not_run`, `running`, `passed`, `failed`; `round` is a
  separate numeric field; `running` nodes have a `phase`.
- `Request changes` invalidates passed reachable downstream nodes, increments their rounds,
  and gates them until predecessors pass. The requesting review node waits with
  `round_pending` and starts its own next round when content arrives.
- `Reopen` cascades through all passed downstream nodes and confirms an impact token tied
  to the project revision (stale confirmation returns 409).
- `Reject` fails the node with reason `rejected` and does not advance downstream nodes.
- `Retry` is an explicit owner override that starts a new round and bypasses `max_rounds`;
  automatic round starts enforce the configured cap.
- AI retries are attempts inside a round (`retries + 1` attempts), not new rounds. Timeout,
  adapter failure, contract failure, and restart loss all follow the same retry policy.
- Attempt outputs are written to a staging area, validated for the declared output
  contract, and only then atomically committed to `workspace/artifacts/`. Failed attempts
  never leave partial artifacts.
- The service is the only writer of `progress/`; owner API, AI completion, watcher input
  unlocks, and recovery run through one serial `ProjectActor` per project. Mutations use
  node/project/template revisions for optimistic concurrency.
- Every state change is journaled (`progress/runtime/journal/`), appended to
  `progress/events.jsonl` with a sequence number (deduplicated on replay), and written
  atomically. Startup replays unfinished journals, rebuilds inbox and record projections,
  and treats interrupted attempts as failed attempts (`agent_lost_on_restart`).
- Per-project AI attempts are serialized (one attempt per project); the global cap is
  `ai.concurrency` (default 1).
- File edits never pass/fail/reopen a node. Declared outputs of a node in `ai_drafting`
  are locked for in-app editing (409). Direct workspace edits remain possible and may be
  overwritten by a successful attempt. Records are read-only through the API.
- Template library lives in the application-level data directory. Project creation copies
  the workflow into `progress/workflow.yaml` and records its SHA-256; later template edits
  do not affect existing projects. Tampering with the copied workflow makes the project
  read-only (digest mismatch).

Project layout:

```text
workspace/
  inputs/
  artifacts/
  records/
progress/
  project.yaml
  workflow.yaml
  nodes/<node-id>/node.yaml
  comments/<node-id>.json
  change-requests/<cr-id>.json
  inbox/inbox.json
  events.jsonl
  runtime/
    journal/
    attempts/<attempt-id>/{manifest.json,...}
    dsh/sessions/...
```

There is no `runs/`, no artifact versions, no participant/role/reviewer list, and no
notification or @mention subsystem.

## API overview

Main endpoints (all JSON except SSE):

- Templates: `GET/POST /api/templates`, `GET/PUT /api/templates/:id`,
  `POST /api/templates/:id/duplicate`, `POST /api/templates/validate`
- Runtime introspection: `GET /api/agent-runtimes`, `GET /api/agent-profiles`
- Projects: `GET/POST /api/projects`, `GET /api/projects/:id`,
  `POST /api/projects/:id/start`, `GET /api/projects/:id/events`,
  `GET /api/projects/:id/stream`
- Nodes: `GET /api/projects/:id/nodes/:nodeId`, plus `submit`, `approve`,
  `request-changes`, `reject`, `retry`, `reopen-impact`, `reopen`, `comments`
- Files: `GET /api/projects/:id/files`, `GET .../files/content`,
  `GET .../files/download`, `PUT .../files/content`, `POST .../files`
- Inbox: `GET /api/inbox`, `GET /api/projects/:id/inbox`
- Internal Worker Tool API: `POST /internal/attempts/:attemptId/tool` with per-attempt
  bearer token and `X-Agent-Protocol-Version`; only the owning active attempt can use it.
- SSE: per-project and global invalidation streams. Events are hints; clients refetch
  authoritative state.

State-changing node/project/template requests require `If-Match` with the current revision.

## Testing and verification

```sh
pnpm test       # all package tests
pnpm verify     # build + tests
```

Implemented test layers:

- `packages/core/test/state-machine.test.ts` — 9 workflow state-machine tests: start,
  activations, review/AI phases, missing inputs, Request changes propagation, Reopen
  cascade, max rounds, Retry override, not_run gating.
- `apps/server/test/integration.test.ts` — 6 service/API integration tests with the fake
  agent: full Requirements Development flow with rework, review records, event audit,
  reopen impact/cascade and stale-token 409, AI timeout/exhausted retries, reject/retry,
  AI drafting edit lock, direct input upload, same-origin host-mapping access, template
  validation and optimistic concurrency.
- `packages/adapters/dsh/test/adapter.test.ts` — 4 DSH adapter protocol tests with a
  stub worker executable: health/profile checks, JSON-RPC lifecycle, per-attempt env and
  tool-bridge credentials, project-local session storage, JSON-RPC failure handling, and
  abort/process termination.

Manual/real acceptance run in this implementation environment (DSH 0.3.0-rc.3):

- Installed the worker profile into a temporary deployment `DSH_HOME`, verified with
  `dsh --profile workflow-worker --dump-config` that shell/file tool rows are disabled and
  the Brook worker row is composed.
- Started the product server bound to DSH profiles, created a single-node AI smoke project
  through the HTTP API, and observed the real DSH worker produce `artifacts/smoke.md`
  through `workflow_write_artifact`; the node passed in round 1. DSH JSONL session files
  were written under `<project>/progress/runtime/dsh/sessions`, and no credential or
  profile files were placed in the project.

The Playwright specs in `e2e/` exercise the SPA end to end (project creation/start, file
uploads, AI draft, Request changes, review records, reopen confirmation, inbox, template
editor validation/save). A Chromium binary could not be downloaded in this environment, so
those specs were not executed here; `pnpm exec playwright test --list` confirms the suite
loads. To run them:

```sh
pnpm exec playwright install chromium   # or BROOK_E2E_CHROMIUM=/path/to/chrome
pnpm e2e
```

## Scope

This is the v0.4 single-owner core: no login/accounts, no participants/roles/reviewers,
no multi-user permissions, no realtime collaboration, no artifact versions/diff/rollback,
no Run layer, no Office/PDF generation, and no external notifications. It binds to
`127.0.0.1` by default and must not be exposed to untrusted networks. The long-term
multi-user direction remains future work; the project/node/profile ids and the Agent
Runtime SPI are kept ready for it.
