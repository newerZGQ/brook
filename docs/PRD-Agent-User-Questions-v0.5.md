# Agent 运行中提问与用户回答 — 产品需求文档（PRD）v0.5（增量）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

> 历史文档：v0.9 已移除 Request changes、Reopen、rework、max_rounds 和节点内自动
> attempt 重试；问答保留，但相关动作以 `PRD-Coordinator-Retry-v0.9.md` 为准。

| 项目 | 内容 |
|---|---|
| 版本 | v0.5（增量，基于 v0.4） |
| 日期 | 2026-12-19 |
| 状态 | 已实现（2026-12-19） |
| 基线 | 长任务协作工作流 v0.4 单负责人核心版（`PRD-Long-Run-Collaborative-Workflow-v0.4.md`） |
| 取代 | 无；不整体取代 v0.4，只新增 Agent 问答能力 |
| 产品语言 | English-first（UI、schema 键、文件名用英文） |
| 本 PRD 语言 | 中文 |
| 适用范围 | 项目内由 agent 执行的卡片节点（即配置了 AI Worker 的节点） |
| Agent 提问配置 | 卡片/流程节点 `ai.ask_user_level`：`off` / `low` / `medium` / `high`，分等级配置 |
| 交付范围 | Agent 提问、owner 回答、问答记录与展示；不改变工作流状态机的既有语义 |

> 本 PRD 是增量需求。v0.4 的已确认决策继续有效，除非本文件明确修改。
> 本版只讨论单机、单 owner、可信本地环境；多人身份、权限和外部通知仍不在范围内（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。

## 0. 摘要

v0.4 中，AI Worker 自动运行，任务规则明确要求 agent 不得向用户提问。实际长流程执行中，agent 经常需要 owner 补充信息或做出产品决策；如果没有交互通道，agent 只能在信息不足时猜测、停下或失败。

v0.5 增加 **Agent 问答（Agent questions）**：

- agent 在一次运行中可以向项目 owner 提一个自由文本问题；
- 问题在 UI 中显示为待回答；owner 回答后，agent 在**同一个 attempt** 中继续执行；
- 每一次提问、回答和关闭都持久化在项目 `progress/` 中，并在节点详情、节点卡片和 owner 收件箱展示；
- 问答不改变节点状态、round 或通过方式；只有 owner 能回答，agent 不能自问自答。

是否允许提问、允许问多少次，由每个卡片节点上的 `ai.ask_user_level` 分等级配置（`off` / `low` / `medium` / `high`），不再是一个全局固定开关或手填数字。等级随卡片实例化到流程节点，在模板编辑器中可覆盖；项目创建后流程固定。

本版不引入新的流程概念（没有 Run、没有版本、没有会话聊天室），也不改变“节点卡片就是 agent 当前执行载体”的模型：问答归属于具体的节点、round 和 attempt。

## 1. 背景与问题

- **信息缺口是常态。** 节点提示词、声明输入和当前产物经常不足以覆盖实现细节、业务判断或取舍。agent 需要 owner 的明确回答，而不是自行猜测。
- **现有交互都不适用于运行中的 agent。** 评论（Comment）和变更请求（Change Request）属于评审/返工阶段的事后反馈；它们不会被正在运行的 attempt 实时消费，也没有“等待回答”的阻塞语义。
- **v0.4 明确禁止提问。** 任务包和两套内置适配器的运行规则都写着“不要向用户提问，本次 attempt 没有可交互的人类”。这避免了不可控的阻塞，但也把 agent 逼向猜测或失败。
- **提问必须可追溯。** 长流程中一个节点会重试、返工、重开；如果问答只存在于临时进程或聊天里，用户无法确认 agent 当初依据什么信息做了判断，也无法在失败后复用已回答的信息。
- **不同节点的交互强度不同。** 有些节点（例如早期需求澄清）值得让 agent 多问几个问题；有些节点（例如格式固定的技术文档）应该尽量少打扰 owner；还有的节点不适合中断。因此“是否允许提问”和“提问多少”必须由卡片作者按节点配置，并且用稳定的分级而不是随意数字来控制。

因此需要一个受控的、可记录的、以 owner 为中心的单向提问通道：**agent 提问 → owner 回答 → 原 attempt 继续**。

## 2. 目标与非目标

### 2.1 目标

- **G1 运行中可澄清。** 在卡片允许提问的等级下，AI Worker 节点在一次 attempt 内可以暂停并向 owner 提问；owner 回答后原 attempt 继续，不需要重新开始一轮。
- **G2 待回答可见、可操作。** 待回答问题出现在节点卡片、节点详情和 owner 收件箱；owner 可以在节点详情直接回答。
- **G3 每次问答都被记录。** 每次提问、回答、关闭都持久化并可查询；服务重启、节点重试、返工、重开、Reopen 后历史不丢失。
- **G4 状态机不被绕过。** 问答不改变节点 status、round、pass_method，不替代 Approve / Request changes / Reject，也不授予 agent 新工具、新文件权限或流程控制权。
- **G5 内置运行时一致支持。** DSH 和 Codex 两个内置 agent runtime 都支持提问；未来新增的 agent runtime 必须声明并实现该能力才能运行提问等级不为 `off` 的节点。
- **G6 不破坏 v0.4。** 现有模板、项目、节点状态、评审、评论、收件箱和文件布局不因本需求产生迁移；没有问答的项目照常工作。
- **G7 卡片级分级控制。** 节点卡片提供 `off` / `low` / `medium` / `high` 四档 Agent 提问等级；等级同时决定能否提问和每轮提问次数上限，并把配置复制到流程节点供模板编辑覆盖。

### 2.2 非目标

- 多人用户、账号、角色、参与者、权限、@mention、外部通知（邮件/IM）（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。
- owner 主动向 agent 提问、自由聊天窗口、agent 之间互相提问。
- 选择题、表单、富文本、附件、图片回答或语音输入。
- 按时间间隔限制提问频率（本版用“每轮提问次数上限”表达频率，不做冷却时间）；自定义任意数字上限（只提供预设等级）。
- 把问答当作评审、批准、拒绝或流程转移；问答不能改变 pass_method。
- 编辑、删除、撤回已提交的问题或回答；问答不保存版本历史。
- agent 在 attempt 结束后的后台提问；提问必须绑定一个活跃 attempt。
- 在 `workspace/records/` 生成问答记录文件；问答是过程记录，不是产物。
- 改变 AI 执行并发模型，或让等待回答的 attempt 释放并发槽位。

## 3. 本版产品决策

下表是本 PRD 采用的默认决策；末尾“待确认事项”列出建议在实现前与 owner 确认的默认值。

| 主题 | 决策 |
|---|---|
| 卡片配置 | AI 节点的卡片/节点配置使用 `ai.ask_user_level`，可选 `off` / `low` / `medium` / `high`，四档规则见 4.5。人工节点、纯评审节点没有该配置。卡片编辑器提供选择项并显示每档含义；模板节点编辑器可覆盖卡片带来的值。 |
| 默认与兼容 | 新建 AI 卡片（或新启用 AI Worker）时默认 `medium`；已有卡片/模板/项目节点缺少该字段时按 `off` 处理，保持 v0.4 行为。项目流程创建后固定，已有项目不需要数据迁移。 |
| 等级上限 | `off` 不允许提问；`low` / `medium` / `high` 每节点每轮最多创建 1 / 3 / 6 个问题。计数在 round 内跨 attempt 累计，新 round 重置；已创建的问题无论 `answered` 还是 `closed` 都计入。 |
| 提问方式 | agent 通过 runtime 提供的内部工具向 owner 提一个自由文本问题；每次只允许一个待回答的问题；同一 attempt 内可顺序多次提问。 |
| 回答方式 | owner 在 Agent detail 或 Inbox 打开问题后提交自由文本答案；答案非空且长度受限；每个问题只接受一次回答，提交后不可修改、不可删除。 |
| 节点状态 | 节点保持 `running`；等待期间 `phase = awaiting_answer`；回答后回到 `ai_drafting`。问答不改变 status / round，不单独产生 attempt。 |
| 等待与超时 | 等待回答期间**暂停**该 attempt 的 AI 执行超时计时；回答后从剩余时间继续计时。等待回答本身不做自动过期，owner 可以随时 `Stop agent` 退出。 |
| Stop agent | 新增 owner 动作，只在节点等待回答时可用：中止当前 attempt，节点变为 `failed` 且 `failure_reason = aborted_by_owner`，待回答问题关闭且无人回答；不自动重试，owner 可按 v0.4 规则手动 Retry。 |
| 存储位置 | 问答记录保存在项目 `progress/` 下的结构化文件（见 6.1），是唯一权威记录；同一次变更同时写入 `progress/events.jsonl` 审计。不写入 `workspace/`，不进入产物。 |
| 展示范围 | Agent detail 展示该节点全部历史问答、当前等级和本轮已用/上限；Agent card 展示待回答提示和问题摘要；Inbox 展示待回答条目。已通过、失败、重开的节点仍可查看历史。 |
| 上下文复用 | 已回答的问答作为该节点后续 attempt 的输入上下文提供给 agent；未回答或已关闭的问答不当作已确认信息注入。 |
| 权限 | 只有项目 owner 可以回答；回答记录 owner id。agent 不能回答自己的问题，也不能借回答获得额外权限。 |
| 运行时能力 | 节点等级不为 `off` 时，Agent Runtime 描述符必须声明问答能力；内置 DSH、Codex 适配器必须实现所有等级。未声明该能力的 adapter 不能运行非 `off` 等级的 AI Worker 节点；`off` 等级节点不受此限制。 |
| 兼容性 | 模板/卡片 schema 增加可选 `ai.ask_user_level`；通过方式和状态机不变；旧定义无需迁移；没有问答记录的项目正常加载；项目流程副本创建后固定。 |

## 4. 领域模型

### 4.1 新增概念

| 概念 | 定义 |
|---|---|
| Agent Question | 运行中的 agent 向项目 owner 提出的一个自由文本问题。 |
| Answer | owner 对某个 Agent Question 提交的自由文本回答；每个问题最多一个 Answer。 |
| Q&A Record | 一次提问及其回答（如有）的完整记录，带节点、round、attempt、状态和时间。 |
| Pending Question | 状态为 `open`、正在等待 owner 回答的 Agent Question；同一节点同一时刻最多一个。 |
| Stop agent | owner 显式中止等待作答的当前 attempt 的动作；不是对问题的回答。 |

### 4.2 记录状态

| 状态 | 含义 | 可执行操作 |
|---|---|---|
| `open` | agent 正在等待 owner 回答 | owner 可以回答；owner 可以 Stop agent |
| `answered` | owner 已提交回答，答案只读 | 无；原 attempt 继续执行 |
| `closed` | attempt 在得到回答前结束，问题不再可回答 | 无 |

状态只能按 `open → answered` 或 `open → closed` 迁移；`answered` 和 `closed` 都是终态，不能回退、不能删除。
`closed` 记录带关闭原因，例如 `stopped_by_owner`、`attempt_failed`、`attempt_timeout`、`attempt_aborted`、`attempt_ended`、`service_restart`。UI 显示为 `Closed`，不要求用户处理。

### 4.3 记录字段

每条 Q&A Record 至少包含：

| 字段 | 说明 |
|---|---|
| `id` | 稳定 id，如 `q_...` |
| `agent_id` | 所属节点 |
| `round` | 节点轮次 |
| `attempt_id` / `attempt` | 所属 attempt 及其序号 |
| `seq` | 该节点内的提问顺序号，保证展示顺序稳定 |
| `question` | agent 提出的问题原文 |
| `status` | `open` / `answered` / `closed` |
| `asked_at` | 提问时间 |
| `answer` | owner 的回答；未回答时为 `null` |
| `answered_at` / `answered_by` | 回答时间和 owner id；未回答时为 `null` |
| `closed_at` / `close_reason` | 关闭时间和原因；仅 `closed` 时有值 |

问题与回答按纯文本存储和展示，不解析 Markdown、不渲染 HTML、不自动生成链接。

### 4.4 记录示例

```json
{
  "schema": "agent-question/v1",
  "id": "q_01j...",
  "agent_id": "prd",
  "round": 2,
  "attempt_id": "att_01j...",
  "attempt": 1,
  "seq": 3,
  "question": "Should the PRD cover offline mode?",
  "status": "answered",
  "asked_at": "2026-12-19T14:02:11+08:00",
  "answer": "Yes. Include offline cache and conflict handling.",
  "answered_at": "2026-12-19T14:03:40+08:00",
  "answered_by": "owner",
  "closed_at": null,
  "close_reason": null
}
```

### 4.5 卡片/节点配置：`ai.ask_user_level`

`ask_user_level` 是 AI Worker 配置中的一个枚举字段，同时承载“是否允许提问”和“提问频率”。它位于节点卡片的 `ai` 对象下（例如 `ai.ask_user_level`），实例化为流程节点时随 `ai` 配置复制到节点；模板编辑器可覆盖该节点上的值。项目创建后，流程节点的值固定。

| 等级 | UI 标签 | 是否可提问 | 每轮最多提问次数 | 行为倾向 |
|---|---|---|---|---|
| `off` | Off | 否 | 0 | agent 没有提问工具；提示词明确本次 attempt 没有可交互的 owner。 |
| `low` | Low | 是 | 1 | 只在任务被关键信息阻塞、且无法从声明输入/当前产物合理推断时提问；能合理假设时优先继续并在产出中说明假设。 |
| `medium` | Medium（新建 AI 卡片默认） | 是 | 3 | 对影响正确性或交付质量的重要歧义提问；其余情况尽量自行推进。 |
| `high` | High | 是 | 6 | 对重要歧义更主动提问，以减少返工；仍然禁止进度询问、审批询问和无意义确认。 |

- **频率的含义：** 本版把“提问频率”具体化为“同一节点同一轮（round）内可创建的问题数量上限”。统计范围包含该 round 内的所有 attempt；只要问题记录被创建，无论后来是 `answered` 还是 `closed` 都计入。新一轮（round 增加）从零重新计数；历史记录不删除。不提供按时间间隔的冷却限制，也不提供自定义任意数字。
- **上限是硬约束：** 等级上限由项目服务在创建问题记录时强制校验，不能只靠提示词。达到上限后的提问请求被拒绝（`question_limit_reached`），不创建记录，不改变节点状态；agent 必须基于已获得的信息继续完成，或在产出中说明无法完成的原因。
- **等级与运行时：** `off` 不暴露提问工具，也不要求 runtime 具备问答能力；`low` / `medium` / `high` 要求 runtime 声明并实现问答能力。
- **默认与旧数据：** 新建 AI 卡片或在卡片中启用 AI Worker 时，`ask_user_level` 默认写入 `medium`；读取已有卡片/模板/项目节点时，缺少该字段视为 `off`，避免升级后已有项目突然开始阻塞提问。卡片作者可显式选择所需等级。
- **存放与展示：** 卡片文件、模板文件和项目流程副本都记录该字段；节点详情显示当前等级和本轮已用次数/上限，便于 owner 预判剩余提问预算。

## 5. 交互与状态语义

### 5.1 agent 提问

- 只有处于 `running`、`phase = ai_drafting`、存在活跃 attempt、`ai.ask_user_level` 不为 `off` 且该节点当前 round 的提问次数未达到等级上限时，AI Worker 节点才可以发起提问。
- agent 通过 runtime 暴露的内部工具调用发起提问；服务端校验 attempt 凭据、节点/round/attempt 一致、等级允许提问、本轮预算未耗尽、该节点当前没有 `open` 问题后，先持久化问题，再把节点 phase 改为 `awaiting_answer`。
- 持久化成功后，该工具的调用保持等待，直到 owner 回答、attempt 被中止或问题被关闭。等待期间 agent 不应继续写产物或推进任务。
- 提问本身不是节点产出：不生成文件、不满足必需输出、不触发通过条件。
- 若校验失败（attempt 已失效、节点状态不对、等级为 `off`、本轮已达上限、已有待回答问题），服务端拒绝该次提问并返回受控错误（如 `question_limit_reached`、`question_pending`）；不创建记录，不改变节点状态。agent 可以在当前 attempt 内继续完成工作。

### 5.2 owner 回答

- owner 在 Agent detail 的待回答问题处或 Inbox 中提交答案；UI 只对 `open` 且 attempt 仍活跃的问题提供输入框。
- 服务端校验：问题为 `open`、attempt 仍活跃且节点/round 匹配、owner 提交的是非空自由文本。校验通过后原子写入回答，问题变为 `answered`，节点 phase 回到 `ai_drafting`。
- 回答原文传给**同一个**仍在等待的 attempt 工具调用；不新建 attempt，不增加 round，不重新启动 runtime。
- 同一问题只接受第一次有效回答；之后再次提交返回冲突错误，不修改已保存回答。UI 在冲突后刷新数据并说明问题已被回答或已关闭。
- 回答是 owner 的输入，不是新的系统指令：agent 继续遵守原有工具边界和流程规则；回答不能指挥 agent Approve、Reject、改状态或写未声明产物。
- owner 回答问题不等于批准节点；节点仍按 pass_method 和 v0.4 规则通过或失败。

### 5.3 多次提问

- 同一 attempt 内，agent 可以在得到一次回答后继续提问；每次提问生成一条新的 Q&A Record。
- 同一节点同一时刻只允许一个 `open` 问题。并发或重复的提问请求被拒绝，不影响已有问题。
- 提问次数按节点 round 统计：同一 round 内的多个 attempt 共享该 round 的等级上限；成功创建的问题记录（包括后来被回答或关闭的）都占用一次额度；进入新 round 时重新计数。等级 `off` 时无法创建任何问题。
- 达到上限后，服务端以节点状态和等级上限为准拒绝超额提问；同一 round 内关闭已有问题或重复调用不会恢复额度。新的 round 按规定重新计数。agent 可以继续完成工作，或按 v0.4 失败/重试规则处理无法完成的情况。
- 问答顺序由 `seq` 和 `asked_at` 决定；展示和后续上下文都按时间顺序处理。

### 5.4 节点状态与 phase

- 问答期间节点 `status` 始终为 `running`，`round` 不变；不会因为提问或回答产生新的 attempt、通过或失败。
- 新增 phase 值 `awaiting_answer`，UI 标签为 `Awaiting answer`；它表示“AI attempt 活跃且正在等待 owner 回答”，与表示“没有活跃 attempt、等待人工输入”的 `waiting_for_human` 区分。
- `awaiting_answer` 视作 AI attempt 活跃状态：
  - 应用内编辑该节点的声明产物仍然禁用（与 `ai_drafting` 一致，避免 agent 恢复后覆盖）；
  - 不提供 Submit / Approve / Request changes / Reject；
  - 节点详情显示待回答问题、当前 attempt 信息和 `Stop agent`。
- owner 回答后 phase 回到 `ai_drafting`；attempt 正常结束、失败、超时或被中止时，phase 按 v0.4 原有规则处理，不保留 `awaiting_answer`。

### 5.5 超时与 Stop agent

- 等待回答的时间不计入 AI 执行超时。实现上表现为 attempt 执行超时计时在 `awaiting_answer` 期间暂停，回答后继续使用剩余时间；超时配置本身不修改。
- 等待回答不设置自动过期。节点可以一直等待，直到 owner 回答或执行 `Stop agent`。
- `Stop agent` 仅在节点处于 `awaiting_answer` 且 attempt 活跃时可用。执行后：
  - 服务端中止当前 attempt，不等待其自然完成；
  - 节点变为 `failed`，`failure_reason` 为 `aborted_by_owner`，UI 标签为 `Stopped by owner`；
  - 当前问题关闭为 `closed`，`close_reason = stopped_by_owner`，之后不能再回答；
  - 不自动重试；owner 可按 v0.4 规则手动 Retry，Retry 开启新的 round。
- 若 owner 回答与 Stop agent、attempt 超时或 attempt 失败并发，服务端按到达顺序只接受其中一个结果；UI 必须处理冲突并刷新。

### 5.6 attempt 结束与服务重启

- attempt 无论以成功、失败、超时、abort 还是 `Stop agent` 结束，所有仍为 `open` 的问题都必须关闭，不能继续回答；已回答的记录保持原样。
- 服务重启时，v0.4 的恢复规则继续适用：活跃 attempt 被标记为丢失（`agent_lost_on_restart`），随后按原有重试规则处理。所有 `open` 问题在恢复时关闭为 `closed`，`close_reason = service_restart`。
- 恢复后 UI 不显示过期问题的回答框；历史记录仍可在节点详情中查看。
- 后续 attempt 的上下文只复用 `answered` 问答（见 5.7）。

### 5.7 问答作为后续 attempt 的上下文

- 同一节点后续 attempts 的任务包包含该节点已 `answered` 的 Q&A Record（按时间顺序，标明 round 和 attempt）；未回答或 `closed` 的问题不注入，不作为已确认事实。
- 这避免技术重试、返工或 Reopen 后 agent 重复询问已经回答过的问题。
- 历史问答不改变输入/输出声明；agent 仍只能通过声明输入和 `workflow_*` 工具访问材料。

## 6. 记录与展示

### 6.1 存储

- 项目布局在 v0.4 基础上增加问答记录，例如：

```text
<project>/progress/
├── agents/<agent-id>/agent.yaml       # 含 phase 等节点状态
├── questions/<agent-id>.json        # 该节点的 Q&A Record 列表（权威记录）
└── events.jsonl                    # 问答生命周期事件
```

- 问答记录是项目状态的一部分，由项目服务写入；UI 和 agent 不直接编辑。写入使用与现有状态一致的原子写方式，避免半写。
- 问题与回答的正文一经写入不可修改；后续只更新状态、回答和关闭时间等字段。历史记录不因 Retry、Reopen、删除评论或重新评审而清除。
- 问答不写入 `workspace/records/` 或任何产物文件；`workspace/records/` 仍只用于 v0.4 的评审/批准记录。
- 不保存凭据；问答可能包含业务敏感内容，按项目 `progress/` 的本地可信边界存储，并随项目目录一起备份/复制。

### 6.2 展示要求

**Agent detail（主要展示位置）**

- 展示该节点全部历史 Q&A Record，按 `seq`/时间顺序排列；每条显示 round、attempt、状态、提问时间、owner 回答（如有）及回答时间。
- 当前 `open` 问题时，把问题显示为待回答区块并提供文本输入框、`Submit answer` 和 `Stop agent`；提交前禁止空答案，提交后不能再编辑。
- 已通过、失败、重开的节点仍展示历史，但只有 `open` 问题可回答。
- 节点处于 running 时展示当前 `ask_user_level` 等级和当前 round 已创建的问题数/上限（例如 `Agent questions: Medium · 2/3 used this round`）；等级为 `off` 时显示 `Off`。
- 没有问答时显示空状态，不占用显著空间。

**Agent card（项目流程视图）**

- 节点处于 `awaiting_answer` 时显示 `Awaiting answer` 标签和待回答问题摘要（过长的文本截断，完整内容在 Agent detail 查看）。
- 卡片显示该节点的问答数量或历史入口；历史详情在 Agent detail 完整展开，不在卡片上铺开全部问答。

**Inbox**

- 每个 `open` 问题生成一个 owner 待办，类型为 `agent_question`，包含项目、节点、round 和问题摘要，点击进入 Agent detail。
- owner 回答或问题关闭后，该待办消失。
- 不改变现有 `review_due`、`draft_ready`、`node_failed`、`missing_input` 待办的行为。

**Card editor / Template editor（配置入口）**

- Agent card editor 的 AI Worker 区域提供 `Agent questions` 下拉框，选项为 `Off` / `Low` / `Medium` / `High`，并显示各档的每轮上限和适用倾向；保存为 `ai.ask_user_level`。
- Template editor 的节点 AI 区域显示同一字段，允许按节点覆盖卡片带来的等级；新建节点时复制卡片的值（缺省按 4.5 的规则处理）。
- Card list / agent card summary 在 AI 卡片上显示当前等级；非 AI 卡片不显示该字段。

**实时性与文案**

- 新问题、回答、关闭通过现有 SSE 机制推送到打开的页面；Agent card、Agent detail 和 Inbox 不需要手动刷新即可更新。
- UI 为 English-first；建议文案：
  - `Agent questions`
  - `Awaiting answer`
  - `Waiting for your answer`
  - `Submit answer`
  - `Answered`
  - `Closed`
  - `Stop agent`
  - `Stopped by owner`
  - `Off` / `Low` / `Medium` / `High`
  - `Max questions per round`
- 问题和答案按纯文本渲染，转义 HTML，不执行模型生成的内容。

### 6.3 与评论、评审记录的关系

- Q&A 是独立对象，不显示为 Comment，不接受 owner 新建或编辑；评论和变更请求的现有语义不变。
- Q&A 不自动写入评审记录文件；Agent detail 的问答历史是查看入口。
- 问答本身不改变节点状态；节点通过或失败仍由 v0.4 的 AI 输出契约、通过方式和 owner 评审动作决定。

## 7. Agent Runtime 与适配器要求

### 7.1 统一能力

- Agent Runtime SPI 增加“向 owner 提问”能力，runtime 描述符必须声明该能力；内核只依赖这一声明，不出现针对 DSH 或 Codex 的分支。节点等级为 `off` 时，内核不会向适配器请求提问工具，也不要求该能力。
- 适配器负责把“提问”暴露为模型可调用的工具，并把 owner 的回答原样交回当前调用；问题的持久化、状态迁移、归属和 UI 展示全部由项目服务负责。
- 只有项目服务可以创建/回答/关闭问题。agent 不能直接写问答记录，也不能自行回答；工具只能“请求提问”和“等待回答”。
- 适配器必须支持取消/中止：attempt 被 Stop、超时、失败或服务关闭时，等待中的提问调用应尽快结束，不能留下永久挂起的工具调用。
- 适配器不得通过自身审批/交互界面绕过 Brook 记录；Codex 的命令审批策略保持与 v0.4 一致，用户问答应全部走 Brook 的受控通道。
- v0.5 验收要求 DSH 与 Codex 两个内置适配器都实现该能力，并增加对应的一致性/集成测试。

### 7.2 DSH 适配器

- DSH worker profile 的工具集在 v0.4 的四个工作流 I/O 工具外增加提问工具（例如 `workflow_ask_user` / 等价名称）；它仍属于 `workflow_*` 受控工具族，不引入 Shell、网络或任意工具。节点等级为 `off` 时不注册该工具，提示词改为无交互人类。
- 提问工具通过 Worker Tool API 向 Brook 服务发起请求并等待回答；等待期间 attempt token 仍有效，回答后同一调用返回。问题持久化必须先于工具阻塞发生。
- 原有“只允许 `workflow_*` 工具”的护栏保留；DSH 会话日志仍不是问答的权威记录。

### 7.3 Codex 适配器

- Codex adapter 必须提供等价的提问工具，并遵守同一服务边界：提问和回答经 Brook 服务记录，不依赖 Codex 自身的交互提示或审批策略；节点等级为 `off` 时不提供该工具。
- 提问不能扩大 Codex 的 workspace、网络或文件权限；v0.4 的隔离 workspace、无网络、无审批策略保持有效。
- Codex 在等待回答时的取消、超时和失败行为必须与 DSH 一致。

### 7.4 任务规则与提示词

- 删除 v0.4 任务包和适配器提示词中的无条件“不要向用户提问；没有可交互人类”规则；改为根据 `ai.ask_user_level` 注入等级化规则。
- 等级化提问守则：
  - `off`：不提供提问工具，并明确本次 attempt 没有可交互的 owner；
  - `low`：只在任务被关键信息阻塞且无法合理推断时提问，最多 1 次，能合理假设时优先继续并说明假设；
  - `medium`：对影响正确性或交付质量的重要歧义提问，最多 3 次；
  - `high`：对重要歧义更主动提问以减少返工，最多 6 次；
  - 所有等级共同遵守：问题自包含、具体，说明需要 owner 决定什么以及期望的回答形式；一次只问一个问题；得到回答前不继续假定该信息；不要发进度询问、不要要求 owner 批准节点或替 agent 做流程操作；不提问时必须完成声明输出，最终聊天摘要不替代产物文件。
- 提示词必须告知 agent 当前等级和本轮的次数上限/已用次数；但上限的最终强制由服务端完成。
- 这些提示规则由引擎根据等级生成，不写入卡片提示词正文；卡片/节点只保存 `ai.ask_user_level` 配置。

### 7.5 能力校验

- 任务开始前，若节点 `ask_user_level` 不为 `off`，校验 runtime 是否声明问答能力；未声明的 adapter 不得运行该节点，并应给出明确错误（例如 `agent_questions_unsupported`）；等级为 `off` 的节点不要求该能力。已禁用或未注册的 runtime 仍按 v0.4 的 `agent_unavailable` 处理。
- 未来外部 adapter 只有在声明并实现该能力后才能用于非 `off` 等级的 agent 节点。该能力不改变 `ioBindings` 和现有 `AgentRuntime` 方法的基本职责。

## 8. 接口、事件与兼容性

### 8.1 数据与操作要求

- Agent detail 响应包含该节点的 Q&A Record 列表（完整历史、状态和归属）、当前 `ask_user_level` 以及本轮已用/上限；Agent card/项目快照包含当前是否有 `open` 问题及摘要。
- 新增 owner 操作：回答某个 `open` 问题；Stop agent。两者都遵循现有的并发校验约定（`If-Match`/revision 或等价机制），过期视图返回冲突而不是覆盖新状态。
- Inbox 数据新增 `agent_question` 类型，并随回答/关闭自动移除。
- 对 UI 提供问题变更的实时通知，至少覆盖：新问题、问题已回答、问题关闭、节点恢复 `ai_drafting`。
- 卡片/模板/节点接口必须校验 `ai.ask_user_level` 的枚举值；卡片编辑器、模板节点编辑器和节点详情读取同一配置。

### 8.2 事件审计

- 在 `progress/events.jsonl` 中记录问答生命周期事件，例如 `agent.ai.question_asked`、`agent.ai.question_answered`、`agent.ai.question_closed`、`agent.ai.attempt_aborted_by_owner`；事件带 attempt id、question id、round 和必要的时间/归属信息。
- 事件与 Q&A 记录共同构成审计来源，但 Q&A 记录是 UI 展示和后续上下文使用的权威状态。

### 8.3 兼容性与迁移

- 旧项目没有 `questions/` 目录或文件时，按空历史处理；首次提问时创建，无需数据迁移。
- 模板/卡片 schema 增加可选 `ai.ask_user_level`。新建 AI 卡片/节点写入 `medium`（或用户选择的其他等级）；已有卡片、模板和项目节点缺少该字段时按 `off` 处理，保持 v0.4 行为。已有项目如需启用提问，需要基于更新后的模板新建项目；本版不修改已有项目流程。
- v0.4 的节点状态、round、attempt、评审、评论、收件箱、workspace 文件、DSH 会话布局保持兼容；除新增 phase/failure reason/可操作动作外，既有状态机规则不变。
- 节点状态仍是 `running`，项目状态仍由 v0.4 规则派生；等待回答的节点不会让项目状态变成其他值。

## 9. 非功能需求

- **耐久与一致性：** 已接受的回答不能丢失；问题与回答的状态迁移、事件记录和 Inbox 更新在同一个项目命令边界内保持一致；重启后不出现仍可出现回答框的过期问题。
- **安全与边界：** 只有项目 owner 能回答；agent 不能回答自己的问题；问答通道不增加 Shell、网络、文件系统或流程控制权限；回答文本不是权限指令。问答内容按纯文本渲染并转义，避免 UI 注入。
- **配置一致性：** `ai.ask_user_level` 在卡片、模板节点和项目流程副本中的语义一致；模板节点可覆盖卡片值；项目创建后固定。等级上限由服务端强制执行；UI 不提供任意数字上限编辑。
- **等级生效时机：** 等级随节点定义写入项目流程；升级旧项目不会因缺少字段而启用提问；修改卡片或模板不会改变已创建项目的流程副本。
- **单机与本地：** 不增加外部服务、数据库或外部通知；所有记录在项目目录内，符合 v0.4 的本地可信模型（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。
- **性能：** 支持数十节点、每节点数百条问答的本地项目；Agent detail 按需读取该节点历史，不把全部项目问答一次性加载到流程卡片。问题/回答长度设置合理上限（建议 question 4,000 字符、answer 20,000 字符），超限在 API 校验并提示。
- **可读性：** 问答 UI 使用英文标签，问题/回答内容保留用户原始语言；时间戳显示包含时区信息，存储使用 ISO 8601。
- **可测试性：** 问答服务、并发/冲突、重启恢复、提问关闭和上下文注入必须有自动化测试；DSH 和 Codex 两个内置适配器都要有真实或 stub 的提问/回答集成测试，不能用 fake adapter 代替最终验收。

## 10. 验收标准

沿用 v0.4 的编号继续：

| ID | 标准 |
|---|---|
| AC-21 | 节点卡片和流程节点的 AI 配置包含 `ai.ask_user_level`，枚举为 `off` / `low` / `medium` / `high`；卡片编辑器可选择等级并显示每档上限和倾向；模板节点编辑器可覆盖该值；新建 AI 卡片/节点默认 `medium`；已有卡片/模板/项目节点缺少字段时按 `off` 处理；卡片实例化到模板节点时复制等级；项目创建后流程固定。 |
| AC-22 | 等级规则生效：`off` 不提供提问工具且提示词说明没有可交互 owner；`low` / `medium` / `high` 分别允许每节点每 round 最多 1 / 3 / 6 个问题；人工/评审节点没有该配置且行为不变。 |
| AC-23 | 提问上限由服务端强制：同一 round 跨 attempt 累计，成功创建的问题无论后来 `answered` 还是 `closed` 都计入；超限返回 `question_limit_reached` 且不创建记录；同一 round 内关闭已有问题或重复调用不会恢复额度；进入新 round（Retry/返工/Reopen 等）时按规则重置。 |
| AC-24 | Agent detail 显示当前等级和本轮已用/上限（如 `Medium · 2/3 used this round`）；卡片/模板编辑器有配置入口；卡列表/摘要展示 AI 卡片的等级；UI 标签为 English-first（`Agent questions`、`Off`、`Low`、`Medium`、`High` 等）。 |
| AC-25 | 活跃 attempt 中的 agent 可在等级允许且预算内发起提问；问题先持久化再进入等待；节点保持 `running`、round 不变，phase 变为 `awaiting_answer`；等待期间 AI 执行超时暂停，回答后恢复剩余超时。 |
| AC-26 | 同一节点同一时刻最多一个 `open` 问题；多次提问按顺序生成独立记录，并受等级上限约束；并发/重复提问被拒绝且不破坏已有记录。 |
| AC-27 | 待回答问题在 Agent card、Agent detail 和 Inbox 可见，包含问题摘要、节点、round、attempt 和时间；通过 SSE 自动更新；Agent detail 可输入并提交答案。 |
| AC-28 | 只有 owner 能回答；空答案被拒绝；每个问题只接受一次回答且不可修改；回答后 phase 回到 `ai_drafting`，回答原文送达同一个活跃 attempt，agent 继续执行，不新建 attempt/round。 |
| AC-29 | 每次提问、回答、关闭都持久化在项目 `progress/` 且保留历史；服务重启、重试、返工、重开、Reopen 后仍可在 Agent detail 查看完整有序记录，包括状态和时间。 |
| AC-30 | attempt 成功、失败、超时、被中止或服务重启时，所有未回答的 `open` 问题自动变为 `closed`，不能再回答；迟到的回答请求被拒绝且不改变记录；已回答记录保持 `answered`。 |
| AC-31 | 等待回答时 owner 可以执行 `Stop agent`；当前 attempt 被中止，节点变为 `failed`，`failure_reason = aborted_by_owner`，问题关闭为 `stopped_by_owner`，不自动重试；owner 可手动 Retry 开启新一轮。 |
| AC-32 | 已回答的 Q&A 作为该节点后续 attempt 的上下文输入；未回答和 `closed` 的问题不作为已确认信息注入；问答不改变声明输入/输出边界。 |
| AC-33 | 问答不改变节点 status、round、pass_method，不替代 Approve/Request changes/Reject，不能使 agent 获得流程控制权或新工具/网络/文件权限；agent 不能回答自己的问题。 |
| AC-34 | DSH 和 Codex 两个内置适配器都能完成“提问 → 等待 → 回答 → 同一 attempt 继续”的完整流程，并支持全部等级，通过一致性/集成测试；等级非 `off` 时，未声明问答能力的 adapter 不能运行 AI Worker 节点；`off` 等级不要求该能力。 |
| AC-35 | 回答、Stop agent、attempt 结束并发时，服务端只接受一个有效结果；重复提交返回冲突；UI 刷新后显示真实状态且不再提供过期回答框。 |
| AC-36 | 旧项目/旧模板无需迁移即可加载；旧定义缺少 `ask_user_level` 时按 `off` 处理，不会因升级自动提问；没有问答记录时 UI 显示空状态；现有评论、变更请求、评审、收件箱类型和 workspace/progress 文件行为不回归。 |
| AC-37 | 节点处于 `awaiting_answer` 时，声明产物的应用内编辑仍禁用，Submit/Approve/Request changes/Reject 不可用；`Stop agent` 是唯一可用的 owner 流程动作（回答除外）。 |
| AC-38 | 问答历史不写入 workspace 产物或评审记录文件；不保存凭据；问题和答案按纯文本显示；UI 标签为 English-first。 |
| AC-39 | 本版不包含多用户、外部通知、按时间间隔的频率限制、自定义数字等级、选择题/表单/附件、owner 主动提问、聊天界面、编辑/删除问答或问答审批；这些范围外能力不会出现在验收要求中。外部通知自 v0.12 起为默认关闭的可选能力（见 `docs/PRD-Owner-Notifications-v0.12.md`）；通知不等于回答，也不改变等待语义。 |

## 11. 风险与限制

- **无限等待。** 默认不自动过期；owner 不回答且不点击 `Stop agent` 时节点会一直处于 `awaiting_answer`。需要在 UI 中清楚显示等待状态，并由 owner 主动处理。
- **阻塞并发。** 等待回答的 attempt 仍占用项目的单 attempt 槽位（v0.4 规则）和调度器的并发名额；全局并发为 1 时，一个未回答的问题可能阻塞其他项目的 AI 执行。本版不改变调度模型，应在文档和运维说明中注明。
- **长时间挂起的工具调用。** 提问通道需要支持长时间等待、取消和无数据丢失；连接超时、代理或进程崩溃都可能造成等待方与 owner 的视图不同步，必须由 attempt 结束/服务重启路径统一关闭问题。
- **Codex 集成成本。** Codex 适配器当前以隔离 workspace 和文件回读为主，缺少像 DSH worker 那样的工作流工具桥；提问能力需要新增受控工具通道，且不得扩大权限。这是本需求的主要实现风险。
- **问答注入后续尝试。** 已回答的问答会被带入后续 attempt，增加提示词长度，也可能在需求变化后带来陈旧上下文；记录中保留 round/attempt 标签，agent 需自行判断适用性。
- **敏感信息。** 问题和回答可能包含业务敏感内容，存储在项目 `progress/`（明文、无加密）。本版没有脱敏、删除或访问控制，依赖单机可信模型。
- **模型滥用提问。** 即使有提问守则和等级上限，agent 仍可能在额度内提出不必要的问题；不同节点对等级的默认/选择也可能不合适。等级上限只能控量，不能保证每个问题都值得问；后续可考虑质量反馈或自适应等级。
- **等级配置的冻结与迁移。** 等级随项目流程在创建时固定，已有项目无法直接调整；升级时已有项目缺少字段按 `off` 处理，避免意外提问，但要让老项目获得该能力需要新建项目。新建卡片默认 `medium`，作者需理解各档含义以免在不需要交互的节点上产生阻塞。
- **无外部通知。** owner 不打开应用时不会收到提醒；需要依赖 Inbox 或后续通知能力（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。

## 12. 待确认事项与建议实现顺序

### 12.1 待确认的默认决策

以下默认值已写入本 PRD；如果 owner 没有异议，按此实现：

1. 等待回答不自动过期；暂停执行超时；owner 通过 `Stop agent` 退出等待。
2. `Stop agent` 使节点直接 `failed`（`aborted_by_owner`）且不自动重试；owner 可手动 Retry。
3. 已回答问答注入同一节点的后续 attempt；未回答/已关闭问答不注入。
4. v0.5 只支持自由文本问题和回答；选择题、表单和附件放到后续版本。
5. 问答历史在 Agent detail 完整展示，Agent card 只显示待回答摘要；Inbox 只显示待回答条目。
6. 提问分级：`off` / `low` / `medium` / `high` 对应每节点每 round 最多 0 / 1 / 3 / 6 个问题；新建 AI 卡片/节点默认 `medium`，已有定义缺少字段时按 `off` 处理。

### 12.2 建议实现顺序

1. 扩展项目状态/契约：Q&A Record、`ask_user_level` 枚举与等级上限、`awaiting_answer` phase、`aborted_by_owner` failure reason、`agent_question` inbox kind、节点详情和 API 校验。
2. 在项目命令边界内实现问题持久化、等待/回答/关闭状态迁移、事件审计、重启恢复和旧数据兼容。
3. 扩展 Agent Runtime 能力声明；实现 DSH worker 提问工具与 Codex 适配器提问通道，按等级启用/禁用并加入取消/超时/失败语义。
4. 实现卡片/模板编辑器的等级配置、Agent detail 问答区块与等级/预算展示、Agent card 待回答提示、Inbox 待办和 SSE 更新；处理并发冲突与错误提示。
5. 增加服务层等级上限/并发/重启测试、DSH 与 Codex 适配器集成测试，以及 UI 验收测试；确保 fake adapter 仅用于开发和普通测试，不作为最终适配器验收的替代。

### 12.3 后续可能方向（不在本版范围）

- 选择题/表单、附件、结构化回答；
- 多用户/角色与回答权限、@mention 和外部通知（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）；
- 问答搜索、导出、归档或写入评审记录；
- 按时间间隔的提问频率限制、自适应等级、自动过期策略和更细的运行时能力协商。
