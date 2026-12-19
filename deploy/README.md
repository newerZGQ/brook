# Deployment layer

This directory holds deployment-only artifacts. Nothing here is copied into a
project directory.

## DSH worker profile

`adapters/dsh/install-profile.mjs` installs a dedicated `workflow-worker`
profile under a deployment `DSH_HOME`:

```sh
pnpm --filter @brook/dsh-worker-plugin build
DSH_HOME=/path/to/dsh-home node deploy/adapters/dsh/install-profile.mjs
```

The profile is a standalone `@deepseek-ai/dsh-sdk-minimal` composition with:

- `persistent-bash` / `persistent-pwsh` and `tool-fs` disabled (no shell, no
  arbitrary file tools, no image reader);
- the Brook plugin `@brook/dsh-worker-plugin` mounted, which registers exactly
  four tools (`workflow_list_inputs`, `workflow_read_input`,
  `workflow_read_artifact`, `workflow_write_artifact`) and denies every other
  tool name at execution time;
- `@deepseek-ai/dsh-credentials-local` mounted so the worker resolves the
  deployment-layer `DEEPSEEK_API_KEY` (or other provider credential) from
  `DSH_HOME/.credentials.yaml` without copying it into a project;
- no approval answerer, no user-question answerer, no subagents, skills,
  schedules, or MCP servers.

`DSH_HOME` also holds the profile's credentials and model adapter settings. It
must not live inside a project. Project session logs are written to
`<project>/progress/runtime/dsh/sessions` through a per-attempt launch patch
(`dsh --patch <attempt>/dsh-launch.patch.yml`), so copying a project carries
its session trace but never carries credentials.

The DSH adapter now drives this profile through the official
`@deepseek-ai/dsh-sdk-client` SDK (it launches the DSH runtime with the profile and
per-attempt patch). The adapter health check requires:

1. the DSH Node CLI entry responds to `--version`
2. `<DSH_HOME>/profiles/workflow-worker/package.json` exists;
3. `node_modules/@brook/dsh-worker-plugin` is installed in that profile;
4. the profile's `cordis.patch.yml` mounts `@brook/dsh-worker-plugin`.

Use `deploy/config.dsh.example.yaml` as the app config when binding the
`product-writer` and `engineering` profiles to DSH:

```yaml
agentRuntimes:
  dsh:
    adapter: "builtin:dsh"
    options:
      workerProfile: "workflow-worker"
      # dshBin: "/path/to/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
agentProfiles:
  product-writer:
    runtime: dsh
    options:
      provider: "deepseek-official"
      model: "deepseek-flash"
```

The model id comes from the installed DSH DeepSeek adapter catalog. Adjust it
if your deployment exposes a different route. The model/route is recorded in
each attempt manifest (without credentials).

## Codex SDK

The Codex adapter (`@brook/adapter-codex`) uses `@openai/codex-sdk`. It does not need
a deployment worker profile: each attempt is an isolated Codex SDK thread with its own
workspace copy and `workspace-write` sandbox. Credentials stay in the deployment layer
through `CODEX_HOME` or `CODEX_API_KEY`/`OPENAI_API_KEY`. See
`deploy/config.codex.example.yaml`. Use `sandboxMode`, `approvalPolicy`,
`networkAccessEnabled`, and `webSearchMode` in the runtime options to tighten or adjust
the Codex thread policy. To mix runtimes in one workflow, bind one logical agent profile
to `runtime: dsh` and another to `runtime: codex`; each template node selects its agent
profile independently.

Run the app with the deployment environment configured:

```sh
DSH_HOME=/path/to/dsh-home BROOK_APP_DATA=/path/to/app-data pnpm start
```
