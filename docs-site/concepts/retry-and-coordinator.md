---
title: Manual retry and the workflow coordinator
source: docs/README-FULL.md#manual-retry-and-workflow-coordinator
---

# Manual retry and the workflow coordinator

Every workflow defines one **coordinator**. It is a workflow-level special role with a
prompt, agent runtime, optional model options, timeout, and a per-agent failure budget
(default three calls; an optional cumulative token cap is supported). It is not a DAG agent and has no pass/fail state. Agent definitions no
longer have `retries` or `max_rounds`; an agent automation gets one attempt per round.

When an agent enters `failed`, that agent's failure episode triggers the coordinator
automatically. The owner may also ask the coordinator about a failed agent. The coordinator
receives the frozen workflow, the workflow goal/description, its segment's agent definitions
with raw prompts, current states, recent failed attempts, comments/questions, eligible
targets, and previous coordinator decisions. It may read workspace files but cannot create,
modify, or delete files or change workflow definitions. It submits exactly one structured
decision through the workflow tool bridge: `retry` one target agent, or `noop`. The reason is
recorded and, for a retry, injected into the target agent's next attempt prompt.
Coordinator attempts use the same agent runtime registry as agents. The DSH worker plugin and
the Codex MCP server expose the coordinator decision tool through that bridge; coordinator
attempts run without workspace write access. DSH, Codex, and the fake runtime report token
usage when available.

The coordinator runs automatically without owner confirmation. It may target a passed or
failed agent that has already run in its own workflow segment. Retrying resets that target
and every reachable downstream agent that has already run (including passed review gates),
aborts active attempts in that subtree, and re-executes the target before normal dependency
gating continues. Parallel branches outside the target subtree are untouched. The
coordinator may not target an agent, or an ancestor whose retry would rerun it, after an owner
Reject, Stop agent, or Cancel waiting; the owner's manual retry clears those locks.

Coordinator calls are counted independently per triggering agent. `max_calls` defaults to 3
and is configured on the workflow coordinator. An optional `max_tokens` cap counts the
coordinator runtime's reported token usage for the same agent failure episode. A coordinator
retry that fails again does not reset either budget; an agent passing or an owner retry resets
both. When either budget is exhausted, no further automatic coordinator call is scheduled
and the owner can retry manually.

The owner can **Retry from this agent…** on any passed or failed agent. Manual retry is
explicit: it clears human decision locks and coordinator budgets for affected agents. It
accepts an optional note that is injected only into the target's next attempt prompt. The
target and all affected agents return through normal dependency gating; rounds count
executions and have no limit.

Blueprints preserve cross-workflow handoffs and have no coordinator of their own. Each
referenced workflow keeps its coordinator inside its segment. Coordinator and retry target
selection cannot cross segments; cross-segment recovery is an owner decision. Normal
dependency propagation through handoffs still applies.

The v0.9 model removes Request changes, Reopen, generic rework, impact tokens, change
requests, max rounds, per-agent retry settings, and automatic agent attempt retries. Existing
projects are not migrated.

## Coordinator completion gate (optional, off by default)

The coordinator's job can be extended from "answer failures" to "decide whether a completed
agent may continue". A workflow enables this with `coordinator.gate`:

```yaml
coordinator:
  agent: dsh
  prompt: |-
    …judge whether this node may continue…
  gate:
    enabled: true
    max_returns: 3   # default 3, hard limit 20
```

The gate is **off by default**: workflows without `gate` keep the event stream, rounds,
prompts, and failure-path coordinator behavior unchanged, and existing projects are not
migrated. When enabled, every automated (`ai`, `script`, `push`, `pull`) agent with
`pass_method: ai_ready` that finishes and produced its declared outputs does not pass
immediately. It enters `phase: awaiting_gate` (status stays `running`) and a gate
consultation asks that segment's coordinator whether the workflow may continue. Human gates
(`pass_method: review` / `owner_submit`), failed agents, and missing-outputs failures never
enter the gate.

In a gate consultation the coordinator submits one decision:

| Decision | Effect |
| --- | --- |
| `{"action":"proceed","reason":"…"}` | The node passes (`agent.passed` with `by: "gate"`) and its downstream unlocks. |
| `{"action":"retry","target_agent_id":"…","reason":"…"}` | Sends an upstream AI agent back: `applyRetry` resets that target and every reachable downstream (including the asking node), starts a new round, and injects the reason into the target's next prompt (`## Recovery instruction`). |
| `{"action":"noop","reason":"…"}` | No automatic action: the node stays `awaiting_gate` and waits for the owner. |

Returns are bounded per triggering agent by `gate.max_returns` (persisted per triggering
agent id as `gate_returns` in `progress/loops.yaml`, with `gate_consultations` counting
consultations). Every agent that triggers a return has its own quota, so exhausting one
agent's returns does not block another agent's returns. A retry target must be an upstream
ancestor of the asking node in the same segment, have an AI worker, have already run, not be
running, and not be blocked by a human Reject/Stop/Cancel lock. Once the triggering agent's
return limit is reached, a retry is not applied: the node stays `awaiting_gate` with
`agent.gate.blocked_reason`, a `gate_blocked` Inbox item appears, and the owner chooses one of
three actions: `accept-gate` (let it pass), `reopen-gate` (grant one more return to that
triggering agent and consult again), or `stop-gate` (fail the node as `aborted_by_owner`; it
and its ancestors become human locked). A coordinator that fails, times out, makes no
decision, or picks an invalid target also stops the gate and waits for the owner instead of
silently passing. The same applies after a service restart that interrupts a consultation.

Gate consultations count toward `loop.coordinator_calls` / `loop.coordinator_tokens` (the
loop-wide budget) but not toward the per-agent failure episode `coordinator.calls`. Entering
the next `loop` iteration resets `gate_returns`, `gate_consultations`, and
`gate_return_bonus`.
Events `agent.gate.requested` / `returned` / `proceeded` / `blocked` keep only references and
a short reason excerpt (`reason_excerpt` ≤ 200 characters). The project page shows each
enabled gate's per-agent returns, consultations, and blocked nodes with the three owner
buttons; the workflow editor exposes the gate switch and return limit.
