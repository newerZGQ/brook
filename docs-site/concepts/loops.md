---
title: Workflow-level loops
source: docs/README-FULL.md#workflow-level-loops
---

# Workflow-level loops

A workflow definition may set `loop: { count, budget? }`. Each workflow decides for itself
whether it loops: writing `loop` allows looping, and `loop.count` is that loop's upper
limit of iterations. `loop.count` is required when looping is allowed and is a positive
integer with no maximum value; omitting `loop` means one execution. The whole workflow
segment runs `count` times. Every agent, including owner gates, reruns on every iteration;
workspace files are shared across iterations, and an attempt prompt includes its iteration
number and count. Agent `round` remains an execution counter and keeps increasing.

When all agents of the segment have passed, the loop starts the next iteration by resetting
its agents and restarting its entry agents, or, on the final iteration, marks the loop passed
and releases every outgoing handoff. A failed agent does not advance the loop: owner or
coordinator retry stays within the current iteration. After a loop has passed, an owner
retry in its segment reopens that final iteration; it does not restart the count.

In a blueprint, each referenced workflow loops independently and releases its handoffs only
after its final iteration passes. A blueprint has no loop of its own. `loop.budget` may cap
total coordinator calls and/or tokens across all iterations of that workflow (separate from
the per-agent coordinator budget). An owner retry resets the loop-wide budget for the
affected segments.

The project page shows each looping workflow's iteration and a **Stop loop** action. Stop
loop is workflow-level and immediate: active attempts and coordinator attempts in that
segment are aborted, running agents fail with `loop_stopped`, open questions are closed, no
further iteration starts, and handoffs stay held. An owner retry in that segment clears the
stop and resumes the current iteration. Loop state is stored in `progress/loops.yaml`;
existing projects without a loop state file are treated as `count = 1`. A workflow's
coordinator gate counters (`gate_returns`, `gate_consultations`, `gate_return_bonus`) are
reset when the loop advances to its next iteration.
