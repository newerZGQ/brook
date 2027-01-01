# PRD：人工介入时的及时通知（P0：QQ 邮箱通道 + 可扩展通道架构）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项 | 内容 |
|---|---|
| 文档 | PRD · Draft v0.1（Round 1，供 `prd-direction-gate` 评审） |
| 需求来源 | `inputs/prd-request.md`（业主原话 + 现状摘要 + 待确认清单） |
| 外部调研 | `artifacts/analysis.md`、`artifacts/sources.md`（只作行业实践与备选思路参考，**不是**本项目现状） |
| 仓库内草稿 | `docs/RESEARCH-IM-Owner-Notifications.md`（Draft，2026-12-29，内部设计素材） |
| 代码基线 | 本仓库根目录（`README.md` 描述为 v0.11 单 owner、文件存储；`package.json` version 0.4.0） |
| 交付目标 | 派生 → 投递 → 通道 SPI → QQ 邮箱 SMTP → Settings → 范围声明 |

> 阅读约定：本文所有「现状」判断都给出代码位置（文件 + 符号）；**代码里找不到的实现一律写「未在代码中找到，需确认」**。§10.2 的外部调研内容与 §5 的项目现状分开陈述，不得混读。

---

> **多工作区适配（2027-01-01 合并 main）**：main 引入多工作区后，`config.yaml` 拆成部署级 `app-config/v2` 与工作区级 `workspace-config/v1`。本功能的通知设置（`config.yaml` 的 `notifications` 段，含通道与掩码凭证）与投递记录（`notifications/deliveries.jsonl`、`notifications/state.json`）随 **当前工作区** 存放：`workspaces/<workspaceId>/config.yaml` 与 `workspaces/<workspaceId>/notifications/`；旧单工作区（`app-config/v1`）布局下等价于原来的 `<app-data>/`。下文出现的 `<workspace-root>/notifications/` 均按此理解。

## 1. 概述

### 1.1 背景（当前代码现状）

Brook 是单 owner、文件存储、workflow-first 的应用。当前「需要 owner 处理」的事项已经汇总到 Inbox：

- `packages/core/src/projections.ts` 的 `buildInbox()`（L118）产出 `InboxFile`（`schema: 'inbox/v1'`），item 类型为 `agent_question` / `review_due` / `draft_ready` / `agent_failed`（`inboxKindOrder`，L14）。
- Inbox 投影被写入项目目录 `progress/inbox/inbox.json`（`packages/core/src/project-actor.ts` L1189 `atomicWrite`；项目创建时 `packages/core/src/service.ts` L1525–1526 同样生成），并经由 `ProductService.aggregateInbox()`（`service.ts` L1594）暴露给 `GET /api/inbox`（`apps/server/src/app.ts` L825）与 `GET /api/projects/:id/inbox`（L826）。
- 同文件还有 `deriveOwnerPending(snapshot)`（`projections.ts` L66），派生 `submit_required` / `review_due` / `question_open` / `waiting_for_worker` / `agent_failed` 五类 owner 待办（`OwnerPendingKind`，L35），目前只被 Agent 对话相关代码消费（`apps/server/src/conversation-tools.ts` L525、`apps/server/src/conversation-start.ts` L770）。
- 目前只有打开 Brook UI 才能看到这些事项。`apps/server/src/sse.ts` 的 `SseHub`（L4）只是「UI 失效通知」：它只向当前已连接的客户端 `res.write`，没有历史缓冲、没有重放/补发（`project-actor.ts` L1446 广播 `inbox.changed`；前端 `apps/web/src/hooks.ts` `useGlobalStream`，L440）。
- 应用配置 `appConfigSchema`（`packages/contracts/src/config.ts` L55–83）**没有** notifications 相关段。其中 `environment` 的注释为 "Shared non-secret environment variables available to scripts, prompts, and MCP"，实际会展开进 AI prompt（`project-actor.ts` L2424 `renderEnvironmentValues(ai.prompt, this.environment())`）、传给 script worker（`project-actor.ts` L2506 `env: this.environment()`）并作为 MCP 环境（L2563）。
- `apps/server/package.json` 的依赖只有 fastify / @fastify/static / zod / yaml + workspace 包；`pnpm-lock.yaml` 中检索不到 `nodemailer` 等邮件依赖 → **邮件发送能力需新建**。
- `apps/web/src/pages/SettingsPage.tsx` L980 写明 "No realtime collaboration, mentions, or external notifications."；`README.md` L121、L1045、L1216–1217，`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md` AC-14（L510）与若干范围条目，`docs/PRD-Agent-User-Questions-v0.5.md` AC-39（L399），`docs/PRINCIPLES.md` L399（准则 04 当前边界）都声明不做外部通知。
- 仓库里已有一份调研草稿 `docs/RESEARCH-IM-Owner-Notifications.md`（Draft），其 P0 方向与本需求一致，可作为设计素材；但它是草稿，**不是**已有能力。

### 1.2 问题

1. owner 不盯着 Brook UI 时，`agent_question`、`review_due`、`draft_ready`、`agent_failed` 等「需要人处理」的事项无法被发现，长时间空等：`awaiting_answer` 会暂停执行超时，`awaiting_review` / `human_work` 没有超时，节点和项目就停在那里。
2. 没有「通知」这一层：没有事项派生、没有投递去重/重试/重启对账、没有投递记录、没有通道抽象，也没有任何凭据配置位置。
3. 未来会增加更多通信通道（业主明确要求），若把 QQ 邮箱写死在状态迁移里，后续每加一个通道都要改核心。

### 1.3 目标

以一个可验收的最小闭环解决上述问题：

1. **能看见**：任何需要 owner 处理的事项，在满足条件时通过外部通道（P0：QQ 邮箱）发出**一只**通知，owner 能在手机上/桌面看到并点深链回到 Brook UI 处理。
2. **稳定通知到**（验收口径见 §4 NFR-2）：触发准确（不该发的别发）、不重复、不丢（失败重试 + 重启对账）、不阻塞项目状态机、可关闭（事项解决后状态收敛）、可观测（投递结果与失败原因在 Settings 可见）。
3. **可扩展**：通道是可插拔 SPI + 应用级多通道配置；新增一个通道不改核心状态机与派生逻辑。
4. **默认关闭**：未配置时行为与现状完全一致；显式配置后才启用。

### 1.4 非目标（Out of Scope，本轮明确不做）

| 非目标 | 说明 |
|---|---|
| 动作回传 | 不在邮件/IM 里回答问题、批准、重试、提交；所有动作都在 Brook UI 完成（业主原话：「我会自己来浏览器操作」）。 |
| 提醒升级 / 值班表 / 静默时段 / 群聊 | 不做 reminder、重复提醒、升级策略、on-call、静默时段、群聊通知。 |
| 多 owner / 角色权限 / 登录 | 沿用单 owner、无登录、本机受信网络；不引入用户体系。 |
| 数据库 | 沿用文件存储；不引入数据库或外部队列/网关服务。 |
| 改变等待语义 | 通知不等于批准，不触发超时，不改变 `awaiting_answer` / `awaiting_review` 的行为与状态迁移。 |
| 新通道 provider 实现 | 除 QQ 邮箱外，本轮不实现企业微信 / 飞书 / 钉钉 / Slack / webhook / ntfy；只保证架构可接。 |
| 入站回调 | 不接收邮件/IM 回复，不新增公网入口，不新增入站端口。 |
| 通知内容里的完整数据 | 不发日志、不发 `records/`、不发 `environment`、不发 secret、不发完整问题原文/文件内容（见 FR-8）。 |
| 修改 Inbox 现有契约 | 不改变 `inbox/v1`、`inboxItemKindSchema`（4 类）、`buildInbox()` 现有输出；`waiting_for_worker` 是否进 Inbox 见 Q2。 |

---

## 2. 用户与场景

### 2.1 用户与部署假设

- **唯一用户：owner**。对应 `packages/contracts/src/project.ts` 的 `ownerSchema`（`id` + `display_name`）。本特性不新增用户、角色或权限。
- 部署形态不变：单机、文件存储、默认只监听 `127.0.0.1`（`appConfigSchema.server.host` 默认值；`apps/server/src/main.ts` 读取 `BROOK_HOST`/`BROOK_PORT`）；coordinator 与 worker 可由 `BROOK_ROLE` 区分（`main.ts` L20–27，`worker` 角色直接 `runWorker()` 返回，不创建 `ProductService`）。
- 通知收件人是 owner 自己的邮箱（建议 `from` / `to` 使用同一个 QQ 邮箱地址）。

### 2.2 核心场景

| 编号 | 场景 | 触发状态（代码事实） | owner 期望 |
|---|---|---|---|
| S1 | 节点向 owner 提问 | 节点 `running` 且有 `open` 的 `AgentQuestion`（`buildInbox` L146–157；`agentPhaseSchema` 含 `awaiting_answer`） | 尽快收到一封邮件，点深链去回答 |
| S2 | 节点等待评审 | `pass_method = review` 且 `phase = awaiting_review`（`buildInbox` L158–166） | 尽快收到一封邮件，点深链去看产物并批准/拒绝 |
| S3 | AI 草稿完成、等待 owner 提交 | `pass_method = owner_submit` 且 `phase = human_work` 且 AI 已完成本轮（`buildInbox` L167–180） | 收到邮件，点深链去编辑并提交 |
| S4 | 节点失败且 coordinator 不再自动重试 | `agent.status = failed`，失败原因非 owner 触发，且 coordinator 不可再自动恢复（见 FR-2） | 收到邮件，点深链决定 Retry / Stop |
| S5（候选，见 Q2） | 节点在等 worker | `phase = waiting_for_worker`、`waiting_reason = worker_unavailable`（`project-actor.ts` L590；`deriveOwnerPending` L82–88） | 收到邮件并能点深链 `/cancel-waiting` 或查看 |
| S6 | owner 配置 / 排查 | Settings → Notifications | 能开关、填配置、发测试通知、看最近投递与失败原因 |
| S7 | 服务重启/崩溃 | 服务在通知未发或发送中时重启 | 不重复已发出的、补发未发出的、状态可见 |

### 2.3 主路径（一次通知的生命周期）

1. 项目状态变化（问题提出、进入评审、草稿完成、节点失败、worker 离线等）→ 状态先落盘（`progress/`，现有机制）。
2. attention 派生（只读）算出当前「需要 owner 处理」的事项集合，带稳定 `itemId`。
3. dispatcher 拿集合与投递记录求差集：该发 → 去重键 `itemId:channelId` → 生成最小化通知 → 调通道 SPI 发送 → 写投递记录。
4. 失败按错误分类重试（有上限）；重启后对账补发/标记。
5. 事项解决（owner 在 UI 处理、项目删除等）→ 记录标记 `resolved`，不再投递。
6. 全程在 Settings 可见；全程不影响项目状态机。

---

## 3. 需求列表

### 3.1 需求总览

| FR | 名称 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-1 | 待通知事项派生（Attention 派生，稳定 id） | P0 | AC-1 ~ AC-4 |
| FR-2 | 通知触发规则与去抖（何时发 / 何时不发） | P0 | AC-5 ~ AC-9 |
| FR-3 | 通知开关与默认关闭 | P0 | AC-10 ~ AC-12 |
| FR-4 | 通道 SPI 与通道注册（可扩展） | P0 | AC-13 ~ AC-16 |
| FR-5 | 应用级通知配置与凭证隔离 | P0 | AC-17 ~ AC-20 |
| FR-6 | QQ 邮箱 SMTP 通道（首个 provider） | P0 | AC-21 ~ AC-24 |
| FR-7 | 投递管线：去重 / 重试 / 重启对账 / 解决标记 / 不阻塞 | P0 | AC-25 ~ AC-32 |
| FR-8 | 通知内容最小化与安全边界 | P0 | AC-33 ~ AC-36 |
| FR-9 | Settings 可见性与测试通知 | P0 | AC-37 ~ AC-41 |
| FR-10 | 范围声明与文档更新 | P0 | AC-42 |
| FR-11 | 多通道扇出与后续演进（P1，不计入本轮验收） | P1 | §3.12 |
| FR-12 | 通道节流/合并、手动重发、按 kind 策略（P2，不计入本轮验收） | P2 | §3.12 |
| FR-13 | 动作回传（P2，不计入本轮验收） | P2 | §3.12 |

> 所有 P0 需求均至少有一条可测试验收标准。验收标准统一写成「给定…当…则…」。

### 3.2 FR-1 待通知事项派生（Attention 派生，P0）

**描述**

- 新增一个纯派生视图（下称「attention 派生」）：输入项目当前快照（`ProjectMeta`、`ProjectWorkflow`、`AgentState` 集合、`AgentQuestion` 集合）与当前时刻，输出「需要 owner 处理」的事项列表。它不读网络、不写任何文件、不改变项目状态，与现有 `buildInbox()`（`packages/core/src/projections.ts` L118）的纯函数风格一致。
- 通知类型枚举（`NotificationKind`）：`agent_question`、`review_due`、`draft_ready`、`agent_failed`；候选 `waiting_for_worker`（默认建议**纳入**，见 §9 Q2，并给 `waiting_for_worker` 的去抖窗口）。
- 每条事项至少包含（语义字段，具体命名由技术方案定）：`itemId`（稳定 id）、`kind`、`projectId`、`projectName`、`agentId`、`agentTitle`、`round`、`summary`（最小化摘要，见 FR-8）、`link`（可选，见 FR-5）、`createdAt`。
- `itemId` **复用 `buildInbox()` 的 id 规则**，不新造：
  - `agent_question`：`${projectId}:${agentId}:question:${questionId}`
  - `review_due`：`${projectId}:${agentId}:review:${round}`
  - `draft_ready`：`${projectId}:${agentId}:draft:${round}`
  - `agent_failed`：`${projectId}:${agentId}:failed:${round}`
  - `waiting_for_worker`（若纳入）：建议 `${projectId}:${agentId}:waiting:${round}`（新增，`buildInbox` 中无先例）
- **不改** `buildInbox()` 现有 4 类输出、不改 `inboxItemKindSchema`（`packages/contracts/src/project.ts` L93–99）、不改 `inbox/v1`（`inboxFileSchema`，L116–121）；`deriveOwnerPending()`（`projections.ts` L66）保持现状（可内部复用其条件，但它的条目不作为通知 id 来源——它没有稳定 id）。
- 派生必须**只基于已持久化的项目状态**（`progress/` 下的状态/问题/inbox 投影），不基于 SSE 事件或进程内队列：SSE 没有缓冲与重放（`apps/server/src/sse.ts`）。

**验收标准**

- **AC-1** 给定某项目存在一个 `open` 的 `AgentQuestion`（节点 `running`），当 attention 派生被评估时，则输出一条 `agent_question` 事项，其 `itemId` 与同状态下 `buildInbox()` 产出的 Inbox item `id` 完全相同（`${projectId}:${agentId}:question:${questionId}`），且重复评估得到相同的 `itemId`。
- **AC-2** 给定一个 `pass_method=review` 且 `phase=awaiting_review` 的节点，以及一个 `pass_method=owner_submit`、`phase=human_work` 且 `agent.ai.completed_round === agent.round` 的节点，当 attention 派生被评估时，则分别产出 `review_due`（`…:review:{round}`）与 `draft_ready`（`…:draft:{round}`）事项。
- **AC-3** 给定一次 attention 派生评估，当评估执行完毕时，则项目 `progress/` 与 `workspace/` 下的文件内容、`events.jsonl`、`inbox.json` 均无变化，且不产生任何项目事件（只读纯派生）。
- **AC-4（依赖 Q2 默认：纳入）** 给定节点 `phase = waiting_for_worker` 且 `waiting_reason = worker_unavailable`，当 attention 派生被评估时，则产出一条 `waiting_for_worker` 事项，其 `itemId` 符合约定规则并包含当前 `round`。若业主在 Q2 选择「不纳入 P0」，则本条不适用，且 `waiting_for_worker` 不产生任何通知（其余 4 类不受影响）。

### 3.3 FR-2 通知触发规则与去抖（P0）

**描述**

只对「现在需要 owner 处理」的事项通知，触发准确优先于「全部都发」：

1. `agent_question`：存在 `open` 问题且节点 `running` → 立即进入投递（无额外等待窗口）。
2. `review_due`：`pass_method = review` 且 `phase = awaiting_review` → 立即进入投递。
3. `draft_ready`：`pass_method = owner_submit` 且 `phase = human_work` 且 `agent.ai.completed_round === agent.round`（复用 `buildInbox` 条件，L167–180）→ 立即进入投递。
4. `agent_failed`：**只在 coordinator 不再可能自动重试/自动恢复时**通知。判定条件（全部满足）：
   - `agent.status === 'failed'`，且 `failure_reason` 不属于 owner 触发集合（见下条第 5 点）；
   - **没有正在进行或排队中的 coordinator attempt**（`agent.coordinator.active_attempt_id` 为空，且没有已入队的 coordinator job）；
   - **coordinator 不再具备自动重试能力**，满足任一：该 workflow segment 没有 coordinator（`coordinatorForAgent()` 为空，`packages/core/src/coordinator.ts` L15）；或 `agent.coordinator.calls >= coordinatorMaxCalls(coordinator)`（L23，默认 `DEFAULT_COORDINATOR_MAX_CALLS = 3`，`packages/contracts/src/workflow.ts` L148）；或 token 预算已达（`coordinatorTokenLimit`，L27）；或 segment loop 的 coordinator 预算已达 / loop 已 `failed`；或 coordinator 上一次决策为 `noop`（`agent.coordinator.last_decision.action === 'noop'`）；或 `coordinatorRetryBlockedBy(...)` 非空（L40）。
   - 说明：`project-actor.ts` 的 `enqueueCoordinatorIfEligible()`（L1481）与 `prepareCoordinatorAttempt()`（L3025）已经把上述条件实现为「可否再起一次 coordinator」；本需求要求**复用同一组判定**，不新造规则（具体复用方式留技术方案）。
5. **不通知的失败**：owner 自己触发的失败，即 `isHumanLocked(agent)` 为真（`packages/core/src/state-machine.ts` L89：`rejected` / `aborted_by_owner` / `dispatch_cancelled` / `loop_stopped`，分别来自 Reject、Stop agent、Cancel waiting、Stop loop，见 `project-actor.ts` L1697 / L2293 / L607 / L690）。`failure_reason = missing_inputs` / `missing_outputs` 属于 AI 产出缺失（`project-actor.ts` L3509–3511、`state-machine.ts` L170–177），与 `agent_failed` 一样走本条第 4 点的「等 coordinator 结束」规则。
6. **不通知的状态**：项目处于 `paused`（`project.paused_at` 非空）；项目或节点已被删除（见 AC-32）。
7. 去抖（默认值，均可配置）：
   - `waiting_for_worker`（若纳入）：事项需在连续评估中稳定保持 ≥ **60 秒**后才进入投递（避免 worker 短暂离线/注册过程造成噪声）。
   - `agent_failed`：以「coordinator 不再可自动恢复」条件本身作为去抖，不设固定时间阈值。
   - 其余 3 类：无额外等待窗口，下一评估周期即投递。
   - 派生/评估周期建议默认 5–10 秒一次（可由项目状态变化后主动触发 + 定时兜底；具体留技术方案）。
8. 去抖不是超时：不改变任何等待语义（`awaiting_answer` 仍暂停执行超时；`awaiting_review` / `human_work` 行为不变）；不应因通知失败、重试或已解决标记而改变节点状态或 revision。
9. 不做重复提醒（reminder）与升级；同一事项同一通道只通知一次（见 FR-7）。
10. 同一事项在多个已启用通道上扇出时，每个通道各发一条（`deliveryKey = itemId:channelId`，默认假设，见 §9 Q5）。

**验收标准**

- **AC-5** 给定 `agent.status = failed`、`failure_reason = agent_failed`，且 coordinator 正在运行（`agent.coordinator.active_attempt_id` 非空）或 coordinator 已入队等待重试，当 attention 派生被评估时，则不产生 `agent_failed` 通知（该事项不进入投递）。
- **AC-6** 给定 `agent.status = failed`、`failure_reason = agent_failed`，且 coordinator 已用尽 `max_calls`（或 segment 无 coordinator / 上一条决策为 `noop` / `coordinatorRetryBlockedBy` 非空 / loop 预算耗尽），当通知已启用且有已启用通道时，则产出并投递一条 `agent_failed` 通知。
- **AC-7** 给定 owner 通过 Reject 使 `failure_reason = rejected`，或 Stop agent 使 `aborted_by_owner`，或 Stop loop 使 `loop_stopped`，或 Cancel waiting 使 `dispatch_cancelled`，当 attention 派生被评估时，则不产生任何通知；同时 Inbox 与节点状态保持现有行为不变。
- **AC-8** 给定项目 `paused`（`project.paused_at` 非空），当 attention 派生被评估时，则不产生新的通知投递；项目恢复后按当时状态重新评估。
- **AC-9** 给定节点因 coordinator 自动重试成功而不再失败（`status` 变为 `running`/`passed`），或问题在投递前被回答关闭，当 attention 派生被评估时，则此前尚未发出的 `agent_failed` / `agent_question` 事项不再投递，其待发状态被清除并按 FR-7 记为 `skipped`。

### 3.4 FR-3 通知开关与默认关闭（P0）

**描述**

- 两级开关：应用级 `notifications.enabled`（默认 `false`）与通道级 `channels[].enabled`（默认 `false`）。两者都为真才投递。
- 未配置 / 全部关闭时：不发起任何网络连接、不写投递记录、不创建通知目录、不报错；现有 API、UI 与状态机行为与当前版本完全一致。
- 关闭后：新事项不再投递；已经在重试队列中的停止继续重试；已写下的投递记录保留为历史，不删除。
- 重新启用后：当前仍成立（仍 open）的事项视为待通知；已经 `sent` 过的 `deliveryKey` 不重发（AC-12）。
- 默认关闭是本需求的显式范围变更前提（见 FR-10）。

**验收标准**

- **AC-10** 给定一份不含 `notifications` 段的 `config.yaml`（当前版本或旧配置），当服务启动并运行任意项目流程时，则不出现任何外发尝试、不产生投递记录、不新增 `notifications/` 目录内容，且项目行为与当前版本一致。
- **AC-11** 给定 `notifications.enabled = false` 或某通道 `enabled = false`，当 attention 中出现新的待通知事项时，则无投递记录产生、也不调用对应通道的发送。
- **AC-12** 给定某通道从关闭切到启用，且当前存在仍为 `open` 的既有事项，当启用后第一次评估时，则这些事项各自投递一次（同一 `itemId + channelId` 最多一次）。

### 3.5 FR-4 通道 SPI 与通道注册（P0）

**描述**

- 定义「通知通道 SPI」（命名与签名由技术方案定），最小能力：
  - `validate()`：配置自检（不依赖网络，或只做一次轻量探测）；
  - `send(notification)`：发送一条最小化通知，返回结构化结果（成功可含外部消息 id / 失败必须带**可分类错误**）；
  - `test()`：发送测试通知（供 Settings「发送测试通知」使用）；
  - `capabilities`：至少 `supportsUpdate`（事项解决后能否改写已发消息；邮件 = `false`）、`supportsActions`（P0 恒 `false`）、`maxBodyChars`（用于服务端截断）。
- 错误分类（语义固定）：`retryable`（网络/临时拒绝/超时前的可重试错误）、`fatal_config`（配置或凭证错误，如授权码错误、端口与加密方式不匹配）、`fatal_recipient`（收件人被拒/地址非法）、`unknown`（超时/连接中断，无法判断对方是否已接收）。
- 通道注册表按配置的 `kind` 解析 provider。核心 dispatcher 只依赖 SPI 与 `channelId` / `kind` / `capabilities`；**核心代码中不得出现任何 provider 专有概念**（SMTP、邮件正文格式、飞书卡片 JSON、token 等）。
- 新增通道的扩展方式 = 新增一个 provider 模块 + 在注册表登记 `kind` + 该 provider 自己的配置 schema；不改 attention 派生、投递状态机、投递记录格式。
- P0 只提供一个 provider：`qq-email`（见 FR-6）。为测试预留 `fake`/内存通道的能力（生产不启用）。

**验收标准**

- **AC-13** 给定测试中注册一个实现同一 SPI 的 `fake` 通道 provider，并配置一个 `kind=fake` 的已启用通道，当任一合格通知事项出现时，则通知经由 dispatcher 成功投递、投递记录写入成功状态，且该过程不需要改动 attention 派生或投递状态机代码。
- **AC-14** 给定某通道 `send` 返回 `fatal_config`，当 dispatcher 处理该结果时，则不对该 `deliveryKey` 自动重试，投递记录标记失败并带错误分类，Settings 可见该失败原因。
- **AC-15** 给定某通道 `send` 返回 `retryable`，当 dispatcher 处理该结果时，则按 FR-7 的重试上限与退避安排后续尝试；达到上限后记录为最终失败并停止自动重试。
- **AC-16** 给定某通道 `send` 抛出异常或返回超时（例如连接被拒、DNS 失败），当 dispatcher 处理时，则异常被捕获为一次失败投递，不会向项目状态机抛出，也不会中断本轮其他通道/事项的投递。

### 3.6 FR-5 应用级通知配置与凭证隔离（P0）

**描述**

- `appConfigSchema`（`packages/contracts/src/config.ts`）新增 `notifications` 段（最终 schema 名与字段名由技术方案定，语义如下）：
  - `enabled: boolean`（默认 `false`）
  - `publicBaseUrl?: string`（可选；空/未配置 = 通知不带深链）
  - `channels: [...]`：每条通道至少含 `id`（应用内唯一）、`kind`、`enabled`、`credentials`（该通道的凭证集合）与 provider 自己的配置字段（如 SMTP 的 host/port/secure/user/from/to）。
- 配置保存在 `<app-data>/config.yaml`（沿用 `patchConfigFile` 的「只改目标段、保留其它字段」方式，`packages/core/src/config.ts` L213；文件权限沿用 `chmod 0600`，L234）；保存后**无需重启**即对新评估生效（与现有 environment / ai settings 的保存方式一致）。
- **凭证隔离（硬约束）**：QQ 授权码等通道凭证**只能**放在通道的 `credentials` 字段内；**不得**写入 `config.yaml` 的 `environment`（该段会展开进 AI prompt：`project-actor.ts` L2424 `renderEnvironmentValues`；会传给 script worker：L2506 `env: this.environment()`；也会进入 MCP 环境：L2563；worker 侧 `apps/server/src/worker.ts` L676 同样读取 `config.environment`）；不得写入项目 `progress/`、`workspace/`、项目事件、日志或通知正文。
- **掩码**：任何 API 返回与 Settings 显示中，凭证只能以掩码出现（复用 `ENV_SECRET_MASK = '********'` 约定，`packages/contracts/src/settings.ts` L8；沿用 `apps/server/src/environment-settings.ts` 的 `maskEnvironment` / `mergeEnvironment` 模式：提交掩码占位符时保留服务端原值，L12、L20）。**注意**：现有 `isSecretKey` 正则（L8：`/(api[_-]?key|token|secret|password)/i`）**不匹配** `authCode`，所以通知凭证必须用显式字段清单 / 显式 schema 做掩码，不能依赖该正则自动判断。
- **配置校验**：未知 `kind`、缺必填字段、端口与加密方式不匹配、`publicBaseUrl` 非法（非 http/https URL）等在保存时拒绝并给出可读错误；不影响其他已保存通道。
- **`publicBaseUrl`**：可选。未配置时通知照常发送，只是不带链接，Settings 需明确提示「未配置 publicBaseUrl，通知中不含深链」；不得因为缺链接而阻止发送。
- **深链**（配置了 `publicBaseUrl` 时）：指向 Brook UI 对应事项页，建议 `{publicBaseUrl}/projects/{projectId}/agents/{agentId}`（路由见 `apps/web/src/App.tsx`：`/projects/:projectId/agents/:agentId`、`/projects/:projectId`），做 URL 编码；具体拼接规则由技术方案定。
- 配置无法解析/损坏时：通知层降级为停用并记录/展示错误（不得导致服务启动失败或项目失败）；建议保留现有启动行为（`loadAppConfig` 失败与否的现有语义由技术方案确认）。

**验收标准**

- **AC-17** 给定一条已保存的 QQ 邮箱通道配置（含明文授权码写入 `config.yaml`），当通过通知设置 API 读取时，则凭证字段返回掩码而非明文；当用户只修改其它字段并把掩码占位符原样提交时，则服务端保留原凭证值不变。
- **AC-18** 给定用户把授权码写入 `environment` 而非通道 `credentials`，当通道发送时，则通道只使用 `credentials` 中的值（不得使用 `environment` 值），且通知正文中永不出现 `environment` 中的任何值。
- **AC-19** 给定 `publicBaseUrl` 未配置，当发送一条通知时，则通知内容不含链接且发送不被阻止，Settings 显示「未配置 publicBaseUrl」提示；给定已配置 `https://brook.example.com`，则深链为 `https://brook.example.com/projects/{projectId}/agents/{agentId}`。
- **AC-20** 给定保存一条 `kind` 不受支持（或必填字段缺失）的通道配置，当请求保存时，则返回校验错误（`bad_request` 语义）并在 Settings 显示可读原因，且已存在的其他通道配置保持不变。

### 3.7 FR-6 QQ 邮箱 SMTP 通道（首个 provider，P0）

**描述**

- provider `kind: qq-email`，经 SMTP 发信；具体邮件客户端库（例如 Nodemailer 类方案）由技术方案选型，需要向 `apps/server/package.json` 新增依赖（当前无邮件依赖）。
- 配置字段与默认值（PRD 规定语义与默认值；字段名最终由技术方案定）：
  - `host` 默认 `smtp.qq.com`
  - `port` 默认 `465`
  - `secure` 默认 `true`（对应 465 的 Implicit TLS；`port = 465` 必须 `secure = true`，`port = 587` 必须 `secure = false`/STARTTLS，否则保存时校验失败并提示）
  - `user`：QQ 邮箱地址
  - `credentials.authCode`：QQ 邮箱**授权码**（不是 QQ 登录密码；独立凭证字段、掩码显示）
  - `from`、`to`：默认均等于 `user`（建议 `from`/`to` 同一个 QQ 地址）；允许显式配置
- 发送形态：**一条通知 = 一封邮件**（P0 不做摘要合并，见 FR-12）；主题与正文按 FR-8 的白名单渲染；正文纯文本即可（无附件、无图片、无 tracking）。
- 错误映射（可测）：
  - 认证失败（授权码错误/失效）、配置缺失、端口与加密不匹配 → `fatal_config`：不重试；Settings 显示可读原因并提示「检查授权码（不是 QQ 密码）」。
  - 连接被拒 / TLS 握手失败 / SMTP 5xx 临时错误 → `retryable`：按 FR-7 重试。
  - 收件人被拒（如 550 收件人不存在） → `fatal_recipient`：不重试，Settings 显示原因。
  - 超时 / 连接中断（无法确认服务器是否已接收） → `unknown`：不自动重发；投递记录标注 `duplicate_risk`（结果未知，可能已送达）。
- 不做入站：不处理回信、不解析回复；所有动作在 Brook UI 完成。
- 附注：邮件域的 SPF/DKIM/DMARC 由 QQ 邮箱侧负责，Brook 不配置也无法观测对方是否进垃圾箱（见 §9.3 R-3）。

**验收标准**

- **AC-21** 给定 `host=smtp.qq.com`、`port=465`、`secure=true`、有效的 `user` 与 `authCode`、`from`、`to`，当调用「发送测试通知」时，则通道通过 SMTP 发出测试邮件并返回成功结果（测试使用 stub/mock SMTP 验证连接参数与发信流程，不做真实外发）。
- **AC-22** 给定 `port=465` 且 `secure=false`（或 `port=587` 且 `secure=true`）的配置，当保存时，则校验失败并给出明确原因（端口与加密方式不匹配），且不会发起任何发送。
- **AC-23** 给定 SMTP 认证失败（授权码错误），当通道尝试发送时，则投递记录为失败 + `fatal_config` 分类且不再自动重试；Settings 最近投递中能看到该错误与「检查授权码」提示。
- **AC-24** 给定 SMTP 连接超时或服务端中断，当通道尝试发送时，则结果分类为 `unknown`，不自动再次重发（该 `deliveryKey` 的尝试次数不增加），并在投递记录中标注 `duplicate_risk`。

### 3.8 FR-7 投递管线：去重 / 重试 / 重启对账 / 解决标记 / 不阻塞（P0）

**描述**

- **去重键**：`deliveryKey = itemId + ':' + channelId`（同一事项在不同通道各自独立；见 §9 Q5）。一旦某 `deliveryKey` 成功投递（`sent`），终身不再自动重发（除非人工删除投递记录文件，导致最坏情况下重复一次，但不丢项目事实）。
- **投递状态**（记录在案，语义固定）：
  - `pending`（待投递）、`sending`（发送中）、`sent`（成功）、`failed`（最终失败或尚未成功的失败尝试，附错误分类与尝试次数）、`skipped`（不再需要发送，如事项已解决/重复触发/项目删除）；
  - 另记事项解决字段（如 `resolvedAt`）：事项已不成立 → 标记 resolved（不删除记录，不撤回已发邮件）。
- **重试**（默认值，可配置）：
  - 仅 `retryable` 重试；重试上限默认 **3 次**（初始尝试 + 最多 3 次重试）；
  - 指数退避 + jitter（建议基准 30s，倍增，上限如 10 分钟）；
  - 重试之间 `deliveryKey` 不变；每次尝试追加一条记录或更新同一记录（由技术方案定，但**必须可看出尝试次数**）。
  - `fatal_config` / `fatal_recipient` / `unknown` 不重试。
- **重启对账**：服务（coordinator 进程）启动并加载完项目后，重新派生当前 attention，与投递记录求差集：
  - 当前仍成立、但没有任何 `sent` 记录且不处于最终失败的事项 → 进入 `pending` 并投递（不丢）；
  - 已有 `sent` 记录的事项 → 不重发（不重复）；
  - 记录中存在、但事项已不在 attention 中的 → 标记 resolved；
  - 上次进程在 `sending` 状态中断的 → 按 `unknown` 处理（记录 `duplicate_risk`，不自动重发，宁少发不多发）；
  - 对账完成这件事本身要可观测（例如投递记录/日志中有对账时间或以新增的对账记录表示，由技术方案定）。
- **解决标记**：当项目状态变化导致事项不再成立（问题被回答/关闭、评审已决定、已提交、节点重试/通过、节点/项目被删除）时：若尚未发送 → 置 `skipped` 且不发送；若已发送 → 标 resolved。邮件通道 `supportsUpdate=false`，因此**不追发「已解决」邮件**（避免噪声）。
- **不阻塞**：投递必须发生在项目状态提交**之后**的独立异步路径中；`ProjectActor` 的串行命令（`runCommand`，每个项目一个 actor 顺序执行）不得等待任何通道调用；通道的失败、超时、重试、重试耗尽都不得改变项目状态、不写项目事件、不影响 `awaiting_answer` / `awaiting_review` 的行为与 owner 动作的响应时延。
- **运行位置**：只在 coordinator 进程运行（`apps/server/src/main.ts`：`BROOK_ROLE=worker` 时直接 `runWorker()` 并 return，不创建 `ProductService`）；同一 app-data 仅允许一个 coordinator 实例（仓库已有 `locks/service.lock` 单实例锁，无需新增机制）。
- **存储**（建议，最终由技术方案定）：`<workspace-root>/notifications/deliveries.jsonl` 追加式写投递记录（只记元数据：时间、`deliveryKey`、`itemId`、`channelId`、`kind`、`projectId`、`agentId`、`round`、结果、错误分类、错误消息（截断）、尝试次数、外部消息 id、resolved 标记）；运行期临时状态（首次观察时间、下次重试时间）可放 `<workspace-root>/notifications/state.json` 或同等文件。**不写通知正文/摘要原文/凭证**。不写入项目 `progress/` 或 `workspace/`（通知是应用级运行状态，不是项目内容；项目复制/搬到其它机器不应带走别人的通知状态）。文件可删除后从当前 attention 重建（最坏重复，不丢项目事实）。
- **项目事件**：不把通知投递写进 `progress/events.jsonl`（保持项目事件只记录项目动作与状态的事实语义）；投递事实在应用级投递记录里可查。

**验收标准**

- **AC-25（去重）** 给定某事项的 `deliveryKey` 已是 `sent`，当后续评估再次看到该事项仍成立时，则不再次调用通道发送（可记录一次 `skipped`/重复触发记录），该 `deliveryKey` 的 `sent` 次数保持 1。
- **AC-26（多通道扇出）** 给定两个通道同时启用，当同一事项出现时，则两个通道各发送一次（两个 `deliveryKey`），互不影响；一个通道失败不影响另一个通道。
- **AC-27（重试上限）** 给定某通道对同一 `deliveryKey` 持续返回 `retryable`，当达到重试上限（默认 3 次重试）后，则该 `deliveryKey` 记为最终失败，不再自动尝试；Settings 可见失败分类、尝试次数与失败原因。
- **AC-28（重启补发）** 给定一条合格事项在服务停止时仍为 `pending`（尚未发送），当服务重启并完成对账后，则该事项被补发且最终记录 `sent`（若仍成立）。
- **AC-29（重启不重复）** 给定某 `deliveryKey` 已 `sent`，当服务重启并完成对账后，则不会再次为该事项发送。
- **AC-30（解决标记）** 给定已 `sent` 的 `agent_question` 通知，当 owner 在 UI 回答该问题后，则该事项的投递记录被标记 resolved 且不再产生新通知；给定该问题在发送前被回答/关闭，则记录 `skipped` 且从未调用通道发送。
- **AC-31（不阻塞）** 给定通道持续失败（例如注入一个总是立即报错或永不返回的 fake 通道），当 owner 发起回答/批准/重试等动作并驱动项目状态变化时，则这些动作的成功/失败、状态迁移与事件序列与通道正常时完全一致，且动作响应不被通道拖慢（可用命令完成时间/超时断言）。
- **AC-32（删除项目）** 给定某个项目被删除（`ProductService.deleteProject`），当随后评估/对账运行时，则该项目下所有未发送事项不再投递（记 `skipped`），已发送记录保留为历史，不报错。

### 3.9 FR-8 通知内容最小化与安全边界（P0）

**描述**

- 通知内容采用**白名单**（只允许以下字段，其余一律不进入通知）：
  1. `projectName`（项目名）
  2. `agentTitle`（节点标题）
  3. 通知类型的人类可读标签（`agent_question` / `review_due` / `draft_ready` / `agent_failed` /（如纳入）`waiting_for_worker`）
  4. `round`
  5. **截断摘要**（见下）
  6. 可选深链（仅当 `publicBaseUrl` 配置了，见 FR-5）
  7. 生成时间
- **摘要来源**：
  - `agent_question`：取 `AgentQuestion.question` 的截断（注意：`buildInbox` 的 `questionPreview` 是**未截断**的全文，`projections.ts` L154；`deriveOwnerPending` 则按 200 字符截断，L102–105。通知需按自己的上限截断）；
  - `agent_failed`：`failure_reason` 枚举值 + 固定说明（**不带**异常堆栈、attempt 日志、模型输出）；
  - `review_due` / `draft_ready` / `waiting_for_worker`：固定文案 + 必要状态（如 `aiDraft`、`waiting_reason`），不复制产物内容。
- **默认截断上限**：摘要 ≤ **500 字符**（服务端截断，超出以 `…` 结尾）；通道 `capabilities.maxBodyChars` 更小时按通道上限截断（建议邮件默认 `maxBodyChars = 1000`）。这两个值均为可配置常量（具体放置与技术方案定）。
- **永不发送**（硬约束）：
  - `config.yaml.environment` 的任何值（该段语义是给脚本与 prompt 用的非密环境变量，见 §1.1）；
  - 通道凭证（授权码等）；
  - `workspace/records/` 内容；
  - 完整日志、attempt 日志、模型会话内容、工作区文件内容；
  - 超过截断长度的完整问题原文；
  - 任何 secret / token / API key。
- **渲染在服务端**：provider 只做传输；provider 收到的对象是已最小化、已截断的通知对象，**不含**项目快照、不含 `environment`、不含项目文件路径列表。
- 主题行同样遵守白名单（建议：`[Brook] 项目名 · 类型标签 · 节点标题`），不得包含白名单之外的字段；若主题带摘要，同样须遵守截断上限。
- 邮件正文应说明「这是单向通知，请到 Brook 中处理；直接回复本邮件不会被处理」（降低误解），但不含任何可回传的动作说明。

**验收标准**

- **AC-33** 给定一条 `agent_question` 通知，当渲染并发送时，则正文与主题只包含白名单字段；把通知文本与以下内容做包含断言——项目 `environment` 的每个值、通道授权码、`workspace/records/` 任一条内容、attempt 日志任一条内容——均不得出现。
- **AC-34** 给定一条问题原文长度超过摘要上限，当渲染通知时，则通知中的摘要长度 ≤ 配置上限（默认 500 字符）并以省略号结尾；完整问题只存在于 Brook UI。
- **AC-35** 给定一条 `agent_failed` 通知，当渲染时，则失败描述只包含 `failure_reason` 与固定说明，不包含异常堆栈、详细错误文本或 attempt 日志。
- **AC-36** 给定投递记录文件，当检查任一记录行时，则不含通知正文、摘要原文、授权码或 `environment` 值（只含元数据字段）。

### 3.10 FR-9 Settings 可见性与测试通知（P0）

**描述**

- 在 `apps/web/src/pages/SettingsPage.tsx` 新增 "Notifications" 区域（现有 Settings 已有 Assistant conversation defaults / AI concurrency / Environment variables / System 等卡片，L331 / L500 / L812 / L879），至少包含：
  1. **通知总开关**（启用/停用），显示当前生效状态；
  2. **`publicBaseUrl`** 输入框 + 未配置时的提示（「未配置时通知不含深链」）；
  3. **通道列表**：`id`、`kind`、启用开关、配置字段（host/port/secure/user/from/to 等）、凭证输入框（密码型，回显掩码，不回显明文）、添加/删除通道；
  4. **发送测试通知**按钮（按通道触发 `test()`），显示成功/失败结果与可读失败原因（如「授权码错误」）；测试发送不产生事项投递记录（或单独标记为 test，由技术方案定）；
  5. **最近投递**列表：时间、通道、事项（kind + 项目名 + 节点标题 + round）、结果（sent/failed/skipped/resolved）、错误分类、重试次数、失败原因；**不展示消息正文**；默认显示最近 50 条；
  6. 空状态与未启用状态说明（未启用时不应报错）。
- **后端接口**（REST，沿用 `apps/server/src/app.ts` 现有风格与 `ApiError` 契约，下列为建议语义、最终路径/字段由技术方案定）：
  - 读取通知设置（总开关、`publicBaseUrl`、通道列表（凭证掩码）、各通道 `capabilities`）
  - 保存通知设置（校验 + 保留掩码占位符的原值 + 立即生效）
  - 查询最近投递记录（限条数；只返回元数据）
  - 对某通道发送测试通知（返回结果与错误分类）
- **可观测**：上述数据来自文件（`config.yaml` 的 `notifications` 段 + `notifications/` 投递记录），符合 `docs/PRINCIPLES.md` §2「所有内容对用户都是可见的」；不引入只有内部才能解释的隐藏状态。
- 保存/测试失败的错误要在页面上可读显示（沿用现有 `errorMessage` / `ErrorBanner` 模式）。
- 更新 `apps/web/src/pages/SettingsPage.tsx` L980 的版本范围文案（见 FR-10）。

**验收标准**

- **AC-37** 给定通知未启用且尚未配置通道，当打开 Settings 的 Notifications 区域时，则显示「已关闭」状态与配置引导，无报错。
- **AC-38** 给定已保存一条 QQ 邮箱通道配置，当进入 Settings 的 Notifications 区域时，则授权码输入框只显示掩码值，不出现明文；同时可见该通道的启用状态与 `kind`。
- **AC-39** 给定点击「发送测试通知」，当通道可用时则显示成功与时间；当失败时则显示错误分类与可读原因（如「授权码错误，检查授权码是否为 QQ 密码以外的 16 位授权码」），页面不崩溃。
- **AC-40** 给定存在最近投递记录，当加载 Notifications 区域时，则列表展示最近若干条（默认 50）的时间、通道、事项标识、结果、错误分类与重试次数，且不展示通知正文。
- **AC-41** 给定用户在 Settings 关闭通知总开关并保存，当随后出现新的待通知事项时，则不发生任何发送（无需重启即生效）；再把开关打开后，仍成立的当前事项可被投递一次（受 AC-12 约束）。

### 3.11 FR-10 范围声明与文档更新（P0）

**描述**

把「不做外部通知」的绝对声明改为「外部通知默认关闭，显式配置通道后启用；P0 仅单向通知 + 深链，不做动作回传」。至少覆盖：

| 位置 | 现状写法 |
|---|---|
| `README.md` L121 | "there are no external notifications, reminders, or escalation" |
| `README.md` L1045 | "no notification or @mention subsystem" |
| `README.md` L1216–1217 | "no ... external notifications"（Scope） |
| `README.md` 文档索引 L39–45 | 需新增本 PRD 的条目 |
| `docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md` | AC-14（L510）及 L65 / L121 / L332 / L479 / L537–538 的范围表述 |
| `docs/PRD-Agent-User-Questions-v0.5.md` | AC-39（L399）及 L20 / L61 / L370 / L411 / L437 的范围表述 |
| `docs/PRINCIPLES.md` L399 / L401 | 准则 04 当前边界：「没有外部通知/提醒/升级」/ 方向见 Draft 草稿 |
| `apps/web/src/pages/SettingsPage.tsx` L980 | "No realtime collaboration, mentions, or external notifications." |
| `docs/RESEARCH-IM-Owner-Notifications.md` | 状态可从 Draft 更新为「P0 已进入 PRD」（可选） |

- 更新后的表述要同时保留仍未做的部分：不做多用户、@mention、群聊、动作回传、提醒升级、数据库；默认关闭。
- 新 PRD 归档路径建议沿用现有序列：`docs/PRD-Owner-Notifications-v0.10.md`（最终编号以项目约定为准；本文档写入工作区 `artifacts/prd.md` 作为评审稿）。

**验收标准**

- **AC-42** 给定实现与文档更新完成后，当在仓库中检索「no external notifications」「不做外部通知」「external notifications」等表述时，则不再存在「完全没有外部通知」的绝对声明（历史版本文档中作为旧范围引用的除外），相关位置统一改为「默认关闭、显式配置后启用；仅单向通知 + 深链」的语义，且 README 的文档索引包含本 PRD。

### 3.12 后续需求候选（P1 / P2，不计入本轮验收）

> 列出以保留演进方向，**不是**本次交付内容，不写验收标准。

| FR | 名称 | 优先级 | 说明 |
|---|---|---|---|
| FR-11 | 多通道扇出与「更多通道」provider | P1 | 在 P0 SPI 上新增 provider（企业微信 / 飞书 / 钉钉 / Slack / 通用 webhook / ntfy）；按通道能力支持「事项解决后更新已发消息」（`supportsUpdate=true`）。P0 只实现 `qq-email`。 |
| FR-12 | 通道节流/合并摘要、手动重发、按 kind 策略 | P2 | 同项目多条事项合并为一封摘要；对 `unknown` / `failed` 在 Settings 提供「重发」；按 kind 的开关与静默时段；指定 `per-channel policy`。另外 `waiting_for_worker` 若 Q2 选择不纳入，也可在此阶段评估补进 Inbox。 |
| FR-13 | 动作回传（IM 内回答/批准/重试） | P2 | 需要先有「结构化请求对象 + 身份绑定 + revision 校验 + 幂等」四件套；见 `docs/RESEARCH-IM-Owner-Notifications.md` P1/P2 规划。本轮**明确不做**。 |

---

## 4. 非功能需求

| 编号 | 类别 | 要求 |
|---|---|---|
| **NFR-1** | 及时性 | 状态落盘到首次投递尝试的延迟目标：典型 ≤ 10 秒，p95 ≤ 60 秒（评估/分发周期默认 5–10 秒；不受 `appConfig.ai.concurrency` 影响）。重启后对账应在服务可服务后尽快（建议 ≤ 30 秒）完成。 |
| **NFR-2** | 「稳定通知到」的验收口径 | **明确定义**：对每个合格事项，在已启用通道上至少产生一次「成功提交给服务端」的结果（QQ 邮箱：SMTP 服务器已接受，记为 `sent`）；失败时有可分类原因与有限次自动重试；重启不丢、不重复；全过程在 Settings/投递记录可见。**不承诺**「邮件一定进入收件箱/不被判垃圾」（Brook 无法观测送达，见 §9.3 R-3）。 |
| **NFR-3** | 安全 / 凭证 | 授权码等只存 `credentials` 字段（`config.yaml` 权限 0600）；API 与 UI 一律掩码；不进入 `environment`、项目文件、`records/`、prompt、事件、日志与通知正文；不默认绑定公网地址（沿用默认 `127.0.0.1`）。 |
| **NFR-4** | 权限与部署 | 单 owner、无登录/无多用户；不新增对外端口或入站端口，不新增入站回调；通知只在 coordinator 进程运行（worker 角色不发送）。 |
| **NFR-5** | 可观测性 | 投递记录文件（追加式、元数据）+ Settings 最近投递列表 + 服务日志（元数据）；失败可区分 `retryable` / `fatal_config` / `fatal_recipient` / `unknown`；对账、跳过、解决可查。不记录通知正文。 |
| **NFR-6** | 兼容性 | 旧 `config.yaml`（无 `notifications` 段）加载后自动补默认值且不报错；`app-config/v1`、`inbox/v1` 不变；`InboxItem`、`inboxItemKindSchema` 不变（除非 Q2 改选）；通知关闭时现有 API/UI 行为与现状完全一致；不新增必需的部署参数。 |
| **NFR-7** | 可扩展性 | 新增一个通道 = 新增 provider（实现 SPI）+ 注册 `kind` + 该 provider 的配置 schema；不改 attention 派生、投递状态机、投递记录格式与 Settings 的通用列表结构（Settings 的配置表单可随 provider 的字段自描述扩展，具体由技术方案定）。 |
| **NFR-8** | 可靠性与幂等 | 去重跨重启有效（落盘）；同 `deliveryKey` 最多一次成功投递；重试有上限；`unknown` 不自动重发；`sending` 中断按 `unknown` 处理。 |
| **NFR-9** | 性能/规模 | 派生耗时与现有 `buildInbox` 同量级（O(项目数 × 节点数 + 开放问题数)）；投递记录为追加式文件，Settings 查询只读尾部 N 条（默认 50）；不做全量重算以外的额外索引/DB。 |
| **NFR-10** | 测试性 | 单元测试（`packages/core/test`，vitest）覆盖派生、去重、重试、对账、解决标记；服务端测试（`apps/server/test`）覆盖配置掩码、API 校验与 fake 通道端到端；**禁止真实外发**（SMTP 用 stub/mock）；现有测试（含 `packages/core/test/projections.test.ts`、`apps/server/test/integration.test.ts`）全部保持通过。 |

---

## 5. 现状与影响分析（基于当前代码）

### 5.1 相关能力盘点

| 能力 | 代码位置（文件 + 符号） | 判定 |
|---|---|---|
| Inbox 投影（4 类，稳定 id） | `packages/core/src/projections.ts` `buildInbox`（L118）、`inboxKindOrder`（L14）；`packages/contracts/src/project.ts` `inboxItemKindSchema`（L93）、`inboxItemSchema`（L101）、`inboxFileSchema`（L116） | **已有（复用 id 规则，不改输出）** |
| Inbox 持久化与聚合 | `project-actor.ts` L1189 写 `progress/inbox/inbox.json`、L1446 广播 `inbox.changed`；`service.ts` L1525–1526、L1594 `aggregateInbox`；`apps/server/src/app.ts` L825–831 | 已有（不改） |
| owner 待办派生 | `projections.ts` `deriveOwnerPending`（L66）、`OwnerPendingKind`（L35）；消费方 `conversation-tools.ts` L525、`conversation-start.ts` L770 | 已有；**没有稳定 id**、类型名与 Inbox 不同（`submit_required` / `question_open`）→ 只可参考条件，不作通知 id 来源 |
| 节点状态与失败原因 | `packages/contracts/src/agent.ts` `agentPhaseSchema`（L6）、`waitingReasonSchema`（L15）、`failureReasonSchema`（L20）、`coordinatorAgentStateSchema`（L96）；`packages/core/src/state-machine.ts` `isHumanLocked`（L89）、`failAgent`（L123） | 已有（复用判定） |
| coordinator 重试与预算 | `packages/core/src/coordinator.ts` `coordinatorForAgent`（L15）、`coordinatorMaxCalls`（L23）、`coordinatorTokenLimit`（L27）、`coordinatorRetryBlockedBy`（L40）；`project-actor.ts` `enqueueCoordinatorsForEvents`（L1474）、`enqueueCoordinatorIfEligible`（L1481）、`prepareCoordinatorAttempt`（L3025）；`contracts/workflow.ts` `DEFAULT_COORDINATOR_MAX_CALLS`（L148） | 已有（复用「是否还能自动重试」判定） |
| SSE 失效通知 | `apps/server/src/sse.ts` `SseHub`（L4，无缓冲/无重放）；`packages/contracts/src/api.ts` `sseEventSchema`；`apps/web/src/hooks.ts` `useGlobalStream`（L440） | 已有，**不能作为通知源** |
| 应用配置 schema 与读写 | `packages/contracts/src/config.ts` `appConfigSchema`（L55–83，无 `notifications` 段）；`packages/core/src/config.ts` `defaultAppConfig`（L7）、`loadAppConfig`（L160）、`patchConfigFile`（L213）、`saveEnvironmentSettings`（L250）等 | **可扩展**（新增 `notifications` 段与保存函数） |
| 凭证掩码模式 | `packages/contracts/src/settings.ts` `ENV_SECRET_MASK`（L8）；`apps/server/src/environment-settings.ts` `isSecretKey`（L8）、`maskEnvironment`（L12）、`mergeEnvironment`（L20）；`agent-settings.ts` 中同类 `redactSecrets` | **可扩展**（沿用模式；注意 `isSecretKey` 不匹配 `authCode`） |
| 环境变量用途 | `packages/core/src/project-actor.ts` L2424（`renderEnvironmentValues` 展开进 prompt）、L2506（script worker `env`）、L2563（MCP env）；`apps/server/src/worker.ts` L676 | 已有（**必须隔离凭证**） |
| Settings UI | `apps/web/src/pages/SettingsPage.tsx` 卡片（L331 / L500 / L812 / L879）、L980 版本范围；`apps/web/src/hooks.ts` `useEnvironment`（L405）、`useSystem`（L207）；`apps/web/src/types.ts` | **可扩展**（新增 Notifications 卡片） |
| 服务装配与进程角色 | `apps/server/src/bootstrap.ts` `createService`（L31）、`apps/server/src/main.ts` L20–27（`BROOK_ROLE=worker` 直接 `runWorker()`）；`packages/core/src/service.ts` `initialize`（L402）、`startScheduling`（L426）、`shutdown`（L430）、`addProjectDeletionHook`（L1820） | **可扩展**（装配 dispatcher；只 coordinator 运行） |
| 邮件依赖 | `apps/server/package.json`（无邮件库）；`pnpm-lock.yaml` 无 `nodemailer` | **需新建** |
| 通知派生 / SPI / dispatcher / 投递记录 | 未在代码中找到（全仓库检索 notification/notifications 仅命中 `worker-manager.ts` 注释、对话模块内部 `notify` 回调与 MCP 协议方法名，无通知子系统） | **需新建** |
| 范围声明 | `README.md` L121 / L1045 / L1216–1217；`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md` L510 等；`docs/PRD-Agent-User-Questions-v0.5.md` L399 等；`docs/PRINCIPLES.md` L399；`SettingsPage.tsx` L980 | **需修改** |

### 5.2 关键现状判断（逐条 + 依据）

1. **「需要 owner 处理」的稳定 id 已经存在，但只对 4 类**：`buildInbox()` 生成的 `id` 形如 `${project.id}:${def.id}:question:${question.id}` / `:review:${agent.round}` / `:draft:${agent.round}` / `:failed:${agent.round}`（`projections.ts` L139 / L150 / L161 / L174）。`deriveOwnerPending()` 覆盖了 `waiting_for_worker` 但没有 id 字段（`OwnerPendingItem`，L42–52）。
2. **`buildInbox` 的 `agent_failed` 出现得比「需要 owner」早**：只要 `agent.status === 'failed'` 就会生成 Inbox item（L136–143），即使 coordinator 正在自动重试。→ 通知不能直接照搬 Inbox 的 `agent_failed`，必须加 FR-2 的「coordinator 结束后才通知」条件。
3. **`buildInbox` 的 `questionPreview` 是全文**（L154 `questionPreview: question.question`），而 `deriveOwnerPending` 已有 200 字符截断先例（L102–105）。→ 通知必须先截断，不能直接复用 `questionPreview`。
4. **`draft_ready` 的判定依赖 `hasAutomatedWorker(def)` 与 `agent.ai.completed_round === agent.round`**（L164–172）。→ 派生复用同样条件，避免「没有 AI 参与的 owner_submit 节点」误报。
5. **SSE 只是 UI 失效信号**：`SseHub.broadcast` 只 `res.write` 给当前连接（`sse.ts` L32–50），没有事件缓存或 last-event-id 重放；`inbox.changed` 在每次状态变化后广播（`project-actor.ts` L1446）。→ 通知必须从持久状态派生（FR-1），不能订阅 SSE 或内存事件。
6. **项目按 actor 串行执行命令**：`ProjectActor` 的 `runCommand` 串行处理项目命令（`docs/PRINCIPLES.md` §4.2「单一写者」）。→ 投递不能放进 actor 命令内（FR-7 不阻塞）。
7. **`environment` 会外流到 prompt 与 script worker**：`renderEnvironmentValues(ai.prompt, this.environment())`（L2424）、script `env: this.environment()`（L2506）、MCP 环境（L2563）、worker 读 `config.environment`（`worker.ts` L676）。→ 邮箱授权码等不能放 `environment`（FR-5）。
8. **配置文件已用于存凭据**：`patchConfigFile` 注释写明 "The file can contain credentials entered in the UI, so keep it owner-readable"，写入后 `fs.chmod(configPath, 0o600)`（`packages/core/src/config.ts` L211–234）。→ 通知凭证放 `config.yaml` 的独立 `credentials` 字段与现有先例一致（现有 `agent-settings` 也把 API key 存 `config.yaml` 的 runtime options）。
9. **`isSecretKey` 正则覆盖不到 `authCode`**：`/(api[_-]?key|token|secret|password)/i`（`environment-settings.ts` L8）匹配 `apiKey` / `token` / `secret` / `password`，不匹配 `authCode` / `authorizationCode` / `smtpAuth`。→ 通知凭证必须显式掩码，不能依赖该正则（FR-5）。
10. **coordinator「是否还能自动重试」的判定集中于两处**：`enqueueCoordinatorIfEligible`（L1481）与 `prepareCoordinatorAttempt`（L3025），共同条件包括 `loop.status === 'failed'`、loop `budget.max_calls` / `max_tokens`、`agent.coordinator.calls >= coordinatorMaxCalls`、`coordinatorTokenLimit`、`agent.coordinator.active_attempt_id` 为空。另有 `coordinatorRetryBlockedBy` 阻止对 human-locked 节点的重试（`coordinator.ts` L40）。→ FR-2 的 `agent_failed` 条件应为这些条件的并集，实现时可抽共享 predicate。
11. **重启恢复已有机制**：`ProjectActor` 启动时会把中断的 AI attempt 记为 `agent_lost_on_restart` 并 `failAgent(…, 'agent_failed')`（`project-actor.ts` L437–463），把遗留的 coordinator attempt 标为 `coordinator_lost_on_restart`（L465–480）。→ 通知对账（FR-7）应在项目恢复完成之后进行（可挂在 `ProductService.initialize`（`service.ts` L402）之后，`startScheduling` 前后由技术方案定）；由重启产生的 `agent_failed` 同样适用 FR-2 规则（coordinator 仍可自动重试时不通知）。
12. **单实例锁已存在**：`docs/PRINCIPLES.md` §3.1 文件地图列出 `locks/service.lock`；`packages/core/src/service.ts` L412 `ensureDir(path.join(this.appDataDir, 'locks'))`。→ 同一 app-data 只有一个 coordinator，不需要额外「通知 leader 选举」。
13. **项目删除有钩子**：`ProductService.addProjectDeletionHook`（`service.ts` L1820；`bootstrap.ts` L110–112 用它清理 conversation 引用）。→ 可用于清理/收敛通知事项与投递状态（FR-7 AC-32）。
14. **设置保存的通用模式**：`/api/environment` 的 GET/PUT（`app.ts` L496–503）+ `environment-settings.ts` 掩码合并 + `service.updateEnvironment` + `saveEnvironmentSettings`。→ 通知设置可完全沿用（FR-9）。
15. **测试基线**：`packages/core/test/projections.test.ts` 已有 `deriveOwnerPending` / `deriveProjectStatus` 的测试；`apps/server/test/integration.test.ts` 是大型集成测试。→ 新测试放在对应目录，且不改变既有断言的预期。

### 5.3 需改动点清单（按包）

| 包 / 文件 | 变更类型 | 内容 |
|---|---|---|
| `packages/contracts/src/config.ts` | 改造 | `appConfigSchema` 新增 `notifications` 段（含 `enabled`、`publicBaseUrl`、`channels`；默认值兼容旧配置） |
| `packages/contracts/src/notifications.ts`（新）+ `index.ts` | 新增 | `NotificationKind`、设置视图（含掩码凭证）、设置更新 schema、通道能力 schema、投递记录视图、测试结果 schema |
| `packages/contracts/src/index.ts` | 改造 | 导出新模块 |
| `packages/core/src/projections.ts` | 改造/新增 | 新增 attention 派生纯函数（建议放在此文件或新文件 `notifications/attention.ts`）；**不改** `buildInbox` / `deriveOwnerPending` 现有输出 |
| `packages/core/src/notifications/*`（新） | 新增 | 通道 SPI、通道注册表、dispatcher、投递记录存储与对账（具体拆分由技术方案定；`qq-email` provider 可放 core 或 server，取决于依赖归属，待技术方案定） |
| `packages/core/src/config.ts` | 改造 | `defaultAppConfig` 补 `notifications` 默认值；新增保存通知设置的函数（复用 `patchConfigFile`） |
| `packages/core/src/service.ts` | 改造 | 暴露通知设置读写、投递记录查询、测试发送；在 `initialize` / `startScheduling` / `shutdown` 中启动与停止 dispatcher；项目状态变化后触发评估；与 `addProjectDeletionHook` 协同 |
| `apps/server/src/app.ts` | 改造 | 新增通知设置/投递记录/测试发送路由，沿用 `ApiError` 契约 |
| `apps/server/src/bootstrap.ts` | 改造 | `createService` 装配 dispatcher/注册表/provider 并注入 `ProductService` |
| `apps/server/src/main.ts` | 复核 | 确认仅 coordinator 创建服务（现状已满足：`BROOK_ROLE=worker` 直接返回）；无需改逻辑或仅加断言 |
| `apps/server/src/notification-settings.ts`（新） | 新增 | 通知设置读写与显式凭证掩码（参照 `environment-settings.ts`） |
| `apps/server/package.json` | 改造 | 新增邮件客户端依赖（选型待技术方案） |
| `apps/web/src/pages/SettingsPage.tsx` | 改造 | Notifications 卡片（总开关、publicBaseUrl、通道配置、测试发送、最近投递）；更新 L980 文案 |
| `apps/web/src/hooks.ts` / `types.ts` | 改造 | 查询/变更 hooks 与类型 |
| `apps/web/src/styles.css` | 改造 | 新卡片样式（可选） |
| 测试：`packages/core/test/*`、`apps/server/test/*`、`apps/web/test/*` | 新增 | 见 NFR-10 与各 AC |
| `README.md`、`docs/PRD-*.md`、`docs/PRINCIPLES.md`、`docs/RESEARCH-IM-Owner-Notifications.md` | 改造 | FR-10 范围声明与索引 |

### 5.4 技术风险（现状层面）

| 编号 | 风险 | 依据 | 缓解方向 |
|---|---|---|---|
| TR-1 | SMTP 结果是「未知」而非「失败」：超时/取消后无法确认对方是否已接收，盲目重发会造成重复通知 | `artifacts/analysis.md` §3.2（外部依据来源 [31]）；与 FR-7 的状态机要求一致 | `unknown` 分类不自动重发、记录 `duplicate_risk`；宁少发不多发 |
| TR-2 | 崩溃窗口：进程在 `sending` 时被杀，重启后无法判断是否已发出一半 | 现状无幂等/事务（文件存储） | 对账把 `sending` 按 `unknown` 处理（不自动重发） |
| TR-3 | 通知限制与 Inbox 不一致：`waiting_for_worker` 不进 Inbox（Q2） | `buildInbox` 4 类 vs `deriveOwnerPending` 5 类 | PRD 显式列为 Q2 决策；不在同一需求里悄悄改 `inbox/v1` |
| TR-4 | 失败突增（多个节点同时 failed / waiting）可能瞬间发出多条邮件 | 无节流机制（现状无通知层） | P0 先按「每事项每通道一次 + 可靠去重」；节流/合并摘要列 P2（FR-12）；QQ 侧限制未核实（§9.3） |
| TR-5 | `agent_failed` 判定与调度竞态：coordinator attempt 刚入队但尚未 `active_attempt_id` 时被评估 | `enqueueCoordinatorIfEligible` 同步入队（`project-actor.ts` L1481），`AttemptScheduler.enqueueCoordinator`（`scheduler.ts` L152，用 `queued` 去重键 `${projectId}:coordinator:${agentId}`） | 评估在状态提交之后、下个 tick 进行；技术方案需保证 evaluator 能看到排队中的 coordinator job（或加短去抖） |
| TR-6 | 凭证写入 `config.yaml` 仍有被备份/共享泄露风险 | `patchConfigFile` 注释与 chmod 0600（`config.ts` L211–234） | 只存 `credentials`、掩码、不进项目/日志通知正文；文档说明文件敏感度（部署层另可注入，P2） |
| TR-7 | 深链不可达（`publicBaseUrl` 未配置，或手机访问不到内网 Brook） | 默认监听 `127.0.0.1`（`main.ts`/config 默认） | 可选配置 + Settings 提示；无链接时正文仍可读（项目名/节点名/类型）；不阻止发送（AC-19） |
| TR-8 | 邮件被判垃圾 / 延迟抵达（SPF/DKIM/DMARC 由 QQ 邮箱侧负责，Brook 不可观测） | 外部调研 §3.5（来源 [32][33][34][35]），QQ 官方页面未核实（[36]） | NFR-2 明确验收口径为「提交成功」；§9.3 记为能力上限 |
| TR-9 | 评测/测试误发真实邮件 | 需要 SMTP 库与真实凭证 | 测试一律用 fake 通道 / stub SMTP；默认关闭（FR-3）；Settings 发送测试需显式用户点击 |
| TR-10 | 通知状态文件被删除或损坏导致重复或漏发 | 文件存储、无 DB | 可从当前 attention 重建（最坏重复，不丢项目事实）；状态读取失败按「无记录」处理并记错误（默认不重复自动补发？由技术方案定，PRD 要求不因损坏阻塞启动） |

---

## 6. 方案概要（高层，不写详细设计）

### 6.1 分层结构

```text
项目状态（progress/：project.yaml、agents/*/agent.yaml、questions/*.json、inbox/inbox.json）  ← 唯一事实来源（已有）
        │  （状态提交之后，只读）
        ▼
Attention 派生（纯函数；5 类 kind，稳定 itemId = 复用 Inbox id）
        │
        ▼
NotificationDispatcher（独立于 ProjectActor；仅 coordinator 进程）
        · deliveryKey = `${itemId}:${channelId}`
        · 去重 / 有上限退避重试 / 启动对账 / 已解决标记 / 不阻塞
        · 投递记录 → <workspace-root>/notifications/deliveries.jsonl（元数据，不存正文）
        │
        ▼
NotificationChannel SPI（validate / send / test / capabilities；错误可分类）
        ├── qq-email（P0：SMTP 465 Implicit TLS + 授权码）
        ├── fake（测试用，非生产可配）
        └── 未来：wecom / feishu / dingtalk / slack / webhook / ntfy
        │
        ▼
Settings（启用状态 / 通道配置（掩码）/ 测试通知 / 最近投递与失败原因）
```

**三条不变量（建议写进技术方案）**

1. **派生是纯函数**：输入项目状态 + 显式时间，不读网络、不改状态、不产生事件（AC-3）。
2. **投递不反作用于状态机**：dispatcher 只读快照 + 只写自己的投递记录；通道失败不改变 `awaiting_answer` / `awaiting_review` 或任何项目状态（AC-31）。
3. **通道不感知业务**：provider 只拿到最小化通知（白名单 + 截断 +可选深链）+ 自己的配置；拿不到 project 快照、`environment`、项目文件路径（AC-33）。

### 6.2 关键设计决策

| 决策 | 内容 | 理由 |
|---|---|---|
| D1 | 通知源 = 持久状态派生（不是 SSE / 内存事件 / agent hook） | SSE 无重放（`sse.ts`）；agent 不运行时也需通知（failed/waiting/review） |
| D2 | `itemId` 复用 Inbox id；`deliveryKey = itemId:channelId` | 不新造 id；同一事项多通道独立；去重键在重试中保持不变 |
| D3 | dispatcher 在状态提交后异步跑，不在 `ProjectActor` 命令内 | 不阻塞、通道故障不影响流程（FR-7 / AC-31） |
| D4 | 通道 SPI + 按 `kind` 注册 provider；配置即数据 | 业主明确要求「可扩展、新增通道不改核心」（FR-4） |
| D5 | 错误必须可分类 | 重试策略依赖分类（`retryable` / `fatal_config` / `fatal_recipient` / `unknown`） |
| D6 | `unknown` 不自动重发、记录 `duplicate_risk` | SMTP 语义不确定，宁少发不多发（TR-1） |
| D7 | 投递记录放应用级 `<workspace-root>/notifications/`，不写项目 `progress/` 与 `events.jsonl` | 通知是应用级运行状态，不是项目事实；项目可独立携带/复制（`PRINCIPLES.md` §4.9） |
| D8 | 默认关闭；未配置零副作用 | 显式范围变更，未配置时行为与现状一致（FR-3 / FR-10） |
| D9 | 凭证在通道的 `credentials`；掩码用显式字段 | `environment` 会外流到 prompt/script（§5.2-7）；`isSecretKey` 不匹配 `authCode`（§5.2-9） |
| D10 | 邮件 `supportsUpdate=false` → 已解决只在投递记录标 resolved，不追发 | 避免「已解决」噪声邮件 |

### 6.3 备选方案与取舍

| 备选 | 做法 | 结论 |
|---|---|---|
| A. 在状态迁移点内联发邮件（在 actor 命令里） | `failAgent` / 问题创建处直接调 SMTP | **否决**：阻塞项目命令、失败难隔离、无去重/对账、每加通道改核心 |
| B. 用 SSE / 内存事件做通知源 | 订阅 `inbox.changed` 后发信 | **否决**：断线不补发、重启丢失（`sse.ts` 无缓冲） |
| C. 独立外部网关 / 消息队列 / 数据库 | 单独进程 + MQ | **否决（本轮）**：超越文件存储与单机范围（`PRINCIPLES.md` §1/§4）；SPI 已为将来抽离预留（同一 SPI 可搬到独立 gateway） |
| D. 只硬编码 QQ 邮箱单通道 | 直接在设置里写 SMTP 字段 | **否决**：业主明确要求多通道架构 |
| E. 挂在 agent hook / 工具 / prompt（DSH/Codex/Claude hook） | 由模型或 agent 触发通知 | **否决**：没有 agent 运行时（failed/waiting/review）无法触发；「是否通知」会变成模型输出（`docs/RESEARCH-IM-Owner-Notifications.md` §3.7；外部调研 §3.6） |
| F. 邮件里带动作/回传 | 回信/按钮批准 | **本轮不做**：业主明确只做单向 + 深链（非目标） |
| G. 复用 `deriveOwnerPending` 作为通知源 | 直接用它输出通知 | **部分否决**：它没有稳定 `itemId` 且类型名不同；只参考其条件，不复用其输出结构 |
| H. 在 `buildInbox` 里直接把 `agent_failed` 改成「coordinator 结束后才出」 | 改 Inbox 语义 | **否决**：会改变现有 Inbox 行为与已有测试/UI；通知层单独加条件更安全 |

### 6.4 与现有准则的一致性

- **Everything is file**（`docs/PRINCIPLES.md` §1）：通知投递记录是文件（可读、可删、可重建），不引入数据库；`inbox.json` 与 `records/` 继续由现有流程生成。
- **所有内容对用户可见**（§2）：投递记录的字段可经 API/Settings 查看；凭证属于「明确的例外」，掩码显示。
- **超长任务（准则 04）**：解决「owner 不打开 UI 时等待不可发现」的缺口（`docs/PRINCIPLES.md` L399 当前边界）；等待仍是一等状态，通知只是提醒，不改变等待语义。
- **单一写者 / 原子写 / 事件只追加**（§4）：投递记录为追加式文件；dispatcher 不写项目状态。

---

## 7. 数据与接口变更

### 7.1 配置（`<app-data>/config.yaml`）

新增 `notifications` 段（示意，字段名最终以技术方案为准；旧配置缺省时自动补默认值）：

```yaml
notifications:
  enabled: false
  publicBaseUrl: ""            # 可选；空 = 通知不带深链
  channels:
    - id: owner-qq-email
      kind: qq-email
      enabled: false
      host: smtp.qq.com
      port: 465
      secure: true
      user: owner@qq.com
      from: owner@qq.com
      to: owner@qq.com
      credentials:
        authCode: "********"   # 授权码；API/UI 永远掩码；不进 environment
```

- 保存方式：沿用 `patchConfigFile`（只改 `notifications` 段，保留其它字段），写入后 `chmod 0600`。
- `app-config/v1` schema 版本不变（新增可选段；`defaultAppConfig` 补默认值）。

### 7.2 应用级文件（新增）

| 路径 | 类型 | 内容 |
|---|---|---|
| `<workspace-root>/notifications/deliveries.jsonl` | 新增，追加式 | 每条：时间、`deliveryKey`、`itemId`、`channelId`、`kind`、`projectId`、`agentId`、`round`、结果（pending/sent/failed/skipped）、错误分类、错误消息（截断）、尝试次数、外部消息 id、resolved 标记/时间。**不含通知正文/摘要/凭证**。 |
| `<workspace-root>/notifications/state.json`（建议） | 新增 | 运行期状态：首次观察时间（用于去抖）、下次重试时间等。可缺失，缺失时按无记录处理。 |
| `<workspace-root>/notifications/` 目录 | 新增 | 首次启用时创建；全部关闭时不创建（AC-10）。 |

- 不进入项目目录，不随项目复制/迁移；删除后可从当前 attention 重建（最坏重复一次，不丢项目事实）。

### 7.3 明确不动的数据

- `progress/inbox/inbox.json`、`inbox/v1`、`inboxItemKindSchema`、`InboxItem`：不变（除非 Q2 改选「同时补进 Inbox」）。
- `progress/events.jsonl` 的事件类型枚举（`eventTypeSchema`）：**不新增**通知类事件（通知投递不是项目事实）。
- `progress/questions/*.json`、`agents/*/agent.yaml`、`records/*.md`：不变。
- `config.yaml.environment`：不变、不用于凭证。

### 7.4 Contracts / 类型变更（建议）

| 文件 | 变更 |
|---|---|
| `packages/contracts/src/config.ts` | `appConfigSchema` 新增 `notifications: notificationsConfigSchema.default({...})` |
| `packages/contracts/src/notifications.ts`（新增） | `notificationKindSchema`（含候选 `waiting_for_worker`）；`notificationChannelKindSchema`（P0: `'qq-email'`，可扩展）；`notificationChannelCapabilitiesSchema`（`supportsUpdate`、`supportsActions`、`maxBodyChars`）；`notificationSettingsViewSchema`（凭证掩码后的视图）；`notificationSettingsUpdateSchema`（保存入参）；`notificationDeliverySchema` / `notificationDeliveryResultSchema`；`notificationTestResultSchema`（结果 + 错误分类，可复用 `SendErrorClass` 语义） |
| `packages/contracts/src/api.ts` | 可选：`sseEventSchema.type` 新增通知相关事件之一（如 `notifications.changed`）；不加也不影响功能（前端可用 query invalidation） |
| `packages/contracts/src/settings.ts` | 可复用 `ENV_SECRET_MASK` 作为掩码占位符；通知专用的错误分类常量可放 `notifications.ts`（不强制改本文件） |

### 7.5 HTTP API（建议；最终路径/字段留技术方案）

| 方法与路径（建议） | 语义 | 返回 |
|---|---|---|
| `GET /api/notifications/settings` | 读取通知设置视图 | `{ enabled, publicBaseUrl, channels: [{ id, kind, enabled, config（非密）, credentials（掩码）, capabilities }] }` |
| `PUT /api/notifications/settings` | 保存通知设置（校验；掩码占位保留原值；立即生效） | 同上的设置视图 |
| `GET /api/notifications/deliveries?limit=50` | 最近投递记录（元数据，无正文） | `{ deliveries: [...] }` |
| `POST /api/notifications/channels/:id/test` | 发送测试通知（走通道 `test()`） | `{ ok, errorClass?, message? }` |

- 错误统一沿用 `ApiError`（`bad_request`、`business_precondition` 等，`packages/contracts/src/api.ts`）；不新增必要错误码（如需 `not_found` 用于未知通道，可用现有 `not_found`）。
- 测试通知与事项投递分开：测试结果不计入「最近投递」或单独标注 `test`（技术方案定，但不得产生 `deliveryKey` 去重副作用）。

### 7.6 SSE 与前端

- 建议：通知设置保存/测试后，前端 `queryClient.invalidateQueries` 刷新；如加 SSE 事件需同步更新 `sseEventSchema`（可选）。
- 不改 `useGlobalStream` 的现有行为（`apps/web/src/hooks.ts` L440）。

### 7.7 Settings UI 变更（`apps/web/src/pages/SettingsPage.tsx`）

- 新增 "Notifications" 卡片（建议位置：Environment variables 与 System 之间），内容见 FR-9。
- 更新 L980 的版本范围条目（FR-10）。

---

## 8. 里程碑与拆分建议

| 里程碑 | 范围（FR） | 出口标准（可验收） | 主要测试 |
|---|---|---|---|
| **M0 骨架（默认关闭）** | FR-1、FR-3、FR-4（含 fake 通道）、FR-2 规则骨架 | attention 纯派生 + SPI + dispatcher + fake provider 可端到端跑通；默认关闭时零副作用（AC-1~4、10~13、25~26、28~31） | `packages/core/test/`：派生（复用 `buildInbox` id）、去重、重试、对账、解决；`apps/server/test/`：fake 通道端到端 |
| **M1 触发规则与可靠性** | FR-2、FR-7 完整（重试分类/上限、对账、删除项目、不阻塞） | AC-5~9、14~16、27、30、32 全过；注入失败通道下项目流程与现状一致（AC-31） | core 单测 + server 集成 |
| **M2 QQ 邮箱通道** | FR-6（SMTP provider、配置校验、错误映射） | AC-21~24 全过（stub SMTP）；465/secure 断言；认证失败不重试；超时→unknown | `apps/server/test/`（stub SMTP）或 provider 所属包 |
| **M3 配置与 Settings** | FR-5、FR-9 | AC-17~20、37~41 全过；掩码、`publicBaseUrl`、测试通知、最近投递、立即生效 | server 路由测试 + web 组件测试（可选） |
| **M4 安全边界与范围声明** | FR-8、FR-10 | AC-33~36、42 全过；README/PRD/PRINCIPLES/SettingsPage 文案更新；文档索引 | 断言型单测（正文不含敏感值/长度上限）+ 文档检索 |
| **P1/P2（后续）** | FR-11~13 | 不在本轮 | — |

拆分建议：

- 可拆为 2 个实现批次：批次 A（M0–M2，核心 + QQ 邮箱、默认关闭、无 UI 也可用配置验证）→ 批次 B（M3–M4，配置 API/UI 与文档范围更新）。M0 必须先合入（否则后续测试没有 fake 通道）。
- 建议归档 PRD 到 `docs/PRD-Owner-Notifications-v0.10.md`（沿用文档编号序列，最终以项目约定为准）；技术方案单独一份 `docs/TECH-DESIGN-Owner-Notifications-v0.x.md`。
- 验收顺序：先用 fake 通道验证全部 AC，再接真实 QQ 邮箱手工冒烟（`发送测试通知` + 一条真实 `agent_question`），不在自动化测试中真实外发。

---

## 9. 风险、假设与待确认问题

### 9.1 假设与默认值（若业主未提出异议则按此执行）

| 编号 | 假设 / 默认值 | 理由 |
|---|---|---|
| A-1 | **`publicBaseUrl` 可选**；未配置时通知不带链接，Settings 明确提示；不因缺链接阻止发送 | 业主尚未提供访问地址；`inputs/prd-request.md` 待确认第 1 条；深链不可达比没有链接更糟（R-5） |
| A-2 | **`waiting_for_worker` 纳入 P0 通知**（默认开启），去抖 60 秒；**不**同时改 `buildInbox()` / Inbox 4 类 / `inbox/v1`；itemId 用新规则 `${projectId}:${agentId}:waiting:${round}` | `deriveOwnerPending` 已把它列入 owner 待办；该状态无超时、无其他提醒方式；避免改 Inbox 契约影响现有 UI/测试（见 Q2） |
| A-3 | **`agent_failed` 仅在 coordinator 不再自动重试/恢复时通知**；owner 触发失败（`isHumanLocked`：`rejected` / `aborted_by_owner` / `dispatch_cancelled` / `loop_stopped`）不通知；`missing_inputs` / `missing_outputs` 与 `agent_failed` 同样走「等 coordinator 结束」；`paused` 项目不通知 | `inputs/prd-request.md` 待确认第 3 条；`state-machine.ts` `isHumanLocked`（L89）即 owner 触发集合；`enqueueCoordinatorsForEvents` 对所有 `agent.failed` 触发 coordinator |
| A-4 | **消息内容白名单**：项目名、节点标题、类型标签、round、截断摘要、可选深链、时间；摘要 ≤ 500 字符（服务端截断）；永不含日志、`records/`、`environment`、凭证、完整问题原文；渲染在服务端 | `inputs/prd-request.md` 待确认第 4 条；最小高信号；减少泄露面与噪声 |
| A-5 | **凭证**放 `config.yaml` 通道的 `credentials` 字段；掩码返回；不进 `environment`（该段会进 prompt/script）；`isSecretKey` 正则不适用 `authCode`，用显式字段掩码 | `inputs/prd-request.md` 待确认第 5 条；代码事实 §5.2-7/8/9 |
| A-6 | **「稳定通知到」口径**：成功提交给 SMTP 记为 `sent` + 失败可分类重试 + 重启不丢不重 + 投递可见；**不承诺**进入收件箱；同一 `itemId+channelId` 终身只成功投递一次、P0 不做 reminder/升级 | 分析 §6.2-7 的能力上限；业主「能稳定通知到就行」的合理可测化 |
| A-7 | **多通道扇出**：每启用通道各发一条（`deliveryKey = itemId:channelId`）；多通道同时开 = owner 会收到多条通知 | 与 A2A 的 per-task notification config 类似（外部参考）；`inputs` 未要求合并；合并摘要列入 P2 |
| A-8 | 投递记录放 `<workspace-root>/notifications/`（应用级），不写项目 `progress/`，**不写 `events.jsonl`** | `PRINCIPLES.md` §4.9 项目可独立移动；通知不是项目事实 |
| A-9 | `unknown` 结果（超时/中断）**不自动重发**，记录 `duplicate_risk`；`sending` 中断按 `unknown` 处理 | SMTP 语义（外部参考 [31]）；宁少发不多发 |
| A-10 | 投递只在 **coordinator 进程**运行；同一 app-data 单实例（已有 `locks/service.lock`） | `main.ts` L20–27 现状；`PRINCIPLES.md` §3.1 |
| A-11 | **投递记录不自动清理**（追加式文件）；Settings 只显示最近 50 条；清理/轮转列 P2 | 文件小、追加式；可读可审计（§2 可见性） |
| A-12 | 示例中的字段名/API 路径/默认截断常量均为**建议值**，由技术方案最终确定；不影响 AC 的语义 | 避免 PRD 写死实现细节 |

### 9.2 待确认问题（≤5，请业主在 `prd-direction-gate` 确认）

| 编号 | 问题 | 建议默认（见 §9.1） | 备选 |
|---|---|---|---|
| **Q1** | `publicBaseUrl` 未提供时怎么办？ | 可选配置；未配置时通知不带链接、仍发送；Settings 提示（A-1） | 必填（不填不允许启用通知）——不推荐 |
| **Q2** | `waiting_for_worker` 是否纳入 P0 通知？是否同时补进 Inbox？ | 纳入 P0 通知（60s 去抖）；**不**改 Inbox 4 类与 `inbox/v1`（A-2） | 不纳入（等 P1）；或纳入并同步改 Inbox（新增第 5 类，改动 UI/契约/测试） |
| **Q3** | `agent_failed` 何时通知？哪些失败不通知？ | coordinator 不再自动重试/恢复后才通知；owner 触发（`rejected`/`aborted_by_owner`/`dispatch_cancelled`/`loop_stopped`）不通知；`missing_inputs`/`missing_outputs` 同规则（A-3） | 所有失败都通知（噪声大）；或仅 `agent_failed` 通知 |
| **Q4** | 内容最小化与凭证默认值是否接受？ | 白名单 + 摘要 ≤ 500 字符；永不含日志/`records/`/`environment`/凭证；凭证入独立 `credentials` + 掩码（A-4、A-5） | 允许调整摘要长度（如 1000）或按项目关闭摘要；凭证改由部署层注入 |
| **Q5** | 「稳定通知到」的验收口径 + 多通道/频率默认是否接受？ | 成功提交 SMTP = `sent`（不保证收件箱）；同一 `itemId+channelId` 终身一次、无 reminder；多通道各发一条；`unknown` 不自动重发（A-6、A-7、A-9） | 增加 reminder（P2）；多通道合并摘要（P2） |

### 9.3 风险与缓解（产品/外部层面）

| 编号 | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R-1 | QQ 邮箱授权码过期/被重置，或用户把 QQ 密码当授权码填 | 全部投递失败且用户不知原因 | `fatal_config` 不重试；Settings 明确「检查授权码（不是 QQ 密码）」；测试通知按钮 |
| R-2 | QQ 邮箱发信频率/风控限制（具体数值未核实） | 短时间大量事项可能触发限制或丢信 | 默认每事项每通道一次；退避重试；节流/合并摘要列 P2；上线前实测记录限制（未核实，需实测） |
| R-3 | 邮件进入垃圾箱/延迟（SPF/DKIM/DMARC 由 QQ 侧负责，Brook 无法观测） | 「提交成功」≠「owner 看见」 | NFR-2 明确能力上限；文档说明；必要时用户自行放行邮箱白名单 |
| R-4 | 摘要包含业务敏感信息（问题原文） | 信息外泄到邮箱 | 默认截断 500 字符 + 白名单；显式启用才发；不发日志/records/environment/凭证 |
| R-5 | `publicBaseUrl` 不可达（内网/手机） | 通知价值下降 | 可选配置 + Settings 提示；无链接时正文仍含项目名/节点名/类型；不阻止发送 |
| R-6 | 默认关闭被误认为「功能不存在」，或误开导致噪声 | 使用体验 | Settings 清楚说明与引导；文档更新（FR-10）；默认关闭 |
| R-7 | 投递记录文件损坏/删除 → 重复通知 | 少量重复 | 记录重建 + 重复风险已在 A-9/TR-10 说明；宁可重复不丢事实 |
| R-8 | 通知失败被误读为「项目流程失败」 | 用户困惑 | 投递状态与项目状态彻底分开：投递失败只出现在 Settings 通知区，不写项目事件、不改节点状态 |
| R-9 | 新增依赖（SMTP 客户端）带来的供应链/构建变化 | 构建失败/漏洞 | 选型遵循现有依赖管理（pnpm workspace、lockfile）；无需新服务/数据库 |

### 9.4 外部依赖

- QQ 邮箱账号、开通 SMTP 服务的授权码（业主提供，自行在 QQ 邮箱设置中生成）；`smtp.qq.com:465` 网络可达（QQ 侧官方细节本次调研未核实，见 `artifacts/analysis.md` §2.4 / [36]）。
- 新增一个 Node 邮件客户端库依赖（`apps/server/package.json`）。
- 不依赖新数据库、不依赖公网入站、不依赖新外部服务。

---

## 10. 附录

### 10.1 输入文档

| 文档 | 用途 |
|---|---|
| `inputs/prd-request.md` | 需求来源（业主原话、现状摘要、本次要做 / 不做、待确认清单） |
| `artifacts/analysis.md`（505 行）、`artifacts/sources.md`（410 行，编号 [1]–[40]） | 外部公司公开资料调研结论；仅作行业实践与备选思路参考，**不是**项目现状 |
| `docs/RESEARCH-IM-Owner-Notifications.md`（Draft，2026-12-29） | 仓库内既有调研草稿，P0 方向与本需求一致（设计素材） |
| `docs/PRINCIPLES.md`、`README.md`、`docs/PRD-*.md` | 项目准则与既有范围声明（本需求要修改的对象） |

### 10.2 外部调研参考（行业实践，非本项目现状）

> 以下只用于说明「为什么这样设计」，**不代表 Brook 已有这些实现**；编号对应 `artifacts/sources.md`，详见 `artifacts/analysis.md`。

| 结论（外部） | 对本文的作用 | 来源 |
|---|---|---|
| 「需要人介入」被建模为有稳定 id、可枚举、可暂停/恢复的对象（Claude Code `notification_type`、OpenAI `interruptions`、Google ADK `RequestInput`、MCP `elicitation/create`） | 支持 FR-1 的「稳定 `itemId` + kind 枚举」，不是自由文本消息 | [1][9][20][22] |
| 通知前去抖（Claude Code 权限提示约 6 秒、idle 约 60 秒）；approval fatigue | 支持 FR-2 的 `waiting_for_worker` 60s 去抖与「不重复提醒」 | [1][4] |
| 幂等 key（Stripe）、at-least-once + 幂等（SQS）、outbox（状态提交后再异步发送）、指数退避 + jitter、投递可见（GitHub webhook） | 支持 FR-7 的去重 / 重试 / 对账 / 投递可见；说明「投递记录 + 手动重发」是产品化做法（P2 才做） | [26][27][28][29][30] |
| SMTP 客户端语义不确定：取消/超时不能证明对方未接收 | 支持 `unknown` 不自动重发（A-9 / TR-1） | [31] |
| RFC 8314：465 = Implicit TLS（与 STARTTLS 的 587 不同）；SPF/DKIM/DMARC 由发信域负责 | 支持 FR-6 的 `port=465 → secure=true` 校验与 R-3 | [32][33][34][35] |
| A2A `TaskPushNotificationConfig`（url/token/authentication 分离）、MCP capability 协商、MCP「不得用 elicitation 索取敏感信息」 | 支持 FR-4 的 SPI 形状（配置即数据、能力声明、可分类错误）与 FR-8 的最小化/安全 | [21][22][5] |
| 最小高信号上下文原则 | 支持 FR-8 的白名单 + 截断 | [3][25] |
| 通知层应归产品/应用层（application-owned decisions），不能靠 agent hook；长任务 session 间无记忆 | 支持 D1 / 备选 E 否决 | [1][6][10][11] |
| 行业成熟形态是「通知里回传动作」，但前提是稳定请求对象 + 身份 + 状态迁移；Codex Slack 也把最终动作指向产品 UI 链接 | 支持 P0 只做单向 + 深链的定位（P2 才回传） | [9][11][12][20][22] |

### 10.3 代码位置索引（本文引用的现状事实）

| 主题 | 位置 |
|---|---|
| Inbox 投影与 4 类 kind | `packages/core/src/projections.ts` L14、L118–187；`packages/contracts/src/project.ts` L93–121 |
| Inbox 写入 / 聚合 / API | `packages/core/src/project-actor.ts` L1189、L1446、L1354–1361；`packages/core/src/service.ts` L1525–1526、L1594；`apps/server/src/app.ts` L825–831 |
| owner 待办派生（含 waiting） | `packages/core/src/projections.ts` L35–116（`deriveOwnerPending`、L102–105 截断）；消费：`apps/server/src/conversation-tools.ts` L525、`apps/server/src/conversation-start.ts` L770 |
| 节点状态/失败原因/等待原因 | `packages/contracts/src/agent.ts` L6、L15、L20、L96；`packages/core/src/state-machine.ts` `isHumanLocked` L89、`failAgent` L123 |
| coordinator 与重试条件 | `packages/core/src/coordinator.ts` L15、L23、L27、L40；`packages/core/src/project-actor.ts` L1474–1510、L3025–3050；`packages/contracts/src/workflow.ts` L148 |
| 失败来源（owner vs 非 owner） | `packages/core/src/project-actor.ts` L463（restart）、L607（cancel waiting → `dispatch_cancelled`）、L690（`loop_stopped`）、L1697（`rejected`）、L2293（`aborted_by_owner`）、L2543 / L3509–3517（`agent_failed` / `missing_inputs` / `missing_outputs`） |
| SSE（无重放） | `apps/server/src/sse.ts` L4–78；`packages/contracts/src/api.ts` `sseEventSchema`；`apps/web/src/hooks.ts` L440 |
| 应用配置与持久化 | `packages/contracts/src/config.ts` L55–83；`packages/core/src/config.ts` L7、L160、L213–234、L250 |
| `environment` 的用途 | `packages/core/src/project-actor.ts` L2424、L2506、L2563；`apps/server/src/worker.ts` L676；`packages/core/src/environment.ts` |
| 凭证掩码与设置 API 模式 | `packages/contracts/src/settings.ts` L8；`apps/server/src/environment-settings.ts` L8–44；`apps/server/src/app.ts` L496–503 |
| 服务装配 / 进程角色 / 生命周期 | `apps/server/src/bootstrap.ts` L31–114；`apps/server/src/main.ts` L20–27、L40–61；`packages/core/src/service.ts` L402、L426、L430、L1820 |
| Settings UI 位置与文案 | `apps/web/src/pages/SettingsPage.tsx` L331 / L500 / L812 / L879 / L980；`apps/web/src/hooks.ts` L207、L405、L440 |
| 路由（深链） | `apps/web/src/App.tsx`（`/projects/:projectId/agents/:agentId`、`/projects/:projectId`、`/inbox`） |
| 范围声明 | `README.md` L121、L1045、L1216–1217；`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md` L65、L121、L332、L510、L537–538；`docs/PRD-Agent-User-Questions-v0.5.md` L20、L61、L370、L399、L411、L437；`docs/PRINCIPLES.md` L399、L401 |
| 既有草稿 | `docs/RESEARCH-IM-Owner-Notifications.md`（§3.1、§3.2、§3.5、§3.7、§4、§5 P0） |
| 既有测试 | `packages/core/test/projections.test.ts`（`deriveOwnerPending` / `deriveProjectStatus`）；`apps/server/test/*.test.ts`；`apps/web/test/*.test.tsx`；`e2e/*.spec.ts` |

### 10.4 术语

| 术语 | 含义 |
|---|---|
| Attention / 待通知事项 | 从项目状态派生的「现在需要 owner 处理」的事项，带稳定 `itemId` 与 `kind` |
| `itemId` | 事项的稳定标识，复用 Inbox item id 规则 |
| `deliveryKey` | 投递去重键 = `itemId + ':' + channelId` |
| 通道（Channel）/ 通道 SPI | 可插拔的通知发送 provider 接口与注册表；P0 只有 `qq-email` |
| capabilities | 通道自描述能力：`supportsUpdate`、`supportsActions`、`maxBodyChars` 等 |
| `sent` / `unknown` / `fatal_config` / `fatal_recipient` | 投递结果与错误分类语义（见 FR-4 / FR-6） |
| Implicit TLS | 465 端口上连接建立即开始 TLS 握手（与 587 的 STARTTLS 不同） |
| 授权码 | QQ 邮箱 SMTP 使用的专用凭证，不是 QQ 登录密码 |

---

## 11. 增补（2027-01-01，业主反馈：Inbox 与外部通知是一个维度的两种表现）

### 11.1 业主预期

> 「进入 Inbox 的通知都会通过通知渠道发送；Inbox 和 QQ 邮箱是同一维度的两种表现，两种表现的 UI 和内容不一样，QQ 邮箱的内容更丰富一点。」「当前 Inbox 的能力不允许被影响（比如输入回复提交这种），邮箱通知可以只有文本做通知。」

### 11.2 结论与口径

- **一个维度、一个来源**：`packages/core/src/attention.ts` 的 `deriveAttentionItems()` 是唯一的「需要 owner 处理」派生（6 类 kind：`agent_question` / `review_due` / `draft_ready` / `gate_blocked` / `agent_failed` / `waiting_for_worker`），带稳定 `itemId` 与投递策略事实（`paused` / `humanLocked` / `coordinatorAutoRecoveryPending`）。
- **Inbox 是其中一种表现**：`buildInbox()` 由该派生投影而成（过滤为 Inbox 展示的 5 类 + Inbox 自己的字段、时间戳与排序）。`inbox/v1`、`inboxItemKindSchema`、`buildInbox()` 的输出与 Inbox 页交互（回答问题的输入框与提交、Review/Submit 跳转等）**完全不变**。
- **外部通知是另一种表现**：`deriveAttention()` = 同一派生减去投递策略（paused 项目不发；`agent_failed` 在 coordinator 仍可自动恢复或由 owner 触发时不发），渲染为**纯文本**通知；内容比 Inbox 一行更丰富（摘要 + 「当前状态 / 阻塞原因 / 失败原因 / 等待原因」+「处理方式」+ 项目/节点/类型/轮次/深链/时间），但动作始终在 Brook 里完成。
- **`gate_blocked` 纳入通知**（补上此前「Inbox 有、通知不发」的空档，`NotificationKind` 新增该枚举，itemId 与 Inbox 一致：`${projectId}:${agentId}:gate:${round}`）。
- **`waiting_for_worker` 保持「只在通知里」**：Inbox 现有契约与 UI 不因本次增补改变（§9.2 Q2 / A-2 的口径不变）。
- **仍是纯文本、单向**：不做邮件动作回传、不做邮件内回复；`FR-8` 的白名单边界不变（仍只发枚举、固定文案与问题文本，不发 `environment` / `records/` / 文件内容 / secret）。

---

## 12. 增补（2027-01-01，业主反馈：两端完全一致 + 补齐该通知却没通知的场景）

### 12.1 业主预期

> 「让两端完全一致，同时检查是否漏了应该通知用户但没有通知的场景，有的话都补上。」

### 12.2 结论与口径（覆盖 §3.3 FR-2、§11 中与此冲突的条目）

- **一个维度、零例外**：`deriveAttentionItems()`（`packages/core/src/attention.ts`）仍是唯一判定，Inbox 与外部通知消费**同一个 item 集合**——不再存在「Inbox 展示但邮件不发」或「邮件发但 Inbox 不展示」的差异。§11 保留的差异全部取消：
  - `waiting_for_worker` 进入 Inbox（`inboxItemKindSchema` 新增该枚举，itemId 仍为 `${projectId}:${agentId}:waiting:${round}`）；
  - `paused` 项目不再屏蔽（§3.3 第 6 条与 AC-8 关于暂停的屏蔽口径作废）。暂停会把 `running` 节点置为 `paused` 并关闭开放问题，暂停期间仍存在的条目只剩此前失败的节点——它们同样需要 owner 决定；
  - owner 自己触发的失败（`isHumanLocked`：`rejected` / `aborted_by_owner` / `dispatch_cancelled` / `loop_stopped`）不再屏蔽（§3.3 第 5 条与 AC-7 的「不通知」口径作废）：owner 仍需在 Retry / Stop 之间决定，两端一致保留；同一 `itemId + channelId` 终身最多成功投递一次，不会重复打扰；
  - `waiting_for_worker` 去抖取消（§3.3 第 7 条第一项作废）：`policy.waitingDebounceSeconds` 与 `state.json` 的 `observedAt` 移除。Inbox 是时间无关的纯派生，去抖只存在于投递层，必然造成两端不一致；节点卡在 worker 上正是 owner 要知道的事；
  - 保留的唯一「还没轮到 owner」判定：`agent_failed` 在 coordinator 仍可自动恢复时（`coordinatorAutoRecoveryPending`）**两端都不出现**（原先只屏蔽通知）。该规则从投递策略上移为派生本身的条件，Inbox 也因此不再闪现「coordinator 马上会重试」的失败。
- **补齐该通知却没有通知的场景**：
  - **新增 `owner_work_required`**：`pass_method: owner_submit` 且 `phase: human_work`，但本轮没有自动化 worker 产出（手工节点）。此前只有「自动化产出已完成」的 `draft_ready`，手工节点一进入 `human_work` 就既不在 Inbox 也不外发，项目静默等 owner。现在 `human_work` 必然产出恰好一条：本轮有自动化产出 → `draft_ready`（`…:draft:{round}`），否则 → `owner_work_required`（`…:work:{round}`）。
  - **`pass_method: review` 且没有自动化 worker** 时，Inbox 提示与通知文案改为「等待你完成本轮工作并评审」（此前误写为「节点已完成本轮工作，等待你评审」）。
  - **coordinator 自动恢复被静默丢掉**：失败节点的 coordinator 预算尚未用尽，但 coordinator 任务不存在——服务重启丢掉仅存在于内存队列的任务、或项目暂停期间被拦下的自动重试——此前没有任务会再启动 coordinator，`coordinatorAutoRecoveryPending` 恒为真，两端都不出现、项目无限静默。现在启动恢复与 `project.resumed` 后都会为失败节点重新入队可用的 coordinator 任务。
- **不变**：投递状态机、去重键、重试与退避、重启对账、解决标记、内容白名单（FR-8）、默认关闭（FR-3）、`inbox/v1` 与 Inbox 的交互能力（回答/提交/跳转）。
- **明确不纳入**：项目通过 / 节点通过（「项目完成」）不是「需要 owner 处理」的状态，Inbox 与通知都不含它（提醒类需求见 FR-12）。
