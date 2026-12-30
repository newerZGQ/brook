# Deployment layer

This directory holds deployment-only artifacts. Nothing here is copied into a
project directory.

## DSH worker profile

`@brook/adapter-dsh` now prepares the dedicated `workflow-worker` profile
automatically on first health check or attempt, using the bundled
`@brook/dsh-worker-plugin`. A fresh installation therefore needs no manual
profile install. `adapters/dsh/install-profile.mjs` remains available to
pre-provision or verify the profile explicitly:

```sh
pnpm --filter @brook/dsh-worker-plugin build
pnpm --filter @brook/adapter-dsh build
DSH_HOME=/path/to/dsh-home node deploy/adapters/dsh/install-profile.mjs
```

The profile is a standalone `@deepseek-ai/dsh-sdk-minimal` composition with:

- `persistent-bash` / `persistent-pwsh` and `tool-fs` disabled (no shell, no
  arbitrary file tools, no image reader);
- the Brook plugin `@brook/dsh-worker-plugin` mounted, which registers the four
  workflow I/O tools plus conditional `workflow_ask_user` and denies every
  other tool name at execution time;
- `@deepseek-ai/dsh-credentials-local` mounted so the worker resolves the
  deployment-layer `DEEPSEEK_API_KEY` (or other provider credential) from
  `DSH_HOME/.credentials.yaml` without copying it into a project;
- no approval answerer, no built-in user-question answerer, no subagents,
  skills, schedules, or MCP servers; owner questions use the Brook tool.

`DSH_HOME` also holds the profile's credentials and model adapter settings. It
must not live inside a project. Project session logs are written to
`<project>/progress/runtime/dsh/sessions` through a per-attempt launch patch
(`dsh --patch <attempt>/dsh-launch.patch.yml`), so copying a project carries
its session trace but never carries credentials.

The DSH adapter drives this profile through the official
`@deepseek-ai/dsh-sdk-client` SDK (it launches the DSH runtime with the profile and
per-attempt patch). The adapter auto-provisions the profile when missing and links the
bundled plugin into it. Health checks:

1. the DSH Node CLI entry responds to `--version`
2. `<DSH_HOME>/profiles/workflow-worker/package.json` exists (created when missing);
3. `node_modules/@brook/dsh-worker-plugin` is available in that profile;
4. the profile's `cordis.patch.yml` mounts `@brook/dsh-worker-plugin`.

`provider` and `model` are optional in the logical agent profile; when omitted, the DSH
SDK defaults apply.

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
  dsh-default:
    runtime: dsh
    options: {}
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
to `runtime: dsh` and another to `runtime: codex`; each workflow agent selects its runtime
profile independently.

Run the app with the deployment environment configured:

```sh
DSH_HOME=/path/to/dsh-home BROOK_APP_DATA=/path/to/app-data pnpm start
```
