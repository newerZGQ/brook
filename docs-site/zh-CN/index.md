---
title: Brook
layout: home
source: new
hero:
  name: Brook
  text: 面向超长任务的本地单 owner 执行系统
  tagline: 把企业已有的经验固化成可复用的资产——Skill、MCP server、Agent、Workflow 与 Blueprint——再由 AI agent、确定性脚本、文件转运与可追责的人工门禁推进项目。
  actions:
    - theme: brand
      text: 快速开始
      link: /zh-CN/guide/quick-start
    - theme: alt
      text: 核心概念
      link: /zh-CN/concepts/agents-and-workflows
    - theme: alt
      text: 参考
      link: /zh-CN/reference/architecture
features:
  - title: 入门
    details: 使用 fake agent 的快速开始（无需凭据）、首次运行、应用数据位置、工作区与本地运行。
    link: /zh-CN/guide/overview
  - title: 核心概念
    details: Agent 与 Workflow、Blueprint、Agent 输入与工作区文件、自动化、重试与 coordinator、循环、提问与会话。
    link: /zh-CN/concepts/agents-and-workflows
  - title: 运行与集成
    details: Coordinator 与执行 worker、适配器架构、DSH 与 Codex 配置、触发器、测试与验证。
    link: /zh-CN/operations/workers
  - title: 参考
    details: 架构、API 概览、适用范围与边界、安全、参与贡献与许可证。
    link: /zh-CN/reference/architecture
  - title: 产品文档
    details: 四条核心准则与产品初衷、定位。
    link: /zh-CN/product/principles
---

![Brook 项目看板与 Agent 列表](/screenshots/overview.png)

Brook 把事实保存在项目 `workspace/` 与 `progress/` 下的纯文本文件里，让项目跨越数天或数周后
仍然可恢复、可审计、可交接。
