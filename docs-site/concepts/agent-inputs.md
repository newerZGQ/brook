---
title: Agent inputs and workspace files
source: docs/README-FULL.md#agent-inputs-string-parameters-and-workspace-files
---

# Agent inputs and workspace files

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
