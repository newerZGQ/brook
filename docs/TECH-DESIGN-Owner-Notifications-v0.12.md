# 技术方案：人工介入及时通知（P0：QQ 邮箱通道 + 可扩展通道架构）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项 | 内容 |
|---|---|
| 文档 | Technical Design · Draft v0.1（Round 1，新建模式） |
| 需求来源 | `artifacts/prd.md`（PRD Draft v0.1，已于 `prd-direction-gate` Approved，2027-01-01） |
| 补充输入 | `inputs/prd-request.md`（业主原话与约束） |
| 外部参考 | `artifacts/analysis.md` + `artifacts/sources.md`（编号 [1]–[40]，**仅**作行业实践与选型参考，不是本项目现状） |
| 代码基线 | 本仓库（`package.json` version 0.4.0；README 描述为 v0.11） |
| 仓库内草稿 | `docs/RESEARCH-IM-Owner-Notifications.md`（Draft，设计素材，未实现） |

> 阅读约定
> 1. 代码路径均相对本仓库根目录；产出文件相对本工作区。
> 2. 每条「现状」判断都给出文件 + 符号（必要时带行号）；代码里没有的一律标 **NEW**。
> 3. 外部调研内容集中在 §7 并标注来源编号 `[n]`（对应 `artifacts/sources.md`），不与现状混写。
> 4. 标注 **[确认]** 的条目是 PRD 未写死、由本方案选定并列入 §11.2 待确认的实现决策；标注 **[新增]** 的是本方案在 PRD 条件下补充的必要规则（同样列入 §11.2/§11.3）。

---

> **多工作区适配（2027-01-01 合并 main）**：main 引入多工作区后，`config.yaml` 拆成部署级 `app-config/v2` 与工作区级 `workspace-config/v1`。本功能的通知设置（`config.yaml` 的 `notifications` 段，含通道与掩码凭证）与投递记录（`notifications/deliveries.jsonl`、`notifications/state.json`）随 **当前工作区** 存放：`workspaces/<workspaceId>/config.yaml` 与 `workspaces/<workspaceId>/notifications/`；旧单工作区（`app-config/v1`）布局下等价于原来的 `<app-data>/`。下文出现的 `<workspace-root>/notifications/` 均按此理解。

## 1. 概述

### 1.1 背景（当前代码现状，均有代码依据）

Brook 是单 owner、文件存储、workflow-first 的应用。当前「需要 owner 处理」的事项只汇总到 Inbox：

- `packages/core/src/projections.ts` 的 `buildInbox()`（L118–187）产出 `InboxFile`（`schema: 'inbox/v1'`），4 类 item：`agent_question` / `review_due` / `draft_ready` / `agent_failed`（`inboxKindOrder` L14），id 形如 `${projectId}:${agentId}:question:${questionId}` / `:review:${round}` / `:draft:${round}` / `:failed:${round}`（L150 / L161 / L174 / L139）。
- 同文件还有 `deriveOwnerPending()`（L66–116），覆盖 5 类 owner 待办（含 `waiting_for_worker`），但**没有稳定 id**，只被 Agent 对话侧消费（`apps/server/src/conversation-tools.ts`、`apps/server/src/conversation-start.ts`）。
- Inbox 投影写入 `progress/inbox/inbox.json`（`packages/core/src/project-actor.ts` L1160 / L1189），经 `ProductService.aggregateInbox()`（`packages/core/src/service.ts` L1594）暴露给 `GET /api/inbox` 与 `GET /api/projects/:id/inbox`（`apps/server/src/app.ts` L825–828）。
- `apps/server/src/sse.ts` 的 `SseHub` 只是 UI 失效信号（只向当前连接 `res.write`，无缓冲、无重放）；`project-actor.ts` L1446 广播 `inbox.changed`，前端 `apps/web/src/hooks.ts` 的 `useGlobalStream()`（L440）收到任何事件后整体 invalidate。
- 应用配置 `appConfigSchema`（`packages/contracts/src/config.ts` L55–83）**没有** notifications 段；`environment`（L66）会进 AI prompt（`project-actor.ts` L2424 `renderEnvironmentValues`）、script worker `env`（L2506）、MCP 环境（L2563）与 worker 侧（`apps/server/src/worker.ts`）。
- `apps/server/package.json` 无邮件依赖，`pnpm-lock.yaml` 检索不到 `nodemailer`。
- 范围声明多处写明「不做外部通知」：`README.md` L121 / L1045 / L1216–1217，`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md`（AC-14 L510 等），`docs/PRD-Agent-User-Questions-v0.5.md`（AC-39 L399 等），`docs/PRINCIPLES.md` L399 / L401，`apps/web/src/pages/SettingsPage.tsx` L980。
- 仓库内已有调研草稿 `docs/RESEARCH-IM-Owner-Notifications.md`（P0 方向与本需求一致，但**不是**已有能力）。

### 1.2 目标

1. **能看见**：满足条件时，通过外部通道（P0：QQ 邮箱）发**一条**最小化通知，带可选深链回 Brook UI。
2. **稳定通知到**（口径见 PRD §4 NFR-2）：触发准确、不重复、不丢（失败分类重试 + 重启对账）、不阻塞项目状态机、可关闭、可观测。
3. **可扩展**：通道是 SPI + 按 `kind` 注册的 provider + 应用级配置；新增通道不改 attention 派生、投递状态机与投递记录格式。
4. **默认关闭**：未配置时行为与现状完全一致（不连网、不写记录、不建目录）。

### 1.3 范围与非目标

范围：PRD FR-1 ~ FR-10（P0）。非目标（本轮明确不做，与 PRD §1.4 一致）：动作回传、提醒升级/值班/静默/群聊、多 owner 与权限、数据库/外部队列、改变等待语义、QQ 邮箱以外的 provider 实现、入站回调、通知正文携带完整数据、修改 `inbox/v1` 与 `buildInbox()` 现有输出。FR-11 ~ FR-13 为 P1/P2，仅保留演进空间，不进入本轮验收。

### 1.4 方案要点（关键决策）

| 决策 | 内容 | 章节 |
|---|---|---|
| D-1 | 通知源 = 从**已持久化的项目快照**纯派生（不是 SSE / 内存事件 / agent hook）；SSE 与提交事件只作「唤醒提示」 | §5.4、§5.9 |
| D-2 | `itemId` 复用 `buildInbox()` 的 id 规则（`waiting_for_worker` 用新规则 `${projectId}:${agentId}:waiting:${round}`）；`deliveryKey = itemId + ':' + channelId` | §5.4、§5.8 |
| D-3 | 投递在**状态提交之后**的独立异步路径（`NotificationDispatcher`，coordinator 进程内），不进入 `ProjectActor.runCommand` 的命令链 | §4.4、§5.12 |
| D-4 | 通道 SPI（`validate` / `send` / `test` / `capabilities`）+ `NotificationChannelProvider` 描述符（config/credentials schema、显式 secret 字段、字段自描述）+ 按 `kind` 注册表；核心不含任何 provider 专有概念 | §5.5 |
| D-5 | 错误四分类 `retryable` / `fatal_config` / `fatal_recipient` / `unknown`；仅 `retryable` 自动重试（默认最多 3 次重试，指数退避 + jitter） | §5.8、§5.11 |
| D-6 | `unknown`（超时/中断）与重启时残留的 `sending` → 不自动重发、记 `duplicate_risk`（宁少发不多发） | §5.8、§5.9 |
| D-7 | 投递记录放应用级 `<workspace-root>/notifications/`（`deliveries.jsonl` 追加式 + `state.json`），不写项目 `progress/` 与 `events.jsonl` | §5.7 |
| D-8 | 默认关闭；`notifications.enabled` 与 `channels[].enabled` 双开关；关闭时零副作用 | §5.3、§8 |
| D-9 | 凭证放通道 `credentials`；掩码用 provider 显式 `secretFields`（不依赖 `isSecretKey` 正则）；永不进 `environment` | §5.10、§9.1 |
| D-10 | `qq-email` provider 放 server 层（依赖 `nodemailer`），core 不引入邮件依赖；测试用 `fake` provider（生产不注册） | §5.11、§10 |
| D-11 | 通道配置按 `{ config, credentials }` 两段嵌套（provider 自有字段归 `config`），与 PRD §7.1 扁平示意不同（PRD A-12 已授权字段名由技术方案定） **[确认]** | §5.3 |
| D-12 | 同一 `itemId + channelId` 成功投递（`sent`）后终身不自动重发；`skipped` 不是终态（同一 item 重现可再走一轮） **[确认]** | §5.8 |

### 1.5 前提

- PRD 已在 `prd-direction-gate` 获准（记录见 `records/prd-direction-gate.md`），按 PRD §9.1 的默认值 A-1 ~ A-12 执行：`publicBaseUrl` 可选；`waiting_for_worker` 纳入 P0 通知且不改 `buildInbox()`/`inbox/v1`；`agent_failed` 仅在 coordinator 不再自动重试后通知；内容白名单 + 摘要 ≤ 500 字符；凭证独立 `credentials` + 掩码；「稳定通知到」= 成功提交 SMTP 即 `sent`。
- 单机、文件存储、单 owner、默认 `127.0.0.1`（`packages/contracts/src/config.ts` L59；`apps/server/src/main.ts` L34）不变；`locks/service.lock` 单实例约束不变。

---

## 2. 需求追踪矩阵

### 2.1 FR 级

| FR | 名称 | 方案章节 | 涉及文件 / 模块（主要） | 类型 | 任务 |
|---|---|---|---|---|---|
| FR-1 | 待通知事项派生（稳定 id） | §5.4 | `packages/core/src/notifications/attention.ts`；`packages/core/src/coordinator.ts`（抽出共享判定） | NEW + MOD（`buildInbox` 等 REUSE 不动） | T2 |
| FR-2 | 触发规则与去抖 | §5.4、§5.9、§6.1、§6.6 | 同 FR-1；`packages/core/src/notifications/dispatcher.ts` | NEW | T2、T5 |
| FR-3 | 开关与默认关闭 | §5.3、§5.10、§8 | `packages/contracts/src/notifications.ts`；`packages/core/src/notifications/settings.ts`；`packages/core/src/config.ts` | NEW + MOD | T1、T6 |
| FR-4 | 通道 SPI 与注册 | §5.5 | `packages/core/src/notifications/spi.ts`、`registry.ts`、`fake.ts` | NEW | T3 |
| FR-5 | 应用级配置与凭证隔离 | §5.3、§5.10、§5.13、§9.1 | `packages/contracts/src/config.ts`、`notifications.ts`；`packages/core/src/config.ts`；`packages/core/src/notifications/settings.ts` | MOD + NEW | T1、T6、T7 |
| FR-6 | QQ 邮箱 SMTP 通道 | §5.11、§5.15 | `apps/server/src/notification-channels/qq-email.ts`；`apps/server/package.json` | NEW + MOD | T8 |
| FR-7 | 投递管线（去重/重试/对账/解决/不阻塞） | §5.7–§5.9、§5.12、§6.2–§6.4 | `packages/core/src/notifications/store.ts`、`dispatcher.ts`、`service.ts`；`packages/core/src/service.ts`、`project-actor.ts`、`scheduler.ts` | NEW + MOD | T4、T5 |
| FR-8 | 内容最小化与安全边界 | §5.6、§9.1 | `packages/core/src/notifications/render.ts`；`apps/server/src/notification-channels/qq-email.ts` | NEW | T2、T8、T11 |
| FR-9 | Settings 可见性与测试通知 | §5.13、§5.14、§9.3 | `apps/server/src/app.ts`、`notification-settings.ts`；`apps/web/src/notifications-card.tsx`、`hooks.ts`、`types.ts`、`pages/SettingsPage.tsx` | MOD + NEW | T7、T9 |
| FR-10 | 范围声明与文档更新 | §8.3、§10（T11） | `README.md`、`docs/PRD-*.md`、`docs/PRINCIPLES.md`、`docs/RESEARCH-IM-Owner-Notifications.md`、`SettingsPage.tsx` L980 | MOD | T11 |
| FR-11 ~ FR-13 | 多通道 provider、节流/合并/重发、动作回传（P1/P2） | §4.2（扩展点）、§7 | 仅保留 SPI 与配置结构；**本轮不实现** | — | 不排期 |

### 2.2 AC 级

| AC | 验收要点（简） | 方案章节 | 任务 / 主要测试 |
|---|---|---|---|
| AC-1 | `open` 问题（节点 running）→ `agent_question`，`itemId` 与 `buildInbox` 相同且稳定 | §5.4.2 | T2 / `core/test/notification-attention.test.ts` |
| AC-2 | `review_due` / `draft_ready` 条件与 id | §5.4.2 | T2 / 同上 |
| AC-3 | 派生只读（不写文件、不产生事件） | §5.4.1、§4.3 | T2 / 同上（断言文件 mtime/内容与事件数不变） |
| AC-4 | `waiting_for_worker` + `worker_unavailable` → `waiting:round` | §5.4.2 | T2 / 同上 |
| AC-5 | coordinator 进行中或已入队 → 不发 `agent_failed` | §5.4.3 | T2 / 同上 |
| AC-6 | coordinator 不可再自动重试（各类耗尽条件）→ 发 `agent_failed` | §5.4.3 | T2 / 同上 |
| AC-7 | owner 触发失败（`isHumanLocked`）不通知 | §5.4.3 | T2 / 同上 |
| AC-8 | 项目 `paused` 不产生新投递 | §5.4.1 | T2 / 同上 |
| AC-9 | 事项消失 → 待发清除并记 `skipped` | §5.9.3、§5.8 | T5 / `core/test/notification-dispatcher.test.ts` |
| AC-10 | 无 `notifications` 段 → 零副作用、无 `notifications/` 目录 | §5.3、§8.1 | T1、T5 / `apps/server/test/notifications.test.ts` |
| AC-11 | 总开关或通道关闭 → 无记录、无发送 | §5.9.1 | T5 / 同上 |
| AC-12 | 通道重新启用 → 仍成立事项各投一次 | §5.9.1、§6.5 | T5 / 同上 |
| AC-13 | `fake` provider 端到端成功，不改核心代码 | §5.5.4、§5.9 | T3、T5 / 同上 |
| AC-14 | `fatal_config` 不重试，记录失败分类，Settings 可见 | §5.8、§5.15 | T5 / `notification-dispatcher.test.ts` |
| AC-15 | `retryable` 按上限与退避重试，达上限终态失败 | §5.9.2、§5.8 | T5 / 同上 |
| AC-16 | `send` 抛异常/超时 → 捕获为一次失败，不中断其他投递、不外抛 | §5.9.2、§5.15 | T5 / 同上 |
| AC-17 | 凭证读取掩码；提交掩码占位符保留原值 | §5.10.3、§5.10.4 | T6、T7 / `apps/server/test/notifications.test.ts` |
| AC-18 | 发送只用 `credentials`，不用 `environment`，正文不含 `environment` | §5.10.1、§5.6、§9.1 | T6、T8 / `notifications.test.ts`、`qq-email-channel.test.ts` |
| AC-19 | `publicBaseUrl` 空 → 无链接仍发送 + 提示；配置后深链格式正确 | §5.6.2、§5.14 | T2、T9 / `notification-attention`（渲染）+ `notifications.test.ts` |
| AC-20 | 未知 `kind` / 缺必填 → 保存返回 `bad_request` 且不影响其它通道 | §5.10.2、§5.13 | T6、T7 / `notifications.test.ts` |
| AC-21 | QQ 邮箱配置下 `test()` 经 stub SMTP 成功 | §5.11.4、§9.4.2 | T8 / `apps/server/test/qq-email-channel.test.ts` |
| AC-22 | `port=465 & secure=false`（或 587 & true）→ 保存校验失败、不发送 | §5.11.2 | T6、T8 / 同上 |
| AC-23 | 认证失败 → `fatal_config`、不重试、提示检查授权码 | §5.11.3、§5.15 | T8 / 同上 |
| AC-24 | 超时/中断 → `unknown`、不自动重发、记 `duplicate_risk` | §5.11.3、§5.8 | T8 / 同上 |
| AC-25 | `sent` 后再次评估不再发送（`sent` 次数保持 1） | §5.8、§5.9.1 | T5 / `notification-dispatcher.test.ts` |
| AC-26 | 两通道各自投递、互不影响 | §5.8、§5.9.2 | T5 / 同上 |
| AC-27 | `retryable` 达上限 → 最终失败，Settings 可见分类/次数/原因 | §5.9.2、§5.15 | T5、T9 / 同上 |
| AC-28 | 重启后 `pending` 补发并最终 `sent` | §5.9.3、§6.3 | T5 / 同上 |
| AC-29 | 重启后已 `sent` 不重发 | §5.9.3、§6.3 | T5 / 同上 |
| AC-30 | 回答/关闭后：已 `sent` → `resolved`；未发 → `skipped` 且从未调用通道 | §5.8、§5.9.3、§6.4 | T5 / 同上 + `notifications.test.ts` |
| AC-31 | 通道持续失败不影响项目动作与响应时延 | §5.9、§5.12.1、§9.4.3 | T5 / `notifications.test.ts` |
| AC-32 | 删除项目 → 未发送 `skipped`、已发送保留、不报错 | §5.12.4、§6.4 | T5 / `notifications.test.ts` |
| AC-33 | 正文/主题只含白名单字段；不含 `environment`/授权码/`records/`/attempt 日志 | §5.6、§9.1、§9.4.4 | T2、T8 / 断言型单测 |
| AC-34 | 摘要 ≤ 上限（默认 500）且以 `…` 结尾 | §5.6.3 | T2 / `notification-attention.test.ts` |
| AC-35 | `agent_failed` 文案只含 `failure_reason` + 固定说明 | §5.6.1 | T2 / 同上 |
| AC-36 | 投递记录行不含正文/摘要/授权码/`environment` | §5.7.1 | T4、T5 / `notification-dispatcher.test.ts` |
| AC-37 | 未启用/未配置时 Settings 显示「已关闭」+ 引导、不报错 | §5.14.3 | T9 / `apps/web/test/notifications-card.test.tsx`（可选）+ 手工 |
| AC-38 | 已保存配置时凭证只显示掩码；显示启用状态与 kind | §5.10.3、§5.14.2 | T7、T9 / `notifications.test.ts` |
| AC-39 | 测试通知成功/失败（分类 + 可读原因）且页面不崩 | §5.13.4、§5.14.2 | T7、T8、T9 / `notifications.test.ts`、`qq-email-channel.test.ts` |
| AC-40 | 最近投递列表（默认 50）展示元数据、不展示正文 | §5.13.3、§5.14.2 | T7、T9 / `notifications.test.ts` |
| AC-41 | 关开关立即生效（无需重启）；再打开仍成立事项可投一次 | §5.9.1、§6.5 | T5、T7 / `notifications.test.ts` |
| AC-42 | 仓库中不再有「完全没有外部通知」的绝对声明；README 索引含本 PRD | §8.3、§10（T11） | T11 / 文档检索断言 |

---

## 3. 现状分析

### 3.1 相关模块与符号（文件 + 符号 + 判定）

| 能力 | 代码位置（文件 + 符号 + 行） | 判定 |
|---|---|---|
| Inbox 投影（4 类 + 稳定 id） | `packages/core/src/projections.ts` `buildInbox`（L118）、`inboxKindOrder`（L14）；`packages/contracts/src/project.ts` `inboxItemKindSchema`（L93）、`inboxItemSchema`（L101）、`inboxFileSchema`（L116） | **REUSE**（复用 id 规则；不改输出） |
| owner 待办派生（含 waiting） | `packages/core/src/projections.ts` `deriveOwnerPending`（L66）、`OwnerPendingItem`（L42）、`OwnerPendingKind`（L35）；消费方 `apps/server/src/conversation-tools.ts`、`apps/server/src/conversation-start.ts` | **REUSE 条件、不复用输出**（无稳定 id） |
| Inbox 持久化 / 聚合 / API | `project-actor.ts` L1160（`buildInbox` 调用）、L1189（写 `progress/inbox/inbox.json`）、L1446（`inbox.changed`）；`service.ts` L1594 `aggregateInbox`；`app.ts` L825–828 | REUSE（不改） |
| 节点状态 / 失败原因 / 等待原因 | `packages/contracts/src/agent.ts` `agentPhaseSchema`（L6）、`waitingReasonSchema`（L15）、`failureReasonSchema`（L20）、`coordinatorAgentStateSchema`（L96）；`packages/core/src/state-machine.ts` `isHumanLocked`（L89）、`failAgent`（L123）、`applyRetry`（L266）、`passAgent` | REUSE（判定复用） |
| coordinator 重试与预算 | `packages/core/src/coordinator.ts` `coordinatorForAgent`（L15）、`coordinatorMaxCalls`（L23）、`coordinatorTokenLimit`（L27）、`coordinatorRetryBlockedBy`（L40）；`project-actor.ts` `enqueueCoordinatorsForEvents`（L1474）、`enqueueCoordinatorIfEligible`（L1481）、`prepareCoordinatorAttempt`（L3025）、`finishCoordinatorAttempt`（L3200）；`contracts/workflow.ts` `DEFAULT_COORDINATOR_MAX_CALLS`（L148） | **可变**：抽出共享判定（§5.4.3），行为不变 |
| 调度队列 | `packages/core/src/scheduler.ts` `AttemptScheduler.enqueueCoordinator`（L152）、`private queued`（L87）、`pump`（L215） | **MOD**：新增 `hasPendingCoordinator(projectId, agentId)` |
| 快照 | `packages/core/src/project-actor.ts` `ProjectSnapshot`（L150）、`getSnapshot()`（L1515）、`afterCommit`（L1423）、`runCommand`（L1258） | **MOD**：`afterCommit` 增加非阻塞 `onCommit` 回调 |
| 启动恢复 | `project-actor.ts` `init()`（L413–489，`agent_lost_on_restart` / `coordinator_lost_on_restart`）；`service.ts` `initialize`（L402）、`loadProjectActor`（L814） | REUSE（对账在其后） |
| SSE | `apps/server/src/sse.ts` `SseHub`（L4，无缓冲/无重放）；`packages/contracts/src/api.ts` `sseEventSchema`（L63）；`apps/web/src/hooks.ts` `useGlobalStream`（L440） | REUSE（仅作提示）+ MOD（新增 1 个事件类型，可选） |
| 应用配置 schema / 读写 | `packages/contracts/src/config.ts` `appConfigSchema`（L55–83）；`packages/core/src/config.ts` `defaultAppConfig`（L7）、`loadAppConfig`（L160）、`patchConfigFile`（L213–235，`chmod 0o600`）、`saveEnvironmentSettings`（L250）、`saveAiSettings`（L280） | **MOD**（新增段 + 保存函数） |
| 凭证掩码模式 | `packages/contracts/src/settings.ts` `ENV_SECRET_MASK`（L8）；`apps/server/src/environment-settings.ts` `isSecretKey`（L8）、`maskEnvironment`（L12）、`mergeEnvironment`（L20） | **REUSE 模式，不复用正则** |
| `environment` 的用途 | `project-actor.ts` L2424（`renderEnvironmentValues`）、L2506（script `env`）、L2563（MCP env）；`apps/server/src/worker.ts`（读 `config.environment`） | REUSE（**必须隔离凭证**） |
| 服务装配 / 角色 / 生命周期 | `apps/server/src/bootstrap.ts` `createService`（L31）、`addProjectDeletionHook` 调用（L110）；`apps/server/src/main.ts` L20–27（worker 直接 `runWorker()` 返回）；`service.ts` `startScheduling`（L426）、`shutdown`（L430）、`deleteProject`（L1768）、`addProjectDeletionHook`（L1820） | **MOD** |
| Settings UI | `apps/web/src/pages/SettingsPage.tsx` 卡片（L331 Assistant、L500 AI concurrency、L812 Environment、L879 System）、版本范围列表（L980）；`apps/web/src/hooks.ts` `useAssistantSettings`（L391）、`useAiSettings`（L398）、`useEnvironment`（L405）；`apps/web/src/api.ts` `api()`（L19）、`errorMessage`（L37） | **MOD** |
| 前端路由（深链） | `apps/web/src/App.tsx` `/projects/:projectId/agents/:agentId`（L40）、`/projects/:projectId`（L39）、`/inbox`（L42） | REUSE |
| 邮件依赖 | `apps/server/package.json`（fastify / @fastify/static / zod / yaml + workspace 包）；`pnpm-lock.yaml` 无 `nodemailer` | **NEW** |
| 通知派生 / SPI / dispatcher / 投递记录 | 全仓库检索 `notification/notifications` 无通知子系统（只有 `worker-manager.ts` 注释、对话模块内部 `notify` 回调、MCP 协议方法名） | **NEW** |
| 范围声明 | `README.md` L121 / L1045 / L1216–1217；`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md`；`docs/PRD-Agent-User-Questions-v0.5.md`；`docs/PRINCIPLES.md` L399 / L401；`SettingsPage.tsx` L980 | **MOD** |

### 3.2 关键调用链与数据流（现状）

```text
owner 动作 / AI attempt 完成 / 恢复
        │  ProductService.<action>() → ProjectActor.<action>()
        ▼
ProjectActor.runCommand(fn)                          // 每项目串行：enqueueSerial（L1258）
  ├─ 克隆 draft → fn(ctx)（状态机 + 事件）
  └─ commit() → 写 progress/agents/*/agent.yaml、questions/*.json、loops.yaml、inbox/inbox.json（L1160 buildInbox）
        └─ afterCommit()（L1423）
              ├─ emitSse({ project.changed, project.agent.changed, inbox.changed, ... })
              ├─ enqueuePendingAi()                     // running + ai_drafting 且无 active attempt
              └─ enqueueCoordinatorsForEvents(events)   // 仅 agent.failed → enqueueCoordinatorIfEligible（L1481）
                    └─ AttemptScheduler.enqueueCoordinator(projectId, agentId)   // queued 去重键 `${projectId}:coordinator:${agentId}`
```

要点（对应实现约束）：

1. `runCommand` 是「每项目一个串行队列」（`enqueueSerial`）；任何在命令内等待网络的做法都会拖慢该项目所有动作。→ 投递必须在 `commit` 之后、actor 之外（§4.4）。
2. `afterCommit` 已经把 `agent.failed` 事件同步交给 `enqueueCoordinatorsForEvents`；`enqueueCoordinator` 只入队，不执行。→ 「coordinator 已入队但还没跑」在评估时刻是可观察的（`queued` 集合），但当前**没有公开查询接口**（`private queued`，`scheduler.ts` L87）。
3. `getSnapshot()` 是深拷贝的只读快照（L1515–1541），`aggregateInbox` 已经在每次 API 调用时对每个 actor 取快照 → 派生成本与现有 Inbox 同量级。

### 3.3 关键现状判断（逐条 + 依据）

- **S-1 稳定 id 已存在，但只有 4 类。** `buildInbox()` 的 id 规则见 `projections.ts` L139（failed）/ L150（question）/ L161（review）/ L174（draft）；`deriveOwnerPending()` 覆盖 `waiting_for_worker` 但没有 id（`OwnerPendingItem` L42–52）。
- **S-2 `buildInbox` 的 `agent_failed` 出现得比「需要 owner」早。** 只要 `agent.status === 'failed'` 就产出（L136–143），即使 coordinator 正在自动重试（`enqueueCoordinatorsForEvents` L1474 在失败后同步入队）。→ 通知不能照搬 Inbox 的 `agent_failed`，必须加判定（§5.4.3）。
- **S-3 `questionPreview` 是全文。** `projections.ts` L154 `questionPreview: question.question`；`deriveOwnerPending` 已有 200 字符截断先例（L102–105）。→ 通知须自行截断（§5.6.3）。
- **S-4 `draft_ready` 依赖 `hasAutomatedWorker(def)` 与 `agent.ai.completed_round === agent.round`**（L167–172）；`review_due` 依赖 `pass_method === 'review' && phase === 'awaiting_review'`（L158–166）。→ 派生复用同样条件。
- **S-5 `buildInbox` 在 `agent.status !== 'running'` 时跳过 question/review/draft**（L145）。→ 派生的 bool 守卫保持一致。
- **S-6 SSE 只是失效信号。** `SseHub.broadcast` 只写给当前连接（`sse.ts`），无缓冲/重放；`inbox.changed` 每次提交后广播（L1446）。→ 通知源必须来自持久状态派生。
- **S-7 项目按 actor 串行执行命令**（`runCommand` `enqueueSerial`）。→ 投递不进入命令链（FR-7 不阻塞）。
- **S-8 `environment` 会外流到 prompt 与 script worker**（`project-actor.ts` L2424 / L2506 / L2563；`worker.ts`）。→ 授权码等不得放 `environment`。
- **S-9 配置已用于存凭据。** `patchConfigFile` 注释与 `fs.chmod(configPath, 0o600)`（`packages/core/src/config.ts` L208–235）。→ 通知凭证放 `config.yaml` 独立 `credentials` 与现有先例一致。
- **S-10 `isSecretKey` 不匹配 `authCode`。** 正则 `/(api[_-]?key|token|secret|password)/i`（`apps/server/src/environment-settings.ts` L8）。→ 通知凭证用显式 `secretFields` 掩码。
- **S-11 coordinator「可否再起一次」的判定在两处重复**：`enqueueCoordinatorIfEligible`（L1481–1508）与 `prepareCoordinatorAttempt`（L3025–3051），条件为：`status === 'failed'`、无 `active_attempt_id`、存在 coordinator、`loop.status !== 'failed'`、loop `budget.max_calls` / `max_tokens` 未达、`calls < coordinatorMaxCalls`、`tokens < coordinatorTokenLimit`。**这两处都没有检查** `last_decision === 'noop'`（`noop` 只写 `last_decision` 与事件，`finishCoordinatorAttempt` L3276）与 `coordinatorRetryBlockedBy`（只在 `finishCoordinatorAttempt` L3318 针对 retry 目标检查）。这是 PRD FR-2 第 4 点列表与代码的差异来源（§11.3 差异 1）。
- **S-12 coordinator attempt 自身失败后没有再次入队路径。** `enqueueCoordinatorsForEvents` 只在 `agent.failed` 事件触发（L1474–1479）；coordinator attempt 失败只写 `last_error` + `coordinator.failed` 事件（`finishCoordinatorAttempt` `recordFailure` L3235–3251、`prepareCoordinatorAttempt` L3066–3091），不产生 `agent.failed`。`agent.coordinator.calls` 已在 `prepareCoordinatorAttempt` 里先增（L3101）→ 预算已消耗但不会再试。→ 若不把 `last_error != null` 视为「无法自动恢复」，这类失败会永远静默（§5.4.3 **[新增]**）。
- **S-13 `last_decision` 不会被普通 retry 清除。** `applyRetry`（`state-machine.ts` L266）在 coordinator 路径（`resetCoordinatorBudget: false`）保留 `calls` / `tokens` / `last_decision`；`passAgent` 清 `calls` / `tokens` / `last_error`，但不清 `last_decision`。→ 判断「重试是否还在进行」要看 `downstream(target)` 的状态，而不是只看 `last_decision`（§5.4.3）。
- **S-14 `scheduler.queued` 是私有的，且在 `pump()` 出队时即删除**（L224）。→ 需要一个覆盖「入队 → 跑完」全窗口的查询方法（`hasPendingCoordinator`，§5.12.3），否则出队到 `active_attempt_id` 置位之间的窗口会误判。
- **S-15 配置解析是严格的：** `loadAppConfig` 直接 `appConfigSchema.parse(fileObject)`（`packages/core/src/config.ts` L184），parse 抛错会让服务启动失败。→ 通知段的 schema 必须是「不抛错」的承载（§5.3.2）。
- **S-16 重启恢复会在 `init()` 里把中断的 AI attempt 标 `agent_failed`、把遗留 coordinator attempt 标 `coordinator_lost_on_restart`**（`project-actor.ts` L413–489），且由 system actor 提交 → 对账必须在这之后（§5.9.3、§6.3）。
- **S-17 项目删除有钩子：** `ProductService.addProjectDeletionHook`（L1820），`deleteProject` 依次 `scheduler.stopProject` → 钩子 → 移除注册表 → `actors.delete` → 删目录（L1768–1815）。→ 删除后的收敛放在 `actors.delete` 之后（§5.12.4）。
- **S-18 设置保存的通用模式：** `/api/environment` GET/PUT（`app.ts` L496–503）+ `environment-settings.ts` 掩码合并 + `service.updateEnvironment`（L2047）+ `saveEnvironmentSettings`（`config.ts` L250）。→ 通知设置沿用。
- **S-19 前端 SSE 全量失效：** `useGlobalStream()` 收到任何事件即 `invalidateQueries()`（`hooks.ts` L440–466）。→ 新增 `notifications.changed` 事件可直接复用该机制，无需额外订阅。

### 3.4 现状限制（方案必须遵守）

1. 无数据库、无队列：一切状态落文件；追加式文件 + 进程内内存索引（§5.7）。
2. 单实例：`locks/service.lock` 已存在（`service.ts` `initialize` L412 `ensureDir(locks)`），不需要分布式锁或 leader 选举。
3. 只有 coordinator 进程有 `ProductService`（`main.ts` L20–27），worker 角色不发送通知。
4. `config.yaml` 保存是全量 `appConfigSchema.parse(raw)` 校验（`patchConfigFile` L232），保存时不得把其它字段写坏。
5. 现有测试基线必须保持通过：`packages/core/test/projections.test.ts`、`apps/server/test/integration.test.ts` 等（NFR-10）。

---

## 4. 总体方案

### 4.1 分层结构

```text
项目状态（唯一事实源，已有）
  progress/project.yaml · progress/agents/*/agent.yaml · progress/questions/*.json · progress/loops.yaml
        │  状态提交（afterCommit）之后；只读快照 getSnapshot()
        ▼
Attention 派生（纯函数 deriveAttention）
  5 类 kind：agent_question / review_due / draft_ready / agent_failed / waiting_for_worker
  itemId 复用 Inbox id（见 §5.4.2）
        │
        ▼
NotificationService（ProductService 的新成员；仅 coordinator 进程）
  ├─ 设置：解析 / 校验 / 掩码 / 保存（config.yaml 的 notifications 段）
  ├─ NotificationDispatcher（异步、独立于 ProjectActor）
  │     · deliveryKey = `${itemId}:${channelId}`
  │     · 去重 / 有上限退避重试 / 启动对账 / 解决标记 / 去抖 / 不阻塞
  │     · 投递记录 → <workspace-root>/notifications/deliveries.jsonl（元数据）
  │     · 运行期状态 → <workspace-root>/notifications/state.json（可重建）
  └─ NotificationDeliveryStore（追加 + fold + 查询尾部）
        │  OutboundNotification（已最小化、已截断、可选深链）
        ▼
NotificationChannel SPI（spi.ts + registry.ts）
  ├─ qq-email（apps/server/src/notification-channels/qq-email.ts；依赖 nodemailer）
  ├─ fake（core 内测试用 provider，生产不注册）
  └─ 未来：wecom / feishu / dingtalk / slack / webhook / ntfy（FR-11，仅保留扩展点）
        │
        ▼
HTTP API（4 条）→ Settings「Notifications」卡片（启用/配置/测试/最近投递）
```

### 4.2 组件与职责

| 组件 | 文件（NEW/MOD） | 职责 | 不负责 |
|---|---|---|---|
| `deriveAttention` | `packages/core/src/notifications/attention.ts`（NEW） | 从快照纯派生 attention（含 `agent_failed` 的 coordinator 判定） | 读写磁盘、去重、通道 |
| `coordinatorCanStartAttempt` | `packages/core/src/coordinator.ts`（MOD） | 把 `enqueueCoordinatorIfEligible` / `prepareCoordinatorAttempt` 的条件抽成一处的共享纯函数（行为不变） | 通知语义（`noop` / `last_error` 等由 attention 追加） |
| `NotificationChannelRegistry` | `packages/core/src/notifications/registry.ts`（NEW） | 按 `kind` 注册/解析 provider；列出已注册 provider 供 Settings 使用 | 具体通道实现 |
| SPI 类型 | `packages/core/src/notifications/spi.ts`（NEW） | `NotificationChannel`、`NotificationChannelProvider`、`OutboundNotification`、`SendResult`、`ChannelCapabilities`、`ChannelFieldSpec` | — |
| `NotificationDeliveryStore` | `packages/core/src/notifications/store.ts`（NEW） | `deliveries.jsonl` 追加 + fold + 读取；`state.json` 读写；`sending` → `unknown` 修正 | 业务判定 |
| `NotificationRenderer` | `packages/core/src/notifications/render.ts`（NEW） | 白名单摘要、截断、深链、`OutboundNotification` 组装、类型标签 | 传输、邮件格式 |
| `NotificationDispatcher` | `packages/core/src/notifications/dispatcher.ts`（NEW） | 评估循环、去重、状态机推进、退避调度、对账、跳过/解决、看门狗、并发上限 | 配置校验、HTTP |
| `NotificationService` | `packages/core/src/notifications/service.ts`（NEW） | 生命周期（`initialize`/`shutdown`/`wake`）、设置视图/保存/合并、测试发送、`onProjectDeleted` | — |
| `fake` provider | `packages/core/src/notifications/fake.ts`（NEW） | 测试用通道（记录发送、可脚本化结果/延迟/挂起），生产 `bootstrap.ts` 不注册 | — |
| `qq-email` provider | `apps/server/src/notification-channels/qq-email.ts`（NEW） | 配置/凭证 schema、端口与加密校验、SMTP 发送、错误分类映射、`test()` | 去重/重试（由 dispatcher 负责） |
| HTTP 适配 | `apps/server/src/notification-settings.ts`（NEW）+ `apps/server/src/app.ts`（MOD） | 4 条路由、入参 schema、`ApiError` 映射 | 状态机 |
| 装配 | `apps/server/src/bootstrap.ts`（MOD） | 把 `qqEmailProvider` 注入 `ProductService`；`CreateServiceOptions` 可注入 provider（测试用 `fake`） | — |
| Web UI | `apps/web/src/notifications-card.tsx`（NEW）、`hooks.ts`、`types.ts`、`pages/SettingsPage.tsx`（MOD） | Notifications 卡片、hooks、L980 文案 | — |
| 配置 | `packages/contracts/src/notifications.ts`（NEW）、`config.ts`、`api.ts`、`index.ts`（MOD）；`packages/core/src/config.ts`（MOD） | schema、默认值、`saveNotificationsSettings` | — |

### 4.3 三条不变量（写进代码注释与测试）

1. **派生是纯函数**：`deriveAttention(input)` 只读输入对象（快照的深拷贝 + 显式时间 + 查询回调 `isCoordinatorPending`），不读网络、不写文件、不产生项目事件（AC-3）。判定函数 `isCoordinatorPending` 只读 scheduler 内存集合，不改变它。
2. **投递不反作用于状态机**：dispatcher 只读快照 + 只写自己的 `notifications/` 文件；`channel.send` 的结果、超时、异常都只进投递记录与日志；不调用任何 `ProjectService`/`ProjectActor` 的状态变更方法，不写项目事件，不改 `awaiting_answer` / `awaiting_review`（AC-31）。
3. **通道不感知业务**：provider 只拿到 `OutboundNotification`（白名单字段 + 已截断摘要 + 可选深链）与自己的 `config` / `credentials`；拿不到快照、`environment`、文件路径列表、`records/` 内容（AC-33）。

### 4.4 运行位置与生命周期

| 时机 | 行为 | 代码位置 |
|---|---|---|
| `ProductService` 构造 | 创建 `NotificationService`（解析 `config.notifications`，构建 provider 注册表），**不**做 I/O | `service.ts` 构造函数 |
| `initialize()` 末尾（actors 全部加载、恢复已完成之后） | `await this.notifications.initialize()`：读 `deliveries.jsonl`/`state.json`；把残留 `sending` 修正为 `unknown`；若 `enabled` 则启动定时器并立即做一次对账评估 | `service.ts` `initialize`（L402–424） |
| 任何 actor `afterCommit` | `onCommit(projectId)` → `NotificationService.wake()`：合并去抖（默认 200 ms）后触发一次评估；**不 await** | `project-actor.ts` `afterCommit`（L1423）+ `service.ts` `loadProjectActor`（L814） |
| 定时兜底 | 每 `policy.evaluationIntervalSeconds`（默认 5 s）评估一次（启用时才起定时器） | `dispatcher.ts` |
| 保存通知设置 | 校验 → 写 `config.yaml` → 更新内存 config → `applyConfig()`（重建通道实例、起/停定时器）→ `wake()` | `service.ts` `updateNotificationSettings` |
| `deleteProject` | `actors.delete(projectId)` 之后 `await notifications.onProjectDeleted(projectId)`：未发送记录标 `skipped`；已发送记录保留 | `service.ts` `deleteProject`（L1768） |
| `shutdown()` | 停定时器；不等待未完成的 `send()`（最多等 `stopGraceMs`=1 s）；残留 `sending` 留给下次启动对账 | `service.ts` `shutdown`（L430） |
| worker 角色 | 不创建 `ProductService`（`main.ts` L20–27）→ 不运行通知层 | REUSE，无改动 |

> 说明：`onCommit` 只是「唤醒提示」；评估仍从持久状态重新派生，所以丢失唤醒不会丢通知（定时兜底），重复唤醒不会重复发送（`sent` 去重）。

### 4.5 触发与节奏

- 唤醒（commit 后 ≤ 200 ms）+ 定时轮询（默认 5 s）→ 典型延迟 < 1 s，最坏 5 s，满足 NFR-1（典型 ≤ 10 s，p95 ≤ 60 s）。
- 定时器只做「轻量检查」：`enabled` 为假直接 return（无文件读写、无网络）。
- 启动对账：`initialize()` 内立即评估一次；日志记录 `notifications reconciled`；`state.json` 记 `lastReconciledAt`（NFR-1 「≤ 30 s」满足）。

### 4.6 数据归属

| 数据 | 位置 | 性质 | 可重建 |
|---|---|---|---|
| 通知设置 | `<app-data>/config.yaml` 的 `notifications` 段 | 事实（owner 输入） | 否（重新填） |
| 投递记录 | `<workspace-root>/notifications/deliveries.jsonl` | 事实（投递历史，追加式） | 部分（删除后从当前 attention 重建，最坏重复一次） |
| 运行期状态 | `<workspace-root>/notifications/state.json` | 缓存（首次观察时间、对账时间） | 是 |
| 项目事实 | `progress/*`、`events.jsonl` | **不变**，通知层只读 | — |

---

## 5. 详细设计

### 5.1 文件级变更清单

| 文件 | 类型 | 内容 |
|---|---|---|
| `packages/contracts/src/notifications.ts` | NEW | 共享 schema/类型（见 §5.2） |
| `packages/contracts/src/config.ts` | MOD | `appConfigSchema` 增加 `notifications: z.unknown().optional()`（见 §5.3.2） |
| `packages/contracts/src/api.ts` | MOD | `sseEventSchema.type` 增加 `'notifications.changed'` |
| `packages/contracts/src/index.ts` | MOD | `export * from './notifications.js';` |
| `packages/core/src/notifications/spi.ts` | NEW | SPI 与 provider 描述符类型 |
| `packages/core/src/notifications/registry.ts` | NEW | `NotificationChannelRegistry` |
| `packages/core/src/notifications/attention.ts` | NEW | `deriveAttention`、`AttentionItem`、`AttentionDetail` |
| `packages/core/src/notifications/render.ts` | NEW | 白名单渲染、截断、深链、类型标签 |
| `packages/core/src/notifications/store.ts` | NEW | `NotificationDeliveryStore` |
| `packages/core/src/notifications/dispatcher.ts` | NEW | `NotificationDispatcher` |
| `packages/core/src/notifications/settings.ts` | NEW | `defaultNotificationsConfig`、`parseNotificationsConfig`、`validateAndMergeNotificationsSettings`、`buildNotificationSettingsView`、`NOTIFICATION_DEFAULTS` |
| `packages/core/src/notifications/service.ts` | NEW | `NotificationService` |
| `packages/core/src/notifications/fake.ts` | NEW | `createFakeNotificationChannelProvider`（测试用） |
| `packages/core/src/notifications/index.ts` | NEW | 导出 |
| `packages/core/src/index.ts` | MOD | `export * from './notifications/index.js';` |
| `packages/core/src/coordinator.ts` | MOD | 新增 `coordinatorCanStartAttempt(...)`（从两处调用点抽出，行为不变） |
| `packages/core/src/coordinator.ts` / `attention.ts` | NEW（attention 侧） | `coordinatorAutoRecoveryPending(...)`（§5.4.3） |
| `packages/core/src/project-actor.ts` | MOD | `ProjectActorOptions.onCommit?`；`afterCommit` 末尾调用；两处 coordinator 判定改为调用共享函数 |
| `packages/core/src/scheduler.ts` | MOD | 新增 `hasPendingCoordinator(projectId, agentId): boolean`（覆盖入队→跑完全窗口） |
| `packages/core/src/config.ts` | MOD | `defaultAppConfig` 补 `notifications: defaultNotificationsConfig()`；新增 `saveNotificationsSettings(appDataDir, notifications)` |
| `packages/core/src/service.ts` | MOD | `ProductServiceOptions.notificationChannelProviders?`；`readonly notifications: NotificationService`；`initialize`/`shutdown`/`loadProjectActor`/`deleteProject` 接线；`getNotificationSettings`、`updateNotificationSettings`、`listNotificationDeliveries`、`sendNotificationTest` |
| `apps/server/src/notification-channels/qq-email.ts` | NEW | `qqEmailProvider` |
| `apps/server/src/notification-settings.ts` | NEW | HTTP 适配（解析入参、调用 service、错误映射） |
| `apps/server/src/app.ts` | MOD | 4 条路由（§5.13） |
| `apps/server/src/bootstrap.ts` | MOD | 注册 `qqEmailProvider`；`CreateServiceOptions.notificationChannelProviders?` |
| `apps/server/package.json` | MOD | 新增 `nodemailer`；devDependency `@types/nodemailer`（版本以实现时安装的最新稳定版并锁定 `pnpm-lock.yaml` 为准） |
| `apps/web/src/notifications-card.tsx` | NEW | `NotificationsCard` 组件 |
| `apps/web/src/pages/SettingsPage.tsx` | MOD | 渲染 `<NotificationsCard />`（Environment variables 与 System 之间）；更新 L980 版本范围条目 |
| `apps/web/src/hooks.ts` | MOD | 4 个 hooks（§5.14.1） |
| `apps/web/src/types.ts` | MOD | 复用 `@brook/contracts` 的通知类型 |
| `apps/web/src/styles.css` | MOD（可选） | 卡片/表格少量样式，尽量复用现有 `card` / `kv` / `pill` 类 |
| 测试文件 | NEW | 见 §9.4.1 |
| `README.md`、`docs/PRD-*.md`、`docs/PRINCIPLES.md`、`docs/RESEARCH-IM-Owner-Notifications.md` | MOD | FR-10（§8.3） |

### 5.2 Contracts（`packages/contracts/src/notifications.ts`，NEW）

```ts
// 语义固定的枚举
export const notificationKindSchema = z.enum([
  'agent_question', 'review_due', 'draft_ready', 'agent_failed', 'waiting_for_worker',
]);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

export const sendErrorClassSchema = z.enum([
  'retryable', 'fatal_config', 'fatal_recipient', 'unknown',
]);
export type SendErrorClass = z.infer<typeof sendErrorClassSchema>;

export const notificationDeliveryStatusSchema = z.enum([
  'pending', 'sending', 'sent', 'failed', 'skipped', 'resolved',
]);
export type NotificationDeliveryStatus = z.infer<typeof notificationDeliveryStatusSchema>;

export const notificationChannelCapabilitiesSchema = z.object({
  supportsUpdate: z.boolean(),
  supportsActions: z.boolean(),
  maxBodyChars: z.number().int().positive(),
});
export type NotificationChannelCapabilities = z.infer<typeof notificationChannelCapabilitiesSchema>;

/** 供 Settings 自描述表单的字段说明（不含任何值）。 */
export const notificationChannelFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['text', 'number', 'boolean', 'password']),
  secret: z.boolean().default(false),
  placeholder: z.string().optional(),
  help: z.string().optional(),
});
export type NotificationChannelField = z.infer<typeof notificationChannelFieldSchema>;

/** config.yaml → notifications 段的 schema（也是保存入参校验的基础）。 */
export const notificationPolicySchema = z.object({
  evaluationIntervalSeconds: z.number().positive().max(3600).default(5),
  waitingDebounceSeconds: z.number().nonnegative().max(86_400).default(60),
  maxRetries: z.number().int().min(0).max(10).default(3),
  retryBaseDelaySeconds: z.number().positive().max(3600).default(30),
  retryMaxDelaySeconds: z.number().positive().max(86_400).default(600),
  sendTimeoutSeconds: z.number().positive().max(300).default(30),
  summaryMaxChars: z.number().int().min(50).max(2000).default(500),
  subjectMaxChars: z.number().int().min(20).max(500).default(200),
  errorMessageMaxChars: z.number().int().min(20).max(1000).default(200),
});
export type NotificationPolicy = z.infer<typeof notificationPolicySchema>;

export const notificationChannelConfigSchema = z.object({
  id: z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'invalid channel id'),
  kind: z.string().min(1).max(100),
  enabled: z.boolean().default(false),
  /** provider 自有非密配置（由 provider 的 configSchema 校验）。 */
  config: z.record(z.unknown()).default({}),
  /** provider 自有凭证（由 provider 的 credentialsSchema 校验；API 一律掩码）。 */
  credentials: z.record(z.string()).default({}),
});
export type NotificationChannelConfig = z.infer<typeof notificationChannelConfigSchema>;

export const notificationsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** 空串 = 通知不带深链。非空时必须是 http/https URL（保存时校验）。 */
  publicBaseUrl: z.string().default(''),
  channels: z.array(notificationChannelConfigSchema).max(32).default([]),
  policy: notificationPolicySchema.default({}),
});
export type NotificationsConfig = z.infer<typeof notificationsConfigSchema>;

// ---- 视图（GET/PUT 返回） ----
export const notificationChannelViewSchema = z.object({
  id: z.string(),
  kind: z.string(),
  displayName: z.string(),                 // 未知 kind 时 = kind 原值
  enabled: z.boolean(),
  config: z.record(z.unknown()),           // 非密，原样
  credentials: z.record(z.string()),       // 只含已保存的键；secret 字段为掩码
  capabilities: notificationChannelCapabilitiesSchema.nullable(),
  fields: z.array(notificationChannelFieldSchema),        // config + credential 字段（自描述）
  problems: z.array(z.string()),           // 配置校验问题（未知 kind / 字段缺失 / 端口不匹配…）
});
export type NotificationChannelView = z.infer<typeof notificationChannelViewSchema>;

export const notificationSettingsViewSchema = z.object({
  enabled: z.boolean(),
  publicBaseUrl: z.string(),
  active: z.boolean(),                     // = enabled && 至少一个「启用且无 problems」的通道
  channels: z.array(notificationChannelViewSchema),
  providers: z.array(z.object({
    kind: z.string(),
    displayName: z.string(),
    capabilities: notificationChannelCapabilitiesSchema,
    configFields: z.array(notificationChannelFieldSchema),
    credentialFields: z.array(notificationChannelFieldSchema),
  })),
  policy: notificationPolicySchema,
  lastReconciledAt: z.string().nullable(),
  problems: z.array(z.string()),           // 整个 notifications 段的解析问题
});
export type NotificationSettingsView = z.infer<typeof notificationSettingsViewSchema>;

// ---- 保存入参 ----
export const notificationSettingsUpdateSchema = z.object({
  enabled: z.boolean(),
  publicBaseUrl: z.string().trim().max(2000).default(''),
  channels: z.array(notificationChannelConfigSchema).max(32).default([]),
});
export type NotificationSettingsUpdate = z.infer<typeof notificationSettingsUpdateSchema>;

// ---- 投递记录视图（仅元数据，绝不含正文/摘要） ----
export const notificationDeliveryViewSchema = z.object({
  at: z.string(),
  deliveryKey: z.string(),
  itemId: z.string(),
  channelId: z.string(),
  kind: notificationKindSchema,
  projectId: z.string(),
  projectName: z.string(),
  agentId: z.string(),
  agentTitle: z.string(),
  round: z.number().int().nonnegative(),
  status: notificationDeliveryStatusSchema,
  attempt: z.number().int().nonnegative(),
  errorClass: sendErrorClassSchema.optional(),
  errorMessage: z.string().optional(),
  externalId: z.string().optional(),
  duplicateRisk: z.boolean().optional(),
  final: z.boolean().optional(),
  nextAttemptAt: z.string().optional(),
  resolvedAt: z.string().optional(),
});
export type NotificationDeliveryView = z.infer<typeof notificationDeliveryViewSchema>;

export const notificationDeliveriesResponseSchema = z.object({
  deliveries: z.array(notificationDeliveryViewSchema),
});

export const notificationTestResultSchema = z.object({
  ok: z.boolean(),
  errorClass: sendErrorClassSchema.optional(),
  message: z.string().optional(),
  externalId: z.string().optional(),
  at: z.string(),
});
export type NotificationTestResult = z.infer<typeof notificationTestResultSchema>;
```

> `ENV_SECRET_MASK`（`packages/contracts/src/settings.ts` L8）直接复用为掩码占位符，不新增常量。

### 5.3 应用配置 `notifications` 段

#### 5.3.1 结构（`<app-data>/config.yaml`）

```yaml
notifications:
  enabled: false                       # 应用级总开关（默认 false）
  publicBaseUrl: ""                    # 可选；空 = 通知不带深链
  channels:
    - id: owner-qq-email               # 应用内唯一
      kind: qq-email
      enabled: false                   # 通道级开关（默认 false）
      config:                          # provider 自有非密配置
        host: smtp.qq.com
        port: 465
        secure: true
        user: owner@qq.com
        from: owner@qq.com             # 省略 = user
        to: owner@qq.com               # 省略 = user
      credentials:
        authCode: "********"           # 真实值仅存于 config.yaml；API/UI 永远掩码
  policy: {}                           # 可省略；缺省值见 §5.16
```

- 保存走 `patchConfigFile`（`packages/core/src/config.ts` L213）：只替换 `notifications` 段、保留其它字段；写后 `chmod 0o600`（L234）。
- `app-config/v1` 版本不变（新增可选段，`defaultAppConfig` 补默认值）。
- **[确认] D-11**：通道的 provider 自有字段归入 `config` / `credentials` 两个对象（而不是 PRD §7.1 示意图的扁平写法），理由：核心与 Settings 的通用逻辑只依赖「公共字段 + 两个不透明对象」，provider 通过 schema 自描述，新增通道不改核心；PRD A-12 已声明字段名由技术方案定。

#### 5.3.2 容错（`appConfigSchema` 里的承载方式）

```ts
// packages/contracts/src/config.ts（MOD）
export const appConfigSchema = z.object({
  ...
  /**
   * 通知配置。这里用 z.unknown().optional() 承载：损坏的 notifications 段
   * 不能让 loadAppConfig() 抛出（否则影响服务启动），由 core 的
   * parseNotificationsConfig() 做严格校验并降级为「停用 + 问题列表」。
   */
  notifications: z.unknown().optional(),
});
```

```ts
// packages/core/src/notifications/settings.ts（NEW）
export function defaultNotificationsConfig(): NotificationsConfig;
export function parseNotificationsConfig(raw: unknown): {
  config: NotificationsConfig;      // 解析失败时为全默认（enabled=false、channels=[]）
  problems: string[];               // 解析失败的可读原因（进 Settings 的 problems + 日志）
};
```

- `defaultAppConfig()` 写 `notifications: defaultNotificationsConfig()`（`packages/core/src/config.ts` L7）。
- `loadAppConfig()`（L160）行为不变：老配置缺 `notifications` → `undefined` → `parseNotificationsConfig` 给默认值 → `enabled=false`（AC-10）。
- 手改坏 `notifications`（类型错、未知字段外的非法值）→ `problems` 非空 + 通知层停用；**不影响**服务启动、项目流程与其它配置段（FR-5 降级要求）。

### 5.4 Attention 派生（`packages/core/src/notifications/attention.ts`，NEW）

#### 5.4.1 签名与输入

```ts
export type AttentionDetail =
  | { kind: 'agent_question'; questionId: string; questionText: string }
  | { kind: 'review_due'; aiDraft: boolean }
  | { kind: 'draft_ready' }
  | { kind: 'agent_failed'; failureReason: FailureReason }
  | { kind: 'waiting_for_worker'; waitingReason: WaitingReason };

export interface AttentionItem {
  itemId: string;
  kind: NotificationKind;
  projectId: string;
  projectName: string;
  agentId: string;
  agentTitle: string;
  round: number;
  detail: AttentionDetail;
  createdAt: string;          // question.asked_at；其余用 agent.updated_at（仅展示，不参与去重）
}

export interface AttentionProjectInput {
  snapshot: ProjectSnapshot;                       // 已有类型（project-actor.ts L150）
  graph: WorkflowGraphInfo;                        // analyzeGraph(...)（workflow.ts L215）
  isCoordinatorPending: (agentId: string) => boolean;  // scheduler.hasPendingCoordinator（§5.12.3）
}

export interface AttentionInput {
  projects: AttentionProjectInput[];
  now: string;
}

/** 纯函数：不读写磁盘、不调用状态变更、不产生事件。 */
export function deriveAttention(input: AttentionInput): AttentionItem[];
```

- `graph` 由调用方（`ProductService`）用 `analyzeGraph(workflow.agents.map(a => a.id), workflow.edges)` 计算（与 `service.ts` 的 `workflowGraph()` 同法）。
- 输入全部是快照深拷贝 + 显式 `now`；输出按 `(kindOrder, projectName, agentTitle, itemId)` 稳定排序。

#### 5.4.2 规则（与 `buildInbox()` 的条件逐条对齐）

| kind | 条件（全部取自快照） | `itemId` | `round` | `createdAt` |
|---|---|---|---|---|
| `agent_question` | `agent.status === 'running'` 且存在 `question.status === 'open'` 的 `AgentQuestion` | `${projectId}:${agentId}:question:${questionId}` | `question.round` | `question.asked_at` |
| `review_due` | `agent.status === 'running'` && `def.pass_method === 'review'` && `agent.phase === 'awaiting_review'` | `${projectId}:${agentId}:review:${agent.round}` | `agent.round` | `agent.updated_at` |
| `draft_ready` | `agent.status === 'running'` && `def.pass_method === 'owner_submit'` && `agent.phase === 'human_work'` && `hasAutomatedWorker(def)` && `agent.ai.completed_round === agent.round` | `${projectId}:${agentId}:draft:${agent.round}` | `agent.round` | `agent.updated_at` |
| `agent_failed` | `agent.status === 'failed'` && `!isHumanLocked(agent)` && `!coordinatorAutoRecoveryPending(...)`（§5.4.3） | `${projectId}:${agentId}:failed:${agent.round}` | `agent.round` | `agent.updated_at` |
| `waiting_for_worker` | `agent.status === 'running'` && `agent.phase === 'waiting_for_worker'` && `agent.waiting_reason === 'worker_unavailable'` | `${projectId}:${agentId}:waiting:${agent.round}` | `agent.round` | `agent.updated_at` |

- 项目级守卫：`snapshot.corrupt` → 跳过该项目（不可信）；`snapshot.project.paused_at` 非空 → 跳过（AC-8）。
- 复用条件不复制：`agent_question` / `review_due` / `draft_ready` 的判定与 `buildInbox()`（`projections.ts` L136–180）逐条一致，id 规则一致（AC-1、AC-2）。
- **不改** `buildInbox()`、`inboxItemKindSchema`（`packages/contracts/src/project.ts` L93）、`inbox/v1`、`deriveOwnerPending()` 的输出。`waiting_for_worker` 只进 attention，不进 Inbox（PRD A-2）。
- 说明：`buildInbox()` 中 `agent_failed` 命中后 `continue`（不再产出问题/评审项）；attention 的 5 类相互独立、不互相屏蔽（`agent_failed` 需要 `status === 'failed'`，其余需要 `status === 'running'`，天然互斥）。

摘要文本（`detail` → 渲染，见 §5.6.1）：`agent_question` 取 `question.question`；`agent_failed` 取 `failure_reason` 枚举值；其余为固定文案 + 必要状态（`aiDraft` / `waiting_reason`），不复制产物内容（AC-35）。

#### 5.4.3 `agent_failed` 的 coordinator 判定（共享 + 追加）

**第一层：共享 predicate（从代码抽出，行为不变）**

```ts
// packages/core/src/coordinator.ts（MOD）
export interface CoordinatorStartInput {
  workflow: ProjectWorkflow;
  def: WorkflowAgent;
  agent: AgentState;
  loops: Map<string, LoopSegmentRuntime>;
}

/**
 * 与 ProjectActor.enqueueCoordinatorIfEligible / prepareCoordinatorAttempt
 * 完全相同的「还可否为这次失败起一次 coordinator」预算判定（不含 active/queued 状态）。
 */
export function coordinatorCanStartAttempt(input: CoordinatorStartInput): boolean;
```

条件（全部满足才为 `true`）：
`agent.status === 'failed'`；`coordinatorForAgent(workflow, def)` 存在；`loop.status !== 'failed'`；`loop.budget?.max_calls` 未达（`loop.coordinator_calls < max_calls`）；`loop.budget?.max_tokens` 未达；`agent.coordinator.calls < coordinatorMaxCalls(coordinator)`；`coordinatorTokenLimit(coordinator)` 未达（若配置）。

- `project-actor.ts` 的 `enqueueCoordinatorIfEligible`（L1481）与 `prepareCoordinatorAttempt`（L3025）改为调用它（**只做去重，不改条件**，现有测试须保持通过）。
- 暂停 / 停止 / 项目已删除等调度器层面的守卫留在 actor 侧，不进 predicate。

**第二层：attention 用的「自动恢复仍在进行」判定**

```ts
// packages/core/src/notifications/attention.ts（NEW）
export interface CoordinatorRecoveryContext {
  projectId: string;
  workflow: ProjectWorkflow;
  def: WorkflowAgent;
  agent: AgentState;
  agents: Map<string, AgentState>;
  loops: Map<string, LoopSegmentRuntime>;
  graph: WorkflowGraphInfo;
  isCoordinatorPending: (agentId: string) => boolean;   // scheduler 队列或运行中的 coordinator job
}

/** true = coordinator 仍可能自动恢复，此刻不应发 agent_failed。 */
export function coordinatorAutoRecoveryPending(ctx: CoordinatorRecoveryContext): boolean;
```

判定（`||` 关系，任一为真即抑制）：

1. `agent.coordinator.active_attempt_id != null`（coordinator 正在运行）；
2. `isCoordinatorPending(agent.id)`（coordinator job 已入队或正在跑，覆盖 `scheduler.queued` 出队窗口，§5.12.3）；
3. **仍能再起一次且没有任何「已停」信号**：
   `coordinatorCanStartAttempt(...)`
   && `agent.coordinator.last_decision?.action !== 'noop'`
   && `agent.coordinator.last_error == null` **[新增]**
   && `coordinatorRetryBlockedBy(graph, agents, agent.id) === null`
   && (`last_decision?.action !== 'retry'` 或 `retryStillInProgress(...)`)。

其中：

- `last_decision === 'noop'`：coordinator 已明确放弃重试 → 不能再自动恢复（PRD FR-2 第 4 点）。
- `last_decision === 'retry'` 且 `retryStillInProgress`：`graph.downstream.get(last_decision.target_agent_id)`（含自身）里仍有 `status` 为 `running` / `not_run` 的节点 → 重试效果尚未结束，继续等（避免在 coordinator 正在重跑上游时抢先发通知）。
- `last_decision === 'retry'` 但目标已跑完、本节点仍 `failed` → 有界地结束抑制并通知（否则会永远沉默，§3.3 S-12/S-13）。
- **`last_error != null` [新增]**：上一次 coordinator attempt 自身失败（`no_decision` / `agent_unavailable` / `target_not_retryable` / `target_missing` / aborted / runtime 失败），且不会有新的 `agent.failed` 事件再次入队（§3.3 S-12）→ 视为「不再可自动恢复」，通知 owner。**这是对 PRD FR-2 第 4 点列表的补充，已列 §11.2 Q-1 待确认。**
- `isHumanLocked(agent)`（`state-machine.ts` L89：`rejected` / `aborted_by_owner` / `dispatch_cancelled` / `loop_stopped`）在调用方先判，直接不产生 item（AC-7）。

对照 PRD FR-2 第 4 点「满足任一（不可再自动重试）」：无 coordinator / `calls >= maxCalls` / token 预算达 / loop 预算达或 `loop.status === 'failed'` / `last_decision === 'noop'` / `coordinatorRetryBlockedBy` 非空 → 上述第 3 条为假 → 通知（AC-6）。

### 5.5 通道 SPI 与注册（`spi.ts` / `registry.ts` / `fake.ts`，NEW）

#### 5.5.1 SPI

```ts
// packages/core/src/notifications/spi.ts
export interface OutboundNotification {
  deliveryKey: string;     // `${itemId}:${channelId}`，重试不变（幂等键，仅比较不拆解）
  itemId: string;
  kind: NotificationKind;
  projectName: string;
  agentTitle: string;
  round: number;
  summary: string;         // 已按 min(policy.summaryMaxChars, capabilities.maxBodyChars) 截断
  link?: string;           // 仅当 publicBaseUrl 非空
  createdAt: string;
}

export interface SendResult {
  ok: boolean;
  externalId?: string;     // 成功时外部消息 id（SMTP 返回值）
  errorClass?: SendErrorClass;
  error?: string;          // 供人读的原因（**不得含凭证值**；dispatcher 会再截断）
}

export interface NotificationChannel {
  readonly kind: string;
  readonly capabilities: NotificationChannelCapabilities;
  /** 配置自检：纯本地校验，不联网。返回可读问题列表（空 = 通过）。 */
  validate(): string[];
  /** 发送一条最小化通知。约定不抛异常；dispatcher 仍会兜底 catch。 */
  send(notification: OutboundNotification): Promise<SendResult>;
  /** 发送测试通知（Settings 按钮）。 */
  test(): Promise<SendResult>;
}
```

#### 5.5.2 Provider 描述符（注册表条目；含 schema 与字段自描述）

```ts
export interface ChannelFieldSpec {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'password';
  secret?: boolean;
  placeholder?: string;
  help?: string;
}

export interface NotificationChannelProvider {
  readonly kind: string;                       // 'qq-email'
  readonly displayName: string;                // 'QQ 邮箱'
  readonly capabilities: NotificationChannelCapabilities;  // 静态声明
  readonly configSchema: ZodTypeAny;           // 非密配置
  readonly credentialsSchema: ZodTypeAny;      // 凭证
  readonly secretFields: readonly string[];    // 显式掩码清单（不依赖正则）
  readonly configFields: readonly ChannelFieldSpec[];
  readonly credentialFields: readonly ChannelFieldSpec[];
  /** 纯本地语义校验（端口/加密匹配、必填等）；不含 schema 结构错误。 */
  validateConfig(input: { config: unknown; credentials: unknown }): string[];
  /** 构造通道实例；配置非法时抛错（由调用方先用 validateConfig 拦截）。 */
  createChannel(input: {
    channelId: string;
    config: unknown;
    credentials: unknown;
    timeoutMs: number;
    log?: (message: string, details?: Record<string, unknown>) => void;
  }): NotificationChannel;
}
```

#### 5.5.3 注册表

```ts
// packages/core/src/notifications/registry.ts
export class NotificationChannelRegistry {
  register(provider: NotificationChannelProvider): void;         // 同 kind 重复注册抛错
  get(kind: string): NotificationChannelProvider | undefined;
  kinds(): string[];
  list(): NotificationChannelProvider[];
}
```

- core 内**没有任何 provider 实现**（除测试用 `fake`）；生产注册在 `apps/server/src/bootstrap.ts`。
- dispatcher 只依赖 `NotificationChannel`（`send` / `capabilities`）与 `channelId`，不出现 SMTP / 邮件 / 卡片 JSON / token 等 provider 概念（FR-4 验收要点）。
- 新增通道 = 新增 provider 模块 + 在 `bootstrap.ts` 注册 `kind` + provider 自带 schema 与字段；不改 attention、dispatcher、投递记录格式与 Settings 通用表单（NFR-7）。

#### 5.5.4 `fake` provider（测试用，生产不注册）

```ts
// packages/core/src/notifications/fake.ts
export interface FakeProviderScript {
  /** 每次 send 返回什么；可函数化，按调用次数决定。 */
  result?: (call: { notification: OutboundNotification; index: number }) => SendResult | Promise<SendResult>;
  /** 挂起不返回（用于看门狗/不阻塞测试）。 */
  hang?: boolean;
  delayMs?: number;
}
export function createFakeNotificationChannelProvider(
  options?: FakeProviderScript,
): NotificationChannelProvider & { sent: OutboundNotification[]; testCalls: number };
```

- `kind: 'fake'`，`capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 }`，`configSchema = z.object({}).passthrough()`，`credentialsSchema = z.object({}).passthrough()`，`secretFields = []`。
- 生产 `bootstrap.ts` **不注册**它；配置里写 `kind: fake` 在保存时会被校验拒绝（未知 kind），符合「生产不启用」。

### 5.6 通知内容最小化与渲染（`render.ts`，NEW）

#### 5.6.1 白名单与文案

只允许 7 个字段进入通知：`projectName`、`agentTitle`、类型人类可读标签、`round`、截断摘要、可选深链、生成时间（FR-8）。

| kind | 标签（subject 用短标签） | 摘要原文（进 `OutboundNotification.summary` 前截断） |
|---|---|---|
| `agent_question` | 需要回答 | `问题：{question.question 折叠空白后原文}` |
| `review_due` | 等待评审 | `节点已完成本轮工作，等待你评审。` + (`aiDraft` ? `AI 已产出草稿。` : ``) |
| `draft_ready` | 草稿待提交 | `AI 草稿已完成，等待你检查并提交。` |
| `agent_failed` | 节点失败 | `节点失败（原因：{failure_reason}），coordinator 已不再自动重试。`（**只含枚举值 + 固定说明**，不含堆栈/日志/模型输出） |
| `waiting_for_worker` | 等待 worker | `节点在等待可用的 worker（{waiting_reason}）。` |

- 摘要来源中 `question.question` 是唯一可能含自由文本的字段（最长 4000 字符，`question.ts` `QUESTION_TEXT_MAX`）；先 `replace(/\s+/g, ' ').trim()` 再截断。
- 永不进入通知：`config.yaml.environment` 的任何值、通道凭证、`workspace/records/` 内容、日志/attempt 日志/模型会话、工作区文件内容、超过截断长度的完整问题原文、任何 secret/token/API key（AC-33）。
- 渲染在服务端（core 的 `render.ts` 组装 `OutboundNotification`，provider 只做传输与邮件/MIME 包装）。

```ts
// packages/core/src/notifications/render.ts
export function truncateText(text: string, maxChars: number): string;  // 超长 → slice(0, maxChars-1) + '…'
export function buildNotificationLink(publicBaseUrl: string, projectId: string, agentId: string): string | undefined;
export function kindLabel(kind: NotificationKind): string;
export function buildOutboundNotification(input: {
  item: AttentionItem;
  channelId: string;
  capabilities: NotificationChannelCapabilities;
  publicBaseUrl: string;
  summaryMaxChars: number;
}): OutboundNotification;
```

#### 5.6.2 深链

- `publicBaseUrl` 为空（trim 后）→ `link` 不下发，通知照常发送（AC-19）。
- 非空 → 规范化（去尾部 `/`）后拼 `{base}/projects/{encodeURIComponent(projectId)}/agents/{encodeURIComponent(agentId)}`（路由：`apps/web/src/App.tsx` L40）。两个 id 都是安全字符集，仍做编码。
- 保存时校验：非空必须是 `http://` 或 `https://` 的合法 URL，否则 `bad_request`（FR-5）。

#### 5.6.3 截断

- 摘要上限 `effective = min(policy.summaryMaxChars, capabilities.maxBodyChars)`；超长以 `…` 结尾，长度 ≤ 上限（AC-34）。
- 主题行长度上限 `policy.subjectMaxChars`（默认 200），同样截断。
- `errorMessage` 落盘前截断到 `policy.errorMessageMaxChars`（默认 200）。

### 5.7 投递记录与运行状态文件

#### 5.7.1 `<workspace-root>/notifications/deliveries.jsonl`（追加式，仅元数据）

每行一个 JSON（`schema: 'notification-delivery/v1'`），**每次状态迁移追加一行**，不从中间改写文件：

```json
{"schema":"notification-delivery/v1","at":"2027-01-01T00:00:05.000Z","deliveryKey":"prj1:intake:question:q1:owner-qq-email","itemId":"prj1:intake:question:q1","channelId":"owner-qq-email","kind":"agent_question","projectId":"prj1","projectName":"Payments PRD","agentId":"intake","agentTitle":"Intake","round":1,"status":"sending","attempt":1}
{"schema":"notification-delivery/v1","at":"2027-01-01T00:00:06.200Z","deliveryKey":"prj1:intake:question:q1:owner-qq-email","itemId":"prj1:intake:question:q1","channelId":"owner-qq-email","kind":"agent_question","projectId":"prj1","projectName":"Payments PRD","agentId":"intake","agentTitle":"Intake","round":1,"status":"sent","attempt":1,"externalId":"<250-...>"}
```

字段：`schema` / `at` / `deliveryKey` / `itemId` / `channelId` / `kind` / `projectId` / `projectName` / `agentId` / `agentTitle` / `round` / `status` / `attempt` / `errorClass?` / `errorMessage?` / `externalId?` / `duplicateRisk?` / `final?` / `nextAttemptAt?` / `resolvedAt?`。

- **不含**通知正文、摘要原文、凭证、`environment`、文件路径（AC-36）。
- `projectName` / `agentTitle` 属可进通知的白名单字段（元数据，非正文）；落盘是为了项目删除/改名后「最近投递」仍可读 **[确认 Q-5]**。
- 折叠：同一 `deliveryKey` 以**最后一行为准**（`fold()`）；`sent` 次数可由行数验证为 1（AC-25/AC-29）。

#### 5.7.2 `<workspace-root>/notifications/state.json`

```json
{ "schema": "notification-state/v1", "observedAt": { "prj1:intake:waiting:2": "2027-01-01T00:00:00.000Z" }, "lastReconciledAt": "2027-01-01T00:00:01.000Z" }
```

- `observedAt`：每个 `itemId` 首次被观察到的时间（`waiting_for_worker` 去抖用；也用于「连续观察」判定）。
- `lastReconciledAt`：最近一次启动对账完成时间（对外可见，满足 FR-7「对账可观测」）。
- 原子写（`atomicWrite`）；缺失或损坏 → 视为空对象 + 日志（不阻塞启动；`waiting_for_worker` 最多重新计 60 s）。

#### 5.7.3 存储接口

```ts
// packages/core/src/notifications/store.ts
export class NotificationDeliveryStore {
  constructor(dir: string);                               // <app-data>/notifications
  static deliveriesPath(dir: string): string;             // deliveries.jsonl
  static statePath(dir: string): string;                  // state.json

  load(): Promise<{ skippedLines: number }>;              // 读全量 jsonl → 折叠成 Map；坏行跳过并计数
  entry(deliveryKey: string): NotificationDeliveryView | undefined;
  entries(): NotificationDeliveryView[];
  recent(limit: number): NotificationDeliveryView[];      // 按 at 倒序取前 limit
  append(record: Omit<NotificationDeliveryView, ...>): Promise<NotificationDeliveryView>;  // 串行 append + 更新折叠
  finalizeInterrupted(now: string): Promise<number>;      // 折叠中 status='sending' → failed/unknown/duplicateRisk/final
  loadState(): Promise<NotificationRuntimeState>;
  saveState(state: NotificationRuntimeState): Promise<void>;
}
```

- 目录与文件在**首次写入**时才创建（`ensureDir` + `appendFile`）；`enabled=false` 时不创建（AC-10）。
- 进程内维护折叠索引（`Map<deliveryKey, view>`）；`recent()` 直接读内存，不再读文件（NFR-9「查询只读尾部 N 条」的等价实现：列表只取最近 N 条）。
- 所有 append 经同一条 `Promise` 链串行化，保证整行写入（单进程内）。

### 5.8 投递状态机

```text
（无记录）
   │ 事项出现且满足去抖 → append pending(attempt=0)
   ▼
 pending ───────────────(事项消失/项目删除)──────────────► skipped（非终态）
   │ 到期
   ▼
 sending(attempt=n) ──(ok)──► sent ──(事项消失)──► resolved
   │                     
   ├─(retryable 且 attempt < 1+maxRetries)──► failed(final=false, nextAttemptAt) ──(到点)──► sending(attempt+1)
   ├─(retryable 且 attempt ≥ 1+maxRetries)──► failed(final=true)
   ├─(fatal_config / fatal_recipient)───────► failed(final=true)
   └─(unknown / 看门狗超时 / 抛异常)────────► failed(final=true, duplicateRisk=true)
```

| 迁移 | 触发 | 记录字段 |
|---|---|---|
| ∅ → `pending` | 事项在启用通道上出现（去抖开始/满足） | `attempt: 0` |
| `pending` → `sending` | 到期（非去抖类型立即、去抖类型满足 60s、重试到点） | `attempt: n`（首次为 1） |
| `sending` → `sent` | `SendResult.ok === true` | `externalId` |
| `sending` → `failed` | 失败；`final` 与 `nextAttemptAt` 见下 | `errorClass`、`errorMessage`（截断） |
| `pending` / `failed(final=false)` → `skipped` | 事项已不在 attention（问题关闭/评审决定/提交/节点恢复/项目删除） | `attempt` 保持 |
| `sent` → `resolved` | 事项已不在 attention | `resolvedAt` |
| `sending`（进程被杀残留）→ `failed(final=true, duplicateRisk)` | 下次启动 `finalizeInterrupted()` | `errorClass: 'unknown'` |
| `skipped` → 重新走一轮 | 同一 `itemId` 再次出现（仅 `waiting_for_worker` 同 round 可能） | 新周期 `attempt` 从 1 重新计 |

**终态与去重规则**

| 折叠状态 | 同一 `deliveryKey` 再次被评估到 |
|---|---|
| `sent` | 永久跳过，不再调用通道（AC-25），`sent` 次数恒为 1 |
| `resolved` | 永久跳过（同上；见 §5.8.1） |
| `failed` + `final: true` | 永久跳过（不自动重试；`fatal_config` 等） |
| `failed` + `final: false` | 到期（`nextAttemptAt ≤ now`）再发一次；未到期不动 |
| `pending` | 到期就发 |
| `skipped` | 视为「无记录」，可重新进入新一轮（`pending` → `sending`） **[确认 D-12]** |

**失败分类 → `final` / 重试**

| `errorClass` | `final` | `nextAttemptAt` | 备注 |
|---|---|---|---|
| `retryable` | `attempt >= 1 + policy.maxRetries` 时为 `true` | 否则 `at + delay(attempt)` | 默认 `maxRetries=3` → 最多 4 次尝试（AC-15、AC-27） |
| `fatal_config` | `true` | 无 | 不重试（AC-14、AC-23） |
| `fatal_recipient` | `true` | 无 | 不重试 |
| `unknown` | `true` + `duplicateRisk: true` | 无 | 不自动重发（AC-24） |
| 异常/看门狗超时 | `true` + `duplicateRisk: true` | 无 | 归 `unknown`（AC-16） |

**退避**：`delay(attempt) = min(retryMaxDelayMs, retryBaseDelayMs * 2^(attempt-1))`，再乘 jitter `(0.5 + 0.5 * random())`（默认 30s 起、倍增、上限 10 分钟）。`attempt` 为刚失败的这一次的序号（从 1 起）。`now` / `random` 由 `NotificationDispatcherOptions` 注入，便于确定性测试。

#### 5.8.1 为什么 `resolved` 也是终态

`deliveryKey` 含 `channelId`，`itemId` 含 `round`（`review`/`draft`/`failed`/`waiting`）或 `questionId`（唯一）。同一 id 代表同一轮的同一件事；`resolved` 说明该事已处理完。若同 id 重现（仅 `waiting_for_worker` 同轮可能出现），按 D-2「同一 `itemId + channelId` 终身最多成功投递一次」不再重发；下一次通知由新 round 的新 id 承担。这样避免「worker 抖动 → 反复轰炸」。

### 5.9 调度、去抖、重试与对账算法

#### 5.9.1 评估入口（何时评估、评估什么）

```ts
export interface NotificationDispatcherOptions {
  store: NotificationDeliveryStore;
  registry: NotificationChannelRegistry;
  getConfig: () => { config: NotificationsConfig; problems: string[] };  // 当前内存配置
  listProjects: () => AttentionProjectInput[];
  log?: (message: string, details?: Record<string, unknown>) => void;
  now?: () => string;
  random?: () => number;
}
```

`evaluate()` 步骤（概要，不是完整实现）：

1. `const { config, problems } = getConfig()`；若 `!config.enabled` → **直接 return**（不读盘、不写盘、不建目录）。
2. 解析启用通道：`channels.filter(c => c.enabled)`，逐个用 registry 取 provider → 解析 config/credentials → `validateConfig`；跳过有问题/未知 kind 的通道（问题已由设置视图暴露）。若没有任何可用通道 → **直接 return**（AC-11）。
3. `items = deriveAttention({ projects: listProjects(), now })`；`itemsById = Map<itemId, item>`。
4. `store.finalizeInterrupted(now)`（仅启动首轮有意义，幂等）。
5. **对账 / 解决标记**：遍历 `store.entries()`：
   - 事项不在 `itemsById`：
     - `pending` 或 `failed(final=false)` → append `skipped`（AC-9、AC-30）；
     - `sent` → append `resolved`（`resolvedAt = now`）；
     - `sending` → append `failed(unknown, duplicateRisk, final)`；
     - `failed(final=true)` / `skipped` / `resolved` → 不动。
   - 事项在：继续到第 6 步。
6. **逐 item × 启用通道**：
   - `deliveryKey = item.itemId + ':' + channel.id`；取折叠记录 `entry`。
   - `entry.status ∈ {sent, resolved}` 或 `entry.final === true` → 跳过（AC-25）。
   - `inFlight.has(deliveryKey)` → 跳过。
   - 去抖（仅 `waiting_for_worker`）：`observedAt[itemId] ??= now`；若 `now - observedAt[itemId] < policy.waitingDebounceSeconds * 1000` → 若还没有记录则 append `pending`（便于 Settings 看到），然后跳过。
   - 其他 kind：不设等待窗口（`observedAt` 不适用）。
   - 到期判定：`pending` 或 `failed(final=false)` 且（`nextAttemptAt` 为空或 `≤ now`）→ 投递；`failed(final=false)` 未到期 → 跳过。
   - `skipped` / 无记录 → 进入新一轮：append `pending`（attempt=0），随后立即到期（非去抖类型）→ 投递。
   - 记录不存在且属于去抖通过 → 同样先 `pending` 再 `sending`（同一次评估内连续两行）。
7. `state.observedAt` 清理：删除不在 `itemsById` 的 itemId；如有变化 → `saveState`。
8. **发起发送**：对到期的 `(item, channel)` 调用 `startSend(...)`（**不 await**，见下）；超过 `MAX_CONCURRENT_SENDS = 4` 时留给下一轮。
9. `state.lastReconciledAt = now`（仅启动后首次评估写入）。

#### 5.9.2 发送与看门狗

```ts
private async startSend(item: AttentionItem, channelEntry: ResolvedChannel, attempt: number): Promise<void>;
```

1. `inFlight.add(key)`；`store.append({ status: 'sending', attempt, at: now })`（**先落盘再发**，保证崩溃可判）。
2. `const notification = buildOutboundNotification({...})`（含截断与深链）。
3. `const result = await Promise.race([channel.send(notification), timeout(policy.sendTimeoutSeconds + 5s → { ok:false, errorClass:'unknown' }), ...])`；`send` 抛异常也在这里 catch → `{ ok:false, errorClass:'unknown', error: message }`。
4. 依据结果 append `sent` 或 `failed`（按 §5.8 决定 `final`/`nextAttemptAt`/`duplicateRisk`）；错误消息截断到 `errorMessageMaxChars`。
5. `inFlight.delete(key)`（finally）。
6. 任何未预期异常：`log('notification send crashed', ...)` 后吞掉——绝不向 actor/HTTP 传播（AC-16、AC-31）。

- 看门狗：即使 provider 的 `send()` 永不 settle，也会在 `sendTimeoutSeconds + 5s` 后落 `unknown`（记 `duplicateRisk`），该 `deliveryKey` 不再被阻塞（AC-31 的「永不返回的 fake 通道」）。
- 并发：每轮最多 4 个在途发送；不同 `deliveryKey` 互不阻塞（AC-26）。
- 定时器回调与 `wake()` 都用同一把异步互斥（`evaluating: boolean`）：评估进行中时把「需要再评估」记为 `pendingReeval = true`，本轮结束后再跑一轮。

#### 5.9.3 启动对账

`NotificationService.initialize()`：

1. `store.load()`（读 `deliveries.jsonl`）。
2. `const fixed = await store.finalizeInterrupted(now)`：任何折叠后仍为 `sending` 的 key → append `failed`（`errorClass: 'unknown'`、`duplicateRisk: true`、`final: true`、`errorMessage: '服务在发送过程中重启，结果未知（可能已送达）'`）。这满足 TR-2/NFR-8（AC-28/29 的基础）。
3. `state = await store.loadState()`（缺失/损坏 → 空 + 日志）。
4. 若 `config.enabled`：立即 `evaluate()` 一次（完成补发/去重/resolved 标记），随后启动 `setInterval(evaluate, policy.evaluationIntervalSeconds * 1000)`；否则不启动定时器（等保存设置时 `applyConfig()` 再起）。
5. `log('notifications reconciled', { interruptedSending: fixed, pending: ..., sent: ..., skipped: ..., resolved: ... })`。

**重启语义对照**

| 重启前状态 | 重启后 |
|---|---|
| 事项仍成立、无 `sent`、无终态失败（`pending` / 无记录） | 进入投递并最终 `sent`（AC-28） |
| 已 `sent` | 不再发送（AC-29） |
| 记录存在但事项已不在 attention | 标 `resolved`（`sent`）或 `skipped`（未发送） |
| `sending` 中断 | 转 `failed(unknown, duplicateRisk, final)`，不自动重发（AC-24 语义） |
| `failed(final=true)` | 保持不变，不重试 |

### 5.10 设置解析、校验、掩码与合并（`settings.ts`，NEW）

#### 5.10.1 解析与隔离

- `parseNotificationsConfig(raw)`：`notificationsConfigSchema.safeParse(raw ?? {})`；成功 → 规范化（trim `publicBaseUrl`、去尾 `/`）；失败 → 默认值 + `problems: string[]`。
- 凭证**只**从 `channels[].credentials` 读取；发送时 provider 只拿到该通道的 `credentials`，**永不**读 `environment`（AC-18）。`environment` 的语义与用途不变（`project-actor.ts` L2424 / L2506 / L2563），不写入任何通知内容。

#### 5.10.2 保存校验与合并

```ts
export interface NotificationsSettingsContext {
  registry: NotificationChannelRegistry;
  current: NotificationsConfig;     // 当前已保存（服务端真值）
  log?: (message: string, details?: Record<string, unknown>) => void;
}

/** 校验入参并按「掩码占位符保留原值」合并凭证；非法抛 AppError('bad_request')。 */
export function validateAndMergeNotificationsSettings(
  input: NotificationSettingsUpdate,
  ctx: NotificationsSettingsContext,
): NotificationsConfig;
```

校验顺序（任何一步失败 → `AppError('bad_request', message, { channelId?, issues })`，**不写盘**，其它通道保持原样 → AC-20）：

1. `publicBaseUrl`：空串允许；非空必须 `http:`/`https:` 且可被 `new URL()` 解析 → 否则 `publicBaseUrl 必须是 http:// 或 https:// 开头的 URL`。
2. `channels[].id`：去重（重复 → `通道 id 重复：xxx`）；由 schema 的 regex 兜底格式。
3. 每个通道：`provider = registry.get(kind)`；不存在 → `不支持的通道类型：${kind}`。
4. `credentials` 掩码合并（**按 `provider.secretFields` 显式处理，不用正则**）：
   - 对每个 secret 字段 `k`：入参值 `=== ENV_SECRET_MASK` → 取 `current` 中**同 `channel.id`** 的 `credentials[k]`；没有则 `bad_request`（`通道 ${id} 的 ${k} 处于掩码状态，请输入真实值`）。
   - 其它键：按入参原值。
   - 注意：若用户改了通道 `id`（等于新增通道），无法继承掩码 → 必须重新输入（错误信息说明）。
5. `provider.configSchema.safeParse(config)` 与 `provider.credentialsSchema.safeParse(credentials)`：失败 → 汇总可读问题（`字段 ${path.join('.')}：${issue.message}`）。
6. `provider.validateConfig({ config, credentials })`：返回问题列表 → 非空则 `bad_request`（如 `端口 465 需要 secure=true（Implicit TLS）`）。
7. 通过后返回规范化后的 `NotificationsConfig`（`policy` 沿用 `current.policy`；本次保存不改 policy —— policy 只在 `config.yaml` 手改 **[确认 Q-8]**）。

保存流程（`service.ts`）：

```ts
async updateNotificationSettings(input: NotificationSettingsUpdate): Promise<NotificationSettingsView> {
  const next = this.notifications.validate(input);            // 可能抛 AppError
  await saveNotificationsSettings(this.appDataDir, next);     // patchConfigFile，只改 notifications 段 + chmod 0600
  this.options.config.notifications = next;                   // 内存生效（无需重启）
  this.notifications.applyConfig();                           // 重建通道实例 + 起/停定时器
  this.options.emitSse({ type: 'notifications.changed', at: new Date().toISOString() });
  return this.notifications.getSettingsView();
}
```

> 先校验 → 再落盘 → 再改内存；写盘失败不会让内存与文件不一致（写盘失败抛错，内存未改）。

#### 5.10.3 视图与掩码

```ts
export function buildNotificationSettingsView(
  config: NotificationsConfig,
  problems: string[],
  registry: NotificationChannelRegistry,
  lastReconciledAt: string | null,
): NotificationSettingsView;
```

- `credentials` 视图：只返回已保存的键；`provider.secretFields` 中的键 → 有值则 `ENV_SECRET_MASK`，无值则 `''`；非 secret 键原样。
- 每个通道 `problems`：未知 kind / schema 问题 / `validateConfig` 问题（让 Settings 能显示「配置有误」而不必等到发送失败）。
- `active = config.enabled && channels.some(c => c.enabled && problems 为空)`。
- `providers` 列出 `registry.list()` 的描述符（供「添加通道」选择 kind 与渲染字段）。

#### 5.10.4 掩码合并示例（AC-17）

```http
PUT /api/notifications/settings
{ "enabled": true, "publicBaseUrl": "https://brook.example.com",
  "channels": [ { "id": "owner-qq-email", "kind": "qq-email", "enabled": true,
      "config": { "host": "smtp.qq.com", "port": 465, "secure": true, "user": "owner@qq.com" },
      "credentials": { "authCode": "********" } } ] }
```
→ 服务端保留原 `authCode`；响应里仍是 `"authCode": "********"`（AC-17、AC-38）。

### 5.11 `qq-email` provider（`apps/server/src/notification-channels/qq-email.ts`，NEW）

#### 5.11.1 配置与凭证 schema

```ts
export const QQ_EMAIL_DEFAULTS = {
  host: 'smtp.qq.com',
  port: 465,
  secure: true,
  maxBodyChars: 1000,
  subjectMaxChars: 200,
} as const;

const qqEmailConfigSchema = z.object({
  host: z.string().trim().min(1).default(QQ_EMAIL_DEFAULTS.host),
  port: z.number().int().min(1).max(65535).default(QQ_EMAIL_DEFAULTS.port),
  secure: z.boolean().default(QQ_EMAIL_DEFAULTS.secure),
  user: z.string().trim().min(3),                     // QQ 邮箱地址
  from: z.string().trim().min(1).optional(),          // 省略 = user
  to: z.string().trim().min(1).optional(),            // 省略 = user
});

const qqEmailCredentialsSchema = z.object({
  authCode: z.string().trim().min(1),                 // QQ 邮箱授权码（不是 QQ 密码）
});

export const qqEmailProvider: NotificationChannelProvider = {
  kind: 'qq-email',
  displayName: 'QQ 邮箱',
  capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 },
  configSchema: qqEmailConfigSchema,
  credentialsSchema: qqEmailCredentialsSchema,
  secretFields: ['authCode'],
  configFields: [
    { key: 'host', label: 'SMTP host', type: 'text', placeholder: 'smtp.qq.com' },
    { key: 'port', label: '端口', type: 'number', placeholder: '465' },
    { key: 'secure', label: 'Implicit TLS（465 → 开）', type: 'boolean' },
    { key: 'user', label: 'QQ 邮箱地址', type: 'text', placeholder: 'owner@qq.com' },
    { key: 'from', label: '发件人（留空 = QQ 邮箱地址）', type: 'text' },
    { key: 'to', label: '收件人（留空 = QQ 邮箱地址）', type: 'text' },
  ],
  credentialFields: [
    { key: 'authCode', label: '授权码', type: 'password', secret: true,
      help: 'QQ 邮箱设置中生成的授权码，不是 QQ 登录密码' },
  ],
  validateConfig,
  createChannel,
};
```

> `maxBodyChars` 取 1000（PRD FR-8 建议的邮件默认值）；`subjectMaxChars` 200 为 provider 内部常量。

#### 5.11.2 `validateConfig`（纯本地，不联网）

| 规则 | 问题文案 |
|---|---|
| `port === 465 && secure !== true` | `端口 465 需要 secure=true（Implicit TLS）` |
| `port === 587 && secure !== false` | `端口 587 需要 secure=false（STARTTLS）` |
| `authCode` 缺失/空白 | `缺少授权码：请在 QQ 邮箱设置中生成 16 位授权码（不是 QQ 登录密码）` |
| `user` / `from` / `to` 不是邮箱格式 | ``user` / `from` / `to` 必须是邮箱地址` |
| `host` 空 | `缺少 SMTP host` |
| `to` 含多个地址 | P0 只支持单收件人（`to` 为单个邮箱地址），多地址列为 P1 |

- 其它端口：不强制 `secure`，由用户按服务端能力选择（不阻塞）。
- 校验在**保存时**（§5.10.2 第 6 步）与**设置视图**（problems）都会跑 → 保存失败不发任何网络请求（AC-22）。

#### 5.11.3 发送与错误分类

```ts
function createChannel(input: {
  channelId: string; config: unknown; credentials: unknown; timeoutMs: number;
}): NotificationChannel;   // 解析 config/credentials → 闭包返回 { kind, capabilities, validate, send, test }
```

发送要点：

- 依赖 `nodemailer.createTransport({ host, port, secure, auth: { user, pass: authCode }, connectionTimeout, greetingTimeout, socketTimeout })`（超时取 `policy.sendTimeoutSeconds`）；每次 `send` 用 `transport.sendMail(...)` 后 `transport.close()`（不入池）。`from` = `config.from ?? user`，`to` = `config.to ?? user`。
- 主题：`[Brook] ${projectName} · ${kindLabel} · ${agentTitle}`（整体按 `subjectMaxChars` 截断；只含白名单字段）。
- 正文：纯文本（无 HTML/附件/图片/tracking）：

```text
{summary}

项目：{projectName}
节点：{agentTitle}
类型：{kindLabel}
轮次：{round}
处理：{link}                       ← 仅当 link 存在
（未配置 publicBaseUrl，通知中不含深链；请打开 Brook 查看。）  ← 仅当 link 不存在
时间：{createdAt}

这是单向通知，请到 Brook 中处理；直接回复本邮件不会被处理。
```

- `test()`：`sendMail` 固定主题/正文（`[Brook] 测试通知` + 时间 + 「这是一封来自 Brook 设置页的测试通知」），不读任何项目数据。
- 错误 → `SendResult.errorClass` 映射（**实现时以 nodemailer 实际错误对象核实**，当前按 `artifacts/sources.md` [31] 的 README 语义设计）：

| 场景 | 识别信号（nodemailer 错误对象，待实现时核实） | `errorClass` | 是否重试 |
|---|---|---|---|
| 认证失败 / 授权码错 | `code === 'EAUTH'`（`responseCode` 535） | `fatal_config` | 否（AC-23） |
| 配置缺失 / 端口加密不匹配 | 保存时 `validateConfig` 拦截 | — | 不进入发送 |
| DNS 失败 / 主机不存在 | `code === 'EDNS'` 或 `errno` 为 `ENOTFOUND` / `EAI_AGAIN` | `retryable` | 是 |
| 连接被拒 | `code === 'ECONNECTION'` / `errno === 'ECONNREFUSED'` | `retryable` | 是 |
| TLS 握手失败 | `code === 'ESOCKET'` 且连接阶段（未进入 DATA） | `retryable` | 是（PRD §3.7） |
| SMTP 4xx 临时错误 | `responseCode` 421 / 450 / 451 / 452 | `retryable` | 是 |
| 收件人被拒 | `code === 'EENVELOPE'` 且 `responseCode` 550 / 551 / 553 | `fatal_recipient` | 否 |
| 其他 5xx 永久拒绝 | `responseCode` 552 / 554 / 其它 5xx | `fatal_config` **[确认 Q-6]** | 否 |
| 超时 / 连接中断 | `code === 'ETIMEDOUT'` / `ECONNRESET` / socket closed（无法确认是否已送达） | `unknown` | 否 + `duplicateRisk`（AC-24） |
| 未识别异常 | 兜底 | `unknown` | 否 |

- `error` 文案只由 `code` / `responseCode` / `response`（服务端返回，不含密码）拼装并**脱敏**（若文本中意外出现 `authCode` 或 `user` 的值则替换为 `***`）；dispatcher 再截断到 `errorMessageMaxChars`。
- `fatal_config` 时在 `error` 附加可读提示：`检查授权码（不是 QQ 密码）、确认 QQ 邮箱已开启 SMTP 服务、端口与加密方式匹配`。
- 明确不做：不处理回信、不解析回复、不建入站监听（非目标）。

#### 5.11.4 测试方式（禁止真实外发）

- `createChannel` 通过内部可选工厂构造 transporter（`createTransport` 可注入）；生产用 `nodemailer.createTransport`。
- 单测 A：注入 stub transporter，验证 `host/port/secure/auth.user/auth.pass/from/to/subject` 与正文白名单、错误码映射（AC-21、AC-23、AC-24、AC-33、AC-35）。
- 单测 B：在本机 `127.0.0.1` 起一个极简 TCP stub SMTP（`net.createServer`，应答 220/250/354/235/221 或按脚本返回 535/550/421），验证真实 nodemailer 连接参数与 Implicit TLS 选择（465 + `secure:true` 换成 stub 端口接收，`secure` 语义用读取 transporter options 断言）——不连外网。

### 5.12 服务层与进程集成

#### 5.12.1 `ProductService` 变更

```ts
// packages/core/src/service.ts
export interface ProductServiceOptions {
  ...;
  /** 通知通道 provider（server 层注入 qq-email；测试注入 fake）。缺省 = 无可用 provider。 */
  notificationChannelProviders?: NotificationChannelProvider[];
}

export class ProductService {
  readonly notifications: NotificationService;
  ...
  // 新增（供 app.ts 调用）
  getNotificationSettings(): NotificationSettingsView;
  async updateNotificationSettings(input: NotificationSettingsUpdate): Promise<NotificationSettingsView>;
  listNotificationDeliveries(limit?: number): NotificationDeliveryView[];
  async sendNotificationTest(channelId: string): Promise<NotificationTestResult>;
  /** 仅内部/测试（§9.4.3）：立即评估一次并等待本轮发送完成；不暴露 HTTP 路由。 */
  async runNotificationEvaluationNow(): Promise<void>;
}
```

- `notifications` 构造注入：`getConfig: () => ({ config: this.currentNotifications, problems: this.currentProblems })`；`listProjects: () => [...this.actors.entries()].map(([projectId, actor]) => ({ snapshot: actor.getSnapshot(), graph: this.workflowGraph(actor.getSnapshot()), isCoordinatorPending: (agentId) => this.scheduler.hasPendingCoordinator(projectId, agentId) }))`。
  - `this.currentNotifications` / `this.currentProblems` 是 `ProductService` 的私有字段，取值 = `parseNotificationsConfig(options.config.notifications)` 的结果；构造时解析一次，`updateNotificationSettings` 成功写盘后整体替换（不再重复解析）。
  - 项目 id 取 `this.actors` 的 Map key（`service.ts` L338；`loadProjectActor` 以 `expectedId` 入表），不需要给 `ProjectActor` 新增 getter（现有只有 `getProjectDir()`，L1547）。
  - 已删除项目的 actor 不在 `this.actors`，自然不再进入派生（配合 §5.12.4）。
- `loadProjectActor`（L814）创建 actor 时加 `onCommit: () => this.notifications.wake()`（`wake()` 自己 try/catch，**同步返回**，不阻塞 `afterCommit`）。
- `initialize`（L402）：在加载完所有 actor 之后调用 `await this.notifications.initialize()`（内部吞掉异常并 log，不让服务启动失败）。
- `startScheduling`（L426）：不变（通知定时器与调度器独立）。
- `shutdown`（L430）：`await this.notifications.shutdown()`（停定时器、限时等待在途发送、不再写新记录）。
- `deleteProject`（L1768）：`this.actors.delete(projectId)` 之后 `await this.notifications.onProjectDeleted(projectId).catch(log)`。

#### 5.12.2 `ProjectActor` 变更

```ts
// packages/core/src/project-actor.ts
export interface ProjectActorOptions {
  ...;
  /** 每次命令提交并广播之后调用（只做唤醒提示，不得抛错、不得阻塞）。 */
  onCommit?: (projectId: string) => void;
}
```

- `afterCommit`（L1423）末尾：`try { this.options.onCommit?.(projectId); } catch (err) { this.options.log?.(...) }`（异常吞掉，不能影响提交）。
- `enqueueCoordinatorIfEligible`（L1481）与 `prepareCoordinatorAttempt`（L3025）改为调用 `coordinatorCanStartAttempt(...)`（§5.4.3）；条件逐条等价，**不改任何现有行为**（现有测试必须通过）。

#### 5.12.3 `AttemptScheduler` 变更

```ts
// packages/core/src/scheduler.ts
/** true = 该 agent 的 coordinator job 已入队、排队中或正在运行（覆盖出队到落库的窗口）。 */
hasPendingCoordinator(projectId: string, agentId: string): boolean;
```

实现：除现有 `queued`（L87）外，维护 `pendingCoordinators: Set<string>`（key `${projectId}:coordinator:${agentId}`），`enqueueCoordinator` 加入、`pump` 启动的 job 在 `finally` 才移除；`stopProject` / `stop` 清理对应 key。不改现有 `queued` 的去重语义。

#### 5.12.4 删除项目后的收敛

`NotificationService.onProjectDeleted(projectId)`：
- 若通知层未启用/无记录：直接 return（不建目录）。
- 遍历折叠记录，仅处理 `projectId` 匹配的行：
  - `pending` 或 `failed(final=false)` → append `skipped`（AC-32「未发送事项不再投递，记 `skipped`」；同时停止后续重试）。
  - `sending`（仅当该 key 仍在 `inFlight` 中，说明删除与发送并发）→ 不追加 `skipped`，以该次发送的结果为准（`sent` / `failed`）；若 `inFlight` 里没有（理论上只会是崩溃残留，已在启动对账修正为 `unknown`）→ append `skipped`。
  - `sent` → 保留为历史，不改；`failed(final=true)` / `skipped` / `resolved` → 不动。
- 删除该项目的 `observedAt` 项（若过滤后集合变化 → 写一次 `state.json`）。

### 5.13 HTTP API（`apps/server/src/app.ts` + `notification-settings.ts`，MOD/NEW）

沿用现有风格：`app.get/put/post` + `@brook/contracts` 的 zod schema `parse`（ZodError 由全局 error handler 转 `bad_request`，`app.ts` L174–204）+ `AppError`。

| 方法与路径 | 语义 | 成功响应 |
|---|---|---|
| `GET /api/notifications/settings` | 读取设置视图（凭证掩码 + 各通道 `capabilities` + `providers` + `problems` + `lastReconciledAt`） | `NotificationSettingsView` |
| `PUT /api/notifications/settings` | 保存设置（校验 + 掩码合并 + 立即生效） | `NotificationSettingsView`（同 GET） |
| `GET /api/notifications/deliveries?limit=50` | 最近投递（只元数据；`limit` 默认 50，范围 1–200） | `{ deliveries: NotificationDeliveryView[] }` |
| `POST /api/notifications/channels/:id/test` | 对某通道发测试通知（走 `channel.test()`，**不写入 `deliveries.jsonl`**、不影响去重） | `NotificationTestResult` |

示例：

```http
GET /api/notifications/settings
200
{
  "enabled": false,
  "publicBaseUrl": "",
  "active": false,
  "channels": [
    { "id": "owner-qq-email", "kind": "qq-email", "displayName": "QQ 邮箱", "enabled": false,
      "config": { "host": "smtp.qq.com", "port": 465, "secure": true, "user": "owner@qq.com" },
      "credentials": { "authCode": "********" },
      "capabilities": { "supportsUpdate": false, "supportsActions": false, "maxBodyChars": 1000 },
      "fields": [ ... ], "problems": [] }
  ],
  "providers": [
    { "kind": "qq-email", "displayName": "QQ 邮箱",
      "capabilities": { "supportsUpdate": false, "supportsActions": false, "maxBodyChars": 1000 },
      "configFields": [ ... ], "credentialFields": [ ... ] }
  ],
  "policy": { "evaluationIntervalSeconds": 5, "waitingDebounceSeconds": 60, "maxRetries": 3,
              "retryBaseDelaySeconds": 30, "retryMaxDelaySeconds": 600, "sendTimeoutSeconds": 30,
              "summaryMaxChars": 500, "subjectMaxChars": 200, "errorMessageMaxChars": 200 },
  "lastReconciledAt": "2027-01-01T00:00:01.234Z",
  "problems": []
}
```

```http
PUT /api/notifications/settings     （请求体同 §5.10.4）
400
{ "error": { "code": "bad_request",
    "message": "通道 owner-qq-email：端口 465 需要 secure=true（Implicit TLS）",
    "details": { "channelId": "owner-qq-email",
                 "issues": ["端口 465 需要 secure=true（Implicit TLS）"] } } }
```

```http
GET /api/notifications/deliveries?limit=50
200
{ "deliveries": [
  { "at": "2027-01-01T00:00:06.200Z",
    "deliveryKey": "prj1:intake:question:q1:owner-qq-email",
    "itemId": "prj1:intake:question:q1", "channelId": "owner-qq-email",
    "kind": "agent_question", "projectId": "prj1", "projectName": "Payments PRD",
    "agentId": "intake", "agentTitle": "Intake", "round": 1,
    "status": "sent", "attempt": 1, "externalId": "<250-...>" }
] }
```

```http
POST /api/notifications/channels/owner-qq-email/test
200
{ "ok": false, "errorClass": "fatal_config",
  "message": "EAUTH 535 ... 检查授权码（不是 QQ 密码）、确认 QQ 邮箱已开启 SMTP 服务、端口与加密方式匹配",
  "at": "2027-01-01T00:05:00.000Z" }
```

错误约定：

| 情况 | 响应 |
|---|---|
| 未知通道 `:id` | `404` `{ error: { code: 'not_found', message: 'notification channel not found: xxx' } }` |
| `limit` 非 1–200 整数 | `400` `bad_request`（可读消息） |
| 通道配置存在 `problems` 时点测试 | `200` + `{ ok: false, errorClass: 'fatal_config', message: problems.join('；'), at }`（页面可读显示，AC-39） |
| 总开关关闭时点测试 | 允许（配置有效即试发）；**不**改开关状态 |

> 测试通知不写 `deliveries.jsonl`（不污染「最近投递」与去重），仅在服务日志记一条元数据（`channelId`、`ok`、`errorClass`）。

### 5.14 Settings UI

#### 5.14.1 hooks（`apps/web/src/hooks.ts`，MOD）

```ts
export function useNotificationSettings(): UseQueryResult<NotificationSettingsView>;
export function useNotificationDeliveries(limit = 50): UseQueryResult<{ deliveries: NotificationDeliveryView[] }>;
export function useUpdateNotificationSettings(): UseMutationResult<NotificationSettingsView, ApiClientError, NotificationSettingsUpdate>;
export function useTestNotification(): UseMutationResult<NotificationTestResult, ApiClientError, string>;  // 参数 channelId
```

- `queryKey`：`['notification-settings']`、`['notification-deliveries', limit]`。
- 保存/测试成功后 `invalidateQueries(['notification-settings'])`、`['notification-deliveries', 50]`；`notifications.changed` 的 SSE 事件会触发 `useGlobalStream` 的全量 invalidate（`hooks.ts` L440）。

#### 5.14.2 `NotificationsCard`（`apps/web/src/notifications-card.tsx`，NEW）

位置：`SettingsPage.tsx` 中 Environment variables 卡片（L810）与 System 卡片（L877）之间：`<NotificationsCard />`。

| 区块 | 内容 | 对应 AC |
|---|---|---|
| 头部 | `<h2>Notifications</h2>` + 状态 `pill`：`已关闭` / `未配置可用通道` / `已启用`（由 `enabled` 与 `active` 推导） | AC-37 |
| 总开关 | 复选框 `Enable notifications`（保存前不生效） | AC-41 |
| `publicBaseUrl` | 输入框 + 提示 `未配置 publicBaseUrl 时通知中不含深链`；非法 URL 时保存报错并 `ErrorBanner` 显示 | AC-19 |
| 通道列表 | 每通道：`id`（只读文本或输入）、`kind`（`displayName`）、启用开关、按 `fields` 动态渲染的配置字段（`text`/`number`/`boolean`/`password`）、`problems` 列表（红字）、`发送测试通知` 按钮、`删除` 按钮；列表底部 `添加通道`（按 `providers` 选择 kind，生成默认 `config`） | AC-38、AC-39 |
| 凭证输入 | `type="password"`；初值为 `********`（`ENV_SECRET_MASK`）；说明 `已设置，保持不变`；提交时若未改动则原样提交掩码占位符（服务端保留原值） | AC-17、AC-38 |
| 测试结果 | 按钮下方内联结果：`成功 · {时间}` 或 `失败（{errorClass}）· {message}`；`fatal_config` 额外提示 `检查授权码（不是 QQ 密码）` | AC-39 |
| 保存 | `Save notifications`（primary）；`Discard changes`（重新拉取）；沿用 `ErrorBanner` / `InfoBanner` | AC-41 |
| 最近投递 | 表格（默认 50 条，`Refresh` 按钮）：时间、通道、事项（`kind` 标签 + `projectName` · `agentTitle` · `round`）、结果（`sent`/`failed`/`skipped`/`resolved`/`pending`/`sending`）、错误分类、尝试次数、失败原因（截断显示，`title` 悬停完整）；**不显示正文**；空状态 `暂无投递记录` | AC-40 |
| 未启用状态 | 未启用时仍可配置与测试；上方显示 `通知当前未启用：保存并打开总开关后才会发送`（无报错） | AC-37 |

版本范围文案（L980）改为（FR-10）：

> `External notifications are off by default and, once a channel (e.g. QQ email) is configured, send one-way alerts with a deep link back to Brook; actions always happen in Brook.`

#### 5.14.3 空状态/错误状态

- 读取失败：沿用 `ErrorBanner`（`errorMessage(err)`，`apps/web/src/api.ts` L37）。
- `settings.problems` 非空（config 损坏）：顶部 `ErrorBanner` 显示问题列表，表单按默认值禁用保存以外的操作（保存可覆盖修复）。
- `providers` 为空（未注册任何 provider）：添加通道按钮禁用 + 提示 `没有可用的通知通道类型`。

### 5.15 错误处理总表

| 场景 | 处理 | 记录/可见性 |
|---|---|---|
| `config.yaml` 的 `notifications` 损坏 | `parseNotificationsConfig` → 停用 + `problems` | 设置视图 `problems` + 服务日志；不阻塞启动（AC-10 兼容） |
| 保存设置校验失败（未知 kind / 缺字段 / 端口不匹配 / 非法 URL / id 重复 / 掩码占位无原值） | `AppError('bad_request', ..., { channelId?, issues })` → 400 | UI `ErrorBanner`；**不写盘**（AC-20、AC-22） |
| 测试通知：未知通道 id | `AppError('not_found')` → 404 | UI 提示（AC-39） |
| 测试通知：配置有问题 | 200 + `{ ok:false, errorClass:'fatal_config', message }` | UI 内联显示 |
| `send` 返回 `retryable` | `failed(final=false, nextAttemptAt)` + 退避 | Settings 最近投递（attempt 递增）（AC-15） |
| 达重试上限 | `failed(final=true)` | 同上（AC-27） |
| `fatal_config` / `fatal_recipient` | `failed(final=true)`，不重试 | Settings 显示分类 + 原因（含「检查授权码」提示）（AC-14、AC-23） |
| `unknown`（超时/中断） | `failed(final=true, duplicateRisk=true)` | Settings 标注「结果未知，可能已送达」（AC-24） |
| `send` 抛异常 / 永不返回 | 捕获；看门狗超时 → `unknown`；不影响其它 item/通道，不外抛 | 服务日志 + 投递记录（AC-16、AC-31） |
| `deliveries.jsonl` 有坏行 | 跳过并计数，日志 `notifications delivered lines skipped` | 服务日志 |
| `state.json` 缺失/损坏 | 视为空 + 日志；`waiting_for_worker` 重新计时 | 服务日志 |
| `deliveries.jsonl` 不存在 | 视为空（首次写入时创建目录） | — |
| 评估/发送内部异常 | `log` + 吞掉，不影响 actor / HTTP / 下轮评估 | 服务日志（`log('notification ...')`） |
| 项目删除时收敛失败 | `log` + 吞掉（不影响删除结果） | 服务日志 |

### 5.16 配置项与默认值

| 项 | 默认 | 范围 | 位置 | 说明 |
|---|---|---|---|---|
| `notifications.enabled` | `false` | bool | `config.yaml` + Settings | 应用级总开关（AC-10、AC-41） |
| `notifications.publicBaseUrl` | `""` | URL 或空 | 同上 | 空 = 无深链（AC-19） |
| `channels[].id` | — | `[A-Za-z0-9][A-Za-z0-9._-]*`，≤100 | 同上 | 唯一（AC-20） |
| `channels[].kind` | — | 已注册 provider | 同上 | P0 只有 `qq-email` |
| `channels[].enabled` | `false` | bool | 同上 | 通道级开关 |
| `policy.evaluationIntervalSeconds` | `5` | (0, 3600] | 同上（P0 只手改） **[确认 Q-8]** | 定时兜底周期（NFR-1） |
| `policy.waitingDebounceSeconds` | `60` | [0, 86400] | 同上 | `waiting_for_worker` 去抖（AC-4） |
| `policy.maxRetries` | `3` | 0–10 | 同上 | 初始 1 次 + 最多 3 次重试（AC-15、AC-27） |
| `policy.retryBaseDelaySeconds` | `30` | (0, 3600] | 同上 | 退避基准 |
| `policy.retryMaxDelaySeconds` | `600` | (0, 86400] | 同上 | 退避上限 |
| `policy.sendTimeoutSeconds` | `30` | (0, 300] | 同上 | 看门狗 = 该值 + 5s |
| `policy.summaryMaxChars` | `500` | 50–2000 | 同上 | 摘要上限（AC-34） |
| `policy.subjectMaxChars` | `200` | 20–500 | 同上 | 主题上限 |
| `policy.errorMessageMaxChars` | `200` | 20–1000 | 同上 | 错误消息落盘截断 |
| `MAX_CONCURRENT_SENDS` | `4` | 常量 | `dispatcher.ts` | 每轮在途发送上限 |
| `wakeDebounceMs` | `200` | 常量 | `service.ts` / `dispatcher.ts` | commit 唤醒合并窗口 |
| `stopGraceMs` | `1000` | 常量 | `service.ts` | shutdown 等待在途发送上限 |
| `recentLimitDefault` | `50` | 1–200（API `limit`） | `notification-settings.ts` | 最近投递默认条数（AC-40） |
| QQ 邮箱默认 | `host=smtp.qq.com`、`port=465`、`secure=true` | 见 §5.11 | provider 默认值 | 465→secure=true、587→secure=false（AC-22） |

---

## 6. 关键流程

### 6.1 从状态变化到首次投递（`agent_question` 示例）

1. AI attempt 通过工具桥提出问题 → `ProjectActor.askQuestion`（`project-actor.ts`，`runCommand`）→ `progress/questions/<agentId>.json` 新增 `open` 问题；`agent.status=running`、`phase=awaiting_answer`。
2. `commit()` 写盘 + `progress/inbox/inbox.json`；`afterCommit` 广播 SSE（含 `inbox.changed`），调用 `enqueuePendingAi` / `enqueueCoordinatorsForEvents`（与本次无关），最后 `onCommit(projectId)` → `NotificationService.wake()`（200 ms 去抖，同步返回）。
3. 200 ms 后（或最迟 5 s 的定时器）`dispatcher.evaluate()`：
   - `enabled=true` 且有启用通道 → `deriveAttention()` 得到 `itemId = prj1:intake:question:q1`；
   - `deliveryKey = prj1:intake:question:q1:owner-qq-email`；折叠无记录 → append `pending(attempt=0)`；
   - 到期（无去抖）→ append `sending(attempt=1)`，`inFlight.add(key)`；
   - `buildOutboundNotification`（摘要截断、可选深链）→ `qqEmailProvider` 的 `channel.send()`（SMTP，45s 看门狗内）；
   - 成功 → append `sent(attempt=1, externalId)`；`inFlight.delete(key)`。
4. owner 在邮箱看到通知，点深链 `/projects/prj1/agents/intake` 回答。
5. `answerQuestion` 提交 → 问题 `answered` → 下一次 `evaluate()`：`itemsById` 无该 item → 折叠状态 `sent` → append `resolved(resolvedAt)`（AC-30 前半）。若回答发生在 `sending` 落地前，则折叠状态是 `pending` → append `skipped`，**从未调用** `channel.send`（AC-30 后半）。

### 6.2 失败重试与退避

1. `sending(attempt=1)` → `SendResult { ok:false, errorClass:'retryable', error:'ECONNECTION ...' }`。
2. `attempt(1) < 1 + maxRetries(3)` → append `failed(attempt=1, errorClass:'retryable', final:false, nextAttemptAt = at + 30s×jitter)`。
3. 每轮 `evaluate()` 读到 `nextAttemptAt > now` → 跳过；到点 → `sending(attempt=2)` → 结果同理，退避 60s → … 直到 `attempt=4` 失败 → `failed(attempt=4, final:true)`（不再自动重试，Settings 可见分类/次数/原因）（AC-15、AC-27）。
4. 若是 `fatal_config`/`fatal_recipient` → 首次即 `final:true`，无 `nextAttemptAt`（AC-14）。
5. 若是 `unknown` 或看门狗超时 → `failed(attempt=n, errorClass:'unknown', final:true, duplicateRisk:true)`，不重试（AC-24）。

### 6.3 服务重启对账

1. 进程启动 → `createService` → `ProductService.initialize()`：加载所有项目 actor（`ProjectActor.init()` 内部先做 journal 重放与 `agent_lost_on_restart` / `coordinator_lost_on_restart` 恢复）。
2. `NotificationService.initialize()`：`store.load()`；`finalizeInterrupted(now)` 把残留 `sending` 改成 `failed(unknown, duplicateRisk, final)`；`loadState()`；若 `enabled` → 立即 `evaluate()` 一次 + 起定时器。
3. 第一次 `evaluate()`：对每个仍成立的 item：无记录 / `pending` / `failed(final=false)` → 补发（AC-28）；已有 `sent` → 跳过（AC-29）；记录中已不成立的 → `resolved` / `skipped`。
4. `state.lastReconciledAt = now`；日志 `notifications reconciled {…}`。

### 6.4 事项解决与项目删除

| 变化 | 折叠状态 | 动作 |
|---|---|---|
| 问题被回答/关闭、评审已决定、已提交、节点被重试/通过 | `pending` / `failed(final=false)` | append `skipped`（不发送，停止重试）（AC-9、AC-30） |
| 同上 | `sent` | append `resolved`（不追发「已解决」邮件，`supportsUpdate=false`） |
| 同上 | `failed(final=true)` / `skipped` / `resolved` | 不动 |
| `deleteProject(projectId)`（`service.ts` L1768） | 该项目下 `pending` / `failed(final=false)` | `onProjectDeleted` → append `skipped`（AC-32） |
| 同上 | 该项目下 `sent` | 保留为历史，不改 |

### 6.5 保存通知设置与测试通知

1. Settings 卡片加载：`GET /api/notifications/settings` → 视图（凭证掩码、`providers`、`policy`、`problems`、`lastReconciledAt`）。
2. 打开总开关、填 `publicBaseUrl`、填通道并点 `保存` → `PUT /api/notifications/settings`：
   - `validateAndMergeNotificationsSettings`（掩码合并、provider schema、`validateConfig`）→ 通过 → `saveNotificationsSettings`（`patchConfigFile` + `chmod 0600`）→ 内存 config 更新 → `applyConfig()`（重建通道实例、起定时器）→ `emitSse(notifications.changed)` → `wake()`（把当前仍成立的既有事项立即投递一次，受去重约束）（AC-12、AC-41）。
   - 校验失败 → 400 + `details.issues`；**不写盘**，页面 `ErrorBanner` 显示原因，其它通道保持原样（AC-20）。
3. 关闭总开关并保存 → 内存 `enabled=false` → `applyConfig()` 停定时器；在途发送跑完即止，不再发起新的；重试不再继续；记录保留（AC-41 前半）。
4. `测试通知` → `POST /api/notifications/channels/:id/test` → 服务端 `provider` 实例 `test()`（受 `sendTimeoutSeconds + 5s` 看门狗保护）→ 返回 `{ ok, errorClass?, message?, at }`；不写 `deliveries.jsonl`。

### 6.6 `waiting_for_worker` 去抖

1. 节点 `activateAgent` 在 worker 不可用时 `setAgentPhase(ctx, agent, 'waiting_for_worker', 'worker_unavailable')`（`state-machine.ts`）；提交后 `onCommit` 唤醒。
2. 评估：命中 `waiting_for_worker` item（`…:waiting:${round}`）→ `observedAt[itemId]` 首次写入 `now`，append `pending(attempt=0)`（可见但未发）。
3. 若 60 s 内 worker 恢复 → 节点离开 `waiting_for_worker` → 下一次评估：item 不成立 → `pending` → `skipped`（不发送，无噪声）。
4. 若连续 60 s 稳定保持（每次评估都能看到、`observedAt` 不重置）→ 到期 → `sending` → `sent`。
5. 同一轮再次进入 `waiting_for_worker`：折叠为 `resolved` → 不再重发（§5.8.1，避免抖动轰炸）。

---

## 7. 备选方案与取舍

> 下表「外部参考」列是对 `artifacts/analysis.md` / `artifacts/sources.md` 的引用（编号 `[n]`），只说明行业实践与选型理由，**不是**本项目已有实现。

| 备选 | 做法 | 不选它的理由 | 外部参考 |
|---|---|---|---|
| A. 在状态迁移点内联发邮件 | 在 `failAgent` / 问题创建处直接调 SMTP | 阻塞 actor 串行命令（`runCommand` `enqueueSerial`），通道慢/失败会拖慢项目动作；无去重/对账；每加通道改核心 | outbox：状态提交后再异步投递 [26] |
| B. 用 SSE / 内存事件作为通知源 | 订阅 `inbox.changed` 后发信 | SSE 无缓冲/无重放（`sse.ts`），断线不补发、重启丢失；agent 不运行时（failed/waiting/review）也需要通知 | —（本项目代码事实，§3.3 S-6） |
| C. 独立网关 / MQ / 数据库 | 单独进程 + 消息队列 | 超出「单机 + 文件存储」范围与非目标；SPI 已为将来把同一接口搬到独立 gateway 预留（实现可替换） | 接口稳定、实现可换的分层思路 [5] |
| D. 只硬编码 QQ 邮箱单通道 | 在设置里直接写 SMTP 字段 | 业主明确要求「后续会增加更多通道、架构要解耦」；单通道硬编码会让每加一个通道都改 dispatcher 与设置 | 配置即数据、按通道实例单独存认证信息 [21]；能力协商 [22] |
| E. 挂在 agent hook / 工具 / prompt 里发通知 | 由模型或 agent 触发 | 没有 agent 运行时（failed / waiting / review）无法触发；「要不要通知」会变成模型输出，不可测、不可靠 | 通知属于产品/应用层决策，不应由 agent 拥有 [1][6][11] |
| F. 复用 `deriveOwnerPending` 作为通知源 | 直接拿它的输出 | 没有稳定 `itemId`（`OwnerPendingItem` 无 id），类型名与 Inbox 不同（`question_open`/`submit_required`），无法去重 | 稳定 id + 枚举是「需要人介入」对象的共识 [1][9][20][22] |
| G. 改 `buildInbox` 的 `agent_failed` 语义 | 让 Inbox 也等 coordinator 结束 | 改变现有 Inbox 行为、UI 与既有测试；通知层单独加条件更安全（不改 Inbox 契约） | —（本项目代码事实，§3.3 S-2） |
| H. 自写 SMTP 客户端（`net`/`tls`） | 不引入依赖，手写 SMTP 会话 | 要自己处理 EHLO/STARTTLS/隐式 TLS/AUTH/多行响应/错误码，成本与风险高；`nodemailer` 是事实标准且错误语义可查 | Nodemailer 文档（SMTP 语义、超时/取消无法证明未送达）[31]；RFC 8314（465 = Implicit TLS）[32] |
| I. 投递记录用「单文件每次重写 JSON」 | 一个 `deliveries.json` 全量覆盖 | 崩溃可能写坏整份历史；追加式 jsonl 天然只追加、可读、可删，折叠即可（符合「事件只追加」现有准则） | GitHub webhook 投递可见性（记录 + 重试历史）[30] |
| J. 投递记录放项目 `progress/` | 跟项目走 | 通知是应用级运行状态，不是项目事实；项目可复制/搬迁（`PRINCIPLES.md` §4.9），不应带走别人的通知状态 | —（项目准则） |
| K. 仅事件驱动（不轮询） | 只在 `afterCommit` 后评估 | 重启后没有 commit 事件、重试到期需要时间触发 → 会漏发 | at-least-once + 幂等 + 可重放 [27] |
| L. 仅定时轮询（不唤醒） | 每 5 s 扫一次 | 延迟固定 5 s 且无法立刻响应保存设置；唤醒 + 轮询组合兼顾及时性与兜底 | outbox 的「提交后立即投递 + 兜底扫描」[26] |
| M. 去重键只用 `itemId` | 一个事项全局只发一次 | 多通道扇出（PRD Q5 默认）需要每通道独立；且一个通道失败不应影响另一个 | 每通道独立配置 [21] |
| N. `unknown` 也自动重试 | 超时也重发 | SMTP 结果不确定时盲目重发会产生重复通知；宁少发不多发 | [31]（取消/超时不能证明对方未接收）；幂等键语义 [28] |
| O. 在 `Settings` 里做「邮件模板」配置 | 自定义正文/模板 | 增加泄露面与复杂度，违反「内容最小化」；白名单由服务端固定 | 最小高信号上下文 [3][25]；不得经通知索取/暴露敏感信息 [22] |

---

## 8. 兼容、迁移与回滚

### 8.1 兼容性

| 项 | 结论 |
|---|---|
| 旧 `config.yaml`（无 `notifications` 段） | `notifications` 为 `undefined` → `parseNotificationsConfig` 给默认值（`enabled=false`、`channels=[]`）→ 不报错（AC-10） |
| `app-config/v1` schema 版本 | 不变（新增可选段） |
| `inbox/v1`、`inboxItemKindSchema`、`InboxItem`、`buildInbox()`、`deriveOwnerPending()` | 不变（`waiting_for_worker` 只进 attention，PRD A-2） |
| `progress/events.jsonl` 的事件类型枚举 | **不新增**通知类事件（通知不是项目事实） |
| 现有 API / UI / 状态机 | 通知关闭（默认）时行为与现状完全一致；不新增必需部署参数 |
| `sseEventSchema` | 仅新增 `'notifications.changed'`；前端 `useGlobalStream` 不按 type 分支（全量 invalidate），向后兼容 |
| `environment` | 语义与用途不变；不用于通知凭证 |
| 现有测试 | `packages/core/test/projections.test.ts`、`apps/server/test/integration.test.ts` 等保持不变并通过（`coordinatorCanStartAttempt` 抽取为行为等价重构） |
| 依赖 | 新增 `nodemailer`（`apps/server`）；需实现时锁定 `pnpm-lock.yaml`；不新增服务/数据库 |
| 升级/降级 service.lock | 不涉及 |

### 8.2 迁移

- 无数据迁移。`<workspace-root>/notifications/` 目录与文件在**首次启用并产生记录**时创建。
- 通知设置初始为空（`channels: []`）；owner 在 Settings 里添加 QQ 邮箱通道并显式打开两级开关。
- 已通过旧版本跑的仓库不需要改动任何项目文件。

### 8.3 文档与范围声明（FR-10）

| 位置 | 现状写法（要点） | 改为 |
|---|---|---|
| `README.md` L121 | "there are no external notifications, reminders, or escalation" | 外部通知默认关闭，显式配置通道（如 QQ 邮箱）后启用；仅单向通知 + 深链；仍不做 reminders / escalation |
| `README.md` L1045 | "no notification or @mention subsystem" | 无 @mention / 群聊；外部通知是可选的单通道告警（见 PRD） |
| `README.md` L1216–1217 | 范围 "no ... external notifications" | 改为「外部通知默认关闭、显式配置后启用；仅单向 + 深链，无动作回传」 |
| `README.md` 文档索引（L39–45） | 无本 PRD | 新增 `docs/PRD-Owner-Notifications-*.md`（编号见 §11.2 Q-4）与 `docs/TECH-DESIGN-Owner-Notifications-*.md`（若归档） |
| `README.md` API overview | 无通知路由 | 加 4 条 `/api/notifications/*` 路由说明 |
| `docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md` | L65 / L121 / L332 / L479 / AC-14（L510）/ L537–538 的「不做外部通知」表述 | 保留历史版本语境；范围条目加注「P0 外部通知（默认关闭、单向 + 深链）见 `docs/PRD-Owner-Notifications-*.md`」 |
| `docs/PRD-Agent-User-Questions-v0.5.md` | L20 / L61 / L370 / AC-39（L399）/ L411 / L437 | 同上；强调「通知不等于回答、不改变等待语义」 |
| `docs/PRINCIPLES.md` L399 / L401（准则 04 当前边界） | 「没有外部通知/提醒/升级」「外部通知方向见 Draft 未实现」 | 改为「外部通知默认关闭，显式配置通道后可启用（P0 单向 + 深链）；仍无提醒/升级」；§3.1 文件地图补 `notifications/deliveries.jsonl`、`notifications/state.json` |
| `apps/web/src/pages/SettingsPage.tsx` L980 | "No realtime collaboration, mentions, or external notifications." | 见 §5.14.2 新文案 |
| `docs/RESEARCH-IM-Owner-Notifications.md` | Draft | 状态改为「P0 已进入 PRD/技术方案」（可选） |
| 新 PRD / 技术方案归档 | — | `docs/PRD-Owner-Notifications-<ver>.md`、`docs/TECH-DESIGN-Owner-Notifications-<ver>.md`（编号见 §11.2 Q-4） |

> 更新后表述必须同时保留仍未做的部分：多用户/权限、@mention、群聊、动作回传、提醒/升级/静默、数据库、入站回调；并明确「默认关闭」。

### 8.4 灰度与回滚

- **灰度 = 两级开关**：`notifications.enabled` + `channels[].enabled`；默认全关；保存即生效（无需重启，`service.ts` 内存 config 更新 + `applyConfig()`）。
- **部分回滚**：关闭总开关 → 新事项不投递、重试停止、在途发送最多到看门狗超时；历史记录保留可读。
- **代码回滚**：
  1. 关闭开关（优先）。
  2. 回退代码版本：`notifications` 段与 `notifications/` 目录对旧版本无影响（旧 `appConfigSchema.parse` 会忽略未知字段，不报错；旧版本不读该目录）。
  3. 可选：从 `config.yaml` 手工删除 `notifications` 段（含授权码，敏感）；可选删除 `<workspace-root>/notifications/`（**注意**：删除会导致下次启用时对当前仍成立的事项重新投递一次 —— 最坏重复一次，不丢项目事实）。
  4. 移除 `nodemailer` 依赖并更新 lockfile。
- **数据不可逆点**：无（通知文件可删、可重建；配置可重新填）。

---

## 9. 安全 / 性能 / 可观测性 / 测试策略

### 9.1 安全

| 风险 | 控制 | 验证 |
|---|---|---|
| 授权码进 `environment` 从而进 prompt / script / MCP env | 凭证只支持放 `channels[].credentials`；`notifications` 段没有引用 `environment` 的路径；保存时只读 `credentials` | AC-18 断言；代码审阅 |
| 授权码出现在 API / UI | 视图只返回掩码（`ENV_SECRET_MASK`）；`secretFields` 显式清单（不依赖 `isSecretKey` 正则，因为 `authCode` 不匹配） | AC-17、AC-38 |
| 授权码进日志 / 投递记录 / 通知正文 / 错误消息 | `deliveries.jsonl` 无正文字段；provider 组装 `error` 时脱敏（若出现 `authCode`/`user` 值替换 `***`）；dispatcher 只写 `errorClass` + 截断的 `errorMessage`；日志不打印 settings 原文 | AC-33、AC-36；provider 单测 |
| 通知内容泄露业务数据 | 白名单 7 字段 + 截断 500；provider 只拿 `OutboundNotification` | AC-33、AC-34、AC-35 |
| 配置文件权限 | 沿用 `patchConfigFile` 的 `chmod 0o600`（`packages/core/src/config.ts` L234） | 现有测试/手工 |
| 新增入站攻击面 | 不新增监听端口、不接收回调；HTTP 路由沿用本地 loopback 默认（`config.server.host=127.0.0.1`） | 路由清单 |
| 误发真实邮件 | 默认关闭；测试用 `fake`/stub SMTP；`sendNotificationTest` 需显式点击 | §9.4 |
| 多实例并发发送 | 单实例锁 `locks/service.lock` 已存在；同一 app-data 只一个 coordinator（`main.ts` 角色判断） | 现有机制 |
| 投递记录被删除造成重复 | 已在 D-12/§8.4 说明：最坏重复一次，不丢项目事实 | 文档 |

### 9.2 性能

- 派生成本：`O(项目数 × 节点数 + 开放问题数)`，与现有 `aggregateInbox` 同量级（NFR-9）。每轮 `evaluate()` 对每个 actor 调一次 `getSnapshot()`（深拷贝）——与现有 Inbox API 一致；默认 5 s 一轮 + commit 去抖 200 ms 合并。
- 评估在 `enabled=false` 时是 O(1) 返回（无快照、无 I/O）。
- 发送在独立异步路径，不进入 `runCommand` 串行链；`inFlight` 上限 4；看门狗上限 `sendTimeoutSeconds + 5s`（默认 35 s），不会长时间占用并发名额。
- 投递记录：追加式单行写入；内存折叠索引（`Map<deliveryKey, view>`）；`recent(limit)` 只在内存排序取前 N（默认 50），不重读文件。文件规模在 P0 场景（每事项每通道 ≤ 4 行）下非常小；清理/轮转列 P2（A-11）。
- `state.json` 在 `observedAt` 变化时写一次（`atomicWrite`），默认只在 `waiting_for_worker` 出现/消失时变化。
- 与 `appConfig.ai.concurrency` 无关（通知层不用 attempt 限额）。

### 9.3 可观测性

- **Settings 视图**：`enabled`、`active`、每通道 `problems`、`lastReconciledAt`、`policy`、`providers`。
- **最近投递**（`GET /api/notifications/deliveries`）：时间 / 通道 / 事项（`kind` + 项目名 + 节点标题 + round）/ 结果 / 错误分类 / 尝试次数 / 失败原因（截断）/ `duplicateRisk`；不返回正文。
- **服务日志**（元数据，不含正文/凭证）：`notifications reconciled { pending, sent, skipped, resolved, interruptedSending }`、`notification sent { deliveryKey, attempt, externalId }`、`notification failed { deliveryKey, attempt, errorClass }`、`notification settings saved { channelCount }`、`notification test { channelId, ok, errorClass }`、`notifications delivered lines skipped { count }`。
- **文件可直接查看**：`<workspace-root>/notifications/deliveries.jsonl`（每行一条 JSON，可读）、`state.json`。
- 符合 `docs/PRINCIPLES.md` §2（所有内容对用户可见）：没有只有内部才能解释的隐藏状态；凭证是「明确的例外」（§2.3），掩码显示。

### 9.4 测试策略（禁止真实外发）

#### 9.4.1 测试矩阵

| 文件 | 覆盖 AC | 要点 |
|---|---|---|
| `packages/core/test/notification-attention.test.ts`（NEW） | AC-1、2、3、4、5、6、7、8；AC-19（链接）；AC-33/34/35（渲染） | 纯函数：构造 `ProjectSnapshot` + `WorkflowGraphInfo` + `isCoordinatorPending` stub；断言 id、kind、排序；断言调用前后快照 deep-equal 且无 I/O；断言摘要长度 ≤ 上限且以 `…` 结尾；断言文本不含注入的哨兵值（`environment` 值、`records` 片段）|
| `packages/core/test/notification-dispatcher.test.ts`（NEW） | AC-9、10、11、12、13、14、15、16、25、26、27、28、29、30、32、36 | 直接实例化 `NotificationDispatcher`（注入 `now`/`random` + 临时目录 + `fake` provider）；场景：去重、多通道扇出、退避与上限、fatal 不重试、unknown 不重发、重启（新建 dispatcher 复用同一目录）补发/不重发、`sending` 残留 → unknown、解决/跳过、删除项目、记录行不含正文（断言 json 行键集合） |
| `packages/core/test/notification-settings.test.ts`（NEW） | AC-17、18、19、20（核心部分） | 掩码视图；掩码合并（保留原值/无原值报错）；未知 kind；端口/加密；非法 URL；重复 id；`parseNotificationsConfig` 容错 |
| `apps/server/test/notifications.test.ts`（NEW） | AC-10、11、12、13、17、18、19、20、25–32、37–41（后端） | `createService({ notificationChannelProviders: [fake] })` + `buildApp`；走 HTTP；AC-31 注入 `always throw` / `hang` 的 fake 通道，比较 owner 动作（answer/approve/retry）状态、事件序列与耗时；AC-32 删除项目；`PUT` 立即生效（AC-41） |
| `apps/server/test/qq-email-channel.test.ts`（NEW） | AC-21、22、23、24、33、35 | 注入 stub transporter + 本机 stub SMTP（`127.0.0.1` 临时端口）；断言连接参数、`465→secure=true`、错误映射、`test()`；断言正文/主题不含哨兵值 |
| `apps/web/test/notifications-card.test.tsx`（NEW，可选） | AC-37、38、39、40 | 未启用空态、掩码显示、测试结果展示、最近投递列表（无正文） |
| 文档断言（`grep` 脚本或单测） | AC-42 | 断言 `README.md` / `docs/PRD-*.md` / `docs/PRINCIPLES.md` / `SettingsPage.tsx` 中不再有绝对声明，且 README 索引含本 PRD |

#### 9.4.2 测试基础设施

- `fake` provider（§5.5.4）：记录 `sent` 列表、可脚本化返回 `SendResult` / 挂起 / 抛异常。
- QQ 邮箱：`qq-email-channel.test.ts` 通过 `createTransport` 注入 + 本机 stub SMTP（`net.createServer`）验证真实 nodemailer 路径；**任何测试不向外部网络建立连接**。
- 时间控制：dispatcher 单元测试注入 `now`/`random`；服务端集成测试用 `notifications.policy` 的小值（如 `evaluationIntervalSeconds: 0.05`、`waitingDebounceSeconds: 0`、`retryBaseDelaySeconds: 0.05`）或调用 `service.runNotificationEvaluationNow()`（见 §9.4.3）。
- 现有测试不改预期；`projections.test.ts` 保持通过（`buildInbox`/`deriveOwnerPending` 未改）。

#### 9.4.3 测试用的确定性入口

```ts
// packages/core/src/service.ts（仅内部/测试使用，不暴露 HTTP 路由）
async runNotificationEvaluationNow(): Promise<void>;   // 立即评估一次并等待本轮发送完成
```

> 生产代码不依赖它；集成测试用它避免依赖真实定时器。实现上等价于 `NotificationService.evaluateNow({ waitForSends: true })`。

#### 9.4.4 安全断言的具体做法（AC-33）

- 测试设置 `config.environment = { NOTIFY_LEAK_SENTINEL: 'SENTINEL_ENV_VALUE' }`，通道 `credentials.authCode = 'SENTINEL_AUTH_CODE'`，工作区 `records/rm.md` 含 `SENTINEL_RECORD_TEXT`，问题原文含哨兵；断言：
  - 渲染出的 `OutboundNotification.summary` 与邮件 subject/body 不含上述哨兵；
  - `deliveries.jsonl` 的每一行不含哨兵；
  - 问题原文超长时摘要 ≤ 500 且以 `…` 结尾。

---

## 10. 任务拆解

> 每项可独立交付（合入后现有测试通过）。批次 A（T1–T8）先让「默认关闭 + fake 通道」端到端跑通；批次 B（T9–T11）补 UI 与文档。与 PRD §8 里程碑对应：M0 = T1–T5；M1 = T2/T5 的完整规则；M2 = T8；M3 = T6/T7/T9；M4 = T10/T11。

| 任务 | 目标 | 涉及文件 | 依赖 | 验收点 |
|---|---|---|---|---|
| **T1** Contracts 与配置 schema | 新增通知 schema/类型；`appConfigSchema.notifications` 承载；`sseEventSchema` 增事件；`defaultNotificationsConfig`、`saveNotificationsSettings` | `packages/contracts/src/notifications.ts`（NEW）、`config.ts`、`api.ts`、`index.ts`；`packages/core/src/config.ts`、`notifications/settings.ts`（部分）、`index.ts` | — | 类型/单测通过；旧 config 加载得默认值；AC-10（配置层） |
| **T2** Attention 派生（纯函数） | `deriveAttention` + `coordinatorCanStartAttempt` 抽取 + `coordinatorAutoRecoveryPending` + 渲染/截断/深链 | `packages/core/src/notifications/attention.ts`、`render.ts`；`packages/core/src/coordinator.ts`；测试 `notification-attention.test.ts` | T1 | AC-1、2、3、4、5、6、7、8、19（渲染部分）、33、34、35；现有 `projections.test.ts` 通过 |
| **T3** SPI + 注册表 + fake provider | SPI 类型、注册表、`fake` provider | `packages/core/src/notifications/spi.ts`、`registry.ts`、`fake.ts`、`index.ts` | T1 | AC-13 的单测前置；core 无 provider 专有概念（审阅） |
| **T4** 投递记录存储 | `NotificationDeliveryStore`（jsonl 追加 + fold + 边界）+ `state.json` + `sending` 修正 | `packages/core/src/notifications/store.ts` | T1 | AC-36（记录不含敏感/正文）；坏行/缺失不阻塞 |
| **T5** Dispatcher 与 ProductService 接线 | 去重/状态机/退避/对账/跳过/解决/看门狗/并发上限；`ProjectActor.onCommit`；`scheduler.hasPendingCoordinator`；`initialize`/`shutdown`/`deleteProject` | `packages/core/src/notifications/dispatcher.ts`、`service.ts`；`packages/core/src/service.ts`、`project-actor.ts`、`scheduler.ts`；测试 `notification-dispatcher.test.ts` | T2、T3、T4 | AC-9、10、11、12、13、14、15、16、25、26、27、28、29、30、32、41（核心）；AC-31（单测级） |
| **T6** 设置解析/校验/掩码/视图 | `parseNotificationsConfig`、`validateAndMergeNotificationsSettings`、`buildNotificationSettingsView` | `packages/core/src/notifications/settings.ts`；测试 `notification-settings.test.ts` | T1、T3 | AC-17、18、19、20（核心部分） |
| **T7** HTTP API | 4 条路由 + 入参校验 + 服务方法 | `apps/server/src/notification-settings.ts`（NEW）；`apps/server/src/app.ts`、`bootstrap.ts`；测试 `apps/server/test/notifications.test.ts` | T5、T6 | AC-10–20、25–32、37–41（后端） |
| **T8** `qq-email` provider | nodemailer 集成、配置/凭证校验、错误映射、`test()` | `apps/server/src/notification-channels/qq-email.ts`（NEW）；`apps/server/package.json`；`bootstrap.ts`（注册）；测试 `qq-email-channel.test.ts` | T3、T6 | AC-21、22、23、24、33、35；测试不连外网 |
| **T9** Settings UI | Notifications 卡片、hooks、类型、版本范围文案 | `apps/web/src/notifications-card.tsx`（NEW）；`hooks.ts`、`types.ts`、`pages/SettingsPage.tsx`、`styles.css`（可选）；`apps/web/test/notifications-card.test.tsx`（可选） | T7、T8 | AC-37、38、39、40、41 的界面表现 |
| **T10** 安全与内容断言加固 | 哨兵断言（正文/记录/错误消息脱敏）、`errorMessage` 截断校验、provider 错误消息脱敏测试 | 测试文件（core/server）、`render.ts`、`qq-email.ts` 的脱敏函数 | T2、T5、T8 | AC-33、34、35、36 |
| **T11** 范围声明与文档 | README / PRD / PRINCIPLES / RESEARCH / README URL 索引与 API overview；归档新 PRD/技术方案 | `README.md`、`docs/*.md` | T9 | AC-42 |
| **T12** 手工冒烟（可选，非自动化） | 用真实 QQ 邮箱配置在本地实例点「发送测试通知」+ 触发一条真实 `agent_question` | 无代码 | T8、T9 | 手工核对：收到一封邮件、深链可点开、Settings 显示 `sent` |

**建议实施顺序**：T1 → T3/T4 → T2 → T5 → T6 → T8 → T7 → T9 → T10 → T11（T12 可选）。

---

## 11. 风险与开放问题

### 11.1 风险

| 编号 | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R-1 | coordinator attempt 自身失败后不产生新 `agent.failed` 事件（§3.3 S-12），若判定漏了 `last_error` 会永远不通知 | 该失败静默 | 已把 `last_error != null` 列入 `coordinatorAutoRecoveryPending`（§5.4.3）；单测覆盖各失败码（Q-1 待确认） |
| R-2 | `last_decision = 'retry'` 后目标跑完而本节点仍 failed（§3.3 S-13） | 永久抑制 | 用 `retryStillInProgress`（看 `downstream(target)` 的状态）把抑制窗口限定在重试进行中 |
| R-3 | coordinator 排队窗口（出队到 `active_attempt_id` 置位） | 误发 `agent_failed` | `scheduler.hasPendingCoordinator` 覆盖「入队 → 跑完」全窗口 |
| R-4 | `unknown` / 发信超时 / 崩溃残留 `sending` | 可能漏一条或（若改错）重复 | 一律不自动重发 + `duplicateRisk`（D-6）；已在状态机与对账中固定 |
| R-5 | 重启时 `state.json` 丢失 | `waiting_for_worker` 重新计 60 s（延迟不丢） | 文档说明；可在 Settings 看到 `pending` |
| R-6 | 邮件被 QQ 侧判垃圾/延迟（SPF/DKIM/DMARC 由 QQ 负责，Brook 不可观测） | 「提交成功」≠「进入收件箱」 | NFR-2 口径；文档说明；`publicBaseUrl` 深链辅助；见 `artifacts/analysis.md` §3.5 / [32]–[36] |
| R-7 | QQ 邮箱发信频率/风控限制（数值未核实） | 突发多条可能被限 | 每事项每通道一次 + 退避；合并摘要列 P2；上线前实测（`artifacts/analysis.md` §6.2） |
| R-8 | `deliveries.jsonl` 无限增长 | 磁盘与读取 | 每事项每通道 ≤ 4 行；P0 不清理（A-11）；轮转/清理列 P2 |
| R-9 | 用户误以为「打开开关即必达」 | 预期落差 | Settings 的 `problems` 与提示；文档口径（成功提交 = sent）；测试通知按钮 |
| R-10 | 在 `config.yaml` 明文存授权码被备份/共享 | 泄露 | `chmod 0600`（现有）；只存 `credentials`；掩码；文档提示文件敏感；部署层注入列入 P2 |
| R-11 | 新增 `nodemailer` 依赖的构建/供应链变化 | 构建/漏洞面 | 跟随现有 pnpm workspace + lockfile；无新服务/DB；版本锁最新稳定版 |
| R-12 | `ProjectActor.onCommit` / 共享判定抽取影响现有流程 | 回归 | 抽取保持条件逐条等价；现有 `integration.test.ts` / `projections.test.ts` 必须通过；`onCommit` 同步 try/catch |
| R-13 | 关闭通知后旧「重试中」记录停在 `failed(final=false)` | 重新打开后会再尝试（符合 AC-12 精神，但用户可能意外） | 文档说明；`attempt` 继续累计，达上限终结 |
| R-14 | `waiting_for_worker` 去抖与「worker 短暂抖动」 | 噪声 vs 漏报 | 60 s 连续观察 + 同轮不复发（§5.8.1） |
| R-15 | 评估与 actor 提交并发读快照 | 读到提交前状态 | `getSnapshot()` 是提交后的内存状态快照，且下一轮会重算；所有写操作只发生在 dispatcher 自己的文件 |

### 11.2 开放问题（需业主/PRD 侧确认；不阻塞实现，均已给默认方案）

| 编号 | 问题 | 本方案默认 | 需确认方 |
|---|---|---|---|
| Q-1 **[新增]** | `agent_failed` 判定在 PRD FR-2 第 4 点列表之外，新增 `agent.coordinator.last_error != null`（上一次 coordinator attempt 自身失败且不会自动重来）作为「不可自动恢复」条件；并新增「`last_decision.action === 'retry'` 且重试仍进行中」作为抑制条件 | 列为条件（否则 coordinator 自身失败会永远静默） | PRD / 业主 |
| Q-2 | `waiting_for_worker` 纳入 P0 通知（PRD Q2 默认已纳入）；本方案不改 `buildInbox()` / `inbox/v1` | 按 PRD A-2 执行 | 已由 PRD 默认覆盖；如改选「不纳入」，只需删 §5.4.2 一行规则 |
| Q-3 | 通道配置采用 `{ config, credentials }` 两段嵌套（PRD §7.1 示意为扁平字段） | 嵌套（D-11）；PRD A-12 已授权 | PRD 评审 |
| Q-4 | 新文档编号：PRD 原文建议 `docs/PRD-Owner-Notifications-v0.10.md`，但仓库现有最新编号为 v0.11（`docs/TECH-DESIGN-MCP-Management-v0.11.md`） | 建议沿用序列用 v0.12（`docs/PRD-Owner-Notifications-v0.12.md` + `docs/TECH-DESIGN-Owner-Notifications-v0.12.md`），最终以项目约定为准 | 业主 / 文档维护 |
| Q-5 **[确认]** | 投递记录保存 `projectName` / `agentTitle`（PRD §7.2 建议字段未列），便于项目删除/改名后「最近投递」仍可读 | 保存（属通知白名单字段，非正文；不含摘要/正文/凭证） | PRD 评审 |
| Q-6 **[确认]** | SMTP 5xx 中非认证/非收件人的永久拒绝（如 552/554）归到哪个错误分类 | `fatal_config`（不重试，带服务端原文错误消息）；如需细分可后续加 `fatal_other` | PRD / 业主 |
| Q-7 **[确认]** | 测试通知是否写入「最近投递」 | 不写入 `deliveries.jsonl`（只返回结果 + 日志），避免污染去重与历史 | PRD 评审 |
| Q-8 **[确认]** | PRD 说去抖/重试「默认值，均可配置」：是否需要在 Settings UI 暴露去抖/重试参数 | `notifications.policy` 可在 `config.yaml` 手改；P0 Settings UI 只暴露 `enabled`、`publicBaseUrl`、`channels` | 业主 |
| Q-9 **[确认]** | `skipped` 是否终态：同一 `itemId` 在 `skipped` 后重现时能否再发一轮 | 非终态，可重发一轮；`sent`/`resolved`/`failed(final)` 为终态（D-12） | PRD 评审 |
| Q-10 **[确认]** | 通道 `enabled=false` 时是否允许点「发送测试通知」 | 允许（只要配置无 `problems`）；不改变开关 | 业主 |
| Q-11 | 是否需要「最近投递」展示 `nextAttemptAt`（下次重试时间）与手动重发按钮 | P0 只展示 `attempt`/`errorClass`/`errorMessage`/`duplicateRisk`；手动重发列 P2（FR-12） | 业主 |
| Q-12 | `publicBaseUrl` 规范化：是否允许带路径前缀（如 `https://host/brook/`） | 允许，去尾 `/` 后直接拼 `/projects/...`；不做站内 base path 处理 | 业主（若反向代理带路径需前置支持，见 R-7 现状无 base 配置） |

### 11.3 PRD 与代码现状的差异清单（不静默改需求，已在方案中处理）

1. **PRD FR-2 第 4 点列出的「coordinator 不再具备自动重试能力」条件与代码内现有两处判定不一致**：`enqueueCoordinatorIfEligible`（`project-actor.ts` L1481）与 `prepareCoordinatorAttempt`（L3025）**不检查** `last_decision === 'noop'` 与 `coordinatorRetryBlockedBy`（后者只在 `finishCoordinatorAttempt` 针对 retry 目标检查，L3318）。→ 方案：抽出 `coordinatorCanStartAttempt` 复用现有条件（行为不变），attention 在其之上追加 PRD 的 `noop` / `blockedBy` 条件（§5.4.3），不改 actor 行为。
2. **PRD 未覆盖「coordinator attempt 自身失败」**（代码事实 §3.3 S-12）→ 方案追加 `last_error != null`（Q-1）。
3. **PRD FR-2 第 4 点「没有已入队的 coordinator job」在代码中没有可查询接口**（`scheduler.queued` 私有，且 `pump()` 出队即删，L87 / L224）→ 方案新增 `hasPendingCoordinator`（§5.12.3）。
4. **PRD §7.1 的配置示意为扁平字段**，但 FR-5 文字允许「provider 自己的配置字段」→ 方案取嵌套 `config` + `credentials`（Q-3 / D-11）。
5. **PRD §5.2-10 提到 `coordinatorRetryBlockedBy` 阻止 human-locked 节点重试**；`isHumanLocked`（`state-machine.ts` L89）集合与 PRD AC-7 的四种失败原因完全一致（`rejected` / `aborted_by_owner` / `dispatch_cancelled` / `loop_stopped`）→ 无差异，直接复用。
6. **PRD §9.3 R-7 / TR-6 等**提到「部署层注入凭证（P2）」「投递记录文件权限」等：本方案沿用 `config.yaml` + `chmod 0600`（现有），未新增部署机制；部署层注入留待 P2。
7. **PRD §5.3 建议 `apps/core/src/notifications/*` 中 `qq-email` provider 归属待定**：本方案把 provider 放 `apps/server`（依赖 `nodemailer`），core 不引入邮件依赖（D-10）。
8. **PRD 未说明 `state.json` 的字段**：本方案只放 `observedAt`（去抖）+ `lastReconciledAt`（对账可观测），重试时间放投递记录行的 `nextAttemptAt`，避免两处状态不一致（§5.7）。

---

## 12. 变更记录

| 版本 | 日期 | 类型 | 说明 |
|---|---|---|---|
| v0.1 | 2027-01-01 | 首次撰写（新建模式） | 依据 `artifacts/prd.md`（Round 1，已通过 `prd-direction-gate`）与代码基线（本仓库）新建技术方案：需求追踪矩阵（FR-1 ~ FR-10 / AC-1 ~ AC-42）、现状分析（含 S-1 ~ S-19 代码事实）、总体架构、详细设计（attention 派生 / SPI / 渲染 / 投递记录 / 状态机 / 调度对账 / 设置与掩码 / `qq-email` / 服务接线 / HTTP API / Settings UI / 错误处理 / 配置项）、关键流程、备选方案与取舍（引用 `artifacts/sources.md` [1]–[36]）、兼容与回滚、安全/性能/可观测性/测试、任务拆解 T1–T12、风险与开放问题（Q-1 ~ Q-12、差异 1–8）。无旧版本文档，故无 [更新]/[删除] 标注。 |

---

## 13. 增补（2027-01-01）：Inbox 与外部通知同源

### 13.1 模块与数据流

| 变更 | 说明 |
|---|---|
| 新增 `packages/core/src/attention.ts`（原 `notifications/attention.ts` 上移） | 唯一派生 `deriveAttentionItems()`：6 类 kind（新增 `gate_blocked`），每条带 `paused` / `humanLocked` / `coordinatorAutoRecoveryPending` 三个**投递策略事实**；按 kind（`attentionKindOrder`）→ 项目名 → 节点标题排序，同分保持插入序。`deriveAttention()` 仍是「可投递」视图 = 该派生减去策略；dispatcher 只消费 `deriveAttention()`。 |
| `packages/core/src/projections.ts` `buildInbox()` | 改为调用 `deriveAttentionItems()` 的投影 `projectInboxItem()`：过滤为 Inbox 展示的 5 类，映射出 Inbox 自己的字段（`questionId`、`questionPreview`、`aiDraft`）、自己的 `createdAt`（问题用 `asked_at`，其余用生成时间）与自己的排序（`inboxKindOrder` → `agentTitle`）。`inbox/v1`、`inboxItemKindSchema`、Inbox 页交互不变。 |
| `packages/contracts/src/notifications.ts` | `notificationKindSchema` 增加 `gate_blocked`。 |
| `packages/core/src/notifications/spi.ts` | `OutboundNotification` 新增 `details: { label, value }[]`（每个 `value` 与 `summary` 同样按 `min(summaryMaxChars, capabilities.maxBodyChars)` 截断），通道可只用 `summary`，也可排版 `details`。 |
| `packages/core/src/notifications/render.ts` | `kindLabel` 增加 `gate_blocked`；`summarySource` 增加 `gate_blocked`；新增 `detailFacts()`（每类 kind 两条：状态/原因 + 处理方式，全部为枚举转固定文案或固定句）；`buildOutboundNotification()` 输出 `details`。 |
| `apps/server/src/notification-channels/qq-email.ts` | `buildQqEmailBody()` 在摘要后追加 `label：value` 行（纯文本），其余行不变。 |

### 13.2 两种表现的对照（同一 itemId）

| 维度 | Inbox（UI） | 外部通知（纯文本） |
|---|---|---|
| 来源 | 同一 `AttentionItem` | 同一 `AttentionItem` |
| kind 集合 | `agent_question` / `review_due` / `draft_ready` / `gate_blocked` / `agent_failed`（+ 5 类之间的 id 一致） | 上述 5 类 + `waiting_for_worker`（Inbox 不展示该降级态） |
| 内容 | 类型标签、节点标题、轮次；问题预览与**回答输入框 + 提交**；`aiDraft` 标记；gate 提示；跳转链接 | 摘要 + 状态/原因 + 处理方式 + 项目/节点/类型/轮次/深链/时间 + 单向说明；**不含任何交互能力** |
| 过滤 | 项目是否 paused 不影响 Inbox 展示 | paused 不发；`agent_failed` 在 coordinator 仍可自动恢复或 owner 触发时不发；通道去重 `itemId:channelId` 只发一次 |

### 13.3 测试

- `packages/core/test/notification-attention.test.ts`：6 类 kind 一次派生；`buildInbox()` 的 item id 与同源 attention item id 集合一致；Inbox 交互字段（`questionId` / `questionPreview` / `aiDraft` / 时间戳）保持原语义；`gate_blocked` 的摘要与 `details`；`details` 截断上限。AC-33 字段白名单新增 `details`。
- `packages/core/test/notification-dispatcher.test.ts`：`gate_blocked` 走完 `pending → sending → sent` 且第二次评估不重发。
- `apps/server/test/qq-email-channel.test.ts`：`details` 渲染为纯文本行并位于字段区之前。

---

## 14. 增补（2027-01-01）：两端完全一致 + 补齐漏通知

### 14.1 模块与数据流

| 变更 | 说明 |
|---|---|
| `packages/core/src/attention.ts` | `deriveAttentionItems()` 成为唯一判定，Inbox 与通知消费同一集合；删除通知专用的 `deriveAttention()`。`AttentionItem` 去掉 `paused` / `humanLocked` / `coordinatorAutoRecoveryPending` 三个「投递策略事实」——前两者不再过滤，第三者从策略变为派生条件（`agent_failed` 在 coordinator 仍可自动恢复时直接不派生）。新增 `owner_work_required`：`pass_method: owner_submit` 且 `phase: human_work` 且本轮无自动化产出（`human_work` 必然产出恰好一条：`draft_ready` 或 `owner_work_required`）。`review_due` 的 detail 增加 `automatedWorker`，供渲染区分「AI 已完成」与「需你做」。`attentionKindOrder` 插入 `owner_work_required`（3），`gate_blocked`/`agent_failed`/`waiting_for_worker` 顺延。 |
| `packages/contracts/src/notifications.ts` | `notificationKindSchema` 增加 `owner_work_required`；`notificationPolicySchema` 删除 `waitingDebounceSeconds`（旧配置里的该键被 zod 忽略）。 |
| `packages/contracts/src/project.ts` | `inboxItemKindSchema` 增加 `owner_work_required` 与 `waiting_for_worker`（与 `notificationKindSchema` 同一集合）。 |
| `packages/core/src/projections.ts` | `projectInboxItem()` 投影全部 kind（新增 `owner_work_required` / `waiting_for_worker`）；`buildInbox()` 增加可选参数 `InboxDerivationOptions { graph?, isCoordinatorPending? }`，让 Inbox 与通知用同一图与同一 pending 判定；`inboxKindOrder` 插入新两类。 |
| `packages/core/src/project-actor.ts` | `load()` / `rebuildDerived()` / 提交时的 `buildInbox()` 传入 `{ graph, isCoordinatorPending }`（`scheduler.hasPendingCoordinator`）；新增 `enqueuePendingCoordinators()`，在 `init()` 恢复后与 `project.resumed` 后为失败节点重新入队可用 coordinator（修复「coordinator 预算未用尽但任务被丢掉 → 无限静默」）。 |
| `packages/core/src/scheduler.ts` | `AttemptEnqueuer` 增加可选 `hasPendingCoordinator?(projectId, agentId)`（`AttemptScheduler` 已有实现）。 |
| `packages/core/src/notifications/dispatcher.ts` | 改用 `deriveAttentionItems()`；删除 `waiting_for_worker` 去抖分支与 `observedAt` 清理。 |
| `packages/core/src/notifications/store.ts` | `NotificationRuntimeState` 删除 `observedAt`（旧 `state.json` 里的该字段被忽略，下次保存即消失），只保留 `lastReconciledAt`。 |
| `packages/core/src/notifications/render.ts` | 新增 `owner_work_required` 的 label / 摘要 / `detailFacts`；`review_due` 按 `aiDraft` / `automatedWorker` 区分三种文案（AI 草稿完成 / 自动化已完成 / 无自动化 worker 需你完成）。 |
| `apps/web/src/pages/InboxPage.tsx`、`styles.css` | 新增 `waiting_for_worker`（Waiting for worker）与 `owner_work_required`（Your work needed）标签、提示文案与 pill 配色；`review_due` 无 `aiDraft` 时提示「没有自动化 worker，先完成再评审」。 |

### 14.2 判定表（Inbox 与通知共用；括号内为 itemId 后缀）

| kind | 条件 | 备注 |
|---|---|---|
| `agent_question` | `status=running` 且存在 `status=open` 的问题（`question:{id}`） | 不变 |
| `review_due` | `status=running`、`pass_method=review`、`phase=awaiting_review`（`review:{round}`） | detail 增加 `automatedWorker` |
| `draft_ready` | `status=running`、`pass_method=owner_submit`、`phase=human_work`、有自动化 worker 且 `ai.completed_round == round`（`draft:{round}`） | 不变 |
| `owner_work_required` | `status=running`、`pass_method=owner_submit`、`phase=human_work`，其余情况（无自动化 worker 等）（`work:{round}`） | 新增 |
| `gate_blocked` | `status=running`、`phase=awaiting_gate`、`gate.blocked_reason` 非空（`gate:{round}`） | 不变 |
| `agent_failed` | `status=failed` 且 `!coordinatorAutoRecoveryPending(...)`（`failed:{round}`） | owner 触发与暂停项目不再例外 |
| `waiting_for_worker` | `status=running`、`phase=waiting_for_worker`、`waiting_reason=worker_unavailable`（`waiting:{round}`） | 不变，去抖移除，进入 Inbox |

### 14.3 被移除/作废的配置与状态

- `notifications.policy.waitingDebounceSeconds`：删除（旧 `config.yaml` 带该键仍可加载，值被忽略）。
- `notifications/state.json` 的 `observedAt`：不再读写。
- §13.2 对照表中「kind 集合」「过滤」两行的差异作废：两端 kind 集合与过滤条件完全相同。

### 14.4 测试

- `packages/core/test/notification-attention.test.ts`：`deriveAttentionItems()` 与 `buildInbox()` 的 item id 集合逐项相等（含 `waiting_for_worker` / `owner_work_required`）；`agent_failed` 的 coordinator 自动恢复判定两端都生效；owner 触发失败与暂停项目两端都有条目；`owner_work_required` / 无 worker 的 `review_due` 文案。
- `packages/core/test/notification-dispatcher.test.ts`：去抖相关用例改为「未发送的 `pending` 记录」场景（重启补发、解决跳过、删除项目跳过）；`waiting_for_worker` 首次评估即投递。
- `apps/server/test/notifications.test.ts`：手工 `owner_submit` 节点进入 `human_work` 后，Inbox 条目与投递的 `itemId` 完全一致。
