---
title: Real DSH worker setup
source: docs/README-FULL.md#real-dsh-worker-setup
---

# Real DSH worker setup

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
