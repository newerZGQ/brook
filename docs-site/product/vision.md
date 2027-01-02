---
title: Product vision
source: docs/PRODUCT-VISION.md
---

# Product vision

> English translation of the product vision. The Chinese original in `docs/PRODUCT-VISION.md` is the
> source; see [Translation status](https://github.com/newerZGQ/brook/blob/main/docs/i18n-status.md).

| Item | Content |
|---|---|
| Version | v0.11 baseline |
| Status | Active |
| Date | 2026-12-31 |
| Applies to | Product positioning, requirement trade-offs, README and PRD narrative |

## Overview

Brook exists to **help an enterprise capture the experience it already has, and then let workflows
and multiple agents do the work and improve efficiency**.

That sentence has two inseparable parts:

1. **Capture.** Take experience scattered across documents, process standards, role judgement,
   review criteria and past projects, and write it down as readable, reusable, checkable assets.
2. **Do the work.** Put that experience into workflows, where agents, scripts and human gates
   complete the project work directly, instead of leaving it in a knowledge base or a one-off
   conversation.

With capture alone, Brook degrades into yet another document library; with agents alone, every
project has to explain the same experience again and results cannot be reused reliably. Brook
closes the loop between the two, and feeds what each run produces back into the next version of the
experience.

Around those two parts, Brook's core capability is managing assets — Context, Skill, MCP, Agent,
Workflow and Blueprint. The user states a goal; the AI selects or creates those assets, assembles
them into an executable workflow or blueprint, and drives execution (see principle 03 in
[Design principles](./principles.md)).

On top of that, Brook's **core goal is long-horizon projects**: a project spanning days, weeks, or
about a month, across many agent sessions, multi-day waits for owner decisions, retries,
service/machine restarts, requirement changes and handoffs — while staying recoverable,
continuable, auditable and deliverable.

"Long-horizon" here means the **calendar span and lifetime of the project**, not an agent running
unattended for a month, and not reliability built on a model keeping a long context. Long-horizon
reliability comes from file state, explicit workflows, human gates, recoverable execution and
auditable records; see principle 04 in [Design principles](./principles.md).

## 1. The problem

- **Experience depends on a few people.** How a certain kind of requirement is written, how a
  design is reviewed, what counts as done — often lives only in a senior colleague's head or in
  scattered templates. When projects get busy, experience falls back into oral explanations.
- **General AI starts from zero every time.** A one-off prompt solves one problem, but it cannot
  guarantee that the next project uses the same criteria, input requirements and review gates.
- **Process knowledge is not executed.** Even with an SOP, the real work is still pushed forward
  step by step by people; AI only produces text, it does not produce files, check inputs, trigger
  rework, or hand results to the next executor.
- **Efficiency is not another chat window.** Real efficiency means less repeated explanation,
  repeated execution and repeated rework, while keeping the decisions that a human must own.
- **Automation must be auditable.** If work experience, process state and agent behaviour live only
  in a model's context or in someone's session, the organisation cannot inspect, correct or hand
  over the work.
- **Long projects break over time.** Work spanning days or weeks is interrupted by session ends,
  service/machine restarts, waiting for the owner, worker changes and handoffs; a single
  conversation or one long session cannot guarantee continuity of state, accountability and
  context.

## 2. Capture → execute → improve

```text
Existing experience
  ↓ written down explicitly, or with the Agent conversation's help
Skill → Agent → Workflow → Blueprint
  ↓ resolved and frozen when a project is created
AI agent / script / file transfer / human gate
  ↓ reads and writes the project workspace directly, produces and reviews results
Questions, answers, comments, rework, review records, artifacts
  ↓ the owner or the Agent conversation edits the libraries explicitly
The next version of the experience assets
```

### 2.1 Capture

The experience an enterprise has is not just "how to do it"; it is also "when to do it", "what
input is needed", "how good is good enough to pass" and "who is accountable for the decision".
Brook puts that content into five application-level assets:

- **Skill**: reusable instructions and judgement criteria, such as writing standards, review
  checklists or domain rules; AI agents select them by id and inject them into the attempt prompt.
- **Agent**: the complete definition of one working step — file inputs, string parameters, prompt,
  automation, agent runtime/model, selected skills, retries, timeouts, maximum rounds and pass
  method.
- **Workflow**: agents organised into a repeatable process with dependencies, human gates and
  rework paths.
- **Blueprint**: several workflows assembled into a fuller project flow, with cross-workflow
  handoffs and rework.
- **MCP**: non-secret connection definitions for external systems or existing MCP servers; agents
  bind a server by id and explicitly select tools, and credentials are referenced through shared
  environment variables.

Project-specific material, conventions and artifacts live in the project `workspace/`. The
libraries hold reusable definitions; the project workspace holds the context of this run.

### 2.2 Execute

When a project is created, Brook resolves the referenced workflow, agents, skills and MCP
connections into the project's own frozen snapshot. Once an agent is running:

- AI agents call DSH, Codex or another adapter through the Agent Runtime SPI and read and write
  workspace files directly;
- TypeScript script agents execute deterministic processing;
- push / pull agents move files between the coordinator and execution workers;
- manual agents and review agents wait for the owner to submit, approve, request changes or
  reject;
- automated agents can run on the local or a remote worker.

The workflow is the organiser of execution: it decides which step runs when and by whom, which
inputs are needed, how failures are retried and where rework returns. The agent executes; it does
not own the process.

For the long-horizon goal, a project also continues across attempts, restarts, waits and handoffs;
execution state must be recoverable from project files, not from memory, an open browser, or a
model's session memory (see principle 04).

### 2.3 Improve

What a project leaves behind is the raw material for the next version of the experience:

- questions the agent asked while running, and the owner's answers;
- review comments, change requests, rework notes and review records;
- agent rounds, failure reasons, retries and finished artifacts;
- the event log and AI session records.

The owner can edit a Skill, Agent, Workflow or Blueprint in the libraries, or duplicate one to try
a variant. Existing projects keep their own frozen snapshot and are not changed silently by library
edits; the new definition is picked up the next time a project is created.

### 2.4 Human accountability

Brook does not aim to replace accountability with agents. AI can draft, execute, check and ask
questions, but these decisions stay with the owner:

- submitting and confirming content;
- approving, requesting changes or rejecting;
- reopening a passed agent;
- starting rework from an upstream agent;
- changing reusable experience definitions.

The Agent conversation can help with these authoring and operating actions through Brook tools,
but the server still validates revisions, the state machine and impact tokens; a model cannot
bypass project state.

## 3. Experience asset map

| Experience | Where it lives | What it is used for |
|---|---|---|
| Standards, judgement criteria, operating instructions | `<app-data>/skills/<id>.yaml` | Selected by AI agents and injected into the attempt prompt |
| One step's inputs, prompt, automation and limits | `<app-data>/agents/<id>.yaml` | Referenced by workflows and instantiated into projects |
| End-to-end process, gates and rework | `<app-data>/workflows/<id>.yaml` | Referenced by blueprints, or used to create a project directly |
| Cross-workflow project composition | `<app-data>/blueprints/<id>.yaml` | Creates a project made of several workflows |
| A project's business material and results | `<project>/workspace/` | AI input, owner-edited content and final artifacts |
| A project's process facts | `<project>/progress/`, `workspace/records/` | State, events, questions, reviews and audit |

What these assets have in common: they are readable files, references are explicit, definitions can
be inspected and diffed, and a running project uses a fixed snapshot. The file rules are in
[Design principles](./principles.md).

## 4. What "multi-agent" means

Multi-agent in Brook is **multi-agent execution organised by a workflow**, not an unconstrained
agent group chat or a dynamic agent team:

- different agents in the same workflow can select DSH, Codex or another registered runtime, and
  different models;
- different projects and different stages can run on different workers;
- the Agent conversation can act as an author/operator agent that edits the libraries and operates
  projects directly;
- agents do not call each other freely; agents hand over through workflow dependencies, input
  files and human gates.

Today a project has one active automation attempt at a time. The workflow's explicit orchestration,
human gates and file snapshot are the boundary of "agents doing the work", and the reason results
are explainable and auditable. Any future parallel or additional execution capability must keep
those boundaries.

## 5. Design trade-offs

1. **Files first, not hidden state first.** Everything that must be captured, inspected or
   delivered first becomes a file; the UI and API are views of files. See principle 01 in
   [Design principles](./principles.md).
2. **Explicit workflows, not implicit agent improvisation.** Process steps, pass criteria and
   rework paths must be visible and editable by the owner.
3. **Reuse by default, not rewriting per project.** Reusable definitions live in the libraries;
   projects keep only their own frozen snapshot.
4. **Human gates stay.** Automation does the work; the owner approves and is accountable.
5. **Feedback flows back explicitly.** Questions, comments and rework during execution are input
   for improving the experience; this does not mean the system learns or edits the libraries by
   itself.
6. **Value is not measured in the number of agents.** Value comes from less repeated explanation,
   more stable execution, faster delivery and clearer audit.
7. **AI assembles; the user does not hand-wire flows.** Asset management is the foundation; the
   user states a goal and the AI reuses or creates assets and generates a workflow or blueprint
   through controlled tools, then runs it; the result is still inspectable files subject to
   validation, snapshots and owner gates. See principle 03 in [Design principles](./principles.md).
8. **Long-horizon first.** Design so a project can be recovered and audited across sessions, waits,
   restarts, changes and handoffs, rather than chasing the length of a single unattended run; see
   principle 04 in [Design principles](./principles.md) for the boundaries.

## 6. How to tell whether the product lives up to its purpose

- **Does capture happen**: how many reusable Skills, MCP servers, Agents, Workflows and Blueprints
  are created, updated and reused;
- **Is reuse real**: can a new project start without explaining the same experience again;
- **Is execution direct**: does the agent actually produce or modify workspace files, run scripts
  and complete agents, rather than only giving advice;
- **Does manual effort drop**: fewer repeated owner actions, clarifications and rework;
- **Is quality stable**: do pass rates, rework rates and problem detection improve;
- **Is the process auditable**: can the owner tell from files why the process stopped, what the AI
  ran on, and what the decision was;
- **Are the boundaries kept**: do credentials stay in the deployment layer, and do approvals and
  rework remain explicit actions;
- **Does long-horizon hold**: can a multi-day or multi-week project recover and finish after
  restarts, long waits, changes and handoffs; are wait times, recovery success, context loss,
  duplicated execution, cost drift and audit completeness acceptable.

These measures serve one question: does Brook get an enterprise's existing experience into real
work more reliably, and support multi-day to multi-week projects to keep moving and deliver
reliably.

## 7. Current boundaries (v0.11)

- Single owner, trusted single-machine environment; no login, accounts, roles or multi-user
  collaboration.
- One active automation attempt per project at a time; no dynamic in-workflow agent team or free
  parallel agents.
- Experience must be captured explicitly; the system does not extract experience from files or
  edit the libraries automatically.
- Existing projects do not follow library updates; edits affect only projects created afterwards.
- No artifact/definition version history, diff or rollback; duplicating an asset is how a variant
  is kept.
- Agent conversation writes are validated by `ProductService`, but there is no server-enforced
  approval UI yet; confirmation of destructive actions relies on the built-in operating Skill's
  model instructions.
- Multi-user collaboration and permissions are a future scaling capability, on the roadmap only
  where they strengthen the capture-and-execute loop; they are not Brook's purpose.
- Today Brook has project file state, journal replay and restart recovery, human gates, manual
  retry, the coordinator, loops and remote workers; the complete long-horizon runtime is not built
  yet.
- External notifications are off by default and enabled after a channel is configured explicitly
  (P0: QQ email), one-way with a deep link only; there are still no reminders or escalation, action
  callbacks, owner delegation and handoff, multi-user identity and permissions, or a cost ledger;
  unfinished conversation turns and tool traces are not guaranteed to survive a restart.
- Brook does not promise an agent running unattended for days or a month; long-horizon projects stay
  owner-accountable, keep human gates, and each agent session is bounded.

## 8. How the documents relate

- The root README explains how to install, run and use Brook and summarises the product loop.
- [Design principles](./principles.md) records the non-negotiable principles: principle 01 is files
  as the source of truth, principle 02 is the experience-to-execution loop, principle 03 is asset
  management with AI assembling workflows/blueprints from the user's goal and running them, and
  principle 04 is the multi-day to multi-week long-horizon goal.
- What the user-facing documentation covers: this site plus the root README.
- Internal design records (product requirements, technical designs, research notes and
  implementation notes) are kept with the repository for traceability and are not published as
  part of this site. Limits from earlier versions are not the long-term goals of Brook.
