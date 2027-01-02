---
title: Adding a language
source: new
---

# Adding a language

Brook's documentation ships in **English** (source) and **简体中文**. Other languages are not promised;
this page records the process for adding one and the status of site enhancements. No product code
(`apps/*`, `packages/*`) changes when a language is added.

## Add a language (for example `ja`)

1. **Site locale.** In `docs-site/.vitepress/config.mts`, add the locale under `locales` and the
   matching `themeConfig.locales` entry with its navigation labels:

   ```ts
   locales: {
     root: { label: 'English', lang: 'en-US' },
     'zh-CN': { label: '简体中文', lang: 'zh-CN', link: '/zh-CN/' },
     ja: { label: '日本語', lang: 'ja', link: '/ja/' },
   }
   ```

2. **Mirror the pages.** Create `docs-site/ja/` with the same relative file paths as the English
   pages (for example `docs-site/ja/guide/overview.md`, `docs-site/ja/index.md`). Every page needs
   `title` and `source` frontmatter; internal links use the same relative `.md` links the English
   pages use. `E-LOCALE-MIRROR` checks that the page sets of every locale are equal.

3. **Sidebar.** Add the locale to `docs-site/.vitepress/sidebar.json` with its own translated
   `text` labels and `link` values prefixed with `/ja/`. `E-SIDEBAR-COVERAGE` requires every content
   page to be listed once, with no dangling or duplicate links.

4. **README.** Add `README.ja.md` at the repository root with the same structure as `README.md`, and
   add the language to the switcher line of **every** README
   (`**English** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)`).
   `E-PARITY-*` compares `README.md` with `README.zh-CN.md` today; extend the rule to each new
   language pair.

5. **Translation status.** Add a row for the new locale (and its README) to
   `docs/i18n-status.md` with `Status`, `Last synced` and `Maintainer`.

6. **Verify.** Run `pnpm docs:check`, then `pnpm docs:build` and `pnpm docs:check:dist`.

Do not change `base: '/brook/'`, the page paths, or `page-map.json` when adding a language: the
existing 27 source sections keep their English and zh-CN targets.

## Enhancement candidates (not committed)

These are recorded as P2 candidates. None of them changes the directory structure, the `/brook/`
base path or the build command by itself; each entry states what it would touch if adopted.

| Candidate | Priority | What it would touch |
|---|---|---|
| Site-local full-text search (VitePress local search) | P2, not committed | `themeConfig` in `config.mts` plus one search index in the build output; pages and URLs unchanged |
| Documentation versioning (v0.4 / v0.11 sites) | P2, not committed | versioned sidebar data and a version switcher; would add version-prefixed routes and need a decision on where the current pages live |
| `llms.txt` | P2, not committed | one generated text file in `docs-site/public/`; pages, base path and build unchanged |
| Mermaid rendering inside the site | P2, not committed | a local `mermaid` dev dependency, the build pipeline and bundle size; no CDN, so the site stays free of external scripts |
| Automatic translation pipeline (for example a source-hash translator) | P2, not committed | CI job and translated files; by default rewrites whole pages and can overwrite manual edits, so it needs a separate evaluation |
