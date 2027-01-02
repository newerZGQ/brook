# Brook — Detailed Reference

> This single-file reference has been split into the documentation site:
> <https://newerzgq.github.io/brook/>. The headings below are kept unchanged so
> existing links (`#scope`, `#quick-start-fake-agent-no-credentials`, …) keep working.

Each section links to its page on the documentation site. Change the site pages, not this file.

## Product intent: capture, execute, improve

See [Product intent: capture, execute, improve](https://newerzgq.github.io/brook/guide/overview.html).

## Long-horizon goal

See [Long-horizon goal](https://newerzgq.github.io/brook/guide/overview.html).

## Quick start (fake agent, no credentials)

See [Quick start (fake agent, no credentials)](https://newerzgq.github.io/brook/guide/quick-start.html).

## Workspaces (one deployment, many isolated workspaces)

See [Workspaces (one deployment, many isolated workspaces)](https://newerzgq.github.io/brook/guide/workspaces.html).

## Coordinator and execution workers

See [Coordinator and execution workers](https://newerzgq.github.io/brook/operations/workers.html).

## Local run (testing)

See [Local run (testing)](https://newerzgq.github.io/brook/guide/local-run.html).

Background starts use `setsid`, so the server runs in its own session and
process group instead of the caller's. `nohup` plus `disown` would not be
enough: the server would stay in the launching shell's process group, and a
tool that signals the command range it started (for example the DSH bash tool
once its session is disposed) would kill Brook along with it. On start the
previous log is copied to `brook.log.prev` before the new `brook.log` is
opened, so the shutdown line or crash trace of the previous run survives the
restart.

## Application data location

See [Application data location](https://newerzgq.github.io/brook/guide/application-data.html).

## First run

See [First run](https://newerzgq.github.io/brook/guide/quick-start.html).

## Agents and workflows

See [Agents and workflows](https://newerzgq.github.io/brook/concepts/agents-and-workflows.html).

## Blueprints and project composition

See [Blueprints and project composition](https://newerzgq.github.io/brook/concepts/blueprints.html).

## Agent inputs, string parameters, and workspace files

See [Agent inputs, string parameters, and workspace files](https://newerzgq.github.io/brook/concepts/agent-inputs.html).

## Agent automation: AI, scripts, and transfers

See [Agent automation: AI, scripts, and transfers](https://newerzgq.github.io/brook/concepts/automation.html).

The **Appearance** card at the top of **Settings** switches the interface theme between
**System** (default, follows the operating system's light / dark setting and updates when
it changes), **Light**, and **Dark**. The choice applies immediately, is stored on this
device in `localStorage` under `brook.ui.theme` (no server setting), and is applied
before the first paint so a dark preference does not flash light on reload.

## Manual retry and workflow coordinator

See [Manual retry and workflow coordinator](https://newerzgq.github.io/brook/concepts/retry-and-coordinator.html).

## Workflow-level loops

See [Workflow-level loops](https://newerzgq.github.io/brook/concepts/loops.html).

## Agent questions (v0.5 extension)

See [Agent questions (v0.5 extension)](https://newerzgq.github.io/brook/concepts/questions.html).

## Agent conversations (v0.8)

See [Agent conversations (v0.8)](https://newerzgq.github.io/brook/concepts/conversations.html).

## Agent adapter architecture

See [Agent adapter architecture](https://newerzgq.github.io/brook/operations/adapter-architecture.html).

## Real DSH worker setup

See [Real DSH worker setup](https://newerzgq.github.io/brook/operations/dsh-setup.html).

## Codex SDK worker setup

See [Codex SDK worker setup](https://newerzgq.github.io/brook/operations/codex-setup.html).

## Architecture

See [Architecture](https://newerzgq.github.io/brook/reference/architecture.html).

## API overview

See [API overview](https://newerzgq.github.io/brook/reference/api.html).

## Triggers (schedules and GitHub events)

See [Triggers (schedules and GitHub events)](https://newerzgq.github.io/brook/operations/triggers.html).

## Testing and verification

See [Testing and verification](https://newerzgq.github.io/brook/operations/testing.html).

## Scope

See [Scope](https://newerzgq.github.io/brook/reference/scope.html).

## License

See [License](https://newerzgq.github.io/brook/reference/license.html).

## Contributing

See [Contributing](https://newerzgq.github.io/brook/reference/contributing.html).

## Security

See [Security](https://newerzgq.github.io/brook/reference/security.html).
