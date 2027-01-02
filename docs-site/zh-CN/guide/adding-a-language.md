---
title: 新增一种语言
source: new
---

# 新增一种语言

Brook 的文档提供**英文**（源）与**简体中文**两种语言，不承诺其它语言。本页记录新增语言的流程以及站点
增强候选的状态。新增语言**不需要**改动产品代码（`apps/*`、`packages/*`）。

## 新增一种语言（以 `ja` 为例）

1. **站点 locale**：在 `docs-site/.vitepress/config.mts` 的 `locales` 中加入该语言，并在
   `themeConfig.locales` 中补上对应的导航文案：

   ```ts
   locales: {
     root: { label: 'English', lang: 'en-US' },
     'zh-CN': { label: '简体中文', lang: 'zh-CN', link: '/zh-CN/' },
     ja: { label: '日本語', lang: 'ja', link: '/ja/' },
   }
   ```

2. **镜像页面**：创建 `docs-site/ja/`，保持与英文页面完全相同的相对文件路径（例如
   `docs-site/ja/guide/overview.md`、`docs-site/ja/index.md`）。每页都需要 `title` 与 `source`
   frontmatter；页内链接沿用英文页的相对 `.md` 写法。`E-LOCALE-MIRROR` 会校验各语言的页面集合
   完全相等。

3. **侧边栏**：在 `docs-site/.vitepress/sidebar.json` 中为该语言新增一份 sidebar，文案用对应语言，
   `link` 以 `/ja/` 开头。`E-SIDEBAR-COVERAGE` 要求每个内容页恰好被列一次，且没有悬空或重复条目。

4. **README**：在仓库根目录新增 `README.ja.md`，结构与 `README.md` 一致，并在**每一份** README 的
   语言切换行加入该语言（`**English** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)`）。
   目前 `E-PARITY-*` 比较 `README.md` 与 `README.zh-CN.md`，新增语言时需把规则扩展到每一对语言。

5. **翻译状态**：在 `docs/i18n-status.md` 为新语言（及其 README）增加一行，写明 `Status`、
   `Last synced` 与 `Maintainer`。

6. **验证**：运行 `pnpm docs:check`，再运行 `pnpm docs:build` 与 `pnpm docs:check:dist`。

新增语言时不要改动 `base: '/brook/'`、页面路径或 `page-map.json`：现有的 27 个源章节保持其英文与
简体中文落点。

## 增强候选（未承诺）

以下均为 P2 候选。它们各自都不改变目录结构、`/brook/` 路径或构建命令；每条注明若采用会影响哪里。

| 候选 | 优先级 | 若采用会触及 |
|---|---|---|
| 站内全文搜索（VitePress 本地搜索） | P2，未承诺 | `config.mts` 的 `themeConfig` 与构建产物中的搜索索引；页面与 URL 不变 |
| 文档版本化（v0.4 / v0.11 多版本站点） | P2，未承诺 | 版本化 sidebar 数据与版本切换器；会引入带版本前缀的路由，并需决定当前页面所在位置 |
| `llms.txt` | P2，未承诺 | 在 `docs-site/public/` 生成一个文本文件；页面、路径与构建不变 |
| 站内渲染 Mermaid | P2，未承诺 | 新增本地 `mermaid` 开发依赖、构建管线与包体积；不使用 CDN，避免站点依赖外部脚本 |
| 自动翻译流水线（例如基于源哈希的翻译工具） | P2，未承诺 | CI job 与译文文件；默认整篇重译可能覆盖人工修改，需要单独评估 |
