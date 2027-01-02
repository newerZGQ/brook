---
title: Design principles
source: docs/PRINCIPLES.md
---

# Design principles

> English translation of the core principles. The Chinese original in `docs/PRINCIPLES.md` is the
> source; see [Translation status](https://github.com/newerZGQ/brook/blob/main/docs/i18n-status.md).

This document records Brook's long-lived principles by number; new rules are appended at the end.

| # | Principle | Summary |
|---|---|---|
| 01 | Everything is a file | Files are the single source of truth; all project content is visible to the user |
| 02 | Capture experience, execute with workflows, let multiple agents do the work | Write existing experience as reusable assets; workflows schedule agents that do the work and improve it |
| 03 | Manage assets, let AI assemble and execute | Manage Context, Skill, MCP, Agent, Workflow and Blueprint; the AI assembles them into an executable workflow or blueprint from the user's goal |
| 04 | Long-horizon projects | Projects keep running across days to weeks: recoverable, waitable, handoff-ready, auditable |

| Item | Content |
|---|---|
| Status | Active |
| Date | 2026-12-20 (principle 01); 2026-12-27 (principle 02); 2026-12-30 (principle 03); 2026-12-31 (principle 04) |
| Applies to | Brook core service, Web UI, agent adapters, workflow and project data |

> **Rule 01 in one sentence: everything that must be saved, inspected or delivered is a file the
> user can read; the product UI is a view of files, not another source of truth.**

Rule 01 has two inseparable requirements:

1. **Everything is a file** — files are the single source of truth.
2. **All content is visible to the user** — the user can read the raw file, and can see the
   judgement and state changes the system derives from those files.

## 1. Requirement one: everything is a file

### 1.1 Definition

Anything that must survive a restart, be inspected by a person, be read by an AI, or be delivered
with the project must exist as a readable file in a defined directory. Long-lived state must not
live only in process memory, a database, a remote service or an invisible cache.

- Files are the **source of truth**. Agent state, review decisions, questions and answers, events,
  artifacts and workflows are all files first.
- The UI, API, Inbox and review records are **projections** of files, not independent copies; a
  broken projection can be rebuilt from the source files.
- Files use formats that can be read and processed as text: Markdown, YAML, JSON, JSONL, plain
  text.
- A project is self-contained: copying its `workspace/` and `progress/` copies all of its work
  content and runtime state.
- No database server is needed inside a project; the workflow library, project registry and
  configuration are also files in the application data directory.

### 1.2 Test questions

When designing a new piece of state or content, ask:

- Does it still have to exist after a restart? If so, in which file and path does it live?
- Can the user inspect it with an editor, `grep`, a backup tool or a diff tool?
- If the service crashes, can it be recovered from this file or its events?
- After deleting all caches and derived files, can what the UI shows be rebuilt from the source?

If any answer is missing, the state has not really "become a file" yet.

### 1.3 Writing files is not a substitute for writing state

That files are the source of truth does not mean anyone may edit any file at will. Different areas
have defined writers:

- User files under `workspace/` are edited by the owner through the Files page or directly; the AI
  reads and writes workspace files during an attempt.
- `progress/` is written only by the Product Service. Neither the UI, nor an AI worker, nor manual
  edits write those state files directly; hand edits are destructive operations outside the product
  contract.
- `workspace/records/` are generated derived files and are read-only; the next review decision
  overwrites their content.
- An AI attempt reads and writes the project `workspace/` directly; a failure or timeout may leave
  partial edits, which the owner inspects and fixes on the Files page.

## 2. Requirement two: all content is visible to the user

### 2.1 Definition

"Visible" means the user can understand and inspect what is happening in the project, instead of
trusting an opaque UI:

- the user can open and read their own files, AI artifacts and review records;
- the user can see why the process stopped here: agent state, round, phase, waiting reason, failure
  reason;
- the user can see what the system did: who decided what and when, which files changed and why;
  these facts are available in events and structured state;
- the user can see the interaction between the AI and the owner: questions, answers and AI session
  records all live inside the project;
- the user can access the raw files on disk without depending on the UI for complete information.

**Visible does not mean editable.** Review records, Service-owned progress state and masked
credentials are all "viewable, downloadable and understandable, but not editable through ordinary
editing". Visibility is transparency, not a grant of write access to everything.

**Visible to the user does not mean readable by the AI.** The AI works inside the workspace
sandbox and can read and modify workspace files, but `records/` is read-only and agent definitions,
`progress/` state and credentials are not exposed to the AI. User visibility serves user audit;
the sandbox boundary serves least privilege for the AI.

### 2.2 Visibility conventions

| Content | How to view | How to change | Notes |
|---|---|---|---|
| `workspace/` user files and artifacts | Files page, download, open on disk | Files page, direct edit, AI direct write | Current content is the artifact; no version history |
| `workspace/records/` review/approval records | Files page, open on disk | Read-only; overwritten by the next decision | Derived, human-readable record |
| Project/agent state | Project page, agent page, API, YAML on disk | Product Service only | State changes are backed by events |
| Process and workflow definitions | Workflow library, project page, disk | Workflow library page; the project copy is read-only | Copied at project creation and digest-checked |
| Comments, change requests, AI questions | Agent page, Inbox, API, JSON on disk | Through the matching actions | Never advance the process implicitly |
| Action audit | Recent project events, `GET /api/projects/:id/events`, `events.jsonl` | Append-only; no edit or delete | Events do not store artifact bodies |
| AI session records | `progress/runtime/<runtime-id>/`, DSH `progress/runtime/dsh/sessions/` | Written by the adapter | Kept with the project for inspection |
| Credentials and API keys | Settings shows only "configured/masked" | Deployment layer or Settings | See the exceptions below; never written to project files |
| Inputs and staging material of a running attempt | Live in the attempt directory while running | Written only by the AI worker through the tool bridge | Cleaned up afterwards; only manifest/logs are kept |

### 2.3 Explicit exceptions

The following are **not** covered by a literal reading of "all content is visible", and that is part
of the design:

1. **Credentials, tokens, API keys and other secrets** never enter project files and never appear in
   API responses or the Settings editor; sensitive environment variables are shown masked. Per
   attempt tokens are passed to the adapter only through the child process environment, never
   written to project files or logs.
2. **Temporary material of a running attempt** is an isolated area, not project content. After the
   attempt ends, `inputs/`, `current/` and `staging/` are cleaned up and only a small
   `manifest.json` and logs remain.
3. **The UI does not need a dedicated page for every internal file.** The principle requires
   information to be inspectable; project state files are plain text and key facts are also shown
   on the project page, agent page, Inbox and event API. The Files page covers `workspace/`, not
   internal control directories.
4. **Binary and large files** are not previewed inline: binaries are marked `binary` and can be
   downloaded; text files larger than 5 MiB are marked `tooLarge` and can be downloaded instead of
   being loaded into the editor.

## 3. File map

### 3.1 Application data (`<app-data>/`, default `./app-data`)

```text
<app-data>/
  app-data-location.yaml   # optional: redirect the next start to another app data directory
  config.yaml              # service config, runtime bindings, non-secret environment variables
  workflows/<id>.yaml      # application workflow library (references agents only)
  agents/<id>.yaml         # application agent library
  blueprints/<id>.yaml     # application blueprint library (references workflows only)
  skills/<id>.yaml         # application skill library (reusable instructions)
  mcp-servers/<id>.yaml    # application MCP connection library (non-secret definitions)
  projects.json            # project registry: id, name, path, source, timestamps
  projects/<project-id>/   # individual projects
  locks/service.lock       # single-instance lock
  notifications/           # optional external notifications (off by default); under multiple
                           # workspaces it lives in <app-data>/workspaces/<id>/
    deliveries.jsonl       # delivery log (append-only metadata; no notification body/credentials)
    state.json             # runtime state (first observation time, reconciliation time)
```

### 3.2 Project data (`<project>/`)

```text
<project>/
├── workspace/                         # user files and artifacts
│   ├── inputs/ ...                    # convention only, not enforced; any relative path works
│   ├── artifacts/ ...                 # convention only, not enforced
│   └── records/<agent-id>.md          # system-generated read-only records
└── progress/                          # workflow state, written only by the Product Service
    ├── project.yaml                   # project metadata
    ├── workflow.yaml                  # the resolved workflow definition, digest-checked
    ├── skills/<skill-id>.yaml         # skill snapshots resolved at creation
    ├── mcp-servers/<server-id>.yaml   # MCP connection snapshots resolved at creation (no secrets)
    ├── agents/<agent-id>/agent.yaml   # agent state, round, phase, failure reason
    ├── comments/<agent-id>.json       # comments
    ├── questions/<agent-id>.json      # AI questions and answers
    ├── inbox/inbox.json               # derived Inbox projection
    ├── events.jsonl                   # append-only action and state events
    └── runtime/
        ├── journal/<command-id>.json  # command log used for recovery
        ├── attempts/<attempt-id>/     # attempt manifest and temporary material
        └── dsh/sessions/ ...          # adapter session records
```

Key points:

- The boundary between `workspace/` and `progress/` is "user content" versus "system runtime
  state".
- Only `workspace/records/` is a reserved path; agent inputs and workspace files may use any
  workspace-relative path.
- Libraries store references only: agents reference skills and MCP servers, workflows reference
  agents, blueprints reference workflows; a referenced object is shared at its definition site.
- Creating a project resolves the reference chain into a complete `progress/workflow.yaml`, copies
  the skills it uses into `progress/skills/` and the MCP connections into `progress/mcp-servers/`,
  and records digests; later library edits do not affect existing projects, and an external edit of
  the workflow copy is detected as configuration corruption.

## 4. Writing and recovery rules

1. **Persist first, display later**: a command persists state and events before updating in-memory
   snapshots and broadcasting to the UI. The UI owns no independent facts.
2. **Single writer**: the service handles owner actions, AI completions, file watching and recovery
   through one serial actor per project; only it writes `progress/`.
3. **Atomic writes**: individual files are replaced atomically so readers never see half a file.
4. **Command log + replay**: multi-file writes record a journal first; on startup unfinished
   commands are replayed and the Inbox and review record projections rebuilt.
5. **Append-only events**: `events.jsonl` carries increasing sequence numbers and replay
   de-duplicates by sequence; events record path, size and digest metadata, not artifact bodies.
6. **Derived files are rebuildable**: `inbox.json` and `records/*.md` are projections. As long as
   source state and events exist, they can be regenerated.
7. **A file change is not a workflow change**: editing the current artifact directly does not
   trigger pass, fail or retry; process state changes only through explicit actions and rules.
8. **No version history (current scope)**: files and records are overwritten with their current
   content; there is no diff, rollback or older copy, and backups are the user's responsibility.
9. **Never write secrets into a project**: credentials, tokens and runtime installation details stay
   in the deployment layer or application config, so a project can be moved on its own.

## 5. Constraints on development

When adding a capability or changing an existing flow, answer all of these:

- **Location**: in which file and directory does the new state or content live? Is the path inside
  the workspace or the project progress directory?
- **Source of truth**: is it a source of truth or a projection? If a projection, can it be rebuilt
  from source files?
- **Writer**: who writes it? Does it go through the service/actor, atomic writes or a journal?
- **Visibility**: through which UI, API or file does the user inspect it? Is a download entry, a
  read-only marker or masking needed?
- **Boundaries**: does it touch credentials, least-privilege AI input, the reserved `records/` path
  or path-escape risk?
- **Tests**: are restart recovery, direct file access, concurrency/version conflicts and read-only
  rules covered?

Unacceptable approaches include:

- keeping long-lived state only in memory, front-end state or an invisible database;
- letting the UI or the AI write `progress/`, or letting the AI write `records/`;
- recording credentials or tokens in logs, events or project files;
- adding state that only the service can explain and the user cannot locate in a file;
- using "for security" as a reason to hide process facts; security means masking, permissions and
  minimal input, not unauditability.

## 6. Current implementation boundaries

- The Files page shows `workspace/`; `progress/` is not edited through the Files page, but it is
  readable text and the key facts are shown on the project page, agent page, Inbox and event API.
- Review records open read-only on the Files page; the system does not keep old versions of a
  record for past decisions.
- Editing `progress/workflow.yaml` directly on disk can put the project into a read-only
  configuration-corruption error state; this protects "state files are editable but bound by the
  contract".
- File paths must stay inside the workspace; symlinks do not appear in the Files list and are not
  read or written by AI tools.
- Apart from deployment-layer credentials, AI session records are kept with the project so the user
  can inspect and carry them.

## 7. Acceptance checklist

- [ ] The user can find the source file of any process state in the UI or on disk.
- [ ] The user cannot see internal system files on the Files page, but can inspect the matching
      facts through the state pages, events and disk.
- [ ] All persisted state recovers after a restart; derived files can be rebuilt from source.
- [ ] The read-only semantics of review records, `records/` and service-owned files are clear.
- [ ] Credentials and tokens appear in no project file, event, log or API plaintext.
- [ ] A project can be copied and inspected with `workspace/` and `progress/` alone.
- [ ] Documentation records the location, format, writer and visibility of new files.

## 8. Principle 02: capture experience, execute with workflows, let multiple agents do the work

> **Rule 02 in one sentence: Brook's value is not letting an agent chat more, but turning the
> experience an enterprise already has into reusable workflows, where a workflow schedules
> multiple agents, scripts and human gates to deliver inspectable, deliverable work directly.**

Rule 02 and rule 01 divide the work: rule 01 answers "how is content saved and inspected"; rule 02
answers "why save it, and how does it become productivity". Both must hold at once; any "smarter
agent" that relies on hidden state, repeated explanation or bypassing the workflow is not Brook's
direction.

### 8.1 Definition

**Experience** includes the process steps an enterprise already uses, input and output locations,
judgement criteria, review criteria, prompts, scripts, domain knowledge and past decisions.
Experience may come from people, documents or past projects, but it must be writable as readable
files.

**Capture** means the owner or a controlled Agent conversation writes experience explicitly into
Brook's application-level assets: Skill, Agent, Workflow, Blueprint, or a context file in the
project workspace. Capture is not automatic learning; it takes explicit editing, validation and
saving.

**Execution** means that after a project references those assets, the workflow drives agents that
read and write the workspace directly through AI agents, TypeScript scripts, file transfers or
manual actions, producing, checking or delivering real results. Agents execute, workflows
schedule, and the owner approves and is accountable.

**Multi-agent** means several agents or execution locations organised by a workflow, not an
unconstrained agent group chat or a dynamic agent team. Today this means:

- different agents select different agent runtimes, providers and models;
- different projects and stages are routed to different execution workers;
- the Agent conversation acts as an author/operator entry point that modifies the libraries and
  operates projects through controlled Brook tools.

### 8.2 Experience to asset mapping

| Experience | Brook asset | How it is used |
|---|---|---|
| Process steps, input requirements, prompt, pass method | Agent | Referenced by a Workflow and instantiated when a project is created |
| Standards, judgement criteria, writing or review requirements | Skill | Selected by AI agents and injected into the attempt prompt |
| End-to-end process, dependencies, gates and rework | Workflow | Referenced by a Blueprint, or used to create a project directly |
| Several workflows forming one complete project | Blueprint | Compiled into a full process when a project is created |
| This project's business material and results | Project `workspace/` | Read and written directly by AI and the owner |
| This project's process and feedback | Project `progress/`, `workspace/records/` | State, questions, reviews, events and audit |

### 8.3 Constraints on design and development

Besides the location, source-of-truth, writer, visibility, boundary and test questions of rule 01,
also answer:

- **Capture**: does this capability make some existing experience easier to write as a reusable
  asset?
- **Reuse**: can it be referenced by several agents, workflows or projects, instead of living in one
  session or one project?
- **Execution**: does it let agents, scripts or workers produce or modify verifiable results
  directly, not just give advice?
- **Feedback**: are questions, comments, rework and decisions kept and usable to improve the next
  version of the definition?
- **Scheduling**: are multiple agents still coordinated by an explicit workflow, gates and file
  snapshots, instead of an invisible call chain?
- **Accountability**: can the owner still see, approve, reject and rework, without automation
  bypassing them?

Unacceptable approaches include:

- keeping key experience only in someone's session, prompt cache or model context;
- letting an agent bypass agent inputs, the state machine or owner gates "to be smarter";
- making multi-agent an unexplainable hidden group chat, dynamic team or free mutual calling;
- explaining the same standards again for every project instead of capturing them as referenceable
  assets;
- only adding agents or conversation ability without reducing repeated explanation, execution and
  rework.

### 8.4 Current boundaries (v0.8)

- Single owner, trusted single-machine environment; no accounts, roles or multi-user collaboration.
- One active automation attempt per project at a time; no parallel agents inside a workflow and no
  dynamic agent team.
- Experience must be captured explicitly; the system does not extract experience from files or
  edit the libraries automatically.
- Existing projects keep their frozen snapshot and do not follow library updates.
- No version history, diff or rollback for artifacts or definitions; duplicating an asset keeps a
  variant.
- Agent conversation writes go through `ProductService` validation and the revision/impact
  mechanism, but there is no server-enforced approval UI yet; confirmation of destructive actions
  relies on the built-in operating Skill.
- Multi-user collaboration is a future scaling capability, on the roadmap only where it serves the
  capture-and-execute loop.

### 8.5 Acceptance checklist

- [ ] A new project can reference existing Skills, Agents, Workflows or Blueprints without
      re-explaining the same experience.
- [ ] Automated agents produce real results in the workspace, not just chat text or UI hints.
- [ ] The same workflow can use different agent runtimes per agent, or route to different workers
      by project or stage.
- [ ] When the Agent conversation edits the libraries or operates a project, it still goes through
      validation, revisions and the state machine.
- [ ] Questions, comments, rework, reviews and artifacts can feed the next version of an experience
      definition.
- [ ] The owner can inspect each automation's inputs, results, decisions and current state.
- [ ] A new capability can explain how it improves the capture → reuse → execute → feedback loop,
      not merely how it adds agents.

## 9. Principle 03: the AI assembles a workflow or blueprint and runs it

> **Rule 03 in one sentence: Brook's core capability is managing assets — Context, Skill, MCP,
> Agent, Workflow, Blueprint; the user states a goal, and the AI selects or creates those assets,
> assembles them into an executable workflow or blueprint and drives execution. This serves the
> long-horizon goal of principle 04.**

Rule 03 in relation to rules 01 and 02: rule 01 says how content is saved and inspected, rule 02
says how experience is captured and executed, and rule 03 says how those assets are used — not by
the user hand-configuring each item, but by the AI assembling and executing from the user's goal.
All three must hold; AI assembly cannot bypass files, validation, project snapshots or owner gates.

### 9.1 Definition

- **Asset management**: Brook lets you view, create, modify and reuse Context (instance prompt,
  accessible paths, app data directory), Skill, MCP, Agent, Workflow and Blueprint. They are
  application-level or project-level files, not temporary prompts in a session.
- **User goal**: the user can state the goal, material locations, constraints and acceptance
  expectations in natural language, without first hand-designing an agent graph, picking each
  Skill/Agent, or understanding the internal execution model.
- **AI assembly**: the AI understands the goal, inspects existing assets, creates or reuses
  Skills, MCP servers and Agents as needed, declares inputs and outputs, and assembles a Workflow or
  Blueprint. The result must be written to disk as a real definition, not just described in a
  conversation.
- **Execution**: the assembled workflow or blueprint creates a project, is resolved and frozen into
  a snapshot, and is executed by the workflow scheduler — agents, scripts, transfers and human
  gates — producing workspace files and records. A running process does not change because of an
  AI's passing idea.
- **Assembly is capture**: reusable assets created during assembly stay in the libraries and can be
  referenced by later projects; one-off content stays in the project workspace, not the libraries.
- **Controlled**: the AI creates/modifies assets and creates projects through Brook tools and
  `ProductService` validation, still bound by revisions, impact and the state machine; the owner can
  inspect, modify or reject the assembly result.

### 9.2 Assets and how the AI uses them

| Asset | What it manages | How the AI uses it for assembly |
|---|---|---|
| Context | Instance prompt, accessible paths, app data directory | Decides from the goal which context is needed, asks for it or uses it within its grant |
| Skill | Reusable instructions, standards and judgement rules | Selects an existing Skill for an agent, or captures a new rule as a Skill |
| MCP | Non-secret connection definitions and callable external tools | Selects an existing connection and grants explicit tools to agents; credential values are referenced from shared environment variables only |
| Agent | One step's inputs, outputs, prompt, automation, runtime, skills, limits | Reuses an existing Agent, or creates one for the goal and declares inputs/outputs |
| Workflow | Agents, dependencies, human gates and rework | Organises agents into an executable process, reusing existing workflows when useful |
| Blueprint | Several workflows forming a full project flow | Assembles workflows into a blueprint for cross-workflow project execution |

### 9.3 Constraints on design and development

Besides the questions of rules 01 and 02, also answer:

- **Manageable**: does this capability make Context, Skill, MCP, Agent, Workflow or Blueprint easier
  to view, create, modify and reuse?
- **Assemblable**: can the AI find or create the assets it needs from the user's goal and compose a
  workflow or blueprint, instead of asking the user to build it step by step?
- **Executable**: does the assembly result become a runnable project that produces verifiable
  files, not just a written plan or advice?
- **Long-running**: can the assembled process continue across sessions, waits, restarts and
  recovery, without depending on one session or the model context?
- **Capturable**: do the assets assembled this time stay in the libraries for later projects,
  instead of living only in this session?
- **Inspectable**: can the user see from files which assets the AI chose, how they connect, and how
  they will run?
- **Constrained**: is assembly still subject to validation, revisions, the frozen project snapshot
  and owner gates, with no silent change of the graph at runtime?

Unacceptable approaches include:

- offering only isolated Skill/Agent/Workflow editors and leaving how to assemble and start to the
  user;
- having the AI reply with only a plan, prompt or proposal, without creating or modifying assets,
  creating a project, or driving execution;
- hiding asset selection and assembly inside the session context or the model so the user cannot
  inspect it from files;
- adding runtime graph changes, hidden free agent calls or validation/gate-bypassing creation "to be
  smarter";
- making the user re-explain and hand-compose the same assets for every project instead of reusing
  and capturing them.

### 9.4 Current boundaries (v0.11)

- The conversation agent can already create/reuse Agents, Workflows and Blueprints and create
  projects through Brook tools; v0.10 lets agents declare outputs and validate output files after
  automation finishes.
- Assembly happens at authoring/startup time: a project is frozen into a snapshot at creation and
  the process does not change while running; this is not a runtime dynamic workflow or a
  self-organising agent team.
- There is no separate Plan object, workflow compiler or plan approval UI; the assembly result is
  inspectable asset files.
- MCP connection definitions and agent tool grants are separate; grants are explicit and enforced
  at runtime and cannot be replaced by prompts or remote annotations. The project snapshot freezes
  definitions and grants, not the actual behaviour of remote tools.
- At runtime, MCP servers cannot be added or tool grants widened, and there is no per-call tool
  approval. MCP tools are injected only into AI agents that declare the capability; coordinators,
  scripts, transfers and the Agent conversation assistant do not execute user MCP tools.
- The AI does not extract experience from past projects or edit libraries automatically; capture
  takes explicit create/edit actions.
- Uncertainty, failure or rework at runtime is still handled through questions, comments and
  explicit owner actions, not silent flow edits by the AI.
- Context management currently covers the instance prompt, accessible paths and the app data
  directory; environment variables are managed in Settings, and more kinds of global context or
  private knowledge bases are out of current scope.
- The primitives long-horizon projects need — multi-day waits, external reminders, owner handoff and
  long-term audit — are not complete; see the current boundaries of principle 04.

### 9.5 Acceptance checklist

- [ ] After the user states a goal, the AI can reuse or create Skills, MCP servers and Agents and
      generate an executable Workflow or Blueprint.
- [ ] The assembly result is written to disk as readable files; the user can inspect the referenced
      assets, agent inputs/outputs and gates.
- [ ] The assembled project can run directly and produce workspace files, not just a reply or plan.
- [ ] Reusable assets created during assembly stay in the libraries and can be referenced later.
- [ ] Assembly still follows files as the source of truth, validation, project snapshots and owner
      gates, and does not change the process at runtime on its own.
- [ ] The user can modify, reject or keep adjusting the AI's assembly result within the same asset
      system.

## 10. Principle 04: long-horizon projects — execution spanning days to weeks

> **Rule 04 in one sentence: Brook lets a project keep going across days, weeks, or about a month —
> through many agent sessions, multi-day waits for the owner, retries, restarts, changing
> requirements and handoffs — while staying recoverable, continuable, auditable and deliverable.
> This is not a promise of an agent running unattended for a month.**

Rule 04 in relation to principles 01–03: principle 01 makes files the single source of truth,
principle 02 says how experience enters execution, principle 03 says how assets are assembled by the
AI; principle 04 defines the **time span and project lifetime** those capabilities must serve.
Long-horizon work does not introduce another storage or process model; it still uses files,
workflows, agents, human gates and project snapshots. What it adds are requirements for waiting,
recovery, handoff and long-term audit.

### 10.1 Definition

- **Long-horizon project**: a project whose calendar span from creation to close is days to weeks,
  aiming at about a month; it may see many agent attempts, several human gates, multi-day waits,
  rework, external events, service/machine restarts, worker changes and owner handoffs.
- **Bounded autonomy**: every agent attempt is still bounded by inputs, outputs, prompt, model,
  context, rounds and budget; length comes from the project and state machine, not from keeping one
  model running or holding an unlimited context.
- **Waiting is a first-class state**: the owner may answer or review days later; the system must
  persist what is pending, for whom, since when, how it will be noticed and the timeout/escalation
  rules — not rely on an open browser, an in-memory timer or one SSE connection.
- **Recovery**: after a service, machine, connection or worker is rebuilt, the project continues
  unfinished agents from project files; when it cannot continue it must leave an explicit failure
  reason, what is done and what is next — never lose the work silently or pretend to be finished.
- **Handoff**: when an owner leaves, a worker changes or another agent takes over, project files
  alone must be enough to understand what is done, what awaits a decision and what is next; context
  must not depend on one session.
- **Audit**: at any moment, files can answer why it stopped here, who decided what, who is next,
  and which assets, models and budgets were used. Audit facts live in project files and events, not
  only in the UI or the model context.
- **Budget**: calendar time, rounds, model/cost, workers and human waiting are all part of the
  project budget; reaching a threshold must have an explicit stop or escalation path.

It is **not**:

- a promise that an agent runs unattended for days or a month;
- treating long context or session memory as project state;
- hiding waits and failures behind automatic approval, silent retries or hidden state.

### 10.2 Constraints on design and development

Besides the questions of principles 01–03, also answer:

- **Recoverable**: after a service/machine restart, crash or lost worker, can this capability's
  state be rebuilt from project files and continue? Who writes it, where, and what happens on
  duplicate execution? Is any state kept only in memory, a browser, SSE or model context?
- **Waitable**: can the owner come back days later and continue? Is waiting state visible,
  remindable, escalatable and cancellable? Does it time out, disappear or auto-pass while the owner
  is away?
- **Handoff-ready**: after a different session, worker, owner or agent, do project files alone show
  what was done, why, and what is next? Does it require the original conversation or someone's
  memory?
- **Verifiable**: is long work split into milestones with acceptance criteria? Does completion come
  from files, checks or human approval, not the model claiming success?
- **Changeable**: when requirements or the environment change over weeks, is there an explicit
  change, impact analysis, replanning and re-freezing path? Does the frozen snapshot stay explicable
  and is it never silently edited?
- **Auditable**: do time, waits, decisions, retries, models, asset references and cost leave
  readable records usable in retrospectives?
- **Budgeted**: does this capability consume time, rounds, tokens/cost or human attention? Are
  there limits, stop conditions and escalation?
- **Always-on**: coordinators/workers must not depend on one laptop staying on or one page staying
  open; is behaviour defined for offline, restart and worker change?

Unacceptable approaches include:

- building long-horizon reliability on a single session, the model context or "the model should
  remember";
- leaving pending questions, reviews or worker state undiscoverable or unrecoverable when the owner
  is not in the UI;
- letting an agent mark an agent or a project complete without acceptance evidence;
- bypassing human gates and frozen snapshots with automatic approval, silent retries, automatic
  flow edits or hidden agent calls;
- rewriting an existing project snapshot when requirements change, or piling changes into
  unrecorded messages;
- treating "running for a long time" as "doing well", instead of measuring recovery, audit and
  delivered results.

### 10.3 Current boundaries (v0.11)

- Already in place: project file state, event journal replay and restart recovery,
  `agent_lost_on_restart` handling, questions/reviews/human gates, manual retry, the workflow
  coordinator, loops and budgets, remote workers, the Agent conversation and AI assembly.
- Not yet a complete long-horizon runtime: **no reminders or escalation** (external notifications
  are off by default and enabled after a channel is configured explicitly; P0 is one-way
  notifications plus a deep link), no owner delegation or handoff, no multi-user identity or
  permissions, no cost ledger; unfinished Agent conversation turns and tool traces are not
  guaranteed to survive a restart or to be auditable.
- There is no separate Run record, artifact/definition version history, diff or rollback yet;
  long-term traceability still relies on copying projects and manual backups.
- It is still single owner, single machine / trusted network, with no login or multi-user roles;
  external notifications are off by default and enabled after a channel (for example QQ email) is
  configured explicitly, and P0 is one-way notification plus deep link, with no action callbacks;
  the requirements and research are recorded in the internal design records (not published).
- **Not promised**: an agent running unattended for days or a month. Long-horizon projects stay
  owner-accountable, keep human gates, and each agent session is bounded.
- These gaps do not change principle 04 as a long-term goal, but any external claim that "month-long
  projects are supported" must match what actually exists.

### 10.4 Acceptance checklist

- [ ] After a service restart, machine restart or worker change, the project recovers from its files
      to a clear next step.
- [ ] The owner receives reminders for pending questions/reviews days later and can make an
      explicit decision without opening the original session.
- [ ] A new session, worker or owner can take over from project files alone and say what is done,
      what awaits a decision and what is next.
- [ ] Long projects have verifiable milestones and acceptance evidence; an agent cannot mark
      itself complete without evidence.
- [ ] When requirements change over weeks, they are handled by explicit change/replanning, never by
      silently rewriting a frozen snapshot.
- [ ] Every long project shows its time, rounds, model/cost and wait budget, and stops and escalates
      at a threshold.
- [ ] At any moment `progress/`, `workspace/records/` and the event log can answer "why did it stop
      here, who decided, who is it waiting for, what is next".
- [ ] The system does not depend on an open browser, the model context or one session staying alive
      to keep a long project going.
