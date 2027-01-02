---
title: Agent automation
source: docs/README-FULL.md#agent-automation-ai-scripts-and-transfers
---

# Agent automation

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
