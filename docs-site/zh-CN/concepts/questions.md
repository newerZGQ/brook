---
title: Agent 提问
source: docs/README-FULL.md#agent-questions-v05-extension
---

# Agent 提问

AI 自动化 agent 可以通过 `ai.ask_user_level` 暂停并向项目 owner 提出一个自由文本问题：

| 级别 | 每个 agent 轮次的提问上限 | 行为 |
|---|---:|---|
| `off` | 0 | 没有提问工具；prompt 说明没有可交互的 owner。 |
| `low` | 1 | 仅在被关键信息阻塞时提问。 |
| `medium` | 3 | 对重要歧义提问；新建 AI agent 的默认值。 |
| `high` | 6 | 对实质歧义更主动地提问。 |

问题在 attempt 等待前先被持久化，显示在 agent 页、Agent 详情与 owner Inbox，并记录在
`progress/questions/<agent-id>.json`。Inbox 按项目分组待处理条目，owner 可以直接回答未决问题；
Agent 详情仍显示完整问答历史。agent 保持 `running`、phase 为 `awaiting_answer`，等待期间 attempt
超时暂停。owner 的回答让同一 attempt 继续；`Stop agent` 则中止并以 `aborted_by_owner` 使其失败。
已回答的问题（带轮次/attempt 标记）会进入同一 agent 后续的 attempt。只有单 owner 可以回答；提问
从不批准或推进流程。没有 `ask_user_level` 的已有定义按 `off` 处理，因此升级不会为旧项目开启提问。

DSH 通过 worker plugin 暴露 `workflow_ask_user` 工具；DSH 适配器会自动配置带内置 plugin 的
worker profile。Codex 通过 `@brook/adapter-codex` 内置的小型 stdio MCP server 获得同一工具；
per-attempt token 通过环境变量传递，不写入项目文件。
