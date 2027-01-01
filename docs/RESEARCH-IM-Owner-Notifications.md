# IM 人工介入与通知集成：市场调研与方案建议

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项目 | 内容 |
|---|---|
| 状态 | Draft 调研素材；P0 已进入 PRD/技术方案（`docs/PRD-Owner-Notifications-v0.12.md`、`docs/TECH-DESIGN-Owner-Notifications-v0.12.md`） |
| 日期 | 2026-12-29 |
| 基线 | README v0.9（单 owner、文件存储、Inbox、Agent questions、Coordinator） |
| 范围 | 市场调研 + Brook 接入方案；不包含实现 |
| 结论 | IM 应作为 **Inbox / owner attention 的投递与动作通道**，不是新的工作流引擎，也不是 agent 的执行入口 |

> 本文讨论的是产品层接入：Brook 自己发出通知、接收 owner 的显式动作。不要把通知逻辑写进
> agent 提示词、`workflow_*` 工具或某个模型厂商的 connector；节点失败、worker 离线等场景
> 发生时，可能根本没有 agent 在运行。

## 0. 结论先行

1. **先有“需要 owner 处理”的产品对象，再有 IM 通道。** Brook 的 Inbox 已经是这个对象；
   通知层应消费它，而不是让每个功能各自调用飞书/Slack API。
2. **IM 的价值不只是提醒。** 市场上的主流做法已经让 owner 在 IM 里做结构化动作：回答问题、
   批准/拒绝、恢复任务。Brook 第一阶段至少应做到“看到问题 → 在 IM 回答 → 同一个 attempt
   继续”。
3. **本地优先用长连接。** Brook 当前没有登录和权限系统，且默认只监听 `127.0.0.1`。不要为了
   收 IM 回调把整个 UI 暴露到公网；飞书、企业微信、钉钉、Slack 都有长连接/WebSocket 模式。
4. **保持单 owner。** IM 身份绑定的是现有 `local-owner`，不是引入账号、角色和多人审批。
   群聊、多人都放到后续，等真正有了多用户模型再做。
5. **分阶段。** P0 先做单向通知和深链；P1 做 `agent_question` 的 IM 回答；P2 再开放
   review/retry 等更强动作；IM 作为“和 agent 对话”的入口另做产品决策。
6. **不要用 DSH / Codex 的 IM connector 或 hook 作为通知总线。** 它们属于 agent 层，无法覆盖
   没有 agent 运行的异常场景，也不会自然遵守 Brook 的 revision、锁和审计。

## 1. Brook 现在有哪些“需要人”的场景

当前所有需要 owner 处理的事项都汇总到 Inbox。它的 UI 说明就是
“Items that need your attention across projects.”（[InboxPage.tsx](../apps/web/src/pages/InboxPage.tsx)）。
状态的事实来源是项目文件；Inbox、Agent detail、节点卡片和 SSE 都是它的投影或失效通知。

| 入口 | 触发状态 | owner 可执行动作 | 说明 |
|---|---|---|---|
| `agent_question` | AI 节点 `running` 且 `phase = awaiting_answer`，有 `open` 问题 | 回答、Stop agent | 等待期间暂停执行超时；同一节点同时最多一个问题 |
| `review_due` | `pass_method = review`，`phase = awaiting_review` | Approve、Reject、评论 | 需要看产物后决定 |
| `draft_ready` | `pass_method = owner_submit`，AI 已完成且 `phase = human_work` | Submit | AI 已起草，owner 提交 |
| `node_failed` | 节点 `failed` | Retry、Stop agent 等 | v0.9 会先自动运行 coordinator；UI 现在会立即显示 |
| `waiting_for_worker` | `phase = waiting_for_worker`，等待的 worker 离线或已满 | Cancel waiting | **目前不在 Inbox 中**；没有执行超时 |
| Agent conversation 中的确认 | drawer 里的对话 | 在对话中回复 | 目前只是提示词约束，不是服务端结构化的审批/请求对象 |

现状的限制：

- 只有打开 Brook UI 才知道有新问题、失败或等待；没有外部提醒。
- `node_failed` 是原始状态，不是“现在必须由 owner 处理”。v0.9 中 coordinator 会自动重试，
  立刻通知可能制造噪声。
- `waiting_for_worker` 没有进入 Inbox，也没有统一提醒；工作流可能一直停在那里。
- 没有 owner 的外部身份绑定、通知投递状态、重试和去重。
- SSE 只是失效通知，断线后客户端重新拉取，不能作为可靠通知源。

因此 IM 接入首先不是“加一个飞书 webhook”，而是把 **owner 需要处理什么、什么时候算已解决**
表达清楚，然后让不同渠道去投递和回传动作。

## 2. 市场调研：agent 接入 IM 的三种模式

### 2.1 模式 A：agent 住在 IM 里，IM 是任务入口

这一类产品把 agent 当成团队里的一个成员：用户在频道、线程或私聊里 `@` 它，它读取上下文，
启动一个云端任务，完成后把结果和链接发回线程。

| 产品 | IM 侧形态 | 与人间交互的方式 |
|---|---|---|
| Claude Code in Slack | 在 Slack 频道 `@Claude`，启动 Claude Code 云会话；每个会话以用户自己的 Claude 账号权限运行 | 在 Slack 继续迭代；完成/需要输入时有更新；Claude Code 的 `Notification` hook 会在等待输入或权限时触发外部命令 |
| OpenAI Codex | 在 Slash 频道或线程里 `@Codex`，自动收集上下文、选择环境并返回 Codex cloud 任务链接 | 可在 Slack 继续提问、迭代；`notify` 配置可接收 turn-complete 通知 |
| Cursor | 在 Slack 线程里 `@Cursor` 启动 Background Agent，读取整条线程并创建 PR | 运行在远端，完成后把结果和 Cursor/GitHub 链接回到 Slack；也支持 webhook/hook 通知状态 |
| Devin | 每个 Devin Bot 有独立 Slack app，在线程里回复；可配置发送范围 | 可在 Slack 直接批准网络访问、应用环境配置变更，带按钮和 diff |
| GitHub Copilot cloud agent | 在 Slack 消息、线程或 DM 中启动 cloud agent，读取上下文并创建 PR/issue | 以会话/线程为单位交互，支持选择模型和 MCP |

参考：
[Claude Code in Slack](https://code.claude.com/docs/zh-CN/slack)、
[Claude Code hooks](https://code.claude.com/docs/zh-TW/hooks-guide)、
[Codex GA](https://openai.com/index/codex-now-generally-available/)、
[Codex notify 配置](https://developers.openai.com/codex/config-reference)、
[Cursor Slack background agents](https://cursor.com/changelog/1-1)、
[Cursor webhooks](https://cursor.com/docs/cloud-agent/api/webhooks)、
[Devin Slack bots](https://docs.devin.ai/work-with-devin/bots/slack)、
[Devin release notes](https://docs.devin.ai/release-notes/overview)、
[GitHub Copilot cloud agent + Slack](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-slack)。

这是“agent 作为同事”的模式。它依赖每条线程的上下文、用户身份和云环境。Brook 当前是
workflow-first 的产品，没有通用聊天入口，也没有多用户上下文；这一模式不适合作为第一版通知骨架，
但它说明了 IM 消息需要有稳定的会话上下文和回链。

### 2.2 模式 B：工作流/agent 主动发起 HITL 请求，IM 负责接收决定

这一类更贴近 Brook 的 `agent_question` 和 owner gate：系统在需要人判断时**暂停**，把请求发到
人日常使用的通道，人回答后原流程继续。

| 产品 | 做法 | 值得借鉴 |
|---|---|---|
| Dify 「人工介入」节点 | 工作流暂停并发出可自定义请求表单；收件人可通过邮件和已绑定 IM 身份接收；只有收件人能响应，第一个响应后请求对其他人关闭；IM 卡片可直接承载表单，否则发链接 | 收件人身份绑定；第一个有效响应获胜；没有可用收件人时明确失败 |
| n8n 「Human-in-the-loop for tools」 | 工具执行前暂停，展示工具名和参数，在 Slack/Telegram/Teams/Discord/Chat/邮件等渠道 Approve/Deny；审批通道可以和主对话通道不同 | 请求必须展示“到底要做什么”；审批通道与执行通道解耦 |
| Microsoft Copilot Studio HITL gates | 分成“设计时预设关卡”和“agent 不确定时主动请求帮助”；流程到达决策点 → 通知 → 暂停 → 回答 → 继续；Teams/Outlook 审批是原生能力，复杂场景走 webhook | 预设 gate 与 agent 自发的求助是两类来源，但可以共用同一暂停/恢复机制 |
| OpenAI SRE agent cookbook | 事故 webhook 启动工作，在 Slack 线程继续调查；持久会话在需要时暂停，等待 responder 批准回滚等应用拥有的决定 | 应用保留决定权；IM 线程是交互面，不保存决定本身 |
| Devin（SRE/网络场景） | 需要访问被阻止的网络目标时，可在 Slack 直接 Approve/Deny；环境配置建议带 diff 和 Apply 按钮 | 高风险动作应在有足够上下文时再做结构化审批 |

参考：
[Dify 人工介入](https://docs.dify.ai/zh/self-host/use-dify/agents/human-input)、
[n8n Human-in-the-loop for tools](https://docs.n8n.io/build/integrate-ai/ai-examples/human-in-the-loop-for-tools)、
[Copilot Studio HITL gates](https://learn.microsoft.com/zh-tw/microsoft-copilot-studio/guidance/workflows-human-in-the-loop)、
[OpenAI SRE agent on Slack](https://developers.openai.com/cookbook/examples/agents_api/apps/sev_bot/readme)。

### 2.3 模式 C：事件 hook / 通道网关 / 统一抽象

另一种思路是把“通知”从业务逻辑中抽出来：agent 或工作流只发事件，外部进程做通知；多个 IM
由统一的 channel/gateway 抽象管理。

- **生命周期 hook。** Claude Code 的 `Notification` 在等待输入或权限时触发；Codex 的 `notify`
  配置会在 agent turn 完成时执行一个命令并传入 JSON；Cursor 也支持 hooks、桌面通知和
  statusChange webhook。这类 hook 适合“任务完成/等待输入”的粗粒度提醒，通常不携带业务流程
  的请求 ID、版本和审批语义。
- **通道网关。** OpenClaw 用一个网关连接 Slack、Discord、Telegram、WhatsApp、Feishu、WeCom、
  Teams 等渠道，核心通过 WebSocket API 和 channel 插件对接；channel 侧提供 approvals 和
  ask-user 能力。它说明“通道适配器”和“agent/工作流核心”可以分离。
- **通知中间件。** 一些开源库把 agent framework 的 interrupt/approval 事件路由到 Slack、邮件、
  webhook，再恢复执行。它们的共同点是把审批作为一等事件，而不是在业务代码里散落发送消息。

参考：
[Claude Code Notification hook](https://code.claude.com/docs/zh-CN/hooks-guide)、
[Codex config 的 notify](https://developers.openai.com/codex/config-reference)、
[Cursor webhooks](https://cursor.com/docs/cloud-agent/api/webhooks)、
[OpenClaw 通道总览](https://docs.openclaw.ai/channels)、
[OpenClaw gateway 架构](https://docs.openclaw.ai/concepts/architecture)、
[OpenClaw channel approvals](https://docs.openclaw.ai/plugins/sdk-channel-plugins/approvals)、
[OpenClaw ask user](https://docs.openclaw.ai/tools/ask-user)。

### 2.4 市场做法的共同点

1. **请求对象是事实来源，IM 只是渲染和回传。** 消息背后有稳定的 request/attempt/id、状态和用户；
   点击按钮不是直接改一个 IM 变量，而是调用源系统的命令。
2. **结构化动作。** 提问用表单/弹窗/卡片输入，审批用 Approve/Deny 按钮，而不是让用户猜命令。
3. **身份和收件人明确。** 谁可以回答、谁可以批准、第一个响应是否关闭请求，都在服务端判断；
   Dify 和 n8n 都强调收件人/通道配置。
4. **暂停、等待、恢复。** HITL 请求不是异步通知，而是一段可恢复的执行；回答要送回原来的
   attempt/run。
5. **展示足够上下文。** 至少说明项目、节点、问题、工具/参数或 diff，并给回源系统查看全文的链接。
6. **只在该停的时候提醒。** 工具审批、agent 求助、人工 gate 是在“现在需要人”时通知；自动重试期间
   不需要每一步都通知。
7. **通道适配器与核心解耦。** 有长连接/网关/hook 等形态；同一核心接 Slack、Feishu、Teams 等。
8. **可审计。** 明确谁在什么地方、以什么身份、对哪个请求做了什么决定。

### 2.5 对 Brook 最直接的借鉴

- 采用 Copilot Studio 的 **预设 gate + agent 主动求助** 两种来源，共用同一套 `owner attention`
  和暂停/恢复机制（Brook 已经有 review gate 和 `workflow_ask_user`）。
- 采用 Dify 的 **收件人身份绑定 + 第一个有效响应获胜**，但收件人只有单 owner。
- 采用 n8n 的 **请求里展示完整动作和参数**，以及“审批通道可以不同于执行通道”。
- 采用 OpenAI SRE cookbook 的 **应用拥有决定权**：IM 只是传递 owner 决定，决定必须进入
  `ProductService` 和项目事件。
- 采用 OpenClaw 的 **channel 抽象**，但第一版不必做独立网关进程；可以在 Brook 服务内部先实现
  一个小的 SPI，等渠道变多再拆。

## 3. 建议的 Brook 方案

### 3.1 产品对象：Owner Attention

把“需要 owner 处理”做成一个派生视图（可以理解为 Inbox 的扩展），而不是在各个功能里直接发消息。

建议的 attention 类型：

| Attention 类型 | 触发 | 默认 IM 策略 | 建议的第一批 IM 动作 |
|---|---|---|---|
| `agent_question` | 有 `open` 的 agent 问题 | 立即 | Answer、Stop agent、Open |
| `review_due` | 节点进入 `awaiting_review` | 立即 | Open（后续可加 Approve/Reject） |
| `draft_ready` | AI 完成、等待 owner 提交 | 立即 | Open（后续可加 Submit） |
| `worker_unavailable` | 节点在 `waiting_for_worker`，且 worker 不可用 | 立即或短暂延迟 | Open、Cancel waiting（后续） |
| `node_failed` | 节点失败且不再有自动恢复动作 | 延迟到 coordinator 结束/耗尽 | Open、Retry（后续） |

具体规则建议：

- **先从现有 Inbox 派生**，复用现有 item id（例如
  `projectId:agentId:question:questionId`），这样重试、回答、关闭后可以稳定地更新/关闭消息。
- **补上 `waiting_for_worker`。** 当前 `buildInbox` 只产出 `agent_question`、`review_due`、
  `draft_ready`、`node_failed`；worker 等待不在其中。若要做完整的异常通知，需要把它纳入
  attention 视图（也建议后续补成 Inbox 类型，否则 UI 和 IM 的“需要你处理”不一致）。
- **`node_failed` 先过滤，再通知。** `rejected`、`aborted_by_owner` 等由 owner 自己触发的失败
  不应重复提醒；`agent_failed`、调度丢失等场景，coordinator 可能还在自动重试，应先等它
  结束、耗尽预算或放弃。默认“只有需要 owner 接手时才通知”，可提供“所有失败都通知”的开关。
- **不要改变等待语义。** IM 通知不等于批准，也不等于超时；`awaiting_answer` 仍然暂停执行超时，
  仍然只有 owner 能回答，仍然由现有 `Stop agent` 退出。
- **Agent conversation 中的确认暂不纳入。** 它目前不是结构化、可持久化的 request。若要让
  IM 也能接住“对话 agent 要你确认”，需要先为 conversation 增加服务端可持久化的
  `ask owner` 对象（和节点问题一样有 id、状态、恢复点），这是一个独立的产品变更。

一个 attention item 至少应包含：

```text
id            稳定 id（建议复用 Inbox item id）
kind          agent_question / review_due / draft_ready / worker_unavailable / node_failed
projectId
agentId
round
reason/预览   问题原文、失败原因、等待原因等
actions       允许的动作（由服务端按当前状态计算，不由 IM 客户端决定）
link          回到 Brook 的深链
version       当前节点/project revision 或快照版本
```

### 3.2 分层结构

```text
ProductService / ProjectActor（唯一事实来源，状态机、revision、文件）
        │
        ├── progress/ 状态、questions、inbox、events.jsonl
        │
        ▼
Attention projector（从快照/事件派生“需要 owner 处理”的集合）
        │
        ▼
Notification dispatcher（投递队列、去重、重试、启动恢复、投递状态）
        │
        ├── channel A（Slack）：发送/更新/接收回调
        ├── channel B（Feishu）：长连接 + 卡片回调
        └── ...
        ▲
        │ 结构化动作（answer / stop / approve / retry / cancel）
        │
Owner action router ──调用现有命令──▶ ProductService
```

关键约束：

- **核心不认识飞书/Slack。** 通知通道通过 SPI 接入，核心只处理语义化的 attention 和动作；
  provider 的卡片 JSON、token、长连接在适配器里。
- **异步，不阻塞 ProjectActor。** ProjectActor 是每个项目串行执行命令的；通知发送不能在里面
  等 HTTP。应在状态提交后由独立 dispatcher 处理，发送失败不影响工作流状态。
- **通知源不要用 SSE。** SSE 只做 UI 失效通知，断线不补偿；attention 应从持久化的 Inbox/状态
  派生，或在持久事件上建立可靠游标。
- **启动恢复要幂等。** 服务重启后，未发送的 attention 应补发，已解决的应关闭/更新；消息动作
  需要有稳定的 request id 和去重。对外部消息投递接受“至少一次”，重复风险要靠 item id 和
  持久状态尽量降低；回调本身必须严格幂等。
- **通道运行时先放在 Brook 进程内。** 单机本地部署下，一个长连接客户端即可，不需要额外部署
  网关。若将来要接很多渠道或独立扩缩容，再考虑独立 gateway，并把同一 SPI 搬到 gateway。

### 3.3 动作必须走现有状态机

IM 不是绕过 API 的捷径。每个动作都应由 router 读取当前快照、校验 owner 身份、取得当前
revision，然后调用与 UI 相同的 `ProductService` 方法。

| Attention | IM 动作 | 调用的现有命令 | 说明 |
|---|---|---|---|
| `agent_question` | Answer | `answerQuestion` | 表单收集文本；只能回答 `open` 问题，同一个问题只接受一次 |
| `agent_question` | Stop agent | `stopAgent` | 中止 attempt，问题关闭；需要二次确认 |
| `review_due` | Open | 深链 | 审批必须看到产物；第一版不建议在 IM 直接 Approve |
| `draft_ready` | Open | 深链 | owner 需要编辑/检查后再提交 |
| `node_failed` | Open / Retry | 深链 / `retryAgent` | Retry 会重置下游已运行节点，先 Open；后续如支持必须有明确说明 |
| `worker_unavailable` | Open / Cancel waiting | 深链 / `cancelWaiting` | 取消等待会影响 coordinator 锁，第一版至少提供 Open |

身份、并发和过期语义：

- **单 owner 绑定。** 一个 channel 只接受一个已绑定的 IM 用户（如 Slack `U...`、飞书
  `open_id`、企业微信 `userid`、钉钉 `userId`）。未绑定用户的所有动作都拒绝，并且不要在回复里
  泄漏项目信息。
- **第一响应获胜。** 两个设备同时点 Answer，或 UI 与 IM 同时回答时，由服务端的
  `open → answered` 状态迁移决定；失败的一方得到“已被回答/已关闭”，卡片更新为当前状态。
- **动作使用当前 revision。** 卡片上的按钮不代表旧 revision 仍有效；router 先取最新快照。
  如果问题已关闭、节点已变化，就拒绝并刷新卡片，不能覆盖新状态。
- **动作与审批不混淆。** `agent_question` 只回答信息，不授权流程推进；Approve/Reject 只属于
  review gate。IM 的“回答”永远不能当成“批准”。
- **来源可审计。** owner 动作仍然写入项目事件；建议在事件 data 里附带 `via: feishu/slack`、
  外部用户 id、外部消息 id。`answered_by` 仍然属于 owner，不新造一个用户体系。

### 3.4 消息与交互设计

建议一条 attention 对应一条 DM（或一个线程中的一条消息），而不是把全项目所有事件混在一条里：

- 内容最少包含：项目名、节点标题、类型、round、问题/失败原因摘要、当前状态。
- 问题预览可截断（例如 500–1000 字符），完整内容放在 Brook 深链；失败原因和动作在服务端格式化。
- 回答使用 **modal/表单** 收集自由文本；没有表单能力的渠道回落到深链。不要把“在任意消息里
  回复一段话”直接当成回答，除非能可靠绑定到唯一的 question id。
- 当问题在 UI 被回答、或被 Stop/超时关闭时，更新同一条 IM 消息为“已解决/已关闭”，并移除按钮。
- 只在操作人身份匹配当前 owner 时处理；群聊默认忽略，后续再设计多人/群组。
- 可选的提醒（reminder）是“同一个 open 请求尚未处理”的重复投递，不是超时或自动关闭；
  若做，建议最多一次，并明确不改变等待语义。
- 文案可以按渠道配置语言；产品 schema/字段继续 English-first。

### 3.5 配置、文件与可观测性

建议新增 app 级配置（示意，最终 schema 以实现 PRD 为准）：

```yaml
notifications:
  publicBaseUrl: http://192.0.2.10:3080
  channels:
    - id: owner-feishu
      kind: feishu
      transport: long-connection
      credentials:
        appId: cli_xxx
        appSecret: "********"
      ownerBinding:
        imUserId: ou_xxx
      policy:
        agent_question: immediate
        review_due: immediate
        draft_ready: immediate
        worker_unavailable: immediate
        node_failed: after-coordinator
      enabled: true
```

文件位置建议：

```text
<app-data>/
  config.yaml                         # channel 配置、绑定、策略
  notifications/
    deliveries.jsonl                  # 只追加的投递审计：item、channel、结果、外部消息 id
    state/<channel-id>.json           # item → 外部消息/线程、状态、最后更新时间
```

- **不要复用 `config.env` 存 IM 密钥。** Brook 会把 `config.env` 提供给 script worker，也会把
  变量展开进 AI prompt；IM secret 不能进这条路径。应使用独立的 credentials 字段（API 返回和
  Settings 掩码）或部署层注入的环境变量，并且不要发送到 worker。
- **不要写进项目 `progress/`。** 通知投递状态和外部消息 id 是应用级运行状态，不是项目内容；
  项目复制到另一台机器后不应携带别人的 IM 线程。项目里已经有事实来源（questions、inbox、
  events.jsonl）。
- **投递日志不复制正文。** 日志记录 item id 和结果即可，避免在应用级日志里再存一份问题和答案。
- **Settings 页面增加 Notifications 区域：** 渠道启用状态、绑定、测试消息、最近投递失败、
  重新连接。这样才符合“所有内容对用户可见”的约束，而不是只有一个黑盒进程在发消息。
- **所有持久状态仍是文件。** 不引入数据库；投递状态可删除并从 Inbox 重建（最坏情况下会重复
  通知，但不会丢项目事实）。

### 3.6 通道选择与本地部署

如果客户端和 Brook 在同一内网，优先选择**不需要公网入站**的长连接模式：

| 渠道 | 入站方式 | 是否需要公网回调 | 能力/备注 |
|---|---|---|---|
| Slack | Socket Mode | 否 | Block Kit、interactive/modal、消息更新；需要 app-level token 和 bot token |
| 飞书 | 企业自建应用 + 长连接 | 否 | 交互卡片回传；长连接需在 3 秒内响应，否则会重推；仅支持企业自建应用 |
| 企业微信 | 智能机器人 + 长连接 | 否 | 官方 Agent SDK、模板卡片事件；单会话有频率限制（30 条/分钟、1000 条/小时） |
| 钉钉 | Stream 模式（官方推荐） | 否 | ActionCard/机器人事件；不需要注册回调地址和加解密密钥 |
| Telegram | Bot API long polling | 否 | inline keyboard 最简单；通常不作为企业主通道 |
| Microsoft Teams | Bot Framework endpoint | 通常需要 | Adaptive Cards/Approvals 很强，但公网/租户配置成本更高 |

参考：
[Slack Socket Mode](https://docs.slack.dev/tools/agent-slack-sdk/socket-mode)、
[飞书长连接](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case)、
[飞书卡片回调](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/handle-card-callbacks)、
[企业微信智能机器人长连接](https://developer.work.weixin.qq.com/document/path/101833)、
[企业微信模板卡片事件](https://developer.work.weixin.qq.com/document/path/101835)、
[钉钉 Stream 模式](https://open.dingtalk.com/document/development/stream.md)、
[钉钉机器人接收消息](https://open.dingtalk.com/document/dingstart/robot-receive-message)。

选择建议：

- **先选一个渠道做深。** 如果用户主要在国内企业内，飞书/企业微信/钉钉都能满足“长连接 +
  交互卡片”；飞书的卡片回传和长连接文档较完整。若团队已经在 Slack 中工作，则优先 Slack。
  这不改变抽象：先实现 `NotificationChannel` SPI，再接第一个 provider。
- **第一版只做单 owner 私聊。** 不接群聊、不做 `@bot` 建任务；等有多用户和权限模型后再考虑。
- **不要为了 HTTP 回调把 Brook 暴露到公网。** 当前 API 没有登录/权限，且 UI 只适合受信网络。
  飞书长连接、企业微信长连接、钉钉 Stream、Slack Socket Mode 都避免了这个前置条件。若某个
  渠道只能用 HTTP 回调，应使用单独的回调 ingress/gateway，只暴露回调路径，保留签名校验，
  Brook 本体仍只监听受信地址；或者通过 VPN/Tailscale 访问 UI。
- **深链需要实际可达。** 如果 owner 的手机不能访问 Brook UI，按钮动作应能独立完成，链接只是
  补充；否则“发到手机，点开打不开”比没有通知更差。

### 3.7 为什么不用 agent connector / 工具发送通知

DSH 的飞书/企业微信/钉钉 connector、Codex 的 hook、Claude Code 的 hook 都能发消息，但不适合作为
Brook 的通知基础：

- 节点失败、worker 离线、review gate 等待时，可能没有 agent 在运行，无法依赖 agent 的工具调用。
- connector 面向“agent 在一次会话中使用外部应用”，认证通常是用户/账号级；Brook 需要的是
  产品级、可重复、可审计的通道。
- 通知需要稳定 id、去重、重试、投递状态、动作回调和权限校验；这些不属于模型上下文。
- 让 agent 生成或决定是否发通知，会把“是否提醒 owner”变成模型输出，不可靠，也会扩大权限面。

这些 connector/hook 可以在后续的“IM 里直接和 Agent drawer 对话”中复用；那是一个独立的
conversation channel，不是 owner attention 通知。

## 4. 安全与产品边界

1. **范围变更要显式。** v0.4 AC-14、v0.5 AC-39 和 README 的 Scope 都写明“不做外部通知”。
   本功能应作为新 PRD/版本引入，默认关闭，未配置时行为和现在一致。不要让“接 IM”变成隐式
   默认行为。
2. **不引入账号/角色/多用户。** IM 绑定只是单 owner 的外部身份；不要顺手引入用户表、权限组、
   审批人列表。群聊和多人响应等真实有用户模型后再做。
3. **IM 连接是新的信任边界。**
   - 长连接按官方 SDK 做鉴权；HTTP 回调必须校验签名/时间戳/重放，并使用 provider 的加密要求。
   - 只处理已绑定 owner 的 DM；群消息、陌生用户、机器人消息默认丢弃。
   - 回调要快速 ack（飞书长连接 3 秒内），把实际命令放到异步队列；按 provider 的 message/
     callback id 去重。
   - 限制 payload 大小、动作枚举和频率；不要让 IM 输入直接触发任意命令。
4. **动作使用服务端状态和 revision。** 任何按钮点击都必须先校验当前问题/节点状态；
   不能信任卡片上的旧状态。冲突/过期不是错误 UI，而是“已处理”并刷新。
5. **权限和语义不扩张。** IM 回答不会给 agent 新的工具、文件、网络或流程权限；IM 的
   Approve/Reject 若未来开放，必须是显式的 review action，不能由自由文本推断。
6. **内容最小化。** 默认只把问题摘要/失败原因/节点信息发到 IM，完整产物留在 Brook。
   问题文本可能包含业务敏感信息，因此 notification 配置要显式开启，并允许预览截断/字段级
   脱敏。不要把 secret、完整日志或 `records/` 内容发到 IM。
7. **可审计。** 所有 IM 发起的动作仍产生项目事件，事件里记录来源渠道和外部用户/消息 id；
   投递日志与失败可在 Settings 查看。IM 消息本身不能作为审计事实来源。
8. **可靠性边界。** 通知失败、provider 中断、凭证过期不应导致节点失败或阻塞调度；它们只影响
   提醒。question/attempt 仍按现有规则继续运行。通知的“至少一次”与回调的“幂等”要分别保证。

## 5. 分阶段落地

### P0：先让 owner 在外部收到提醒

- app 配置 + Settings 通知区域 + 投递状态/日志。
- 从 attention 视图生成通知；先支持一个最简单的单向渠道（incoming webhook 或 Bot 私聊）。
- 覆盖 `agent_question`、`review_due`、`draft_ready`；`worker_unavailable` 可在补 Inbox 后加入。
- 消息只含摘要和深链，不提供按钮。

验收重点：

- 新问题出现后只发一次；问题被 UI 回答/关闭后，消息标记为已解决。
- coordinator 自动重试期间不反复提醒失败；服务重启不重复发送已处理项。
- IM/网络故障不阻塞项目状态机；关闭 channel 后行为回到原样。

### P1：在 IM 中回答 agent 问题

- 长连接 bot + 单 owner 绑定；`agent_question` 卡片/表单。
- Answer 调 `answerQuestion`；Stop agent 调 `stopAgent`；动作后更新卡片。
- UI 和 IM 双向同步：任何一边先回答，另一边显示已处理。
- 失败/等待/无法送达在 Settings 可见。

验收重点：

- 在 IM 提交答案后，同一个 `awaiting_answer` attempt 继续；不新建 attempt/round。
- 重复点击、并发回答、过期按钮都只产生一次有效状态迁移。
- 未绑定用户不能回答或停止；问题关闭后按钮失效。
- 不新增任何公网入站端口；凭证不进入项目文件或 agent prompt。

### P2：更多人工动作和策略

- review_due 的 Approve/Reject（先确认卡片能展示足够上下文，否则只用深链）。
- node_failed 在 coordinator 放弃、预算耗尽或没有 coordinator 后通知，支持 Retry（需二次确认）。
- worker_unavailable 的 Cancel waiting；可选提醒、静默时段、按项目静音。
- 一个请求可以路由到多个通道（例如 DM + 邮件），但仍只有一个有效动作结果。

### 后续（不在本次范围）

- 用 IM 直接和 Agent drawer 对话：需要把 conversation 的“确认/提问”变成服务端持久化、
  可定位的请求，并处理多轮上下文、工具审批和权限。
- 群聊、多 owner、角色、审批人列表、@mention 路由：必须和真实用户/权限模型一起设计。
- 独立 channel gateway：当渠道数量、部署位置或安全隔离要求超过进程内实现时再拆。

## 6. 待确认事项与建议默认值

1. **第一个 IM 渠道是哪一个？** 建议选择团队已经在用的那个；如果主要服务国内企业，可从飞书
   开始，如果团队在 Slack 中协作则先做 Slack。协议层都走长连接，后续增加渠道不影响核心。
2. **`node_failed` 什么时候通知？** 建议默认“coordinator 没有继续自动处理时”；如果希望
   监控所有失败，可作为 per-channel 显式开关。
3. **第一版是否允许在 IM 中回答自由文本？** 建议允许，但使用表单/弹窗；没有表单能力的渠道
   回落到深链。不要用普通聊天回复猜测 question id。
4. **是否允许 Approve/Reject/Retry？** 建议 P2 再做，并且只有在消息中能看到足够上下文时；
   第一阶段先保证“问题回答”闭环。
5. **群聊是否进入范围？** 建议第一版明确不做；它与单 owner 和当前无权限模型冲突。
6. **深链的可达性。** 如果 UI 只在局域网/VPN 内可达，需要明确 owner 的使用方式；或者让 IM
   动作独立完成，不依赖浏览器打开。
7. **保留期。** 投递日志保留多久、是否记录外部消息内容，建议默认只记录元数据和结果，
   不记录正文。

## 7. 参考

### Brook 现有文档

- [README](../README.md)
- [核心准则](./PRINCIPLES.md)
- [Agent questions v0.5](./PRD-Agent-User-Questions-v0.5.md)
- [Agent conversations v0.8](./PRD-Agent-Conversation-v0.8.md)
- [Coordinator / retry v0.9](./PRD-Coordinator-Retry-v0.9.md)

### 市场参考

- [Claude Code in Slack](https://code.claude.com/docs/zh-CN/slack)
- [Claude Code hooks](https://code.claude.com/docs/zh-CN/hooks-guide)
- [Codex is now generally available](https://openai.com/index/codex-now-generally-available/)
- [Codex configuration reference（notify）](https://developers.openai.com/codex/config-reference)
- [Cursor Background Agents in Slack](https://cursor.com/changelog/1-1)
- [Cursor cloud agent webhooks](https://cursor.com/docs/cloud-agent/api/webhooks)
- [Devin Bots in Slack](https://docs.devin.ai/work-with-devin/bots/slack)
- [Devin release notes](https://docs.devin.ai/release-notes/overview)
- [GitHub Copilot cloud agent with Slack](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-slack)
- [Dify 人工介入](https://docs.dify.ai/zh/self-host/use-dify/agents/human-input)
- [n8n Human-in-the-loop for tools](https://docs.n8n.io/build/integrate-ai/ai-examples/human-in-the-loop-for-tools)
- [Microsoft Copilot Studio HITL gates](https://learn.microsoft.com/zh-tw/microsoft-copilot-studio/guidance/workflows-human-in-the-loop)
- [OpenAI Cookbook: SRE agent on Slack](https://developers.openai.com/cookbook/examples/agents_api/apps/sev_bot/readme)
- [OpenClaw channels](https://docs.openclaw.ai/channels)
- [OpenClaw gateway architecture](https://docs.openclaw.ai/concepts/architecture)
- [OpenClaw channel approvals](https://docs.openclaw.ai/plugins/sdk-channel-plugins/approvals)
- [OpenClaw ask user](https://docs.openclaw.ai/tools/ask-user)

### 渠道接入

- [Slack Socket Mode](https://docs.slack.dev/tools/agent-slack-sdk/socket-mode)
- [飞书长连接接收事件](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case)
- [飞书卡片回调](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/handle-card-callbacks)
- [企业微信智能机器人长连接](https://developer.work.weixin.qq.com/document/path/101833)
- [企业微信模板卡片事件](https://developer.work.weixin.qq.com/document/path/101835)
- [钉钉 Stream 模式](https://open.dingtalk.com/document/development/stream.md)
- [钉钉机器人接收消息](https://open.dingtalk.com/document/dingstart/robot-receive-message)
