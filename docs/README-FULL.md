# Brook — Detailed Reference

> This is the full reference documentation (environment variables, asset formats, API
> overview, triggers, notifications, testing layers, and known limits). The short
> overview is the [root README](../README.md). Everything below is the original
> `README.md` content, moved here unchanged apart from relative links.

Brook is a local, single-owner product for turning the experience an enterprise already has into
reusable, human-readable workflow assets, then letting workflows and multiple AI agents do
the work. It combines fixed long-running processes, AI automations, human gates, explicit
rounds, and file-based state: a team writes down how it scopes requirements, reviews a
design, or applies a house rule once — as a Skill, MCP server, Agent, Workflow, or Blueprint — and every
project that uses it executes that knowledge through AI agents, deterministic scripts, file
transfers, and owner decisions. The Agent drawer lets the owner author those assets and
operate projects directly through Brook tools, with the same validation and state machine
as the UI.

The core goal is **long-horizon projects**: work that runs for days, weeks, or about a month across
many agent sessions, multi-day waits for owner decisions, retries, restarts, and handoffs, while
staying recoverable, auditable, and deliverable. The capability that makes this practical is
managing Context, Skills, MCP servers, Agents, Workflows, and Blueprints: the user states an intent,
and the AI assembles those assets into an executable workflow or blueprint and runs it. This is
recorded as principle 03, serving the long-horizon goal in principle 04 in
[`docs/PRINCIPLES.md`](PRINCIPLES.md).

The result is not a chat assistant that answers one prompt at a time. It is an execution
system with explicit work, accountable human gates, visible files, and a feedback loop:
questions, review comments, retry decisions, and other outcomes produced by real projects become the
material for improving the next version of the workflow. The product purpose, operating
loop, and current boundaries are in [`docs/PRODUCT-VISION.md`](PRODUCT-VISION.md); the
non-negotiable storage rules are in [`docs/PRINCIPLES.md`](PRINCIPLES.md).

This repository implements the v0.4 single-owner core, v0.5 agent questions, and the v0.6
multi-machine execution and project blueprint features, plus v0.7 single-registration workers
and project-internal push/pull transfer agents, plus v0.8 Agent conversations that edit the
authoring libraries and operate projects through Brook tools. v0.9 replaces the old rework
model with a single manual retry action and a per-workflow coordinator, and adds
workflow-level loop counts. v0.10 lets the conversation agent assemble workflows and
declare outputs. v0.11 adds a managed MCP server library with explicit per-Agent tool
grants. The documents are:

- `docs/PRODUCT-VISION.md` (product purpose: capture enterprise experience, execute it with
  workflows and multiple agents, and improve it from real project feedback)
- `docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md`
- `docs/TECH-DESIGN-Long-Run-Collaborative-Workflow-v0.4.md`
- `docs/PRD-Agent-User-Questions-v0.5.md`
- `docs/PRD-Multi-Machine-Collaboration-v0.6.md`
- `docs/PRD-Transfer-Nodes-v0.7.md`
- `docs/PRD-Agent-Conversation-v0.8.md`
- `docs/PRD-Coordinator-Retry-v0.9.md` (single manual retry action and per-workflow coordinator;
  supersedes the old rework, reopen, request-changes, and automatic attempt-retry model)
- `docs/TECH-DESIGN-Agent-Assembled-Workflows-v0.10.md`
- `docs/TECH-DESIGN-MCP-Management-v0.11.md` (application-level MCP server library, Agent
  tool grants, project snapshots, DSH/Codex injection, and Agent authoring support)
- `docs/PRD-Owner-Notifications-v0.12.md` (optional external notifications: off by default,
  QQ email channel + pluggable channel architecture, one-way alerts with deep links)
- `docs/TECH-DESIGN-Owner-Notifications-v0.12.md` (attention derivation, channel SPI,
  delivery pipeline, settings, and the QQ email provider)
- `docs/PRINCIPLES.md` (core principles: files are the source of truth, all project content
  is visible to the user, captured experience is executed through workflows and agents,
  the AI assembles managed context, skills, MCP servers, agents, and workflows into an
  executable workflow or blueprint from the user's goal, and long-horizon projects must stay
  recoverable, waitable, auditable, and handoff-ready across days and weeks)
- `docs/UI-INTERACTION-SPEC-v1.0.md` (UI interaction spec for the multi-agent workbench: icon-first
  actions, state encoding, narrow-screen layout and density tokens, component contracts, and the
  per-page rollout and acceptance checklists for `apps/web`)

The earlier v0.4/v0.5 documents predate the current vocabulary: reusable steps are now
**Agents**, workflow templates are now **Workflows**, and blueprints and projects keep their
names.
The v0.9 coordinator/retry design replaces the v0.4 rework model; old projects are not
migrated. The PRD, technical-design, research, and implementation documents above are
historical design records kept for traceability — the current product, usage, and scope are
described in this README and in `docs/PRINCIPLES.md` / `docs/PRODUCT-VISION.md`.

The product has its own Node/TypeScript service and React SPA. DeepSeek Harness (DSH) and
OpenAI Codex are AI execution and conversation runtimes behind a versioned Agent Runtime SPI,
not the product UI or workflow engine. Both adapters use their official SDK clients
(`@deepseek-ai/dsh-sdk-client` and `@openai/codex-sdk`).

## Product intent: capture, execute, improve

Brook's reason to exist is to help an enterprise turn existing experience into work that
workflows and multiple AI agents can execute directly. The loop has three stages:

1. **Capture.** Write existing know-how into the application libraries: a **Skill** for
   standards and instructions, an **MCP server** for reusable external tools, an **Agent**
   for one step's inputs, parameters, prompt,
   automation, runtime, and limits, a **Workflow** for the ordered process and human gates,
   and a **Blueprint** for assembling several workflows into a project. Project-specific
   context stays in the project workspace. Capture is explicit: either the owner edits the
   asset, or the Agent drawer makes the change through validated Brook tools.
2. **Execute.** A project compiles those definitions into a frozen workflow. Workflow agents
   call AI agents, deterministic scripts, or push/pull transfers, with owner submit/review
   gates where judgment must remain human. Different agents can select DSH, Codex, or another
   registered runtime and model, and automated agents can be dispatched to remote workers.
   The v0.8 Agent drawer can also operate a project and maintain the authoring libraries
   through the same `ProductService` methods as the UI.
3. **Improve.** Questions, answers, review comments, coordinator decisions, retry notes, records,
   events, and resulting workspace files stay in the project as readable files. They show
   where a workflow or instruction needs work. The owner (or the Agent drawer) can update the
   library, duplicate an asset to try a variant, or compose a new blueprint. New projects
   pick up the change; existing projects keep their own frozen snapshot.

"Multi-agent" here means **workflow-coordinated execution**, not an unconstrained agent
team. One workflow can use different agent runtimes for different agents, several workers can
run different projects and stages, and the conversation agent can act as an author/operator
through Brook tools. A single project still has one active automation attempt at a time, and
owner gates remain the authority for approval and final decisions. See
[`docs/PRODUCT-VISION.md`](PRODUCT-VISION.md) for the full positioning and the current
boundaries.

## Long-horizon goal

Brook's target is a project that stays alive for days, weeks, or about a month across many agent
sessions and multi-day human waits. "Long-horizon" means calendar time and project lifetime, not
one unattended agent run: every agent attempt and node remains bounded by inputs, outputs, model,
context, and budget.

The goal requires the project to be:

- **Recoverable.** A restart, crash, worker change, or failed attempt leaves clear state in
  project files; the project resumes from that state or fails with an explicit reason.
- **Waitable.** A human gate may wait for days. The system persists what is pending, for whom,
  since when, and how it will be noticed; an open browser is not the source of truth.
- **Auditable.** `progress/`, `workspace/records/`, events, and decisions explain why the
  project is stopped, who decided, and what happens next.
- **Handoff-ready.** A fresh session, worker, or operator can continue from project files
  without the previous conversation or model context.
- **Bounded.** Time, rounds, model cost, and waiting are budgeted, with explicit stop and
  escalation rules.

Current v0.11 implements the single-owner, file-based core with event journal replay, restart
recovery, human gates, coordinator retries, loops, remote workers, and optional external
notifications. External notifications are off by default: once a channel (QQ email in P0) is
configured they send one-way, text-only alerts with a deep link back to Brook, while actions
always happen in Brook. The Inbox and external notifications are two presentations of one
"needs the owner" dimension (`packages/core/src/attention.ts`): both show exactly the same
items and item ids — a question, a review, an AI draft to submit, a manual step that needs the
owner's own work, a blocked coordinator gate, a failure the coordinator is done retrying, a node
waiting for an available worker — with no exception on either side. The Inbox keeps its own
fields and interactive abilities (answering a question, submitting), and the notification
renders the richer plain-text variant (summary plus state/reason and what-to-do lines). The
complete long-horizon runtime is not there yet: there are no reminders, escalation,
notification action callbacks, owner delegation, multi-user roles, or cost ledger; unfinished
Agent conversation turns and tool traces are not guaranteed to survive a restart. Principle 04
in [`docs/PRINCIPLES.md`](PRINCIPLES.md) records the goal and its current boundary; the
notification design is in
[`docs/PRD-Owner-Notifications-v0.12.md`](PRD-Owner-Notifications-v0.12.md) and
[`docs/RESEARCH-IM-Owner-Notifications.md`](RESEARCH-IM-Owner-Notifications.md).

Long-horizon projects are still owner-accountable and retain human gates. Brook does not promise
an agent that runs unattended for days or a month; each agent session and node is bounded, and the
project state, not the model context, carries the work forward.

## Quick start (fake agent, no credentials)

Requires Node.js 24.22.3+ (the bundled DSH SDK runtime requires it) and pnpm 12+.

```sh
pnpm install
pnpm build
pnpm start
```

Open <http://127.0.0.1:8787>. The first start creates `./app-data/config.yaml`,
`./app-data/workspaces-index.yaml` and the default workspace
`./app-data/workspaces/ws_default/` (its `workspace.yaml`, `config.yaml`, libraries and
empty `projects.json`). The built-in workflow selects the `fake` agent runtime and
model directly, so the whole flow works without a model provider. The generated config also
provides `dsh` and `codex` runtime entries; each workflow agent or reusable agent selects its agent runtime
and model directly, and each workflow coordinator does the same. Legacy `agentProfiles` entries remain only as a fallback for older
project workflow copies.

Useful environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `BROOK_APP_DATA` | `./app-data` | Launch directory for deployment-level data (config, workspace registry, deployment locks); a locator file in this directory can redirect to another data directory |
| `BROOK_WORKSPACE_ID` | required in worker mode | Workspace a worker process is bound to (for example `ws_default`); the worker only reads that workspace's config and data |
| `BROOK_HOST` | config `server.host` | Bind host; default `127.0.0.1` |
| `BROOK_PORT` | config `server.port` | Bind port; default `8787` |
| `BROOK_WEB_DIST` | `apps/web/dist` | Built SPA directory |
| `BROOK_ROLE` | `coordinator` | Process role: `coordinator` or `worker` |
| `BROOK_WORKER_NAME` | required in worker mode | Execution target name; multiple workers may share a name; `local` is reserved |
| `BROOK_COORDINATOR_URL` | required in worker mode | Coordinator URL the worker connects to |
| `BROOK_WORKER_CONCURRENCY` | `1` | Maximum attempts a worker executes concurrently |

## Workspaces (one deployment, many isolated workspaces)

A deployment (`app-data` root) can host several **workspaces**. Each workspace is a
self-contained directory `workspaces/<workspaceId>/` that owns its configuration
(`context`, `environment`, `assistant`, `ai.concurrency`, `paths`, optional
`notifications`), its asset libraries
(`skills/ agents/ workflows/ blueprints/ mcp-servers/ agent-skills/ worker-presets.json`),
its projects (`projects.json`, `projects/<prj_id>/`), its conversations, its DSH profile
home (`dsh-home/`), its optional `notifications/` delivery log and its `locks/`.

```text
<app-data>/                        # deployment level
  config.yaml                      # app-config/v2: server, agentRuntimes, agentProfiles
  workspaces-index.yaml            # workspace-registry/v1: defaultWorkspace, current, workspaces[]
  locks/                           # migration + registry locks
  workspaces/
    ws_default/                    # default workspace (created on first start / migration)
      workspace.yaml               # workspace/v1: id, name, createdAt, copiedFrom?
      config.yaml                  # workspace-config/v1: context, environment, assistant, ai, paths, agentRuntimes(overrides), notifications
      skills/ agents/ workflows/ blueprints/ mcp-servers/ agent-skills/
      worker-presets.json
      projects.json                # projects-registry/v1 (existing "projects")
      projects/<prj_id>/           # workspace/ + progress/ (unchanged layout)
      notifications/               # optional external notifications (created only once enabled)
      conversations/
      dsh-home/
      locks/
```

Notes:

- Existing "projects" (`projects.json`, `projects/<prj_id>/`, `/api/projects/*`, `prj_*`)
  keep their names and semantics; they simply live inside the current workspace.
- Every data API resolves the **current workspace** on the server
  (`/api/deployment/current-workspace`); workspace ids are never read from request
  bodies, query parameters, tool arguments or model output.
- The current workspace is persisted in `workspaces-index.yaml`. Switching workspaces never
  interrupts attempts or conversation turns that already run: those stay bound to the
  workspace recorded on them.
- A legacy single-workspace `app-data` directory is migrated automatically on first start:
  a back-up copy is written to `<launch-dir>/app-data-backup-<timestamp>/`, all data
  directories move into `workspaces/ws_default/`, absolute `paths.*` values become
  workspace-relative, and the root `config.yaml` becomes `app-config/v2`. The migration
  only moves files; it never executes workspace configuration.
- A workspace `config.yaml` may override `agentRuntimes.<id>.options` (credentials, model
  routing, `profileHome`). The deployment `agentRuntimes` stay the default; `home`
  (the deployment `DSH_HOME`) cannot be overridden per workspace, and a workspace
  `profileHome` must stay inside that workspace. Workspace config files are written with
  mode `0600` and workspace directories with `0700`.
- Deploying/relocating the app-data directory (`PUT /api/system/app-data`) also rewrites
  the per-workspace `config.yaml` and `projects.json` paths.

## Coordinator and execution workers

A coordinator owns projects, blueprints, workflows, agents, the UI, and all scheduling.
The same executable can run as an execution worker:

```sh
BROOK_ROLE=worker \
BROOK_WORKER_NAME=build-1 \
BROOK_COORDINATOR_URL=http://coordinator-host:8787 \
BROOK_APP_DATA=/path/to/worker-config \
node apps/server/dist/main.js
```

Workers connect outbound to the coordinator, register under a name, advertise their local
agent runtimes and slot count, and poll for attempts. A worker name identifies exactly one
live registration: a newer process registering the same name replaces the previous
registration immediately. The displaced process is fenced (its heartbeats, polls, and
completions are rejected and it stops instead of registering again). Use the same name
only for the same persistent worker workspace; a replacement process takes over that
workspace. An agent targeting the name is dispatched to the single current registration
when it advertises the required runtime and has a free slot. Each worker process has its
own registration instance id, so heartbeats and job polling stay scoped to that process;
re-registering with the same instance id updates its existing registration. A worker has no UI and does not hold project state. Each worker keeps a persistent local
project workspace with the same relative folder structure as the project workspace
(`<worker-app-data>/projects/<projectId>/workspace`). Runtime installations and provider
credentials live on the worker. File inputs are seeded into that workspace when missing;
all file writes stay on the worker-local workspace. The v0.6 trust boundary
is a trusted private network with no worker authentication or pairing.

The **Workers** page manages predefined worker names in
`<app-data>/worker-presets.json`. A preset can be created before any worker registers
under that name, and workflow editors select execution workers from the local worker,
these presets, and currently registered worker names rather than accepting free text.

Workflows have a default execution worker and workflow agents may override it.
An automated agent with no explicit target runs on the built-in `local` worker. A worker
that is offline or full leaves the agent in `waiting_for_worker` without creating an
attempt or starting its execution timeout. The owner can cancel that wait. An attempt
lost mid-flight fails with `worker_lost`; a later owner or coordinator retry keeps the same
target name, so another registration that has since taken over the name may accept it.
Dispatch never falls back to a
different worker name. Q&A, owner actions, and all project writes remain on the
coordinator.

Attempt metadata, file-input seeds, logs, and session records travel as JSON bodies.
Workspace files written on a worker stay in the worker-local workspace; they are not
returned to the coordinator. Use **push** and **pull** transfer agents to move a file or directory between a worker
workspace and the coordinator project workspace when another worker needs it. Push copies
from the agent's worker workspace to a coordinator path; pull copies from a coordinator
path to the agent's worker workspace. Transfers use the same workspace-relative paths on
both sides, overwrite existing targets in place, and do not keep version history.
Logs and session records remain subject to the coordinator's HTTP request limit; an
oversized completion reports an explicit `return_payload_rejected` failure.

Development with both Vite and the API server:

```sh
pnpm dev          # builds workspace packages, then runs server + web dev concurrently
```

Vite serves the SPA on `http://127.0.0.1:5173` and proxies `/api` and `/internal` to the
server on port 8787.

## Local run (testing)

Run Brook directly on the machine from the built workspace:

```sh
bash deploy/local/run.sh start       # build, start in the background, wait for health
bash deploy/local/run.sh status      # process, URL, app data, health
bash deploy/local/run.sh logs        # follow the log
bash deploy/local/run.sh restart     # stop, rebuild, start again
bash deploy/local/run.sh stop        # stop (data is preserved)
bash deploy/local/run.sh test        # run pnpm verify (build + all tests)

# robust restart that discovers the current listener by port
bash deploy/local/restart.sh         # build first, then stop, start, verify health
bash deploy/local/restart.sh --no-build

# or through pnpm scripts
pnpm local start
pnpm local:stop
pnpm local:test
pnpm local:restart
```

`deploy/local/restart.sh` is intended for a shell that can see the real server
process (for example the DSH agent's danger-full-access shell). It finds the listener on
the configured port instead of trusting a possibly namespace-local PID file, builds
before stopping the old process, clears stale state files, then starts and health-checks
the replacement. When the server is started inside a PID-namespace sandbox,
`run.sh stop/restart` from another namespace cannot signal it; use this script with host
process visibility or run it from the host shell.

Local runs default to `127.0.0.1:18788` and `./app-data`; override with
`--port`, `--host`, or `--app-data DIR` (or `BROOK_PORT`, `BROOK_HOST`,
`BROOK_APP_DATA`). `--no-build` reuses existing build output and
`--foreground` keeps the process attached to the terminal. PID/log/state files
live under `.local/local-run/`.

Background starts use `setsid`, so the server runs in its own session and
process group instead of the caller's. `nohup` plus `disown` would not be
enough: the server would stay in the launching shell's process group, and a
tool that signals the command range it started (for example the DSH bash tool
once its session is disposed) would kill Brook along with it. On start the
previous log is copied to `brook.log.prev` before the new `brook.log` is
opened, so the shutdown line or crash trace of the previous run survives the
restart.

## Application data location

The **Context → Application data** card changes the directory used for application data
(config, libraries, project registry, and projects). The directory passed at launch with
`BROOK_APP_DATA` or `--app-data` (default `./app-data`) is the launch directory. Saving a
different app data directory writes a locator file `<launch-dir>/app-data-location.yaml`
and takes effect after Brook restarts; the running process keeps using its current
directory until then.

- If the target already contains a `config.yaml`, Brook switches to that existing
  application data directory without copying.
- If the target is new or empty, Brook copies the current application data there once at
  the next start and rewrites stored paths in `config.yaml` and `projects.json` that
  pointed into the old directory. The old directory is left in place as a backup.
  Disable **Copy existing data** to start from a fresh default configuration instead.
- Resetting the directory to the launch directory removes the locator file.

The locator is a launch-directory setting: launching with a different `--app-data` ignores
it, and a worker process refuses to start while a copy is pending so the coordinator can
apply it first.

## First run

1. Create a project from the `Requirements Development` workflow or a blueprint that
   references it (the UI defaults to a blueprint when one exists). The project is
   `not_run` until you click **Start project**.
2. On **Files**, create `inputs/requirement-notes.md` and write your requirement notes
   (or create additional context files), then create the intake file
   (`artifacts/requirement-brief.md`).
3. Open **Requirement Intake** and click **Submit**. `PRD Draft` enters `Running` and the
   AI automation drafts automatically — there is no Generate button.
4. Review and **Approve** or **Reject**. Reject fails the agent and does not advance
   downstream agents.
5. Review record files appear under `workspace/records/`. They are generated and read-only,
   and are overwritten on the next decision (no version history).
6. Any passed or failed agent can be **Retry**ed from its Agent page. A retry resets that agent
   and every reachable downstream agent, including passed review gates, and re-executes them
   in dependency order. An optional retry note is included in the target's next attempt
   prompt.
7. When an agent fails, the workflow's **coordinator** runs automatically. It may retry one
   eligible agent in its workflow segment or take no action, up to its per-agent call budget.
   Reject, Stop agent, and Cancel waiting lock that agent and its ancestors from coordinator
   retries until the owner retries manually.

The built-in Requirements Development workflow is: Requirement Intake → PRD Draft → PRD
Review → Technical Design → Technical Review → Final Approval.

## Agents and workflows

The Agent Library supports **reusable agents** stored under
`<app-data>/agents/` that capture one agent's pass method, declared inputs, declared outputs, string parameters, automation
(none, AI, TypeScript script, or transfer), AI prompt, agent runtime, model, timeout,
`ask_user_level`, selected skills, MCP server/tool grants, and worker override. Workflows store agent ids, edges, and
one workflow coordinator plus an optional workflow-level loop count; they
reference the agent library instead of copying agent definitions. In the workflow editor,
click agents from the **Agents** palette to reference them, then connect them on the canvas.
Editing a referenced agent opens its Agent Library page. Agent edits apply to every workflow
that references the agent and to future projects; existing projects keep their own frozen
snapshot. To create a per-workflow variant, duplicate the agent in the library first.
Runtime credentials and endpoints are configured in Settings.

### Skills

The **Skills** page manages reusable instruction blocks under `<app-data>/skills/`. An AI
agent selects skills by id; the selected instructions are included in its attempt prompt.
Skills contain instructions only (no scripts or tools) and are shared live: editing a
skill changes every agent and workflow that selects it. Creating a project snapshots the
selected skills under `progress/skills/`, so existing projects keep their original
instructions. A skill that is still referenced by an agent cannot be deleted.

The built-in agents include `owner-submit`, `ai-draft`, `review`, and the agents used by
the built-in Requirements Development workflow. Agents can be created,
edited, validated, duplicated, and listed from the **Agents** page or the API below.
Agent, workflow, and blueprint ids are generated when an entry is created (from a readable
name slug, or with a short random suffix when that slug is taken), so the UI only asks for
a name. Names must be unique within each library; ids stay fixed when a name changes.
Duplicating an entry generates a new id and a unique `(copy)` name.
Workflows and agents can also be deleted from their library pages. An agent referenced by a
workflow, or a workflow referenced by a blueprint, cannot be deleted until those
references are removed. Existing projects keep their own compiled workflow and skill
snapshots. Deleted built-in entries are not recreated on restart.

### MCP servers

The **MCP** page manages connection definitions under `<app-data>/mcp-servers/`. A
definition supports stdio (`command`, `args`, and an `env` mapping) or Streamable HTTP
(`url`, static `headers`, and credential headers). It stores only environment
variable names, never credential values; for example a stdio mapping
`GITHUB_PERSONAL_ACCESS_TOKEN: GITHUB_MCP_TOKEN` resolves from the executing machine's
shared environment at attempt time. Runtime-reserved names (`BROOK_*`, `DSH_*`, `CODEX_*`,
`OPENAI_*`, `DEEPSEEK_*`, `PATH`, `HOME`, proxy and loader variables) cannot be referenced
as MCP launch variables, so a definition cannot override the tool bridge or runtime
credentials.

An AI Agent selects servers and tools explicitly with `ai.mcp`:

```yaml
ai:
  agent: dsh
  prompt: Draft the PRD.
  mcp:
    - server: github
      tools: [search_issues, get_issue]
```

`tools` is a non-empty raw tool-name list or the literal `all`; it is never implicit.
Tool grants are the authorization because unattended attempts have no per-call approval
prompt. Codex enforces the selected tools with `enabled_tools`; DSH installs a worker-plugin
guard for `mcp__<server>__<tool>` calls. Only AI Agents on a runtime declaring MCP support
can bind servers; the fake runtime, coordinators, scripts, transfers, and the Agent
conversation assistant do not execute user MCP tools. The conversation assistant can
create/edit MCP assets, bind them to Agents, and probe their tool lists through Brook tools.

Each attempt starts only its selected servers, runs a preflight connection and tool-list
check, and then starts the runtime's own MCP connections. Selected tools missing from the
server fail the attempt before the model runs; failures are recorded with codes such as
`mcp_server_unavailable`, `mcp_credentials_missing`, or `mcp_tool_missing`. Server processes
use the attempt workspace as their working directory and selected environment values as their
environment. A server's own instructions and tool results remain untrusted external input.

Creating a project snapshots selected server definitions under `progress/mcp-servers/`
and records their hashes in `project.yaml` (`mcp_snapshots`). Library edits apply to later
projects; existing projects keep their snapshots. Project snapshots freeze the connection
definition and tool grant, but not the tools a remote server exposes later: explicit tools
that disappear fail, while `all` accepts server-side additions. A server still referenced by
an Agent cannot be deleted. Interactive OAuth is not supported; provide a pre-provisioned
token through the shared environment. The **Probe and list tools** button probes a connection and lists
tools without calling them; stdio probes execute the configured command.

## Blueprints and project composition

A workflow agent can select an execution worker, either through the workflow default or a
agent override. The editor uses a selection list containing `local`, worker presets, and
currently registered worker names. A preset can be created on the Workers page before a
worker registers under that name. Remote attempts write files in the worker-local
workspace; those files are not returned to the coordinator unless a push transfer agent
copies them there. A pull transfer agent on the destination worker copies coordinator
files into its local workspace.

A **blueprint** composes one or more workflow references into a reusable project flow.
Blueprints follow the same name-uniqueness and generated-id rules as agents and workflows.
Blueprints live under `<app-data>/blueprints/`, can include the same workflow more than
once, and add cross-workflow handoffs. Each
workflow entry references a workflow by id, so workflow and agent edits are visible in the
blueprint immediately. Project creation compiles the referenced workflows into project-scoped agent
ids, one frozen workflow, and frozen skill and MCP server snapshots.

The blueprint editor uses the same drag canvas as the workflow editor. Each workflow is a
draggable container that shows its workflow agents and internal edges. Dragging from an agent
to an agent in another workflow creates a handoff. Workflow agents are
edited in the workflow editor, not inside the blueprint; the right sidebar shows the
referenced workflow names, connections, and read-only agent information without exposing
internal connection keys or workflow ids.

When a referenced workflow changes, the blueprint follows it; connections that point at a
removed agent are reported as invalid and block project creation until the owner fixes
them. Each referenced workflow keeps its own coordinator inside its segment; the blueprint
itself has no coordinator and no cross-segment coordinator. Each referenced workflow also
keeps and completes its own loop iterations before its handoffs release. Existing projects never change. Duplicate a blueprint if the old assembly must
remain available for future projects.

## Agent inputs, string parameters, and workspace files

Workflows contain only agent references, edges, one coordinator, and an optional loop. They have no
workflow-level inputs, outputs, string parameters, or default configuration. Each agent
owns its declared `inputs`, `outputs`, `string_params`, prompt, automation settings, and limits.
Agents may declare zero inputs, zero outputs, and zero string parameters.

**File inputs** are workspace-relative file or directory paths with a required flag and a
description.

**File outputs** are workspace-relative file or directory paths with a description. Every
declared output is required. Only agents with AI or TypeScript-script automation may declare
outputs; after automation succeeds, Brook checks that every declared output exists in the
workspace, and a missing output fails the agent with `missing_outputs`.

Inputs and outputs are maintained by the Agent drawer through Brook tools; the Agent Library
editor displays them read-only.

**String parameters** are entries with a unique name, an initial value, a required flag,
and an editable description. All string parameters for one agent are stored in one workspace JSON file
whose path is `string_params.path` (a flat `{"name":"value"}` object). Creating a project
writes each agent's parameter file at its declared path. Agent prompts reference values as
`{{name}}`; values are read from the current workspace JSON file at attempt time, so the
owner can edit them on **Files**. Descriptions are edited in the Agent Library and are not
written into the JSON file. Script agents can read the parameter file directly (for
example with `ctx.readArtifact('inputs/params.json')`).

Automation can still create or modify other files in the workspace except system-managed
`records/`; the stage prompt names the files to produce or change. A declared output must
be named by the prompt so the agent knows where to write it; the engine does not rewrite the
prompt or inject output paths.

Whichever agent is placed first is the starting agent; there is no special initial-agent
type. Its declared inputs are the project's initial inputs: create those files in the
project's `workspace/` on the **Files** page (or through the files API) before the agent
can run. Before an agent starts, Brook checks every required file input and every required
string parameter. If a required file or non-empty directory is absent, or a required
parameter is missing or empty in its JSON file, the agent fails immediately with
`missing_inputs`; add the files or values and use **Retry** to start a new round. Optional
items never block the agent. Creating a project does not seed file inputs; it only writes each
agent's configured string-parameter JSON file.

The timeout lives on the agent that automates the step; unset values use 1800 seconds. There
is no automatic attempt retry and no max-rounds limit. An agent gets one attempt per round;
retry is the explicit owner/coordinator action that starts another execution.

Agent inputs accept any workspace-relative path. There is no required folder
layout: different teams can keep files in different folders. Only `records/` is reserved
for system-generated files. Inputs may be files or directories, and automation
may read and write them in place; the stage prompt tells the agent whether an input should
be modified. Inputs are not copied into attempt materials and directories are not
enumerated by the workflow discovery tools.

Each execution worker uses its own persistent local workspace with the same relative folder
structure. Directory contents must exist locally on the worker that runs the agent. File
inputs that are absent from a remote worker's workspace may be seeded from the coordinator.
Workspace changes are written directly to the active worker's workspace. **Push** and **pull** agents
consequently have a direction: push must run on the worker that holds the source files and
writes the coordinator workspace; pull runs on the worker that should receive the files.

## Agent automation: AI, scripts, and transfers

Each workflow agent or reusable agent selects one automation mode: **None (manual)**, **AI automation**,
**TypeScript script**, **Push files to coordinator**, or **Pull files from coordinator**.
Automated modes run when an agent enters Running (and its required inputs are present), use
the same timeout and attempt tracking, and follow the agent's pass method. Push and
pull agents always use `Automation ready` (`ai_ready`) and run on the agent's selected
execution worker. Their paths are workspace-relative; a trailing slash marks a directory,
and a source and target must both be files or both be directories. Existing target files
are overwritten. `Owner submit` and `Review` still wait for the owner.

A script automation contains inline TypeScript source. Brook writes the source into the
attempt material directory and runs it with Node.js (TypeScript transform enabled). A
top-level script runs normally; a default export (or named `run`) receives a context object
with metadata, the declared inputs, configured environment as `env`, material paths,
and helpers `readInput(path)`, `readArtifact(path)`, and `writeArtifact(path, content)`.
For example:

```ts
export default async function (ctx) {
  const notes = await ctx.readInput('inputs/notes.md');
  await ctx.writeArtifact(
    'artifacts/draft.md',
    `# Draft\n\n${notes}\n\nOwner: ${ctx.env.OWNER_NAME}`,
  );
}
```

Scripts receive the configured environment as `process.env` (in addition to the same
values in `ctx.env`). Scripts run with the agent workspace as their working directory;
`BROOK_INPUTS_DIR`, `BROOK_CURRENT_DIR`, `BROOK_STAGING_DIR`, and `BROOK_WORKSPACE_DIR`
all point at that workspace. `ctx.readInput`, `ctx.readArtifact`, and `ctx.writeArtifact`
read declared inputs and read or write workspace files directly; `records/` is read-only.

The **Context** tab manages the three shared context items for this Brook instance:

- **Instance prompt** — a free-form prompt describing the instance's core function, for
  example continuously improving the requirements and features of a code repository. It is
  included in workflow AI attempts and scopes the Assistant conversation's mission.
- **Accessible paths** — existing absolute, non-symlink directories that agents and the
  Assistant may access outside the project workspace. Each row is `{ path, access, desc }`,
  where `access` is `read` or `write` and the optional `desc` is shown to AI agents next to
  that path. Read/write paths are granted to AI attempts executed on this machine and to
  DSH Assistant conversation turns: DSH workers and the Assistant receive them as
  `additionalWritableRoots` in the sandbox patch, and Codex threads receive them as
  `additionalDirectories`. Reads outside the workspace were already unrestricted; this
  list grants writes. Read-only paths are listed in prompts as context references and
  enable read-only native file tools for DSH Assistant conversations. Remote workers read
  their own `context.paths` and prompt from their `config.yaml`; script agents are
  unsandboxed and ignore the path list.
- **Application data directory** — the storage directory for config, libraries, project
  registry, and projects. The active directory is shown in Context; changing it uses the
  restart behavior described under Application data location below.

Each agent's declared workspace files (inputs, outputs, string parameter file, and transfer
paths) are edited in the **Agent files** section of that agent's editor in the Agents tab.
The Context tab does not manage environment variables or agent files.

Environment variables are configured in **Settings**. They use `.env` format (`KEY=value`
per line, with `#` comment lines and quoted values) and are stored under `environment` in
`config.yaml`. Secret-looking names (matching api key / token / secret / password patterns)
are masked in API responses and the Settings editor; leaving a mask unchanged preserves
the stored value and deleting a line removes the variable. Scripts always receive the real
values. AI stage prompts expand `${NAME}` references from the same map; unknown names are
left literal. Values injected into prompts are sent to the selected agent runtime.

The same **Settings** page also holds the **Assistant conversation defaults**: the runtime,
model, provider, and reasoning effort that the Assistant drawer uses when starting a new
conversation, stored under `assistant` in `config.yaml`.

**Settings** also edits the global **AI concurrency** limit (1–64, stored as
`ai.concurrency` in `config.yaml`). It is the one setting that changes a running
coordinator immediately: saving raises or lowers the cap on attempts running at once
across all projects, raising it starts queued attempts right away, and lowering it lets
in-flight attempts finish before new ones start. Each project still runs one attempt at a
time.

## Manual retry and workflow coordinator

Every workflow defines one **coordinator**. It is a workflow-level special role with a
prompt, agent runtime, optional model options, timeout, and a per-agent failure budget
(default three calls; an optional cumulative token cap is supported). It is not a DAG agent and has no pass/fail state. Agent definitions no
longer have `retries` or `max_rounds`; an agent automation gets one attempt per round.

When an agent enters `failed`, that agent's failure episode triggers the coordinator
automatically. The owner may also ask the coordinator about a failed agent. The coordinator
receives the frozen workflow, the workflow goal/description, its segment's agent definitions
with raw prompts, current states, recent failed attempts, comments/questions, eligible
targets, and previous coordinator decisions. It may read workspace files but cannot create,
modify, or delete files or change workflow definitions. It submits exactly one structured
decision through the workflow tool bridge: `retry` one target agent, or `noop`. The reason is
recorded and, for a retry, injected into the target agent's next attempt prompt.
Coordinator attempts use the same agent runtime registry as agents. The DSH worker plugin and
the Codex MCP server expose the coordinator decision tool through that bridge; coordinator
attempts run without workspace write access. DSH, Codex, and the fake runtime report token
usage when available.

The coordinator runs automatically without owner confirmation. It may target a passed or
failed agent that has already run in its own workflow segment. Retrying resets that target
and every reachable downstream agent that has already run (including passed review gates),
aborts active attempts in that subtree, and re-executes the target before normal dependency
gating continues. Parallel branches outside the target subtree are untouched. The
coordinator may not target an agent, or an ancestor whose retry would rerun it, after an owner
Reject, Stop agent, or Cancel waiting; the owner's manual retry clears those locks.

Coordinator calls are counted independently per triggering agent. `max_calls` defaults to 3
and is configured on the workflow coordinator. An optional `max_tokens` cap counts the
coordinator runtime's reported token usage for the same agent failure episode. A coordinator
retry that fails again does not reset either budget; an agent passing or an owner retry resets
both. When either budget is exhausted, no further automatic coordinator call is scheduled
and the owner can retry manually.

The owner can **Retry from this agent…** on any passed or failed agent. Manual retry is
explicit: it clears human decision locks and coordinator budgets for affected agents. It
accepts an optional note that is injected only into the target's next attempt prompt. The
target and all affected agents return through normal dependency gating; rounds count
executions and have no limit.

Blueprints preserve cross-workflow handoffs and have no coordinator of their own. Each
referenced workflow keeps its coordinator inside its segment. Coordinator and retry target
selection cannot cross segments; cross-segment recovery is an owner decision. Normal
dependency propagation through handoffs still applies.

The v0.9 model removes Request changes, Reopen, generic rework, impact tokens, change
requests, max rounds, per-agent retry settings, and automatic agent attempt retries. Existing
projects are not migrated.

### Coordinator completion gate (optional, off by default)

The coordinator's job can be extended from "answer failures" to "decide whether a completed
agent may continue". A workflow enables this with `coordinator.gate`:

```yaml
coordinator:
  agent: dsh
  prompt: |-
    …judge whether this node may continue…
  gate:
    enabled: true
    max_returns: 3   # default 3, hard limit 20
```

The gate is **off by default**: workflows without `gate` keep the event stream, rounds,
prompts, and failure-path coordinator behavior unchanged, and existing projects are not
migrated. When enabled, every automated (`ai`, `script`, `push`, `pull`) agent with
`pass_method: ai_ready` that finishes and produced its declared outputs does not pass
immediately. It enters `phase: awaiting_gate` (status stays `running`) and a gate
consultation asks that segment's coordinator whether the workflow may continue. Human gates
(`pass_method: review` / `owner_submit`), failed agents, and missing-outputs failures never
enter the gate.

In a gate consultation the coordinator submits one decision:

| Decision | Effect |
| --- | --- |
| `{"action":"proceed","reason":"…"}` | The node passes (`agent.passed` with `by: "gate"`) and its downstream unlocks. |
| `{"action":"retry","target_agent_id":"…","reason":"…"}` | Sends an upstream AI agent back: `applyRetry` resets that target and every reachable downstream (including the asking node), starts a new round, and injects the reason into the target's next prompt (`## Recovery instruction`). |
| `{"action":"noop","reason":"…"}` | No automatic action: the node stays `awaiting_gate` and waits for the owner. |

Returns are bounded per triggering agent by `gate.max_returns` (persisted per triggering
agent id as `gate_returns` in `progress/loops.yaml`, with `gate_consultations` counting
consultations). Every agent that triggers a return has its own quota, so exhausting one
agent's returns does not block another agent's returns. A retry target must be an upstream
ancestor of the asking node in the same segment, have an AI worker, have already run, not be
running, and not be blocked by a human Reject/Stop/Cancel lock. Once the triggering agent's
return limit is reached, a retry is not applied: the node stays `awaiting_gate` with
`agent.gate.blocked_reason`, a `gate_blocked` Inbox item appears, and the owner chooses one of
three actions: `accept-gate` (let it pass), `reopen-gate` (grant one more return to that
triggering agent and consult again), or `stop-gate` (fail the node as `aborted_by_owner`; it
and its ancestors become human locked). A coordinator that fails, times out, makes no
decision, or picks an invalid target also stops the gate and waits for the owner instead of
silently passing. The same applies after a service restart that interrupts a consultation.

Gate consultations count toward `loop.coordinator_calls` / `loop.coordinator_tokens` (the
loop-wide budget) but not toward the per-agent failure episode `coordinator.calls`. Entering
the next `loop` iteration resets `gate_returns`, `gate_consultations`, and
`gate_return_bonus`.
Events `agent.gate.requested` / `returned` / `proceeded` / `blocked` keep only references and
a short reason excerpt (`reason_excerpt` ≤ 200 characters). The project page shows each
enabled gate's per-agent returns, consultations, and blocked nodes with the three owner
buttons; the workflow editor exposes the gate switch and return limit.

## Workflow-level loops

A workflow definition may set `loop: { count, budget? }`. `count` is a positive integer
up to 1000; omitting `loop` means one execution. The whole workflow segment runs `count`
times. Every agent, including owner gates, reruns on every iteration; workspace files are
shared across iterations, and an attempt prompt includes its iteration number and count.
Agent `round` remains an execution counter and keeps increasing.

When all agents of the segment have passed, the loop starts the next iteration by resetting
its agents and restarting its entry agents, or, on the final iteration, marks the loop passed
and releases every outgoing handoff. A failed agent does not advance the loop: owner or
coordinator retry stays within the current iteration. After a loop has passed, an owner
retry in its segment reopens that final iteration; it does not restart the count.

In a blueprint, each referenced workflow loops independently and releases its handoffs only
after its final iteration passes. A blueprint has no loop of its own. `loop.budget` may cap
total coordinator calls and/or tokens across all iterations of that workflow (separate from
the per-agent coordinator budget). An owner retry resets the loop-wide budget for the
affected segments.

The project page shows each looping workflow's iteration and a **Stop loop** action. Stop
loop is workflow-level and immediate: active attempts and coordinator attempts in that
segment are aborted, running agents fail with `loop_stopped`, open questions are closed, no
further iteration starts, and handoffs stay held. An owner retry in that segment clears the
stop and resumes the current iteration. Loop state is stored in `progress/loops.yaml`;
existing projects without a loop state file are treated as `count = 1`. A workflow's
coordinator gate counters (`gate_returns`, `gate_consultations`, `gate_return_bonus`) are
reset when the loop advances to its next iteration.

## Agent questions (v0.5 extension)

An AI automation agent can pause and ask the project owner one free-text question through its
agent's `ai.ask_user_level` level:

| Level | Max questions per agent round | Behavior |
|---|---:|---|
| `off` | 0 | No question tool; the prompt says there is no interactive owner. |
| `low` | 1 | Ask only when blocked by missing critical information. |
| `medium` | 3 | Ask about important ambiguities; default for newly created AI agents. |
| `high` | 6 | Ask more proactively about material ambiguities. |

The question is persisted before the attempt waits, shown on the agent, Agent detail,
and owner Inbox, and recorded under `progress/questions/<agent-id>.json`. The Inbox groups
pending items by project and lets the owner answer an open question directly; Agent detail
still shows the full Q&A history. The agent stays `running` with phase `awaiting_answer`; the
attempt timeout is paused while waiting. The owner's answer resumes the same attempt, while
`Stop agent` aborts it and fails the agent with `aborted_by_owner`. Answered questions (with
round/attempt labels) are included in later attempts for the same agent. Only the single
owner can answer; questions never approve or advance the workflow. Existing definitions
without `ask_user_level` behave as `off`, so upgrading does not enable questions for old
projects.

DSH exposes the tool as `workflow_ask_user` through the worker plugin; the DSH adapter
provisions a worker profile with the bundled plugin automatically. Codex gets the same tool
through a small stdio MCP server bundled with `@brook/adapter-codex`; the per-attempt token
is forwarded through environment variables, not written into project files.

## Agent conversations (v0.8)

The **conversation center** is a local owner-facing workspace embedded in the app shell's
three-column layout: a persistent left conversation rail (brand, New conversation, search,
conversation list, and the bottom-left More navigation panel), the current route content in
the middle (the conversation panel on `/conversations[/:conversationId]`), and a collapsible
right Sidebar on conversation routes (Related projects). The old top-bar tabs and **Settings**
live in **More**, grouped as Workspace / Library / System; legacy `/agent` bookmarks redirect
to `/conversations`. A new conversation
uses the **Assistant conversation defaults** configured in **Settings** instead of asking
again in a dialog: the runtime (any registered runtime whose descriptor declares
`capabilities.conversation: true`; the built-in DSH, Codex, and fake runtimes do) and an
optional model, provider, and reasoning effort through the same `agentRuntimes` config and
credentials that workflow Agents use. Leaving the runtime blank picks the first available
conversation runtime (DSH before Codex). Runtime and model are fixed once a conversation
exists; start a new conversation to change route.

The defaults live under `assistant` in `config.yaml` and are readable/writable through
`GET/PUT /api/assistant-settings`:

```yaml
assistant:
  runtime: dsh                 # blank: first available conversation runtime
  model: ...                   # blank: the runtime's default model
  provider: ...                # optional, mainly DSH
  reasoningEffort: ...         # optional
```

`POST /api/conversations` accepts `{ runtime?, model?, provider?, reasoning_effort?,
project_id? }`: an omitted `runtime` starts with the configured defaults, and omitting
model/provider/reasoning effort inherits the configured default when the conversation runs
on the configured runtime. A request that names a different runtime uses only the fields it
sends.

Conversation storage is deliberately small:

```text
<app-data>/
  agent-skills/<id>.md                 # seven built-in operator guides (seeded, editable files)
  conversations/<conv-id>/
    conversation.yaml                  # runtime/model route + SDK session_ref + timestamps
    messages.jsonl                     # final user/assistant text for UI display only
    workspace/                         # empty SDK scratch cwd
    runtime/...                        # DSH patches and native DSH session files
```

- **The SDK session is the model context.** DSH resumes with `DeepSeekHarness.resumeSession`
  and Codex with `Codex.resumeThread` using `session_ref`. Brook's `messages.jsonl` is only a
  display mirror and is never replayed as prompt context. If a session cannot be restored the
  turn fails with `session_missing` instead of silently starting with a blank context.
- **No tool/turn audit files.** Only final user and assistant messages are written to
  `messages.jsonl`. Streaming text, tool calls, errors, and running state exist only in the
  server process and are lost on restart. A conversation's metadata and visible messages
  survive restart; an unfinished turn simply leaves a last user message that the UI marks
  as unanswered.
- **The agent writes through Brook tools.** A stdio MCP bridge (`apps/server/conversation-mcp.mjs`)
  forwards `brook_*` calls to a turn-scoped internal HTTP endpoint. The endpoint validates the
  active turn token and then calls the same `ProductService` / `ProjectFiles` methods as the
  UI: library CRUD + validation, project creation and owner actions (including retry and
  asking the coordinator),
  comments, and workspace file access. Library updates require the revision returned by a
  read; agent actions use that agent's revision while `start` uses the project revision. A 409
  is returned to the model, which must read again before retrying.
- **Native filesystem/shell tools are opt-in for DSH and use the shared Context paths.**
  By default the auto-provisioned `brook-agent` profile disables its shell and filesystem
  tools and runs read-only, so the conversation writes only through Brook tools. Add
  existing absolute directories (no symlinks) as **Read / write** entries under **Context
  → Accessible paths**; the same list feeds DSH workflow attempts and the Assistant. When
  at least one accessible path exists, the next conversation turn enables native file
  tools in the `brook-agent` profile: read-only paths turn on read/readImage only, while
  any read/write path switches the profile to `workspace-write` with
  `additionalWritableRoots` and enables the native bash/PowerShell tool. Both modes replace
  the fs backend with `@deepseek-ai/dsh-fs-sandbox`. Writes are then allowed only in the
  read/write roots, the conversation workspace, and OS temp directories; other paths stay
  read-only. DSH does not confine reads once file tools are enabled: any file readable by
  the OS user can be read. Remove all accessible paths to return to the tool-less
  read-only profile. Read-only Context paths are also listed in the Assistant's system
  prompt as references. Project state still belongs to `ProductService`; the agent never
  directly edits `progress/`, frozen project snapshots, `config.yaml`, or credentials.
- **Codex is currently less isolated than DSH.** Codex conversations run in the empty
  conversation workspace with the read-only sandbox, no network, and shell feature flags
  disabled; shared Context paths are passed as additional read-only directories. The CLI
  still loads the user's `CODEX_HOME` (`~/.codex`) config, hooks, plugins, skills, and MCP
  servers. Treat it as the local Codex environment rather than a DSH-equivalent restricted
  profile until `CODEX_HOME` isolation is added.
- **Operator skills** live separately from the Agent Skill library: `<app-data>/agent-skills/`
  contains `brook-core`, `brook-author-skill`, `brook-author-agent`, `brook-author-workflow`,
  `brook-author-blueprint`, `brook-author-mcp`, and `brook-operate-project`. The system
  prompt carries the Context prompt as the session scope, the two core functions (maintain
  Brook assets; proactively recommend an existing Workflow or Blueprint that fits the
  owner's need, or analyze existing Agents/Skills and assemble or reuse a workflow for it),
  the core guide, and an index of the other guides; the agent calls
  `brook_load_skill` before editing each type. They are instructions, not a security
  boundary. MVP has no server-enforced confirmation UI — the guides ask the agent to confirm
  destructive actions with the owner in the conversation, while validation, revisions,
  retry/coordinator gates, and state-machine rules are enforced server-side.
- **UI messages only.** The Agent drawer is mounted at the app shell, so it remains available
  on every page. It picks a conversation from the selector, creates a new one, shows the
  final message transcript, polls while `running`, and offers Send / Stop. It does not show
  tool traces (there is nowhere to read them from).
- **The transcript opens on the newest message.** Selecting a conversation places the
  transcript viewport at the bottom before the first paint, so the latest turn is what the
  owner sees instead of the oldest one. Updates that arrive while the conversation is open
  (new turns, the running indicator) only follow the bottom while the reader has not scrolled
  up; reading back through earlier messages is never pulled down.

The title is derived from the first user message; there is no rename/delete UI yet. A session
can be continued from its files after a server restart as long as the selected runtime's
native session still exists. See `docs/PRD-Agent-Conversation-v0.8.md` for the full contract and
tool list.

## Agent adapter architecture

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

## Real DSH worker setup

The DSH adapter is built in (`@brook/adapter-dsh`) and drives DSH through the official
`@deepseek-ai/dsh-sdk-client` SDK (`DeepSeekHarness` and its JSON-RPC client). The
deployment layer owns the DSH installation, worker profile, plugins, and credentials; the
project only holds copied workflow state and its own session logs. The adapter
auto-provisions the `workflow-worker` profile under its profile home (`DSH_HOME` by
default) on first health
check/attempt and the bundled `@brook/dsh-worker-plugin` is linked into it. No manual
profile install is required for a fresh installation.

When the writable `profileHome` differs from the deployment `home`, the generated
profile references `<home>/.credentials.yaml` if it exists, so credentials remain in the
deployment DSH home rather than being copied into the project or app data.

The optional deployment script can pre-provision or verify the profile explicitly:

```sh
pnpm --filter @brook/dsh-worker-plugin build
pnpm --filter @brook/adapter-dsh build
DSH_HOME=/path/to/dsh-home node deploy/adapters/dsh/install-profile.mjs
```

The generated `workflow-worker` profile is based on `@deepseek-ai/dsh-sdk-minimal` and:

- enables native file and shell tools (`tool-fs` with read/write/edit, and the persistent
  shell) with the sandbox set to `workspace-write` on the agent workspace plus any
  configured read/write `context.paths`; native file tools use the sandbox-enforcing
  `@deepseek-ai/dsh-fs-sandbox` backend;
- mounts `@brook/dsh-worker-plugin`, which exposes the four workflow I/O tools and the
  conditional `workflow_ask_user` tool through the per-attempt Attempt Tool API;
- mounts `@deepseek-ai/dsh-credentials-local` so the worker resolves deployment-layer
  credentials from `DSH_HOME/.credentials.yaml`;
- uses no interactive answerer, subagents, or Web search; user-selected MCP servers are
  mounted only for the current Agent attempt. A worker-plugin guard denies MCP tool calls
  outside the Agent's tool grant. The only owner-question channel is `workflow_ask_user`.
  Brook skills are injected as prompt sections from the project's frozen skill snapshots,
  and selected MCP definitions are mounted as attempt-scoped MCP servers. The model can read and write
  declared workspace paths with the native tools, with the stage prompt deciding whether
  an input should be modified.

The default config includes `dsh` and `codex` runtime entries so built-in SDKs are
selectable immediately; runtime credentials and endpoints are edited in the Settings page or
`<app-data>/config.yaml`. Workflow agents and reusable agents select the agent runtime and model directly.
`provider` and `model` are optional: omitted values use the SDK defaults. Minimal example:

```yaml
agentRuntimes:
  dsh:
    adapter: "builtin:dsh"
    options:
      workerProfile: "workflow-worker"
      # Optional writable home for the auto-provisioned Brook worker profile;
      # defaults to `home` (the deployment DSH_HOME). A separate profileHome
      # lets a read-only deployment DSH_HOME share credentials.
      # profileHome: "/path/to/app-data/dsh-home"
      # Optional: explicit DSH Agent CLI entry. When omitted, the SDK resolves its
      # same-version bundled @deepseek-ai/dsh package.
      # dshBin: "/opt/dsh/npm/lib/node_modules/@deepseek-ai/dsh/lib/bin.js"
      # Optional pi-ai provider routes mounted in both the workflow worker and
      # the conversation profile (keys are DSH pi-ai provider ids).
      # providerRoutes:
      #   opencode-go:
      #     apiKeyEnv: OPENCODE_API_KEY
      #     baseURL: "https://opencode.ai/inference/go/openai/v1"
      # Optional route used when an agent or conversation leaves provider/model blank.
      # defaultProvider: "opencode-go"
      # defaultModel: "deepseek-v4.1-flash"
```

An agent configures the agent/model directly, for example:

```yaml
ai:
  agent: dsh
  provider: "deepseek-official"
  model: "deepseek-flash"
  prompt: "..."
```

The DSH adapter launches one DSH runtime process per attempt through the SDK with the
worker profile and a per-attempt launch patch:

```text
agent <dsh-bin> --profile workflow-worker --patch <project>/progress/runtime/attempts/<attempt>/dsh-launch.patch.yml
```

The launch patch points the DSH JSONL session root at
`<project>/progress/runtime/dsh/sessions`. The attempt token and Attempt Tool API location
are passed only through the child environment; neither is written to project files or
logs. On timeout/abort the SDK closes/reaps the runtime process (protocol shutdown, then
stdin EOF, SIGTERM, and SIGKILL ladders) and the core has already revoked the token.
The legacy `executable` option is still accepted when it points at the DSH Agent CLI
entry; `dshBin` is the direct, preferred option.

When agent `provider` / `model` are omitted, the DSH SDK applies its own default route
(`deepseek-official` / `deepseek-v4-flash` in DSH 0.3.x). Explicit ids must come from the
provider route available in the generated profile. The profile's base bundle only ships
`deepseek-official`; set `providerRoutes` (then select that provider on the agent or
conversation) to use a pi-ai route such as `opencode-go` or another provider shipped by the
installed DSH. `apiKeyEnv` is resolved through the deployment's DSH credentials store (or
the child environment), so the key should be stored under that name.

## Codex SDK worker setup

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

## Architecture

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

- Four top-level agent states: `not_run`, `running`, `passed`, `failed`; `round` is a
  separate numeric field; `running` agents have a `phase`.
- The single recovery action is `retry(agentId, note?)`. It resets the target and every
  reachable descendant that has run, aborts their active attempts, leaves not-yet-run
  descendants alone, and re-executes through normal dependency gating. Parallel branches
  outside the target subtree are untouched. A manual retry clears human decision locks and
  coordinator budgets for affected agents.
- `Reject` fails the agent with reason `rejected` and does not advance downstream agents.
- Each workflow has one workflow-level coordinator, not a DAG agent. It runs automatically
  when any agent enters `failed` and may request one retry in its segment or take no action.
  Per-agent budgets default to three coordinator calls and reset on pass or owner retry.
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

## API overview

Main endpoints (all JSON except SSE):

- Agent library: `GET/POST /api/agents`, `GET/PUT /api/agents/:id`,
  `DELETE /api/agents/:id`, `POST /api/agents/:id/duplicate`,
  `POST /api/agents/validate`
- Skill library: `GET/POST /api/skills`, `GET/PUT /api/skills/:id`,
  `DELETE /api/skills/:id`, `POST /api/skills/:id/duplicate`,
  `POST /api/skills/validate`
- MCP server library: `GET/POST /api/mcp-servers`, `GET/PUT /api/mcp-servers/:id`,
  `DELETE /api/mcp-servers/:id`, `POST /api/mcp-servers/:id/duplicate`,
  `POST /api/mcp-servers/validate`, `POST /api/mcp-servers/probe`
- Workflows: `GET/POST /api/workflows`, `GET/PUT /api/workflows/:id`,
  `DELETE /api/workflows/:id`, `POST /api/workflows/:id/duplicate`,
  `POST /api/workflows/validate`
- Library ids are generated by the server when a create payload omits `id`; an explicit
  `id` is still accepted. A `POST .../:id/duplicate` body may carry `name`; the server
  rejects names that collide with another entry in the same library.
- Blueprints: `GET/POST /api/blueprints`, `GET/PUT /api/blueprints/:id`,
  `DELETE /api/blueprints/:id`, `POST /api/blueprints/:id/duplicate`,
  `POST /api/blueprints/validate`
- Workers: `GET /api/workers` lists the single live registration for each worker name
  (with its instance id and registration time), the built-in local worker, and worker
  presets.
- Worker presets: `GET/POST /api/worker-presets` and `DELETE /api/worker-presets/:name`
  manage the predefined worker names available to workflows.
- Runtime introspection: `GET /api/agent-runtimes`, `GET /api/agent-profiles`
- Context: `GET/PUT /api/context` — the current workspace's prompt and accessible paths.
  Context paths must not point into `<app-data>/workspaces/`, at `<app-data>` itself or at
  one of its ancestors (`400`).
- Environment: `GET/PUT /api/environment` — shared non-secret environment variables;
  secret-looking values are masked in responses.
- Agent settings: `GET/PUT /api/agent-settings` — redacted runtime configuration;
  secrets are write-only and updated values apply to future attempts without restart
- AI concurrency: `GET/PUT /api/ai-settings` with `{ concurrency }` (1–64) — the global
  cap on concurrent AI attempts; unlike other config edits it applies to the running
  coordinator immediately (raising it starts queued attempts, lowering it lets in-flight
  attempts finish)
- Agent conversations: `GET/POST /api/conversations`, `GET /api/conversations/:id`,
  `POST /api/conversations/:id/messages`, `POST /api/conversations/:id/cancel`. Conversation
  files hold only the session pointer and a UI message mirror; see Agent conversations above.
- Workspaces (deployment level): `GET /api/deployment/workspaces` (metadata only: id,
  name, status, createdAt, current), `POST /api/deployment/workspaces` with
  `{ name, copyAssetsFrom? }` (creates and switches to a new workspace; `copyAssetsFrom`
  copies only the asset libraries), `DELETE /api/deployment/workspaces/:workspaceId`
  (stops the workspace runtime, removes its registry entry and deletes `workspaces/<id>`;
  `400` for the current or the last workspace, `404` for an unknown id; returns
  `{ current, workspaces }`), `GET /api/deployment/current-workspace`, and
  `POST /api/deployment/current-workspace` with `{ workspaceId }` to switch. Names are
  trimmed and must be 1–60 characters; duplicate names are allowed; the current workspace
  can only be switched between active workspaces.
- System: `GET /api/system` includes the deployment app data directory, the
  `currentWorkspace` (`id`, `name`, `dir`), the workspace count, `workspaceBoundary.denied`
  and pending location information; the library directories and `configFile` fields refer
  to the **current workspace**. `PUT /api/system/app-data` with `{ appDataDir, copy? }`
  stores the directory for the next start
- Projects: `GET/POST /api/projects`, `GET /api/projects/:id`,
  `POST /api/projects/:id/start`, `GET /api/projects/:id/events`,
  `GET /api/projects/:id/stream`. Project creation accepts either `workflowId` or
  `blueprintId`.
- Project agents: `GET /api/projects/:id/agents/:agentId`, plus `submit`, `approve`,
  `reject`, `retry` (optional `note`), `coordinator` (ask the workflow coordinator about a
  failed agent), `stop-agent`, `cancel-waiting`, `accept-gate`, `reopen-gate`, `stop-gate`
  (owner decisions on a coordinator gate blocked on the owner), `comments`, and
  `POST /api/projects/:id/agents/:agentId/questions/:questionId/answer`
- Files: `GET /api/projects/:id/files`, `GET .../files/content`,
  `GET .../files/download`, `PUT .../files/content`, `POST .../files`
- Inbox: `GET /api/inbox`, `GET /api/projects/:id/inbox` (the same attention items the
  notifications deliver, projected with the Inbox's own fields and interactive actions)
- Notifications (off by default): `GET/PUT /api/notifications/settings` (credentials are
  masked and a masked value keeps the stored credential), `GET /api/notifications/deliveries`
  (metadata only, default 50), `POST /api/notifications/channels/:id/test`
- Internal Attempt Tool API: `POST /internal/attempts/:attemptId/tool` with per-attempt
  bearer token and `X-Agent-Protocol-Version`; only the owning active attempt can use it.
  It serves the workflow I/O tools, the blocking `askUser`/`workflow_ask_user` question
  tool, and the coordinator decision tool for coordinator attempts (which may only read
  files and submit one decision).
- Internal Conversation Tool API: `GET /internal/conversations/:id/tools` and
  `POST /internal/conversations/:id/tool` with the active turn's bearer token, protocol header,
  and matching turnId. It is the only path from the conversation MCP bridge to Brook tools.
- Internal worker protocol (v5): registration (must carry the worker's `workspaceId`),
  heartbeat, long-poll job fetch, attempt status, and completion under
  `/internal/workers/*`. Workers connect out to the coordinator, carry
  `X-Brook-Workspace-Id`, and reject jobs addressed to another workspace.
- SSE: per-project and global invalidation streams. Events are hints; clients refetch
  authoritative state.

State-changing agent/workflow/blueprint/skill/project requests require `If-Match` with the
current revision. `GET /api/workflows/:id` returns the reference entry plus its resolved
agents; `GET /api/blueprints/:id` returns the reference entry plus resolved workflows and
agents. Authoring libraries are edited as current definitions; projects
always keep their own compiled snapshot.

## Triggers (schedules and GitHub events)

A trigger is a first-class workspace library entry
(`<workspace>/triggers/<id>.yaml`): one trigger source (`kind`) + one target
(workflow or blueprint) + one config state (`enabled`). Firing a trigger creates
a project from its target and starts it through the same `createProject` +
`startProject` path the manual flow uses; triggered projects still wait for the
owner exactly like any other project.

- Kinds: `schedule` (five-field cron in an IANA time zone, compiled from the
  editor presets) and `github` (deterministic repository / event / action /
  filter matching). New sources are a new `TriggerKindDefinition`.
- Storage: `triggers/<id>.yaml` (definition + `next_fire_at`),
  `triggers-activity/events/<id>.jsonl` (one activity row per decision) and
  `triggers-activity/claims/<id>/*` (idempotency claims). All of it is plain
  files; a coordinator restart rebuilds the schedule from disk.
- A trigger run goes through `TriggerRunner`: claim → overlap policy → hourly
  limit → target check → create project → (GitHub) event file → start → record
  activity. `queue one run` uses a single slot (`pending_scheduled_at`).
- GitHub events: `inputs/trigger-event.json` is written into the project as a
  read-only, untrusted data file. It is produced by the system path
  (`ProjectFiles.writeSystemFile`) and cannot be overwritten through the project
  files API or agent tools. The workflow entry agent may declare
  `inputs: [{ path: "inputs/trigger-event.json", required: false }]` to read it
  with `readInput`; without a declaration `readInput` throws `not_declared` and
  the agent can still read it with `readArtifact`.
- No inbound GitHub transport is registered yet: `GitHubTriggerIngress.handle()`
  is the single ingress entry point, `receives_events` stays `false` and the UI
  shows `Not receiving events` instead of any webhook URL.
- Operational switches: `BROOK_TRIGGERS_DISABLED=1` keeps the definitions but
  never starts the scheduler, `BROOK_TRIGGER_TICK_MS` (default 15000) and
  `BROOK_TRIGGER_MISSED_GRACE_MS` (default 120000) tune evaluation.

Endpoints: `GET/POST /api/triggers`, `POST /api/triggers/preview-schedule`,
`GET/PUT/DELETE /api/triggers/:id`, `POST /api/triggers/:id/pause`,
`POST /api/triggers/:id/resume`, `POST /api/triggers/:id/run-now`,
`GET /api/triggers/:id/activity`. Every write requires `If-Match` with the
current revision (a stale revision answers `412`), and `trigger.changed` is
broadcast over the existing SSE stream.

## Testing and verification

```sh
pnpm test       # all package tests
pnpm verify     # build + tests
```

Implemented test layers:

- `packages/core/test/state-machine.test.ts` — workflow state-machine tests: start,
  activations, review/AI phases, missing-input/parameter start failures, retry subtree
  reset, human decision locks, coordinator budget reset, not_run gating, and execution
  counting without a round limit.
- `packages/core/test/agents.test.ts` — agent tests: validation (including the
  question level and string parameters), built-in agents, revisioned updates, and duplication.
- `packages/core/test/workflow-planning.test.ts` — worker placement precedence, return
  return-path inheritance, and rejection of a missing downstream return selection.
- `packages/core/test/config-migration.test.ts` — legacy library path-key and directory
  migration to `workflows` and `agents`.
- `packages/agent-adapter-kit/test/kit.test.ts` — shared adapter-kit tests for prompt
  sections (including skills), environment filtering, and health caching.
- `packages/agent-adapter-kit/test/mcp.test.ts` — stdio MCP fixture tests for tool
  probing, environment-variable-only launch environments, missing credentials, and preflight
  tool checks.
- `packages/core/test/mcp.test.ts` — MCP library validation and CRUD, secret-boundary
  checks, Agent bindings, and duplicate/unsupported-runtime rules.
- `apps/server/test/mcp.test.ts` — API-level MCP CRUD/probe, project snapshots, reference
  deletion protection, and the MCP definitions/environment handed to an attempt.
- `apps/server/test/integration.test.ts` — service/API integration tests with the fake
  agent: full Requirements Development flow, review records, event audit, AI timeout,
  reject and manual retry, coordinator retry/no-op and human-decision locks, per-agent
  coordinator call budgets, blueprint coordinator scoping,
  workspace edits during AI drafting, direct input upload, same-origin host-mapping access, workflow
  validation/optimistic concurrency, agent CRUD plus assembly into a workflow, agent
  questions (answer/resume, paused timeout, level cap, legacy-off behavior, stop agent,
  retry context, service-restart recovery),
  agent settings redaction/update/hot-reload, plus the adapter catalog and
  default SDK profile/runtime health, skill CRUD and project skill snapshots, live
  agent/workflow/blueprint references and reference deletion protection, blueprint
  assembly/validation, worker
  registration/dispatch/completion, and waiting-worker
  cancellation.
- `packages/adapters/dsh/test/adapter.test.ts` — 17 DSH SDK adapter tests with a stub DSH
  Agent CLI: health/profile checks, SDK JSON-RPC lifecycle, per-attempt env and
  tool-bridge credentials, project-local session storage, failure handling, and
  abort/process termination, question prompt/env injection, and automatic worker-profile
  provisioning with provider routes and default provider/model, coordinator mode
  prompt/env/read-only patch, token-usage reporting, plus user MCP patch generation, guard
  policy env, preflight failure, and secret-free launch patches.
- `packages/adapters/codex/test/adapter.test.ts` — 11 Codex SDK adapter tests with a stub
  Codex CLI: health, thread execution in the agent workspace, directory inputs, MCP
  configuration, stdio `workflow_ask_user` / coordinator-decision protocol tests, user
  MCP launcher/header configuration, preflight failure, and secret-free config values.
- `packages/adapters/dsh-worker-plugin/test/plugin.test.ts` — 5 plugin tests for
  conditional question/coordinator-tool registration, Attempt Tool API forwarding, and the
  MCP tool-grant guard.
- `apps/server/test/conversations.test.ts` — Agent conversation files, new/send/isolate/409/
  cancel, restart reload, internal tool auth, Skill update, project creation + start, and
  project file read/write through the turn-scoped tool API.
- `apps/server/test/conversation-mcp.test.ts` — the stdio MCP bridge's initialize,
  tools/list, and tools/call forwarding over the internal conversation HTTP API.
- DSH adapter tests additionally cover the restricted `brook-agent` profile, the per-turn MCP
  patch (without secret values in the file), resume, and a `turn/end` error mapping. Codex
  tests cover conversation threading/MCP configuration, resume, and shell feature disabling.
  DSH conversation tests also cover opt-in shared Context read/write paths: fs-sandbox,
  workspace-write, additionalWritableRoots, and validation of missing/relative roots.

Manual/real acceptance run in this implementation environment (DSH 0.3.0-rc.3):

- Installed the worker profile into a temporary deployment `DSH_HOME`, verified with
  `dsh --profile workflow-worker --dump-config` that shell/file tool rows are disabled and
  the Brook worker row is composed.
- Started the product server bound to DSH profiles, created a single-agent AI smoke project
  through the HTTP API, and observed the real DSH worker produce `artifacts/smoke.md`
  through `workflow_write_artifact`; the agent passed in round 1. DSH JSONL session files
  were written under `<project>/progress/runtime/dsh/sessions`, and no credential or
  profile files were placed in the project.
- Started a real coordinator and a separate worker process. The agent first parked in
  `waiting_for_worker`; after registration it ran on the worker, answered a coordinator-side
  agent question, and wrote workspace files into the worker-local project workspace.

The Playwright specs in `e2e/` exercise the SPA end to end (project creation/start, file
uploads, AI draft, review records, retry confirmation, inbox, workflow
editor validation/save). A Chromium binary could not be downloaded in this environment, so
those specs were not executed here; `pnpm exec playwright test --list` confirms the suite
loads. To run them:

```sh
pnpm exec playwright install chromium   # or BROOK_E2E_CHROMIUM=/path/to/chrome
pnpm e2e
```

## Scope

This is the v0.11 single-owner product: no login/accounts, no participants/roles/reviewers,
no multi-user permissions, no realtime collaboration, no artifact versions/diff/rollback,
no Run layer, no Office/PDF generation, and no reminders, escalation, or notification action
callbacks; external notifications are off by default and, once a channel (e.g. QQ email) is
configured, send one-way alerts with a deep link back to Brook. MCP support is for
stdio and Streamable HTTP tools with pre-provisioned environment tokens; interactive OAuth,
resource/prompt templates, and persistent MCP connection pools are out of scope. Agent conversations
have no durable turn/tool audit, no enforced approval UI, and no conversation rename/delete. Agent and
workflow libraries and blueprints are local to the application data directory. Worker
execution is supported only on a trusted private network with no worker authentication;
the coordinator's UI must not be exposed to untrusted networks. Blueprints have no history
or nested blueprints: projects keep their own resolved snapshot, and duplicating a
blueprint is the way to preserve an old composition. Multi-user collaboration remains future
work and is prioritized only where it strengthens the experience-to-execution loop;
project/agent ids and the Agent Runtime SPI are kept ready for it.
The long-horizon goal and the missing primitives are recorded in principle 04; this Scope
describes what v0.11 actually implements today.

## License

MIT — see [LICENSE](../LICENSE). The copyright notice reads
`Copyright (c) 2027 Brook contributors`. Contributions are licensed the same way
(inbound = outbound, no CLA); see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md) for development setup, the commands to run
(`pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm verify`, `pnpm e2e`), commit conventions,
and what a pull request should contain. Community expectations are in
[CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md); issue and pull request templates live in
`.github/`. Anything you contribute must be yours to license this way — do not add
third-party code, binaries, or assets without stating their source and licence.

## Security

See [SECURITY.md](../SECURITY.md) for how to report a vulnerability privately (GitHub Security
Advisories). Please do not open public issues for security problems, and never paste
credentials, tokens, private keys, or internal hostnames and IP addresses into an issue,
a pull request, or a document. The deployment constraints that are by design — single owner,
no login, workers without authentication on a trusted private network — are listed in
[Scope](#scope) above.
