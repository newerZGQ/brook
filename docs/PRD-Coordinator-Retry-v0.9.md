# PRD — Single Retry Action and Workflow Coordinator (v0.9)

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).
>
> **其中的回退额度描述已过时：** 按 segment 共享的回退额度已改为 per triggering agent，
> 每个触发回退的 Agent 有独立额度（权威字段为 `loops.yaml` 的 `gate_returns` /
> `gate_return_bonus`，见 README 的 Coordinator completion gate 一节）。

This document replaces the v0.4 rework model. Earlier PRD and technical-design documents
remain historical records; their `Request changes`, `Reopen`, generic rework, manual
`Retry`, `max_rounds`, and automatic attempt-retry sections are superseded by this design.
There is no compatibility layer for projects created under the old model.

## Goals

- One simple manual recovery action: retry from any agent that has already run.
- One automatic, bounded decision maker per workflow: the **workflow coordinator**.
- Keep workflow definitions immutable at runtime; the coordinator may only request an agent
  retry or take no action.
- Keep owner decisions authoritative. A human Reject, Stop agent, or Cancel waiting is a
  lock that the coordinator cannot override.

## Removed behavior

Remove the old rework model completely:

- Workflow and blueprint `rework` targets/edges; Request changes; Reopen; generic
  `rework` actions; impact previews and impact tokens.
- The old failed-agent `Retry` action, `max_rounds`, change requests, review rework state,
  `round_pending`, and the `changes_requested`, `upstream_rework`, and `review_rework`
  states/reasons.
- Automatic attempt retries inside agents (`retries`). An agent automation gets one attempt per
  round. Timeout still applies to that attempt.
- Per-agent `max_rounds` limits. `round` remains an execution counter used for display and
  audit and has no upper limit.

Keep owner `Submit`, `Approve`, `Reject`, agent questions, comments, review records, transfer
agents, worker dispatch, and blueprint handoffs. Blueprint definitions have no coordinator
of their own.

## Manual retry

`retry(agentId, note?)` is the only recovery action.

- The target must be in `passed` or `failed`; a `running` agent must be stopped first and
  `not_run` agents are started by normal flow.
- Retry aborts any active attempts in the target subtree, closes their open questions, and
  resets the target and every reachable descendant that has already run to `not_run`.
  Descendants that never ran stay `not_run`. Normal dependency gating then re-executes the
  target and the remaining reachable descendants, including passed review gates. Parallel
  branches outside the target subtree are untouched.
- The target starts a new round immediately when all its predecessors are passed; otherwise
  it waits for them. Rounds are execution counts only.
- `note` is optional. It is injected only into the target agent's next attempt prompt as a
  recovery instruction; it does not change the workflow definition.
- An owner retry is an explicit override: it clears human decision locks and resets the
  coordinator call budget of every affected agent. Retry target selection is limited to the
  agent's workflow segment; normal handoff dependency propagation still follows the compiled
  graph.

## Workflow coordinator

Each workflow definition carries one coordinator. It is a workflow-level special role, not a
DAG agent: it has no inputs, outputs, edges, pass method, or agent status. It has a
configurable prompt, agent runtime/model options, optional timeout, and a per-agent failure
budget (default three coordinator calls, plus an optional cumulative token cap).

- **Trigger:** when any agent enters `failed`, the project schedules that agent's coordinator
  automatically. The owner may also ask the coordinator about a failed agent explicitly.
- **Authority:** the coordinator is fully automatic; there is no approval step. Its only
  execution tools are `retry` for one target and `noop`. It cannot edit workflow definitions,
  prompts, parameters, libraries, or workspace files. Its workspace access is read-only.
- **Target rules:** the target must belong to the coordinator's workflow segment, must have
  already run, and must not be `running`. The coordinator may target a passed agent, a failed
  agent, or one of its ancestors. Retry uses the same subtree reset and normal gating as an
  owner retry.
- **Human decision lock:** after an owner Reject, Stop agent, or Cancel waiting, the
  coordinator may not target that agent or any ancestor whose retry would rerun it. This lock
  does not restrict the owner; an owner retry clears it.
- **Budget:** calls are counted independently per triggering agent. `max_calls` defaults to 3
  and is configured on the workflow's coordinator. An optional `max_tokens` cap counts the
  token usage reported by the coordinator runtime for the same failure episode. A
  coordinator-triggered retry that fails again does not reset either budget; an agent passing
  or an owner retry resets both. When either budget is exhausted, no further automatic
  coordinator call is scheduled and the owner may retry manually.
- **Decision:** the coordinator submits exactly one structured decision: `retry` with a
  target agent and reason, or `noop` with a reason. The reason is recorded in the project
  events and, for a retry, injected into the target's next attempt prompt. A missing/invalid
  decision or a stale/ineligible target is recorded as a coordinator failure and changes no
  agent state.
- **Context:** the coordinator sees the frozen workflow, the workflow goal/description, all
  agent definitions of its segment with their raw prompts, current agent states, the
  triggering agent's recent attempts, open comments, relevant questions, eligible targets,
  and the owner's previous coordinator decision. It may read workspace files. Prompt
  placeholders and secrets are not expanded into its context.
- **Serialization:** coordinator runs use the same per-project automation serialization as
  agent attempts. An owner retry/stop cancels an active coordinator attempt. Service restart
  marks an interrupted coordinator attempt failed and does not silently repeat it.
- **Audit:** coordinator start, decision, and failure are project events; the last
  decision/error and call count live in agent state for the Agent detail UI.

## Blueprints

- Blueprints preserve cross-workflow handoffs.
- Each referenced workflow keeps its own coordinator, scoped to that segment. The blueprint
  itself has no coordinator and no cross-segment coordinator.
- Coordinator and retry target selection cannot cross segments. A coordinator failure in one
  segment is handled by that segment's coordinator; cross-segment recovery is an owner
  decision. Normal handoff dependency propagation remains in effect.

## Compatibility

Old frozen projects and old workflow snapshots are not migrated. They must be recreated
under the new model; the old rework fields, retry action, and max-round settings are not
interpreted.

## Addendum — coordinator completion gate (opt-in extension)

Later work extends the coordinator's role from "decide on a failed agent" to an optional
**completion gate**: a workflow may set `coordinator.gate: { enabled, max_returns }`
(default off, `max_returns` default 3, hard limit 20). When enabled, automated `ai_ready`
agents that complete enter `phase: awaiting_gate` and consult the same coordinator, which
may now submit `proceed` in addition to `retry` / `noop`. The gate is bounded per segment
and stops for the owner when the return limit is reached or no valid decision is made.
It is off by default, so this PRD's failure-path coordinator behavior, event stream, and
project snapshots remain unchanged. The gate deliberately uses new names
(`gate`, `max_returns`, `awaiting_gate`, `returns`, `gate_consultations`,
`accept-gate` / `reopen-gate` / `stop-gate`) and does not reintroduce the removed
`rework` / `max_rounds` / `round_pending` / `changes_requested` model.

See `README.md` ("Coordinator completion gate") for the full contract.
