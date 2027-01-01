# Security Policy

## Supported versions

Brook is developed on `main`; security fixes land there first. Only the latest state of
`main` (the current v0.11 single-owner product line) is supported. There are no long-term
support branches.

## Reporting a vulnerability

Please **do not** open a public issue, discussion, or pull request for a suspected
vulnerability, and never include credentials, tokens, private keys, or internal hostnames
and IP addresses in a public place.

Use one of these private channels instead:

1. **GitHub Security Advisories (preferred)** —
   <https://github.com/newerZGQ/brook/security/advisories/new>
   ("Report a vulnerability" on the repository's Security tab). It is private to the
   maintainers and gives us a thread for the report, a fix, and a coordinated advisory.
2. If advisories are unavailable to you, open a minimal issue at
   <https://github.com/newerZGQ/brook/issues> that says only that you have a security
   report and would like a private channel; a maintainer will follow up with one.

Please include, as far as you can:

- affected version / commit and the deployment mode (coordinator, worker, or both);
- the component (`apps/server`, `apps/web`, `packages/*`, `deploy/`, or a specific
  adapter) and the request or UI path that triggers the problem;
- step-by-step reproduction, and the impact you believe it has;
- any suggested fix or mitigation.

What to expect: an acknowledgement within a few business days, an assessment of severity
and affected scope, a fix on `main`, and credit in the advisory unless you prefer
otherwise. Please give us a reasonable window to ship a fix before publishing details.

## Scope notes for this project

- Brook is a **local, single-owner** product: there are no accounts, logins, roles, or
  multi-user permissions, and all state is plain files under the application data
  directory. Reports about missing authentication or missing multi-user isolation are
  therefore not in scope by design — see the "Scope" section of the
  [README](docs/README-FULL.md#scope).
- Execution workers have **no authentication** and are meant to run on a trusted private
  network; the coordinator UI must not be exposed to untrusted networks. A report that
  only shows "a worker is reachable on a shared network" is a known, documented deployment
  constraint, not a vulnerability.
- In scope examples: secret disclosure into project files, artifacts, logs, or the UI;
  path traversal or arbitrary file read/write through the HTTP API, file-transfer nodes, or
  MCP tool calls; command injection into agent adapters, MCP servers, or deploy scripts;
  request forgery, SSRF, or origin checks that can be bypassed; XSS in the SPA (for example
  through markdown rendering or attachment previews); credential leakage into prompts,
  events, or exported data.
- Not in scope: findings that require an already-compromised local machine or an attacker
  who can read the application data directory, and reports about the sample values in
  `deploy/*.example.yaml` or in tests (they are placeholders).

## Handling of secrets in this repository

- No credentials, tokens, private keys, or personal data belong in the repository, in git
  history, in `docs/`, or in test fixtures. Examples use reserved placeholders
  (`example.com`, `127.0.0.1`, `192.0.2.x`, `/path/to/...`).
- Runtime data (`app-data/`, `app-data-backup-*/`, `.local/`, `tmp/`, `test-results/`, and
  `.env*` other than `.env.example`) is ignored by `.gitignore` and must stay out of
  commits.
- If you find a real credential in this repository or its history, treat it as a
  vulnerability: report it through the private channel above and do not copy the value
  into an issue. The maintainer will rotate the credential and scrub the history.
