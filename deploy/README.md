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

The adapter health check requires:

1. the DSH executable responds to `--version`;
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
      executable: "dsh"
      workerProfile: "workflow-worker"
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

Run the app with the deployment environment configured:

```sh
DSH_HOME=/path/to/dsh-home BROOK_APP_DATA=/path/to/app-data pnpm start
```
