---
title: Agent questions
source: docs/README-FULL.md#agent-questions-v05-extension
---

# Agent questions

An AI automation agent can pause and ask the project owner one free-text question through its
agent's `ai.ask_user_level` level:

| Level | Max questions per agent round | Behavior |
|---|---:|---|
| `off` | 0 | No question tool; the prompt says there is no interactive owner. |
| `low` | 1 | Ask only when blocked by missing critical information. |
| `medium` | 3 | Ask about important ambiguities; default for newly created AI agents. |
| `high` | 6 | Ask more proactively about material ambiguities. |

The question is persisted before the attempt waits, shown on the agent, Agent detail,
and owner Inbox, and recorded under `progress/questions/<agent-id>.json`. The Inbox groups
pending items by project and lets the owner answer an open question directly; Agent detail
still shows the full Q&A history. The agent stays `running` with phase `awaiting_answer`; the
attempt timeout is paused while waiting. The owner's answer resumes the same attempt, while
`Stop agent` aborts it and fails the agent with `aborted_by_owner`. Answered questions (with
round/attempt labels) are included in later attempts for the same agent. Only the single
owner can answer; questions never approve or advance the workflow. Existing definitions
without `ask_user_level` behave as `off`, so upgrading does not enable questions for old
projects.

DSH exposes the tool as `workflow_ask_user` through the worker plugin; the DSH adapter
provisions a worker profile with the bundled plugin automatically. Codex gets the same tool
through a small stdio MCP server bundled with `@brook/adapter-codex`; the per-attempt token
is forwarded through environment variables, not written into project files.
