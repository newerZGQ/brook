---
title: Blueprints and project composition
source: docs/README-FULL.md#blueprints-and-project-composition
---

# Blueprints and project composition

A workflow agent can select an execution worker, either through the workflow default or a
agent override. The editor uses a selection list containing `local`, worker presets, and
currently registered worker names. A preset can be created on the Workers page before a
worker registers under that name. Remote attempts write files in the worker-local
workspace; those files are not returned to the coordinator unless a push transfer agent
copies them there. A pull transfer agent on the destination worker copies coordinator
files into its local workspace.

A **blueprint** composes one or more workflow references into a reusable project flow.
Blueprints follow the same name-uniqueness and generated-id rules as agents and workflows.
Blueprints live under `<app-data>/blueprints/`, can include the same workflow more than
once, and add cross-workflow handoffs. Each
workflow entry references a workflow by id, so workflow and agent edits are visible in the
blueprint immediately. Project creation compiles the referenced workflows into project-scoped agent
ids, one frozen workflow, and frozen skill and MCP server snapshots.

The blueprint editor uses the same drag canvas as the workflow editor. Each workflow is a
draggable container that shows its workflow agents and internal edges. Dragging from an agent
to an agent in another workflow creates a handoff. Workflow agents are
edited in the workflow editor, not inside the blueprint; the right sidebar shows the
referenced workflow names, connections, and read-only agent information without exposing
internal connection keys or workflow ids.

When a referenced workflow changes, the blueprint follows it; connections that point at a
removed agent are reported as invalid and block project creation until the owner fixes
them. Each referenced workflow keeps its own coordinator inside its segment; the blueprint
itself has no coordinator and no cross-segment coordinator. Each referenced workflow also
keeps and completes its own loop iterations before its handoffs release. Existing projects never change. Duplicate a blueprint if the old assembly must
remain available for future projects.
