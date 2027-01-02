---
title: Agents and workflows
source: docs/README-FULL.md#agents-and-workflows
---

# Agents and workflows

The Agent Library supports **reusable agents** stored under
`<app-data>/agents/` that capture one agent's pass method, declared inputs, declared outputs, string parameters, automation
(none, AI, TypeScript script, or transfer), AI prompt, agent runtime, model, timeout,
`ask_user_level`, selected skills, MCP server/tool grants, and worker override. Workflows store agent ids, edges, and
one workflow coordinator plus an optional workflow-level loop count; they
reference the agent library instead of copying agent definitions. In the workflow editor,
click agents from the **Agents** palette to reference them, then connect them on the canvas.
Editing a referenced agent opens its Agent Library page. Agent edits apply to every workflow
that references the agent and to future projects; existing projects keep their own frozen
snapshot. To create a per-workflow variant, duplicate the agent in the library first.
Runtime credentials and endpoints are configured in Settings.

## Skills

The **Skills** page manages reusable instruction blocks under `<app-data>/skills/`. An AI
agent selects skills by id; the selected instructions are included in its attempt prompt.
Skills contain instructions only (no scripts or tools) and are shared live: editing a
skill changes every agent and workflow that selects it. Creating a project snapshots the
selected skills under `progress/skills/`, so existing projects keep their original
instructions. A skill that is still referenced by an agent cannot be deleted.

The built-in agents include `owner-submit`, `ai-draft`, `review`, and the agents used by
the built-in Requirements Development workflow. Agents can be created,
edited, validated, duplicated, and listed from the **Agents** page or the API below.
Agent, workflow, and blueprint ids are generated when an entry is created (from a readable
name slug, or with a short random suffix when that slug is taken), so the UI only asks for
a name. Names must be unique within each library; ids stay fixed when a name changes.
Duplicating an entry generates a new id and a unique `(copy)` name.
Workflows and agents can also be deleted from their library pages. An agent referenced by a
workflow, or a workflow referenced by a blueprint, cannot be deleted until those
references are removed. Existing projects keep their own compiled workflow and skill
snapshots. Deleted built-in entries are not recreated on restart.

## MCP servers

The **MCP** page manages connection definitions under `<app-data>/mcp-servers/`. A
definition supports stdio (`command`, `args`, and an `env` mapping) or Streamable HTTP
(`url`, static `headers`, and credential headers). It stores only environment
variable names, never credential values; for example a stdio mapping
`GITHUB_PERSONAL_ACCESS_TOKEN: GITHUB_MCP_TOKEN` resolves from the executing machine's
shared environment at attempt time. Runtime-reserved names (`BROOK_*`, `DSH_*`, `CODEX_*`,
`OPENAI_*`, `DEEPSEEK_*`, `PATH`, `HOME`, proxy and loader variables) cannot be referenced
as MCP launch variables, so a definition cannot override the tool bridge or runtime
credentials.

An AI Agent selects servers and tools explicitly with `ai.mcp`:

```yaml
ai:
  agent: dsh
  prompt: Draft the PRD.
  mcp:
    - server: github
      tools: [search_issues, get_issue]
```

`tools` is a non-empty raw tool-name list or the literal `all`; it is never implicit.
Tool grants are the authorization because unattended attempts have no per-call approval
prompt. Codex enforces the selected tools with `enabled_tools`; DSH installs a worker-plugin
guard for `mcp__<server>__<tool>` calls. Only AI Agents on a runtime declaring MCP support
can bind servers; the fake runtime, coordinators, scripts, transfers, and the Agent
conversation assistant do not execute user MCP tools. The conversation assistant can
create/edit MCP assets, bind them to Agents, and probe their tool lists through Brook tools.

Each attempt starts only its selected servers, runs a preflight connection and tool-list
check, and then starts the runtime's own MCP connections. Selected tools missing from the
server fail the attempt before the model runs; failures are recorded with codes such as
`mcp_server_unavailable`, `mcp_credentials_missing`, or `mcp_tool_missing`. Server processes
use the attempt workspace as their working directory and selected environment values as their
environment. A server's own instructions and tool results remain untrusted external input.

Creating a project snapshots selected server definitions under `progress/mcp-servers/`
and records their hashes in `project.yaml` (`mcp_snapshots`). Library edits apply to later
projects; existing projects keep their snapshots. Project snapshots freeze the connection
definition and tool grant, but not the tools a remote server exposes later: explicit tools
that disappear fail, while `all` accepts server-side additions. A server still referenced by
an Agent cannot be deleted. Interactive OAuth is not supported; provide a pre-provisioned
token through the shared environment. The **Probe and list tools** button probes a connection and lists
tools without calling them; stdio probes execute the configured command.
