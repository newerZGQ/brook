---
title: Triggers
source: docs/README-FULL.md#triggers-schedules-and-github-events
---

# Triggers

A trigger is a first-class workspace library entry
(`<workspace>/triggers/<id>.yaml`): one trigger source (`kind`) + one target
(workflow or blueprint) + one config state (`enabled`). Firing a trigger creates
a project from its target and starts it through the same `createProject` +
`startProject` path the manual flow uses; triggered projects still wait for the
owner exactly like any other project.

- Kinds: `schedule` (five-field cron in an IANA time zone, compiled from the
  editor presets) and `github` (deterministic repository / event / action /
  filter matching). New sources are a new `TriggerKindDefinition`.
- Storage: `triggers/<id>.yaml` (definition + `next_fire_at`),
  `triggers-activity/events/<id>.jsonl` (one activity row per decision) and
  `triggers-activity/claims/<id>/*` (idempotency claims). All of it is plain
  files; a coordinator restart rebuilds the schedule from disk.
- A trigger run goes through `TriggerRunner`: claim → overlap policy → hourly
  limit → target check → create project → (GitHub) event file → start → record
  activity. `queue one run` uses a single slot (`pending_scheduled_at`).
- GitHub events: `inputs/trigger-event.json` is written into the project as a
  read-only, untrusted data file. It is produced by the system path
  (`ProjectFiles.writeSystemFile`) and cannot be overwritten through the project
  files API or agent tools. The workflow entry agent may declare
  `inputs: [{ path: "inputs/trigger-event.json", required: false }]` to read it
  with `readInput`; without a declaration `readInput` throws `not_declared` and
  the agent can still read it with `readArtifact`.
- No inbound GitHub transport is registered yet: `GitHubTriggerIngress.handle()`
  is the single ingress entry point, `receives_events` stays `false` and the UI
  shows `Not receiving events` instead of any webhook URL.
- Operational switches: `BROOK_TRIGGERS_DISABLED=1` keeps the definitions but
  never starts the scheduler, `BROOK_TRIGGER_TICK_MS` (default 15000) and
  `BROOK_TRIGGER_MISSED_GRACE_MS` (default 120000) tune evaluation.

Endpoints: `GET/POST /api/triggers`, `POST /api/triggers/preview-schedule`,
`GET/PUT/DELETE /api/triggers/:id`, `POST /api/triggers/:id/pause`,
`POST /api/triggers/:id/resume`, `POST /api/triggers/:id/run-now`,
`GET /api/triggers/:id/activity`. Every write requires `If-Match` with the
current revision (a stale revision answers `412`), and `trigger.changed` is
broadcast over the existing SSE stream.
