import { defineConfig } from 'vitepress'
import sidebar from './sidebar.json'

const REPO = 'https://github.com/newerZGQ/brook'
const editLink = { pattern: `${REPO}/edit/main/docs-site/:path`, text: 'Edit this page' }

const navEn = [
  { text: 'Guide', link: '/guide/overview' },
  { text: 'Concepts', link: '/concepts/agents-and-workflows' },
  { text: 'Operations', link: '/operations/workers' },
  { text: 'Reference', link: '/reference/architecture' },
  { text: 'Product', link: '/product/principles' },
]

const navZh = [
  { text: '入门', link: '/zh-CN/guide/overview' },
  { text: '核心概念', link: '/zh-CN/concepts/agents-and-workflows' },
  { text: '运行与集成', link: '/zh-CN/operations/workers' },
  { text: '参考', link: '/zh-CN/reference/architecture' },
  { text: '产品文档', link: '/zh-CN/product/principles' },
]

export default defineConfig({
  // Project site: assets and routes are served under /brook/ (AC-7.2).
  base: '/brook/',
  title: 'Brook',
  description: 'A local, single-owner execution system for long-horizon projects',
  // `cleanUrls` stays at its default (off): site URLs carry `.html`, so nothing depends on
  // host-specific extension-less fallbacks. Deep links in README / CONTRIBUTING /
  // docs/README-FULL.md therefore always end in `.html`, checked locally by
  // `pnpm docs:check:dist` (E-SITE-URL).
  locales: {
    root: { label: 'English', lang: 'en-US' },
    'zh-CN': { label: '简体中文', lang: 'zh-CN', link: '/zh-CN/' },
  },
  themeConfig: {
    editLink,
    nav: navEn,
    // 5 groups per locale (Getting started / Concepts / Operations / Reference / Product).
    // The two home pages (index.md, zh-CN/index.md) are reached from the site title and nav.
    sidebar: {
      '/': sidebar.en,
      '/zh-CN/': sidebar['zh-CN'],
    },
    locales: {
      root: { label: 'English', lang: 'en-US', nav: navEn, editLink },
      'zh-CN': {
        label: '简体中文',
        lang: 'zh-CN',
        nav: navZh,
        editLink: { ...editLink, text: '在 GitHub 上编辑此页' },
        outline: { label: '本页目录' },
      },
    },
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright (c) 2027 Brook contributors',
    },
  },
})
