---
title: Workspaces
source: docs/README-FULL.md#workspaces-one-deployment-many-isolated-workspaces
---

# Workspaces

A deployment (`app-data` root) can host several **workspaces**. Each workspace is a
self-contained directory `workspaces/<workspaceId>/` that owns its configuration
(`context`, `environment`, `assistant`, `ai.concurrency`, `workflow.maxLoopCount`, `paths`, optional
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
      config.yaml                  # workspace-config/v1: context, environment, assistant, ai, workflow, paths, agentRuntimes(overrides), notifications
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
