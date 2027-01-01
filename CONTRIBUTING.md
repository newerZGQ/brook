# Contributing to Brook

Thanks for taking the time to contribute. This document describes how to set up the
repository, what we expect from a change, and how to send it.

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
To report a security problem, do **not** open a public issue — follow
[SECURITY.md](SECURITY.md) instead.

## Development setup

Brook is a pnpm workspace: a Node/TypeScript server (`apps/server`), a React SPA
(`apps/web`), and shared packages under `packages/`. See the
[README](README.md) and the [detailed reference](docs/README-FULL.md#quick-start-fake-agent-no-credentials)
for the product overview.

Requirements (same as `package.json` `engines` / `packageManager`):

- Node.js 24.22.3 or newer
- pnpm 12 (`pnpm@12.29.0` is pinned in `packageManager`)

```sh
pnpm install          # install workspace dependencies from pnpm-lock.yaml
pnpm build            # build all packages, the server, and the SPA
pnpm test             # run all package tests
pnpm typecheck        # tsc --noEmit for every package
pnpm verify           # build + test (what CI is expected to run)
```

Useful extras:

- `pnpm dev` — run the server and the Vite dev server for the SPA.
- `pnpm start` — start the built server (default <http://127.0.0.1:8787>).
- `pnpm e2e` — Playwright specs in `e2e/` (see `docs/README-FULL.md` "Testing and verification" for the
  Chromium installation note).
- `pnpm local` — local run helpers backed by `deploy/local/run.sh`.

The `docs/README-FULL.md` sections "Testing and verification" and "Scope" describe the test layers and
the current product boundaries; read Scope before proposing a feature that was
deliberately left out.

## What makes a good change

- **Keep it focused.** One topic per pull request; avoid drive-by refactors.
- **Tests.** New behaviour needs tests in the package that owns it (`packages/*/test` or
  `apps/server/test`). Bug fixes should come with a test that fails before the fix.
- **Docs.** If you change user-visible behaviour, configuration, HTTP API, or workflow
  semantics, update `README.md` and the relevant document in `docs/` (`docs/README-FULL.md` for
  the detailed reference).
- **Types.** `pnpm typecheck` must pass; do not add `any` to silence it.
- **No new dependencies without discussion.** Open an issue first if you think a new
  runtime dependency is needed; the dependency set is kept deliberately small.
- **No secrets, ever.** Do not commit tokens, API keys, private keys, `.env` files,
  `app-data/`, `app-data-backup-*/`, `.local/`, or machine-specific absolute paths. Use
  placeholders such as `example.com` and `127.0.0.1` in examples and tests. These paths
  are ignored by `.gitignore`; keep it that way.

## Commit messages and pull requests

Write commit subjects in the imperative mood, optionally prefixed with a
conventional-commit type, for example:

```text
feat(server): add per-agent MCP tool grants
fix: do not focus the search input when the More panel opens
docs: describe the QQ email notification channel
```

The pull request template lists what reviewers look for: the problem, the approach, the
tests you ran, and any documentation you touched. Please fill it in and link the issue it
closes.

## Sign-off, licensing, and inbound contributions

- No CLA is required. Contributions are accepted under the repository licence
  ([MIT](LICENSE)) — by submitting a pull request you agree that your contribution is
  licensed under the same terms (inbound = outbound).
- [DCO](https://developercertificate.org/) sign-off (`git commit -s`) is welcome but not
  required.
- Only contribute code you have written or that you can license this way. If you adapt
  code, assets, or documentation from another project, say so in the pull request and keep
  the original licence and attribution.
- Do not add third-party assets (images, fonts, binaries, vendored code) without raising
  it in an issue first: they change the licence obligations of the whole repository.

## Review and merge

Maintainers review for correctness, tests, documentation, and scope. Review may ask you to
split a large pull request. Please keep the discussion in the pull request; behaviour that
looks like a security issue should move to the process in [SECURITY.md](SECURITY.md).
