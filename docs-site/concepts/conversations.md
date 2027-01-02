---
title: Agent conversations
source: docs/README-FULL.md#agent-conversations-v08
---

# Agent conversations

The **conversation center** is a local owner-facing workspace embedded in the app shell's
three-column layout: a persistent left conversation rail (brand, New conversation, search,
conversation list, and the bottom-left More navigation panel), the current route content in
the middle (the conversation panel on `/conversations[/:conversationId]`), and a collapsible
right Sidebar on conversation routes (Related projects). The old top-bar tabs and **Settings**
live in **More**, grouped as Workspace / Library / System; legacy `/agent` bookmarks redirect
to `/conversations`. A new conversation
uses the **Assistant conversation defaults** configured in **Settings** instead of asking
again in a dialog: the runtime (any registered runtime whose descriptor declares
`capabilities.conversation: true`; the built-in DSH, Codex, and fake runtimes do) and an
optional model, provider, and reasoning effort through the same `agentRuntimes` config and
credentials that workflow Agents use. Leaving the runtime blank picks the first available
conversation runtime (DSH before Codex). Runtime and model are fixed once a conversation
exists; start a new conversation to change route.

The defaults live under `assistant` in `config.yaml` and are readable/writable through
`GET/PUT /api/assistant-settings`:

```yaml
assistant:
  runtime: dsh                 # blank: first available conversation runtime
  model: ...                   # blank: the runtime's default model
  provider: ...                # optional, mainly DSH
  reasoningEffort: ...         # optional
```

`POST /api/conversations` accepts `{ runtime?, model?, provider?, reasoning_effort?,
project_id? }`: an omitted `runtime` starts with the configured defaults, and omitting
model/provider/reasoning effort inherits the configured default when the conversation runs
on the configured runtime. A request that names a different runtime uses only the fields it
sends.

Conversation storage is deliberately small:

```text
<app-data>/
  agent-skills/<id>.md                 # seven built-in operator guides (seeded, editable files)
  conversations/<conv-id>/
    conversation.yaml                  # runtime/model route + SDK session_ref + timestamps
    messages.jsonl                     # final user/assistant text for UI display only
    workspace/                         # empty SDK scratch cwd
    runtime/...                        # DSH patches and native DSH session files
```

- **The SDK session is the model context.** DSH resumes with `DeepSeekHarness.resumeSession`
  and Codex with `Codex.resumeThread` using `session_ref`. Brook's `messages.jsonl` is only a
  display mirror and is never replayed as prompt context. If a session cannot be restored the
  turn fails with `session_missing` instead of silently starting with a blank context.
- **No tool/turn audit files.** Only final user and assistant messages are written to
  `messages.jsonl`. Streaming text, tool calls, errors, and running state exist only in the
  server process and are lost on restart. A conversation's metadata and visible messages
  survive restart; an unfinished turn simply leaves a last user message that the UI marks
  as unanswered.
- **The agent writes through Brook tools.** A stdio MCP bridge (`apps/server/conversation-mcp.mjs`)
  forwards `brook_*` calls to a turn-scoped internal HTTP endpoint. The endpoint validates the
  active turn token and then calls the same `ProductService` / `ProjectFiles` methods as the
  UI: library CRUD + validation, project creation and owner actions (including retry and
  asking the coordinator),
  comments, and workspace file access. Library updates require the revision returned by a
  read; agent actions use that agent's revision while `start` uses the project revision. A 409
  is returned to the model, which must read again before retrying.
- **Native filesystem/shell tools are opt-in for DSH and use the shared Context paths.**
  By default the auto-provisioned `brook-agent` profile disables its shell and filesystem
  tools and runs read-only, so the conversation writes only through Brook tools. Add
  existing absolute directories (no symlinks) as **Read / write** entries under **Context
  → Accessible paths**; the same list feeds DSH workflow attempts and the Assistant. When
  at least one accessible path exists, the next conversation turn enables native file
  tools in the `brook-agent` profile: read-only paths turn on read/readImage only, while
  any read/write path switches the profile to `workspace-write` with
  `additionalWritableRoots` and enables the native bash/PowerShell tool. Both modes replace
  the fs backend with `@deepseek-ai/dsh-fs-sandbox`. Writes are then allowed only in the
  read/write roots, the conversation workspace, and OS temp directories; other paths stay
  read-only. DSH does not confine reads once file tools are enabled: any file readable by
  the OS user can be read. Remove all accessible paths to return to the tool-less
  read-only profile. Read-only Context paths are also listed in the Assistant's system
  prompt as references. Project state still belongs to `ProductService`; the agent never
  directly edits `progress/`, frozen project snapshots, `config.yaml`, or credentials.
- **Codex is currently less isolated than DSH.** Codex conversations run in the empty
  conversation workspace with the read-only sandbox, no network, and shell feature flags
  disabled; shared Context paths are passed as additional read-only directories. The CLI
  still loads the user's `CODEX_HOME` (`~/.codex`) config, hooks, plugins, skills, and MCP
  servers. Treat it as the local Codex environment rather than a DSH-equivalent restricted
  profile until `CODEX_HOME` isolation is added.
- **Operator skills** live separately from the Agent Skill library: `<app-data>/agent-skills/`
  contains `brook-core`, `brook-author-skill`, `brook-author-agent`, `brook-author-workflow`,
  `brook-author-blueprint`, `brook-author-mcp`, and `brook-operate-project`. The system
  prompt carries the Context prompt as the session scope, the two core functions (maintain
  Brook assets; proactively recommend an existing Workflow or Blueprint that fits the
  owner's need, or analyze existing Agents/Skills and assemble or reuse a workflow for it),
  the core guide, and an index of the other guides; the agent calls
  `brook_load_skill` before editing each type. They are instructions, not a security
  boundary. MVP has no server-enforced confirmation UI — the guides ask the agent to confirm
  destructive actions with the owner in the conversation, while validation, revisions,
  retry/coordinator gates, and state-machine rules are enforced server-side.
- **Conversations never change repository code or Git state.** The system prompt and the
  core guide forbid switching or creating branches, creating Git worktrees, editing files
  under the shared Context paths, and running commit, push, rebase or any other write Git
  command from the conversation — even when the analysis shows the change is trivial. The
  analyzed change always goes through a workflow; a small, already-analyzed change uses the
  `quick-change` workflow with its `inputs/change-request.md` change request.
- **UI messages only.** The Agent drawer is mounted at the app shell, so it remains available
  on every page. It picks a conversation from the selector, creates a new one, shows the
  final message transcript, polls while `running`, and offers Send / Stop. It does not show
  tool traces (there is nowhere to read them from).
- **The transcript opens on the newest message.** Selecting a conversation places the
  transcript viewport at the bottom before the first paint, so the latest turn is what the
  owner sees instead of the oldest one. Updates that arrive while the conversation is open
  (new turns, the running indicator) only follow the bottom while the reader has not scrolled
  up; reading back through earlier messages is never pulled down.

The title is derived from the first user message; there is no rename/delete UI yet. A session
can be continued from its files after a server restart as long as the selected runtime's
native session still exists. The full contract and tool list are recorded in the internal design records (not
published).
