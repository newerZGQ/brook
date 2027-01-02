---
title: Overview
source: docs/README-FULL.md#product-intent-capture-execute-improve
---

# Overview

This is the Brook user documentation: environment variables, asset formats, API overview,
triggers, notifications, testing layers, and known limits. The short overview is the
[root README](https://github.com/newerZGQ/brook/blob/main/README.md).

Brook is a local, single-owner product for turning the experience an enterprise already has into
reusable, human-readable workflow assets, then letting workflows and multiple AI agents do
the work. It combines fixed long-running processes, AI automations, human gates, explicit
rounds, and file-based state: a team writes down how it scopes requirements, reviews a
design, or applies a house rule once — as a Skill, MCP server, Agent, Workflow, or Blueprint — and every
project that uses it executes that knowledge through AI agents, deterministic scripts, file
transfers, and owner decisions. The Agent drawer lets the owner author those assets and
operate projects directly through Brook tools, with the same validation and state machine
as the UI.

The core goal is **long-horizon projects**: work that runs for days, weeks, or about a month across
many agent sessions, multi-day waits for owner decisions, retries, restarts, and handoffs, while
staying recoverable, auditable, and deliverable. The capability that makes this practical is
managing Context, Skills, MCP servers, Agents, Workflows, and Blueprints: the user states an intent,
and the AI assembles those assets into an executable workflow or blueprint and runs it. This is
recorded as principle 03, serving the long-horizon goal in principle 04 in
[Design principles](../product/principles.md).

The result is not a chat assistant that answers one prompt at a time. It is an execution
system with explicit work, accountable human gates, visible files, and a feedback loop:
questions, review comments, retry decisions, and other outcomes produced by real projects become the
material for improving the next version of the workflow. The product purpose, operating
loop, and current boundaries are in [Product vision](../product/vision.md); the
non-negotiable storage rules are in [Design principles](../product/principles.md).

## Product intent: capture, execute, improve

Brook's reason to exist is to help an enterprise turn existing experience into work that
workflows and multiple AI agents can execute directly. The loop has three stages:

1. **Capture.** Write existing know-how into the application libraries: a **Skill** for
   standards and instructions, an **MCP server** for reusable external tools, an **Agent**
   for one step's inputs, parameters, prompt,
   automation, runtime, and limits, a **Workflow** for the ordered process and human gates,
   and a **Blueprint** for assembling several workflows into a project. Project-specific
   context stays in the project workspace. Capture is explicit: either the owner edits the
   asset, or the Agent drawer makes the change through validated Brook tools.
2. **Execute.** A project compiles those definitions into a frozen workflow. Workflow agents
   call AI agents, deterministic scripts, or push/pull transfers, with owner submit/review
   gates where judgment must remain human. Different agents can select DSH, Codex, or another
   registered runtime and model, and automated agents can be dispatched to remote workers.
   The v0.8 Agent drawer can also operate a project and maintain the authoring libraries
   through the same `ProductService` methods as the UI.
3. **Improve.** Questions, answers, review comments, coordinator decisions, retry notes, records,
   events, and resulting workspace files stay in the project as readable files. They show
   where a workflow or instruction needs work. The owner (or the Agent drawer) can update the
   library, duplicate an asset to try a variant, or compose a new blueprint. New projects
   pick up the change; existing projects keep their own frozen snapshot.

"Multi-agent" here means **workflow-coordinated execution**, not an unconstrained agent
team. One workflow can use different agent runtimes for different agents, several workers can
run different projects and stages, and the conversation agent can act as an author/operator
through Brook tools. A single project still has one active automation attempt at a time, and
owner gates remain the authority for approval and final decisions. See
[Product vision](../product/vision.md) for the full positioning and the current
boundaries.

## Long-horizon goal

Brook's target is a project that stays alive for days, weeks, or about a month across many agent
sessions and multi-day human waits. "Long-horizon" means calendar time and project lifetime, not
one unattended agent run: every agent attempt and node remains bounded by inputs, outputs, model,
context, and budget.

The goal requires the project to be:

- **Recoverable.** A restart, crash, worker change, or failed attempt leaves clear state in
  project files; the project resumes from that state or fails with an explicit reason.
- **Waitable.** A human gate may wait for days. The system persists what is pending, for whom,
  since when, and how it will be noticed; an open browser is not the source of truth.
- **Auditable.** `progress/`, `workspace/records/`, events, and decisions explain why the
  project is stopped, who decided, and what happens next.
- **Handoff-ready.** A fresh session, worker, or operator can continue from project files
  without the previous conversation or model context.
- **Bounded.** Time, rounds, model cost, and waiting are budgeted, with explicit stop and
  escalation rules.

Current v0.11 implements the single-owner, file-based core with event journal replay, restart
recovery, human gates, coordinator retries, loops, remote workers, and optional external
notifications. External notifications are off by default: once a channel (QQ email in P0) is
configured they send one-way, text-only alerts with a deep link back to Brook, while actions
always happen in Brook. The Inbox and external notifications are two presentations of one
"needs the owner" dimension (`packages/core/src/attention.ts`): both show exactly the same
items and item ids — a question, a review, an AI draft to submit, a manual step that needs the
owner's own work, a blocked coordinator gate, a failure the coordinator is done retrying, a node
waiting for an available worker — with no exception on either side. The Inbox keeps its own
fields and interactive abilities (answering a question, submitting), and the notification
renders the richer plain-text variant (summary plus state/reason and what-to-do lines). The
complete long-horizon runtime is not there yet: there are no reminders, escalation,
notification action callbacks, owner delegation, multi-user roles, or cost ledger; unfinished
Agent conversation turns and tool traces are not guaranteed to survive a restart. Principle 04
in the [Design principles](../product/principles.md) records the goal and its current
boundary; the owner notification design is recorded in the internal design records (not
published).

Long-horizon projects are still owner-accountable and retain human gates. Brook does not promise
an agent that runs unattended for days or a month; each agent session and node is bounded, and the
project state, not the model context, carries the work forward.

## Version history

This repository implements the v0.4 single-owner core, v0.5 agent questions, and the v0.6
multi-machine execution and project blueprint features, plus v0.7 single-registration workers
and project-internal push/pull transfer agents, plus v0.8 Agent conversations that edit the
authoring libraries and operate projects through Brook tools. v0.9 replaces the old rework
model with a single manual retry action and a per-workflow coordinator, and adds
workflow-level loop counts. v0.10 lets the conversation agent assemble workflows and
declare outputs. v0.11 adds a managed MCP server library with explicit per-Agent tool
grants.

## Further reading

Internal design records — product requirement documents, technical designs, research notes,
and implementation notes — are kept with the repository for traceability and are not part of
this documentation site. What follows is the user-facing documentation.

The earlier v0.4/v0.5 documents predate the current vocabulary: reusable steps are now
**Agents**, workflow templates are now **Workflows**, and blueprints and projects keep their
names.
The v0.9 coordinator/retry design replaces the v0.4 rework model; old projects are not
migrated. Internal design records (not published as part of this documentation site) are
kept in the repository for traceability; the current product, usage, and scope are described
on this site and in the [Design principles](../product/principles.md) and
[Product vision](../product/vision.md).
