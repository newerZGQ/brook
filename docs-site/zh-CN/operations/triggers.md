---
title: 触发器
source: docs/README-FULL.md#triggers-schedules-and-github-events
---

# 触发器

触发器是一等工作区库条目（`<workspace>/triggers/<id>.yaml`）：一个触发源（`kind`）+ 一个目标
（workflow 或 blueprint）+ 一个配置状态（`enabled`）。触发后按目标的 `createProject` + `startProject`
路径创建并启动项目，与手动流程一致；被触发的项目仍与其他项目一样等待 owner。

- 类型：`schedule`（IANA 时区中的五段 cron，由编辑器预设编译）与 `github`（确定性的仓库 / 事件 /
  动作 / 过滤器匹配）。新增来源是一种新的 `TriggerKindDefinition`。
- 存储：`triggers/<id>.yaml`（定义 + `next_fire_at`）、`triggers-activity/events/<id>.jsonl`
  （每次决策一行活动记录）、`triggers-activity/claims/<id>/*`（幂等 claim）。全部是纯文件；coordinator
  重启会从磁盘重建调度。
- 一次触发运行经过 `TriggerRunner`：claim → 重叠策略 → 每小时上限 → 目标检查 → 创建项目 →（GitHub）
  事件文件 → 启动 → 记录活动。`queue one run` 使用单个槽（`pending_scheduled_at`）。
- GitHub 事件：`inputs/trigger-event.json` 作为只读、不可信的数据文件写入项目。它由系统路径
  （`ProjectFiles.writeSystemFile`）产生，不能通过项目文件 API 或 agent 工具覆盖。workflow 入口
  agent 可以声明 `inputs: [{ path: "inputs/trigger-event.json", required: false }]` 以用 `readInput`
  读取；未声明时 `readInput` 抛 `not_declared`，但仍可用 `readArtifact` 读取。
- 尚未注册入站 GitHub 传输：`GitHubTriggerIngress.handle()` 是唯一入口，`receives_events` 保持
  `false`，UI 显示 `Not receiving events` 而不是 webhook URL。
- 运行开关：`BROOK_TRIGGERS_DISABLED=1` 保留定义但不启动调度器；`BROOK_TRIGGER_TICK_MS`（默认
  15000）与 `BROOK_TRIGGER_MISSED_GRACE_MS`（默认 120000）调整求值节奏。

端点：`GET/POST /api/triggers`、`POST /api/triggers/preview-schedule`、
`GET/PUT/DELETE /api/triggers/:id`、`POST /api/triggers/:id/pause`、
`POST /api/triggers/:id/resume`、`POST /api/triggers/:id/run-now`、
`GET /api/triggers/:id/activity`。每次写入都需要带当前 revision 的 `If-Match`（过期 revision 返回
`412`），`trigger.changed` 通过既有 SSE 流广播。
