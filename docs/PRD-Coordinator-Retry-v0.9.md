# PRD — Single Retry Action and Workflow Coordinator (v0.9)

This document replaces the v0.4 rework model. Earlier PRD and technical-design documents
remain historical records; their `Request changes`, `Reopen`, generic rework, manual
`Retry`, `max_rounds`, and automatic attempt-retry sections are superseded by this design.
There is no compatibility layer for projects created under the old model.

## Goals

- One simple manual recovery action: retry from any node that has already run.
- One automatic, bounded decision maker per workflow: the **workflow coordinator**.
- Keep workflow definitions immutable at runtime; the coordinator may only request a node
  retry or take no action.
- Keep owner decisions authoritative. A human Reject, Stop agent, or Cancel waiting is a
  lock that the coordinator cannot override.

## Removed behavior

Remove the old rework model completely:

- Workflow and blueprint `rework` targets/edges; Request changes; Reopen; generic
  `rework` actions; impact previews and impact tokens.
- The old failed-node `Retry` action, `max_rounds`, change requests, review rework state,
  `round_pending`, and the `changes_requested`, `upstream_rework`, and `review_rework`
  states/reasons.
- Automatic attempt retries inside nodes (`retries`). A node automation gets one attempt per
  round. Timeout still applies to that attempt.
- Per-node `max_rounds` limits. `round` remains an execution counter used for display and
  audit and has no upper limit.

Keep owner `Submit`, `Approve`, `Reject`, node questions, comments, review records, transfer
nodes, worker dispatch, and blueprint handoffs. Blueprint definitions have no coordinator
of their own.

## Manual retry

`retry(nodeId, note?)` is the only recovery action.

- The target must be in `passed` or `failed`; a `running` node must be stopped first and
  `not_run` nodes are started by normal flow.
- Retry aborts any active attempts in the target subtree, closes their open questions, and
  resets the target and every reachable descendant that has already run to `not_run`.
  Descendants that never ran stay `not_run`. Normal dependency gating then re-executes the
  target and the remaining reachable descendants, including passed review gates. Parallel
  branches outside the target subtree are untouched.
- The target starts a new round immediately when all its predecessors are passed; otherwise
  it waits for them. Rounds are execution counts only.
- `note` is optional. It is injected only into the target node's next attempt prompt as a
  recovery instruction; it does not change the workflow definition.
- An owner retry is an explicit override: it clears human decision locks and resets the
  coordinator call budget of every affected node. Retry target selection is limited to the
  node's workflow segment; normal handoff dependency propagation still follows the compiled
  graph.

## Workflow coordinator

Each workflow definition carries one coordinator. It is a workflow-level special role, not a
DAG node: it has no inputs, outputs, edges, pass method, or node status. It has a
configurable prompt, agent runtime/model options, optional timeout, and a per-node failure
budget (default three coordinator calls, plus an optional cumulative token cap).

- **Trigger:** when any node enters `failed`, the project schedules that node's coordinator
  automatically. The owner may also ask the coordinator about a failed node explicitly.
- **Authority:** the coordinator is fully automatic; there is no approval step. Its only
  execution tools are `retry` for one target and `noop`. It cannot edit workflow definitions,
  prompts, parameters, libraries, or workspace files. Its workspace access is read-only.
- **Target rules:** the target must belong to the coordinator's workflow segment, must have
  already run, and must not be `running`. The coordinator may target a passed node, a failed
  node, or one of its ancestors. Retry uses the same subtree reset and normal gating as an
  owner retry.
- **Human decision lock:** after an owner Reject, Stop agent, or Cancel waiting, the
  coordinator may not target that node or any ancestor whose retry would rerun it. This lock
  does not restrict the owner; an owner retry clears it.
- **Budget:** calls are counted independently per triggering node. `max_calls` defaults to 3
  and is configured on the workflow's coordinator. An optional `max_tokens` cap counts the
  token usage reported by the coordinator runtime for the same failure episode. A
  coordinator-triggered retry that fails again does not reset either budget; a node passing
  or an owner retry resets both. When either budget is exhausted, no further automatic
  coordinator call is scheduled and the owner may retry manually.
- **Decision:** the coordinator submits exactly one structured decision: `retry` with a
  target node and reason, or `noop` with a reason. The reason is recorded in the project
  events and, for a retry, injected into the target's next attempt prompt. A missing/invalid
  decision or a stale/ineligible target is recorded as a coordinator failure and changes no
  node state.
- **Context:** the coordinator sees the frozen workflow, the workflow goal/description, all
  node definitions of its segment with their raw prompts, current node states, the
  triggering node's recent attempts, open comments, relevant questions, eligible targets,
  and the owner's previous coordinator decision. It may read workspace files. Prompt
  placeholders and secrets are not expanded into its context.
- **Serialization:** coordinator runs use the same per-project automation serialization as
  node attempts. An owner retry/stop cancels an active coordinator attempt. Service restart
  marks an interrupted coordinator attempt failed and does not silently repeat it.
- **Audit:** coordinator start, decision, and failure are project events; the last
  decision/error and call count live in node state for the Node detail UI.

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
