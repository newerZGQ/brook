---
title: Testing and verification
source: docs/README-FULL.md#testing-and-verification
---

# Testing and verification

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
