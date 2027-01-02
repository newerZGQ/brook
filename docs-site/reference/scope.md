---
title: Scope
source: docs/README-FULL.md#scope
---

# Scope

This is the v0.11 single-owner product: no login/accounts, no participants/roles/reviewers,
no multi-user permissions, no realtime collaboration, no artifact versions/diff/rollback,
no Run layer, no Office/PDF generation, and no reminders, escalation, or notification action
callbacks; external notifications are off by default and, once a channel (e.g. QQ email) is
configured, send one-way alerts with a deep link back to Brook. MCP support is for
stdio and Streamable HTTP tools with pre-provisioned environment tokens; interactive OAuth,
resource/prompt templates, and persistent MCP connection pools are out of scope. Agent conversations
have no durable turn/tool audit, no enforced approval UI, and no conversation rename/delete. Agent and
workflow libraries and blueprints are local to the application data directory. Worker
execution is supported only on a trusted private network with no worker authentication;
the coordinator's UI must not be exposed to untrusted networks. Blueprints have no history
or nested blueprints: projects keep their own resolved snapshot, and duplicating a
blueprint is the way to preserve an old composition. Multi-user collaboration remains future
work and is prioritized only where it strengthens the experience-to-execution loop;
project/agent ids and the Agent Runtime SPI are kept ready for it.
The long-horizon goal and the missing primitives are recorded in principle 04; this Scope
describes what v0.11 actually implements today.
