---
title: Quick start
source: docs/README-FULL.md#quick-start-fake-agent-no-credentials
---

# Quick start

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
