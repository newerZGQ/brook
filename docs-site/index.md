---
title: Brook
layout: home
source: new
hero:
  name: Brook
  text: A local, single-owner execution system for long-horizon projects
  tagline: Turn the experience an enterprise already has into reusable assets — Skills, MCP servers, Agents, Workflows and Blueprints — then run them through AI agents, scripts, file transfers and accountable human gates.
  actions:
    - theme: brand
      text: Quick start
      link: /guide/quick-start
    - theme: alt
      text: Concepts
      link: /concepts/agents-and-workflows
    - theme: alt
      text: Reference
      link: /reference/architecture
features:
  - title: Getting started
    details: Quick start with the fake agent (no credentials), first run, application data location, workspaces, and local run.
    link: /guide/overview
  - title: Concepts
    details: Agents and workflows, blueprints, agent inputs and workspace files, automation, retry and the coordinator, loops, questions, conversations.
    link: /concepts/agents-and-workflows
  - title: Operations
    details: Coordinator and execution workers, the adapter architecture, DSH and Codex setup, triggers, testing and verification.
    link: /operations/workers
  - title: Reference
    details: Architecture, API overview, scope, security, contributing and license.
    link: /reference/architecture
  - title: Product
    details: The four design principles and the product vision behind Brook.
    link: /product/principles
---

![Brook project board with the agent list](/screenshots/overview.png)

Brook keeps every fact in plain files under `workspace/` and `progress/` of a project, so a
project stays recoverable, auditable and handoff-ready across days or weeks.
