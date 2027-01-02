## What this changes

<!-- The problem being solved, in one or two sentences. Link the issue: Closes #123 -->

## How

<!-- The approach, and the alternatives you rejected. Note any behaviour, API, or
configuration change that users will notice. -->

## Scope check

- [ ] This change stays inside the documented product scope
      ([README "Scope"](../README.md#scope)), or the pull request explains why the scope
      should change.
- [ ] No credentials, tokens, private keys, `.env` files, runtime data (`app-data/`,
      `app-data-backup-*/`, `.local/`, `tmp/`, `test-results/`), or machine-specific
      absolute paths are included in this pull request.
- [ ] Any example values I added use reserved placeholders (`example.com`, `127.0.0.1`,
      `192.0.2.x`, `/path/to/...`).
- [ ] I did not add a new dependency (or I explain why it is needed).

## Verification

<!-- Commands you ran and their outcome. Mark what you could not run and why. -->

- [ ] `pnpm build`
- [ ] `pnpm test`
- [ ] `pnpm typecheck`
- [ ] `pnpm verify` (build + test)
- [ ] `pnpm e2e` (if the SPA changed; see [Testing and verification](https://newerzgq.github.io/brook/operations/testing.html))

## Tests and docs

<!-- New or updated tests, and the docs (README.md, docs-site/) you updated. -->

- [ ] If I changed documentation in English, I re-synced `README.zh-CN.md` / `docs-site/zh-CN/**`,
      or marked the translation `stale` in `docs/i18n-status.md`.
- [ ] `pnpm docs:check` passes (links, anchors, README parity, page map, blacklist).

## Checklist

- [ ] Commit subjects follow the conventions in [CONTRIBUTING.md](../CONTRIBUTING.md).
- [ ] My contribution is licensed under the repository licence ([MIT](../LICENSE)); no CLA
      is required.
- [ ] I did not include third-party code or assets without stating their source and
      licence here.
