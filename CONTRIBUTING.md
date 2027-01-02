# Contributing to Brook

Thanks for taking the time to contribute. This document describes how to set up the
repository, what we expect from a change, and how to send it.

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
To report a security problem, do **not** open a public issue — follow
[SECURITY.md](SECURITY.md) instead.

## Development setup

Brook is a pnpm workspace: a Node/TypeScript server (`apps/server`), a React SPA
(`apps/web`), and shared packages under `packages/`. See the
[README](README.md) and the [Quick start](https://newerzgq.github.io/brook/guide/quick-start.html)
page for the product overview.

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
- `pnpm e2e` — Playwright specs in `e2e/` (see
  [Testing and verification](https://newerzgq.github.io/brook/operations/testing.html) for the
  Chromium installation note).
- `pnpm local` — local run helpers backed by `deploy/local/run.sh`.

The documentation site pages [Testing and verification](https://newerzgq.github.io/brook/operations/testing.html)
and [Scope](https://newerzgq.github.io/brook/reference/scope.html) describe the test layers and the
current product boundaries; read Scope before proposing a feature that was deliberately left out.

## What makes a good change

- **Keep it focused.** One topic per pull request; avoid drive-by refactors.
- **Tests.** New behaviour needs tests in the package that owns it (`packages/*/test` or
  `apps/server/test`). Bug fixes should come with a test that fails before the fix.
- **Docs.** If you change user-visible behaviour, configuration, HTTP API, or workflow
  semantics, update `README.md` and the relevant page under `docs-site/` (the documentation site
  is the detailed reference; `docs/README-FULL.md` keeps only its section headings and links to
  the site). Run `pnpm docs:check` before opening a pull request.
- **Types.** `pnpm typecheck` must pass; do not add `any` to silence it.
- **No new dependencies without discussion.** Open an issue first if you think a new
  runtime dependency is needed; the dependency set is kept deliberately small.
- **No secrets, ever.** Do not commit tokens, API keys, private keys, `.env` files,
  `app-data/`, `app-data-backup-*/`, `.local/`, or machine-specific absolute paths. Use
  placeholders such as `example.com` and `127.0.0.1` in examples and tests. These paths
  are ignored by `.gitignore`; keep it that way.

## Documentation and translations

- **English is the source of truth.** `README.md` and the English pages under `docs-site/` are
  written first; `README.zh-CN.md` and `docs-site/zh-CN/**` are derived translations.
- **Sync or mark stale.** When you change a source document in English, re-sync its translation in
  the same pull request, or mark that row `stale` in [`docs/i18n-status.md`](docs/i18n-status.md)
  with the date of the change. The pull request template has a checkbox for this.
- **Structure parity.** `README.md` and `README.zh-CN.md` must keep the same `##` headings, code
  blocks, tables, link and image targets (`pnpm docs:check` enforces this); translate text, not
  structure. `docs/PRINCIPLES.md` and `docs/PRODUCT-VISION.md` are Chinese originals; their English
  translations live on the site.
- **Adding a language** is documented in
  [Adding a language](docs-site/guide/adding-a-language.md): it needs a locale in the site config,
  a mirrored page directory, a sidebar entry, a README and an `docs/i18n-status.md` row — never a
  product-code change.

## Docs site

The documentation site lives in `docs-site/` (VitePress) and is published to
<https://newerzgq.github.io/brook/> by GitHub Actions (`.github/workflows/docs.yml`).

- The site source directory is **not** `docs/`: `docs/` also holds historical design records that
  are deliberately not published. Only `docs-site/` is built and uploaded.
- `docs-site/` is outside `pnpm-workspace.yaml`, so `pnpm build`, `pnpm test`, `pnpm typecheck`
  and `pnpm verify` never build the site; its toolchain is a root `devDependency`.
- Local preview:

  ```sh
  pnpm docs:dev        # http://localhost:5173/brook/
  pnpm docs:build      # output in docs-site/.vitepress/dist (ignored by git)
  pnpm docs:preview    # serve the built site under /brook/
  ```

- Checks: `pnpm docs:check` validates links, anchors, image alt text, README parity, the page map,
  sidebar coverage, locale mirroring and the internal-document blacklist; `pnpm docs:check:dist`
  validates the build output and site deep links. Both run in CI on every documentation pull
  request.
- Do not commit build output (`docs-site/.vitepress/dist/`, `cache/`, `.temp/` are ignored).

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
