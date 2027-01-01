# Implementation notes — v0.4 single-owner core

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

This document records what was implemented for the v0.4 PRD/technical design, how each
acceptance criterion is covered, and the remaining verification limits.

## Delivered components

- `packages/contracts` — shared Zod/TypeScript contracts for templates/workflows, agent
  state, projects, comments, change requests, inbox, events, API bodies, and app config.
- `packages/core` — template validation, built-in Requirements Development template,
  app-level template library, DAG/rework validation, workflow state machine, flexible
  WorkspaceProbe, serial `ProjectActor`, journal/checkpoint persistence, event log, inbox
  and review-record projections, attempt materials and canonical Worker Tool API tools,
  attempt scheduler, project files API, app config, and `ProductService`.
- `packages/agent-runtime` — AgentRuntime SPI, protocol version, registry, and four
  canonical worker operations. The worker tool bridge also carries per-attempt
  credentials as an out-of-process adapter extension.
- `packages/adapters/fake` — deterministic fake agent for tests and credential-free UI
  development (success, failure, crash, missing/empty output, and timeout/sleep modes).
- `packages/adapters/dsh` — DSH stdio JSON-RPC adapter: per-attempt launch patch for
  project-local JSONL sessions, minimal child environment, tool-bridge env, per-attempt
  process, initialize/prompt/wait/shutdown flow, abort termination, health checks, and
  project-scoped session references.
- `packages/adapters/dsh-worker-plugin` — DSH profile plugin exposing exactly the four
  `workflow_*` tools and denying every non-workflow tool at `tools/pre-execute`.
- `apps/server` — Fastify RPC service, SSE invalidation streams, Worker Tool API endpoint,
  static SPA hosting, workspace watcher, project/agent runtime bootstrap, and shutdown.
- `apps/web` — React SPA with Projects, Project graph (React Flow), Agent/Review, Files
  (CodeMirror + sanitized Markdown preview), Inbox, Template Library/editor (React Flow
  drag/connect, rework edges, validation), and Settings (runtime/profile health, paths).
- `deploy/adapters/dsh/install-profile.mjs` — deployment-layer installer for the
  `workflow-worker` profile; starts from `dsh-sdk-minimal`, disables shell/file tools,
  mounts the Brook plugin and local credentials provider, installs it into the profile,
  and verifies the composed tree with `dsh --dump-config`.
- `deploy/local/run.sh` — local build/start/stop/status/logs/test helper for running the
  app directly on this machine during the testing phase. The server's same-origin Origin
  check accepts a host port mapping/reverse proxy when Origin matches the request Host;
  foreign origins remain rejected.

## Acceptance criteria coverage

| AC | Implementation / verification |
|---|---|
| AC-01 | Template library and editor exist; template validation covers schema, DAG, reachability, AI prompts, ai_ready prerequisites, unique outputs, review rework ancestors, and limits. React Flow canvas supports dragging agents, connecting/deleting normal edges, auto layout, and dashed rework edges bound to the review agent's rework target. Validation is covered by API tests; editor save/validation spec is in `e2e/`. |
| AC-02 | Projects copy the workflow into `progress/workflow.yaml`, write the digest into `project.yaml`, and verify it on load. Template updates only affect new projects. The copied workflow is read-only through the API; digest mismatch marks the project read-only. |
| AC-03 | No `runs/` directory or Run model; rework uses Change Requests and agent rounds. Integration test asserts `progress` has no `runs` entry. |
| AC-04 | Project creation leaves all agents `not_run`/round 0; Start is an explicit owner action that activates entry agents only, and AI workers start automatically from their Running phase. |
| AC-05 | Persisted status/round/phase are shown in project graph agents, agent lists, agent detail, the inbox, and record projections. Labels use the required `Not run` / `Running · Round N · Phase` / `Passed · Round N` / `Failed · Round N` format. |
| AC-06 | Round increments are covered by state-machine and integration tests: Request changes increments affected rework agents and the review agent on its next round, Reopen increments every passed reachable agent, Retry increments the failed agent. AI attempt retries never increment the round. |
| AC-07 | Per-agent/default max rounds, AI retries (= attempts - 1), and timeout are validated and used by the scheduler. Automatic round starts enforce max_rounds (failing with `max_rounds`); manual Retry explicitly bypasses it. Integration test forces an AI timeout and observes `ai_retries_exhausted`. |
| AC-08 | AI attempts are scheduled automatically whenever an agent is running with `ai_drafting` and no active attempt. No Generate API/button exists. Required outputs are checked in staging, committed atomically only on success, and failures follow the attempt/retry policy. |
| AC-09 | Pass methods are `owner_submit`, `ai_ready`, and `review`. There is no reviewer list or approval-rule config; the owner performs all actions. |
| AC-10 | Submit, Approve, Request changes (comment required), Reject, Reopen (impact precheck/token), and Retry are implemented server-side and in the agent UI. Reject fails with `rejected`; Request changes creates a CR and propagates rework per the template. |
| AC-11 | TaskPackage includes the stage prompt, declared input/output lists, open change requests (target = agent), open comments, and rules. Both the DSH prompt and fake adapter render open change requests/comments; DSH can read current artifacts via `workflow_read_artifact`. Integration tests verify reworked Technical Design content contains the review comment. |
| AC-12 | Approve/Request changes/Reject write `workspace/records/<agent>.md` and set `last_decision` with references/digests; events remain the structured audit trail. Records are rebuilt on startup and read-only through the API. No versions. |
| AC-13 | File API edits only workspace files and never invokes agent transitions. Declared outputs of an `ai_drafting` agent return 409 for in-app edits; direct workspace edits are still possible but may be overwritten by successful attempt commits. Passed agents are not reopened by file edits. |
| AC-14 | There is no login, account, participant, role, reviewer, team, permission, @mention, or notification UI/API. Single local owner + owner inbox only. |
| AC-15 | Project layout includes `workspace/` plus `progress/` and `progress/runtime/dsh/sessions`. DSH install/profile/plugins/credentials stay in deployment `DSH_HOME`; the worker session root is set per attempt to the project path. Real DSH smoke confirmed session JSONL under the project and no credential/profile files in the project. |
| AC-16 | Navigation, actions, statuses, routes, template ids, schema keys, and paths are English. PRD/docs remain Chinese. |
| AC-17 | Core/API/UI/DSH are all included. Core/server/AI-adapter tests plus a real DSH HTTP acceptance run cover the core service and worker. SPA is built and served; Playwright specs are provided. Browser execution of the Playwright specs was not possible in this environment because no Chromium binary was available and the browser download was too slow; see “Verification limits”. |
| AC-18 | Project status is derived only from agent states (all not_run → not_run, any failed → failed, all passed → passed, otherwise running). Tests cover initial, passed, failed, retry, and reopen states. |
| AC-19 | Artifact versions, Runs, and user management are absent by construction and documented in the UI footer/settings/scope panels and README. |
| AC-20 | Start requires explicit action; Reopen cascades through passed downstream agents and shows affected agents/rounds before confirmation; `ai_drafting` edits are locked; template library lives in the application data directory and projects contain only a workflow copy. |

## Notable implementation choices

- **Agent selection** is stored on each agent or agent card: an agent runtime id plus model
  (and optional provider/reasoning/maxTokens). Runtime credentials and endpoints live in
  `<app-data>/config.yaml` and are editable in Settings. Legacy logical profile ids are
  still resolved through `agentProfiles` for older project workflow copies. Attempt
  manifests record runtime id, adapter version, and a whitelisted model route (no
  credentials).
- **Per-project AI serialization**: the scheduler runs at most one attempt per project,
  independent of the global `ai.concurrency` cap.
- **Worker Tool API** accepts both canonical operation names and the `workflow_*` alias
  names. Authorization checks the active attempt token, current agent/round, and
  `ai_drafting` phase; revocation happens when an attempt finishes or is timed out.
- **Request changes / Reopen gating** follows the tech design D8 invalidation algorithm:
  passed reachable agents are invalidated, gated, and resume in topological dependency
  order. Review agents waiting on new content use `round_pending`.
- **Settings** shows deployment configuration, runtimes, profiles, health, and paths, and
  provides a settings-page editor for Codex/DSH runtime credentials, base URLs, DSH home
  paths, and logical profile provider/model options. Updates are persisted to
  `<app-data>/config.yaml` and apply to future attempts without restart; still-running
  attempts keep the runtime object they started with. Stored secrets are write-only and
  never returned by the API; a stored API key is shown as `********`, replacing the value
  updates it, and clearing the field removes the stored key. Other runtime options remain
  deployment-file settings. The Context page also edits the application data directory:
  the choice is stored in `<launch-dir>/app-data-location.yaml`, takes effect after a
  restart, and an empty target can receive a one-time copy of the current data at startup
  (with stored config/registry paths rewritten).
- **File upload** is JSON/base64 through the files API (within the 32 MB body limit).
  Binary inputs and downloads are supported, but multipart streaming upload was not
  implemented.
- **Journal entries** contain state/derived file contents and event metadata, never
  artifact bodies. Artifact commits are atomic file replaces performed before the state
  transaction that records their digests.

## Verification limits

- Playwright UI specs were parsed with `pnpm exec playwright test --list` but not run:
  Chromium was not installed and the available browser download endpoint was too slow in
  this environment. Run `pnpm e2e:install` (or set `BROOK_E2E_CHROMIUM`) and `pnpm e2e`.
- The real DSH acceptance run used a temporary deployment `DSH_HOME` and the existing
  deployment credential store through a symlink; no credential value was copied into the
  workspace or a project. It verified a single-agent AI workflow, but it was not a full
  Requirements Development run against a real model (the full flow is covered with the fake
  adapter).
- No Office/PDF, OCR, shared/multi-user template library, or network exposure is supported,
  matching the PRD non-goals.
- The app is currently run and tested locally with `deploy/local/run.sh`; publishing
  is deferred until the version stabilizes. The same-origin behavior used by
  a host port mapping or reverse proxy is covered by a server integration test.

## Post-v0.4 extensions (SDK runtimes and agent cards)

- **DSH SDK runtime**: `@brook/adapter-dsh` now uses the official
  `@deepseek-ai/dsh-sdk-client` (`DeepSeekHarness` / `HarnessClient`) instead of a
  hand-written JSON-RPC client. It still launches one worker profile per attempt with the
  per-attempt session root patch and Worker Tool API environment, and exposes a `dshBin`
  option for an explicit DSH Agent entry (omitted means the SDK's same-version bundled DSH).
- **Codex SDK runtime**: new `@brook/adapter-codex` (`builtin:codex`) uses
  `@openai/codex-sdk`. Each attempt runs an isolated Codex thread in a per-attempt
  workspace (copied inputs/current artifacts, `workspace-write`, no network, no web search,
  no approvals). Only declared outputs that Codex writes or changes are committed through
  the core Worker Tool API staging flow. Logical agent profiles bind to either runtime, so
  one workflow can mix DSH and Codex agents.
- **Agent card templates**: new application-level `node-card/v1` library under
  `<app-data>/node-cards/` with validation, create/update/duplicate APIs, built-in
  `owner-submit`, `ai-draft`, and `review` cards, and a **Agent cards** SPA page. The
  template editor shows a node-card palette; clicking a card instantiates an agent carrying
  the card fields and `card: { id, name, revision }` provenance. Each workflow agent
  chooses its agent profile explicitly in the editor, and deployment config maps that
  profile to a concrete runtime and model.
- **Agent questions (PRD v0.5)**: AI worker agents now have a card/agent
  `ai.ask_user_level` (`off`/`low`/`medium`/`high`, caps 0/1/3/6 per round). A new
  `progress/questions/<agent-id>.json` record stores each question/answer; agents enter
  phase `awaiting_answer` with the attempt timeout paused, the owner answers in Agent detail
  or Inbox, and `Stop agent` fails the attempt with `aborted_by_owner`. DSH exposes
  `workflow_ask_user` in its worker plugin; Codex exposes the same tool through a bundled
  stdio MCP server. New AI cards default to `medium`; definitions without the field remain
  `off`.
- **Adapter architecture and out-of-box SDKs**: the adapter SPI lives in
  `@brook/agent-runtime`; `@brook/agent-adapter-kit` holds SDK-independent prompt/env/health
  helpers; each SDK adapter exports one `adapter` manifest and keeps config, binary/env,
  prompt, runtime, and SDK-specific artifacts in separate files. The server loads adapters
  through one catalog. `@brook/adapter-dsh` auto-provisions `workflow-worker` under
  `DSH_HOME` with the bundled worker plugin and uses DSH SDK defaults when provider/model
  are omitted; `@brook/adapter-codex` auto-configures its MCP question server. The default
  app config exposes `dsh-default` and `codex-default` logical profiles so every built-in
  SDK is selectable without manual profile setup. Model credentials remain deployment
  environment configuration.
