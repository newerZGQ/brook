---
title: Coordinator and execution workers
source: docs/README-FULL.md#coordinator-and-execution-workers
---

# Coordinator and execution workers

A coordinator owns projects, blueprints, workflows, agents, the UI, and all scheduling.
The same executable can run as an execution worker:

```sh
BROOK_ROLE=worker \
BROOK_WORKER_NAME=build-1 \
BROOK_COORDINATOR_URL=http://coordinator-host:8787 \
BROOK_APP_DATA=/path/to/worker-config \
node apps/server/dist/main.js
```

Workers connect outbound to the coordinator, register under a name, advertise their local
agent runtimes and slot count, and poll for attempts. A worker name identifies exactly one
live registration: a newer process registering the same name replaces the previous
registration immediately. The displaced process is fenced (its heartbeats, polls, and
completions are rejected and it stops instead of registering again). Use the same name
only for the same persistent worker workspace; a replacement process takes over that
workspace. An agent targeting the name is dispatched to the single current registration
when it advertises the required runtime and has a free slot. Each worker process has its
own registration instance id, so heartbeats and job polling stay scoped to that process;
re-registering with the same instance id updates its existing registration. A worker has no UI and does not hold project state. Each worker keeps a persistent local
project workspace with the same relative folder structure as the project workspace
(`<worker-app-data>/projects/<projectId>/workspace`). Runtime installations and provider
credentials live on the worker. File inputs are seeded into that workspace when missing;
all file writes stay on the worker-local workspace. The v0.6 trust boundary
is a trusted private network with no worker authentication or pairing.

The **Workers** page manages predefined worker names in
`<app-data>/worker-presets.json`. A preset can be created before any worker registers
under that name, and workflow editors select execution workers from the local worker,
these presets, and currently registered worker names rather than accepting free text.

Workflows have a default execution worker and workflow agents may override it.
An automated agent with no explicit target runs on the built-in `local` worker. A worker
that is offline or full leaves the agent in `waiting_for_worker` without creating an
attempt or starting its execution timeout. The owner can cancel that wait. An attempt
lost mid-flight fails with `worker_lost`; a later owner or coordinator retry keeps the same
target name, so another registration that has since taken over the name may accept it.
Dispatch never falls back to a
different worker name. Q&A, owner actions, and all project writes remain on the
coordinator.

Attempt metadata, file-input seeds, logs, and session records travel as JSON bodies.
Workspace files written on a worker stay in the worker-local workspace; they are not
returned to the coordinator. Use **push** and **pull** transfer agents to move a file or directory between a worker
workspace and the coordinator project workspace when another worker needs it. Push copies
from the agent's worker workspace to a coordinator path; pull copies from a coordinator
path to the agent's worker workspace. Transfers use the same workspace-relative paths on
both sides, overwrite existing targets in place, and do not keep version history.
Logs and session records remain subject to the coordinator's HTTP request limit; an
oversized completion reports an explicit `return_payload_rejected` failure.

Development with both Vite and the API server:

```sh
pnpm dev          # builds workspace packages, then runs server + web dev concurrently
```

Vite serves the SPA on `http://127.0.0.1:5173` and proxies `/api` and `/internal` to the
server on port 8787.
