# 长任务协作工作流 — 产品需求文档（PRD）v0.4（单负责人核心版）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

> 历史文档：v0.9 已用 `PRD-Coordinator-Retry-v0.9.md` 取代本文的 Request changes、
> Reopen、通用 rework、手动 Retry、max_rounds 和节点内自动 attempt 重试语义。本文保留
> 作为 v0.4 的原始设计与验收记录。

| 项目 | 内容 |
|---|---|
| 版本 | v0.4（决策已确认） |
| 日期 | 2026-12-18 |
| 状态 | 已实现（v0.4 基线；后续增量见 v0.5–v0.8） |
| 取代 | v0.3 |
| 产品语言 | English-first（UI、模板、schema 键、文件名用英文） |
| 本 PRD 语言 | 中文 |
| 长期产品目标 | 辅助企业沉淀已有经验，把经验变成可复用工作流，并由工作流和多 Agent 直接执行、持续提效 |
| 当前核心范围 | 单负责人、无认证、单机可信；先验证经验 → 固定流程 → AI 自动执行 → 人工评审和状态机的闭环 |
| 实现顺序 | UI-first；但前后端一起交付，最终验收同时覆盖 UI 与核心服务 |
| 执行底座 | DeepSeek Harness（DSH）作为 worker 运行时；工作流、状态和 UI 由产品自建 |
| 首个场景 | Requirements Development：需求 → PRD → Technical Design → 审批 |

> 本版根据逐项确认的决策重写。核心版有意收窄：不做用户管理、多人身份、角色分配、产物版本、Run、实时协作和外部通知（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。产品目的是让企业已有的经验通过工作流和 Agent 直接进入工作；当前先把单负责人、固定长流程、AI 自动生成和人工门禁这个核心闭环做对。多人协作是未来规模化交付时需要补齐的能力，但不是产品目的本身。

## 0. 摘要

本产品服务于固定、长周期的知识工作流程，例如：

- 需求接收 → PRD 起草 → PRD 评审 → Technical Design 起草 → 技术评审 → 最终批准；
- 其他行业里结构相似、有阶段、产物和人工门禁的固定流程。

核心版的工作方式：

- 一个本机项目只有一个负责人（Owner），没有账号、登录、团队或权限；
- 从本地模板库复制一份固定流程定义，项目启动后不再修改流程；
- 节点一进入 `running`，AI Worker 自动生成；无需手动点击 Generate；
- 每个节点显式配置通过方式：负责人提交、AI 产物就绪、或评审通过；
- 负责人可以 Approve、Request changes 或 Reject；Request changes 按固定流转返工，Reject 使节点 `failed`；
- 节点有四个顶层状态、轮次 round 和运行子状态 phase；
- 产物直接保存和修改在工作区，不做版本历史；修改已通过的文件不会自动改变节点状态；
- 评审/批准记录由系统自动生成一份可读文件到工作区；
- 进度与模板状态用结构化文件；DSH 会话日志和运行状态保存在项目内，DSH 安装、profile 插件和凭据留在部署层。

**核心版不做多用户。** 目前没有登录、参与者、角色分配、多人评审、@mention、通知或实时协作。这些属于长期路线，不是 v0.4 的完成条件。

## 1. 长期方向与当前阶段

### 1.1 长期目标

Brook 的长期目标是**让企业已有的经验变成可执行的生产力**：

- 经验资产化：把流程步骤、输入要求、判断标准、提示词、脚本和评审方式沉淀为可读、可复用的 Skill、Agent、Workflow 和 Blueprint；
- 工作流复用：让同一份经验通过工作流和蓝图反复进入不同项目，而不是每次重新讲解；
- 多 Agent 执行：由工作流按节点调度不同的 Agent runtime、脚本和执行 worker，直接产出、修改和检查项目文件；
- 反馈闭环：把执行中的提问、评论、返工、评审和产物沉淀回经验库，持续改进下一版流程；
- 人工负责：owner 通过门禁、评审和决定对结果负责。

本文件（v0.4）先验证单负责人、固定长流程、AI 自动生成和人工门禁这个核心闭环。多人账号、角色、权限和协作仍是后续规模化交付需要补齐的能力，但不是 Brook 的产品目的本身；只有在它们服务于经验沉淀与执行闭环时才进入路线图。上述多人协作能力当前都不实现。

### 1.2 当前核心版的边界

v0.4 是一个**单负责人验证版**：

- 没有登录、注册、邀请、用户或团队管理；
- 没有参与者/角色/评审人分配；负责人同时是评审人和批准人；
- 只有一个本机 Owner，不提供 acting-as 切换；
- 不做实时协作、在线状态、外部通知（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）；
- 不做产物版本和 Run；
- 不需要把产品暴露给不信任的网络；
- 未来的多用户版本需要在产品层增加后端和认证；DSH Host 本身是单 owner，不能充当团队身份和权限系统。

核心版旨在验证：固定流程、模板复用、AI 自动生成、节点状态、轮次、评审/返工、文件存储和 Agent 状态机是否成立。没有这层基础，后续的多人协作、多机执行和更多 Agent 能力就无法安全地复用同一套经验。

## 2. 已确认决策

| 主题 | 决策 |
|---|---|
| 身份/访问 | 核心版无认证、无登录、单机可信；真实账号与多人身份以后补 |
| 协作深度 | 只做异步的评论、评审、批准；不做实时编辑/在线状态 |
| 负责人 | 只有一个项目 owner；不做负责人/评审人分配逻辑；暂不做多人管理 |
| 评审门禁 | 保留；唯一的 owner 同时作为评审人和批准人 |
| 评审动作 | Approve / Request changes / Reject；Reject 使节点 `failed` |
| 产物版本 | 核心版不做版本；该新建就新建，该修改就修改 |
| 人工编辑 | 应用内编辑和直接改 workspace 文件都允许；系统在需要时使用当前文件；ai_drafting 期间禁用应用内编辑，直接改文件可能被 AI 覆盖 |
| 产物格式 | AI 产物用 Markdown/纯文本；其他文件作为输入附件；Office/PDF 后续 |
| 项目层级 | Project 就是一次流程实例；没有独立 Run；返工用节点 round 表达 |
| 项目启动 | 创建后不自动运行；owner 点击 Start 后开始 |
| 节点状态 | `not_run` / `running` / `passed` / `failed`；round 是独立数字字段；running 时有 phase |
| 轮次 | 各节点分别计数；返工/重新执行加一轮；AI 内部技术重试不计 round |
| 最大轮次 | 每个节点可配置，默认 3；超过后节点 `failed`，owner 可手动重试 |
| AI 触发 | 节点一进入 running 就自动生成，不设手动 Generate |
| 通过方式 | 模板为每个节点显式配置：负责人提交 / AI 产物就绪 / 评审通过 |
| AI 重试 | 每个节点可配置；默认自动重试 2 次、单次超时 30 分钟；耗尽后 failed |
| AI 返工上下文 | 当前产物 + 未解决的修改意见 + 阶段提示词 + 声明输入 |
| 评审记录 | 系统自动生成一份可读文件到 workspace，同时保留系统记录 |
| 模板库 | 应用级本地模板库；项目从模板复制流程定义；项目创建后流程固定只读 |
| 项目编辑 | 项目创建后流程定义不再修改；要改流程就改模板并新建项目 |
| 已通过后修改 | 修改已通过节点的产物不会自动改变状态；只有显式 Request changes / Reopen 才重开 |
| Reopen 影响 | Reopen 一个 passed 节点会连带重开所有依赖它且已 passed 的下游节点，各自开启新轮 |
| DSH 状态 | 项目内只保存会话日志/运行状态；DSH 安装、profile 插件、凭据留在部署层 |
| 交付方式 | UI 先行开发，但前后端一起交付，最终验收覆盖两者 |
| 长期方向 | 经验沉淀 → 可复用工作流 → 多 Agent 执行；多人协作是未来规模化能力，不是目标本身 |

## 3. 目标、非目标与成功标准

### 3.1 目标

- **G1 固定流程可复用。** 本地模板库保存固定流程；项目从模板复制，跨项目复用。
- **G2 AI 自动生成，人做决定。** AI Worker 自动生成产物；不批准、不决定流转、不自主规划。
- **G3 节点状态和轮次清楚。** 四个顶层状态、round、running 时的 phase 可持久化、可恢复、可在 UI 中查看。
- **G4 人工门禁明确。** 负责人对当前内容 Approve / Request changes / Reject；返工和重开按显式动作发生。
- **G5 文件可携带。** 用户输入和产物都在 workspace；流程、状态、评审记录等是文件或结构化数据。
- **G6 单机轻量。** 无账号、无团队管理、无数据库服务器依赖；不需要把系统暴露到不可信网络。
- **G7 英文优先、免代码。** 产品 UI、模板标识和 schema 键为英文；用户使用 UI 和自然语言提示词。

### 3.2 核心版非目标

- 真实账号、登录、邀请、参与者、角色分配、权限、团队管理和多租户。
- 多人同时使用一个项目、多人同时编辑、实时在线状态。
- 产物版本、历史、diff、回滚。
- 独立 Run 层。
- 评审人列表、审批规则、多人审批。
- @mention、多人通知、外部消息（邮件/IM）。
- AI 自主规划、模型创建/修改流程节点、动态 Agent 团队。
- 通用流程/集成平台、代码节点、Shell 或任意网络工具。
- Office/PDF 生成、OCR、富文档编辑。
- 大规模批处理/扇出（v0.2 的执行机制可在内部复用，但不是核心产品面）。
- 多用户产品所需的并发/权限/历史。

> 以上是 v0.4 当时的交付边界。后续 v0.5–v0.8 已增加 Agent 问答、多机 worker、push/pull 文件转运和 Agent 对话等能力；当前能力以 `README.md` 和 `docs/PRODUCT-VISION.md` 为准。

### 3.3 成功标准

- **S1 端到端**：一个 Requirements Development 项目可以从需求输入走到 PRD、Technical Design 和最终批准。
- **S2 状态正确**：每个节点显示 `not_run` / `running` / `passed` / `failed` 和 round；running 显示 phase。
- **S3 轮次正确**：Request changes、Reopen、失败后手动重试开启新轮次；AI 内部技术重试不增加节点 round。
- **S4 AI 自动**：节点一进入 running，AI Worker 自动执行；不要求用户点击 Generate。
- **S5 返工闭环**：Request changes 的返工节点进入新一轮，AI 重新生成时使用未解决的修改意见。
- **S6 单负责人**：无需登录、参与者、角色或评审人分配即可运行核心流程。
- **S7 无版本负担**：不生成产物版本、不做 diff/回滚；文件和评审记录按当前内容更新。
- **S8 可移植**：项目根只有 `workspace/` 和 `progress/`；DSH 会话/运行状态在 `progress/` 内；模板库在应用级本地位置；凭据/DSh 安装不在项目内。
- **S9 英文优先**：UI 导航、动作、状态标签、模板和 schema 键为英文。
- **S10 最终验收**：前端和核心服务一起交付；UI-first 只是开发顺序，不能只以纯前端 mock 作为最终验收。

## 4. 第一个流程模板：Requirements Development

The owner is the only human actor; all review actions are by the owner. The table describes the template; pass methods and AI workers are configurable per agent.

| Stage | AI Worker | 必需输入 | 必需产物 | 通过方式 | Request changes 去向 |
|---|---|---|---|---|---|
| Requirement Intake | 无 | 需求笔记、链接、上下文文件 | Requirement Brief | owner_submit | — |
| PRD Draft | Product Worker（自动） | Requirement Brief、上下文 | PRD | ai_ready | — |
| PRD Review | 无 | PRD | —（系统生成评审记录文件） | review | PRD Draft |
| Technical Design | Engineering Worker（自动） | PRD、约束 | Technical Design | ai_ready | — |
| Technical Review | 无 | Technical Design | —（系统生成评审记录文件） | review | Technical Design |
| Final Approval | 无 | PRD、Technical Design | —（系统生成批准记录文件） | review | 由模板定义返回阶段 |

说明：

- `owner_submit`、`ai_ready`、`review` 是模板中显式选择的通过方式，不是运行时由模型决定。
- AI Worker 在节点进入 running 时自动生成，不提供 Generate 按钮。
- AI 生成的草稿不是批准；评审节点由 owner 执行。
- Request changes 按模板定义的转移回到返工阶段；目标节点进入新一轮。
- Reject 使当前节点进入 `failed`；owner 可手动重试。
- 产物和评审记录都不做版本；评审记录文件由系统自动生成。
- 模板可以自定义阶段、角色无关的固定流程、提示词、输入输出和转移；本表是内置示例。

## 5. 领域模型

| 概念 | 定义 |
|---|---|
| 模板库（Template Library） | 应用级本地文件夹中的流程模板集合；可跨项目复用。 |
| 流程模板（Workflow Template） | 固定的流程定义：节点、转移、AI Worker、输入输出、通过方式、最大轮次和重试设置。 |
| 项目（Project） | 一次流程实例，拥有唯一 owner、固定流程定义、产物和节点实例。 |
| 节点实例（Agent instance） | 流程模板节点在项目中的运行实例，带 status、round、phase、输入输出和当前记录。 |
| AI Worker | 节点作用域的 DSH Agent 执行，根据节点提示词和声明输入生成/修改产物。 |
| 产物（Artifact） | 工作区中的用户文件，例如 Requirement Brief、PRD、Technical Design；只有当前文件，不保存版本。 |
| 评审记录文件（Record File） | 系统在评审/批准后自动写入 workspace 的可读文件；另有结构化系统记录。 |
| 评审决策（Review Decision） | owner 对当前内容的 Approve / Request changes / Reject。 |
| 变更请求（Change Request） | 由 Request changes 产生、带未解决意见并把流程送回指定返工节点的记录。 |
| 评论（Comment） | owner 针对当前产物的反馈或备注；没有 @mention。 |
| Owner | 项目唯一人类操作者；核心版就是本机用户，不是账号。 |
| 收件箱（Inbox） | owner 的待办事项：评审、AI 草稿就绪、失败节点、缺输入等。 |
| 项目事件（Project Event） | 只追加的动作记录：节点进入、AI 运行、评审、请求修改、拒绝、重试、重开、轮次变化。 |
| 项目状态（Project Status） | 由节点状态派生的只读状态，不单独维护。 |

**核心版明确没有**：Run、Artifact Version、Participant、Reviewer、角色分配、Work Item 分配、审批规则、@mention、通知路由。

## 6. 节点状态、轮次与运行子状态

### 6.1 顶层状态

| 状态 token | UI 标签 | 含义 |
|---|---|---|
| `not_run` | Not run | 节点尚未开始；`round = 0` |
| `running` | Running | 节点正在当前轮中；用 phase 表示在做什么/等什么 |
| `passed` | Passed | 当前内容满足该节点的通过条件；保留完成时的 round |
| `failed` | Failed | 本轮失败（执行失败、超时、拒绝、达到最大轮次等）；保留失败时的 round，可手动 Retry |

### 6.2 轮次（round）

`round` 是独立数字字段，不是状态枚举；UI 显示为 `Running · Round 2` 或 `Passed · Round 1`。

- 节点第一次进入 running 时 `round = 1`；`not_run` 时 `round = 0`。
- 因 Request changes 返工、Reopen、失败后手动 Retry 而重新进入 running，`round + 1`。
- AI Worker 在一次节点轮次内部的底层技术重试记为 `attempt`，不增加节点 `round`。
- 节点各自计数：返工节点重新执行加一轮；评审节点在新稿到达后开始下一次评审时也加一轮。
- 每个节点可配置 `max_rounds`，默认 3。若下一次进入 running 会使节点超过最大轮次，节点进入 `failed`（失败原因 `max_rounds`）。
- 负责人可以对 failed 节点手动 Retry；手动重试是显式覆盖，可开启新的一轮。最大轮次保护的是自动流程，不阻止人工明确继续。

### 6.3 运行子状态（phase）

phase 只在 `status = running` 时有意义：

| phase | 含义 |
|---|---|
| `ai_drafting` | AI Worker 正在生成/修改产物 |
| `human_work` | owner 正在人工编写或编辑 |
| `awaiting_review` | 当前内容已就绪，等待 owner 评审/批准 |
| `changes_requested` | 已请求修改，等待返工 |
| `waiting_for_human` | 缺输入、需要人工决策或外部条件 |

### 6.4 状态变化规则

- **Request changes 不是 failed。** 评审节点保持 running，phase 变为 `changes_requested`；模板定义的返工转移让目标节点进入新一轮。
- **Reject 是 failed。** owner 在评审中 Reject 当前内容，节点直接 `failed`（失败原因 `rejected`）；下游继续等待。
- **Reopen** 是 owner 对 passed 节点的显式动作，回到 running 并开启新一轮；所有依赖它且已经 passed 的下游节点也会连带回到 running，各自开启新轮，配置了 AI Worker 的节点会自动重新生成。UI 在确认前列出受影响的节点。直接修改已通过节点的产物不会自动重开节点。
- **最大轮次**：超过后 failed；owner 手动 Retry 可继续，重试记录保留。
- **AI 内部技术重试**：自动重试默认 2 次，单次超时默认 30 分钟，可按节点配置；耗尽才 failed。技术重试计入 attempt，不计入 round。
- **文件直接修改**：应用内编辑和直接改 workspace 文件都允许；修改当前内容不会自动改变节点状态。只有显式 Request changes / Reopen / Retry 等动作才改变流程状态。
- 节点状态、round、phase 持久化在节点文件中；评审/评论/事件是审计来源之一。

### 6.5 项目状态

项目状态由节点状态派生，不单独持久化：

- `not_run`：所有节点都是 not_run；
- `failed`：至少一个节点 failed；
- `passed`：所有节点 passed；
- `running`：其他情况。

失败节点手动重试后可变回 running；Reopen 同理。具体 UI 上，项目状态也可同时显示当前运行/失败的节点。

## 7. 模板库、流程模板和项目

### 7.1 本地模板库

- 核心版有本地模板库，保存在**应用级本地目录**，不放在单个项目的 `progress/` 内。
- 项目从模板复制流程定义到 `progress/workflow.yaml`；项目创建后流程固定、只读。
- 模板库中的模板可被新建项目复用；修改模板不影响已有项目的流程。
- 跨项目模板库共享、从文件导入/导出、分享给其他机器属于后续能力。核心版模板源文件是 YAML/JSON 文本文件。

### 7.2 模板字段

模板必须定义：

- 元数据：id、名称、描述；
- 节点：id、标题、AI Worker 配置（可选）、声明输入、必需输出、通过方式、最大轮次、AI 重试次数/超时；
- 转移：常规后续节点；由 Request changes 触发的返工目标；Reopen 行为（连带重开已 passed 的下游节点）；
- 通过方式：`owner_submit`、`ai_ready`、`review`；
- 终止节点；
- 流程禁止运行时由模型选择转移；固定转移由模板定义。

**不再定义**：owner/reviewer 角色、评审人列表、审批规则、参与者、Run。

模板编辑器校验至少包括：

- 没有不可达节点；
- AI Worker 节点有提示词；
- `ai_ready` 节点有 AI Worker 且声明必需输出；
- 转移目标存在；
- Request changes 目标存在；
- 最大轮次为正整数；
- 不依赖模型运行时决定的转移。

### 7.3 项目创建与启动

- 项目从模板库选择模板并复制流程定义；
- 项目创建后所有节点是 `not_run`；
- 负责人点击 Start 后流程开始；第一节点进入 running，若配置 AI Worker 则自动生成；
- 项目流程定义创建后只读；要变更流程，改模板后新建项目；
- 没有 Run 概念，重做/返工通过 Reopen、Retry、Request changes 和节点 round 表达；
- 没有参与者清单、角色分配、权限或评审人列表。

## 8. AI Worker、评审与返工

### 8.1 AI Worker

- 节点进入 running 后自动运行，无手动 Generate/Regenerate 按钮。
- 输入边界：声明输入文件 + 阶段提示词 + 当前已有产物（如有）+ 未解决的修改意见/评论 + 当前项目/节点上下文；不能读取未声明的工作区文件。
- 输出边界：只通过产品 API 写入节点声明的必需产物；直接编辑工作区文件也可以，但产物由当前文件决定，不保留版本。
- AI Worker 不能 Approve、不能 Reject、不能选择流程转移、不能创建节点或改变模板。
- 工具：受限文件工具；无 Shell、无任意网络。工具失败按 AI 重试策略处理。
- 模型预设可配置；产品不要求用户填写模型内部参数。

### 8.2 通过条件

每个节点在模板中显式配置：

- `owner_submit`：owner 显式提交后 passed；
- `ai_ready`：AI 产物生成且满足必需输出条件后自动 passed；
- `review`：owner 评审并 Approve 后 passed。

`review` 节点由 owner 操作；没有评审人列表，也没有多人批准规则。`review` 节点默认没有 AI Worker；如果模板配置了 AI Worker，它仍会自动起草，但通过仍需 owner Approve。

### 8.3 评审动作

owner 在评审节点可执行：

- **Approve**：节点 passed；
- **Request changes**：必须填写意见；按模板返工转移，目标节点开启新一轮，评审节点保持/进入等待返工状态，并在新内容到达后开始下一评审轮；
- **Reject**：节点 failed，失败原因 `rejected`；不创建下游新的执行；
- **评论**：仅记录反馈，不改变节点状态。

没有 Approve 以外的审批规则；没有多人/多角色评审；没有评审人替换。

### 8.4 返工与重开

- Request changes 必须带意见；未解决意见作为 AI 返工输入的一部分。
- 返工目标节点重新进入 running 并开启新轮；若配置 AI Worker，自动重新生成。
- 评审节点在新内容到达后重新评审；评审节点和新内容的目标节点分别计自己的 round。
- 返工后当前产物文件被修改/覆盖；没有版本历史或 diff。
- **Reopen** 由 owner 对 passed 节点显式发起，开启新一轮，并连带重开所有依赖它且已经 passed 的下游节点；直接修改文件不会自动触发。
- 达到最大轮次后节点 failed；owner 可手动 Retry。
- AI 内部重试与节点 round 分开：AI 自动尝试默认 2 次；失败耗尽才节点 failed。

### 8.5 评审/批准记录

- 每次 Approve / Request changes / Reject 后，系统自动生成或更新可读记录文件到 `workspace/records/`（例如 `<agent-id>-review.md` 或等价路径）。
- 系统同时在 progress 的结构化事件/节点记录中保存决策、时间、意见和当前内容；记录文件是派生的人读文件，不是版本。
- 没有评审记录的版本历史；再次评审会更新当前记录文件。
- 评论保留在结构中；不提供 @mention。
- 负责人收件箱包含：等待评审、AI 草稿就绪、失败节点、缺输入等。
- 核心版不做外部通知、邮件、Slack/IM（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。

### 8.6 编辑与状态

- owner 可以通过应用内编辑器或直接编辑 workspace 文件修改产物。
- 修改当前文件不改变节点状态；pass/fail 只由显式动作/AI 执行结果/规则决定。
- 若节点处于 `ai_drafting`，应用内编辑该节点产物必须被禁用；直接修改文件可能被 AI 输出覆盖，系统不做版本、合并或冲突恢复。
- 不保留文件版本、diff 或回滚；旧内容一旦被覆盖就丢失，备份由用户负责。

## 9. 文件与结构化状态

### 9.1 项目布局

```text
<project>/
├── workspace/
│   ├── records/                 # 自动生成的评审/批准记录（系统保留，可读不可写）
│   └── ...                      # 任意工作区相对路径；输入和产物可位于任意团队目录
└── progress/
    ├── project.yaml             # 项目元数据与 owner（本机）
    ├── workflow.yaml            # 从模板复制的固定流程定义
    ├── agents/
    │   └── prd-review/
    │       └── agent.yaml        # status / round / phase / 当前引用
    ├── comments/
    ├── inbox/
    ├── events.jsonl
    └── runtime/
        └── dsh/                 # 项目内 DSH 会话日志/运行状态
```

- 项目根只有用户可见的 `workspace/` 和 `progress/`。
- `workspace/` 放用户文件和产物；AI 产物以 Markdown/纯文本为主，其他输入文件可任意格式。
- `workspace/records/` 放自动生成的评审/批准记录文件。
- `progress/` 放结构化进度、流程副本、节点状态、评论、收件箱和事件；允许 JSON/YAML。
- 没有 `runs/`、没有版本目录、没有共享参与者清单；核心版只有一个本机 owner。
- 模板库在应用级本地目录，不在项目内；项目只保存流程副本。

节点状态示例（`progress/agents/<agent>/agent.yaml`）：

```yaml
status: running        # not_run | running | passed | failed
round: 2               # 首次运行从 1 开始；not_run 时 0
phase: awaiting_review # 只在 running 时有意义
```

- `status`、`round`、`phase` 是持久字段；评审意见、评论、AI 输出和事件共同构成当前节点详情。
- 当前产物是 `workspace/` 里的文件；不保存版本快照。
- 直接编辑文件不改变 `agent.yaml` 的节点状态；只有显式动作会改变状态。
- 项目状态由节点状态派生，见 6.5。

### 9.2 DSH 状态与部署层

- 项目内保存 DSH 的会话日志和运行状态（`progress/runtime/dsh/` 或等价的会话存储配置）。
- DSH 安装、DSH profile 插件/扩展、模型凭据和 API key 留在部署层；不随项目复制，不写进共享项目文件。
- 项目只有一个本机服务和一个 DSH worker 使用该状态；不要让多个并发 DSH Host 共享同一份活跃项目状态。
- 核心版没有登录/认证；不要把本地服务暴露给不信任网络。
- 未来的多人版本需要产品后端（身份、权限、并发）而不是直接共享 DSH Host。

### 9.3 状态权威

- 项目服务是进度状态的唯一写者；UI 和 AI Worker 不直接编辑 progress 文件。
- UI 使用产品 API；核心服务和 UI 一起交付验收。
- 产品流程的真实状态是结构化项目状态 + 当前 workspace 产物；DSH 会话日志是执行轨迹，不能成为唯一记录。
- 产物文件由 owner 直接编辑或由 AI Worker/产品 API 写入；不做版本追踪。直接编辑与 AI 写入之间的冲突见风险。

## 10. DSH 集成与架构

### 10.1 DSH 的角色

DSH 是**内部 worker 运行时**：

- 按节点提示词和声明输入运行 AI Worker；
- 使用受限工具/Agent preset，无 Shell、无任意网络；
- 返回产物或写入声明的当前产物；
- 会话日志和运行状态保存在项目内；
- 不作为产品 UI，也不负责流程状态、评审、批准或 owner 身份。

DSH 不用于：

- 阶段调度与通过条件；
- 评审/审批/拒绝/重开；
- 账号、权限或多人管理；
- 模板编辑；
- 把其面向模型的 workflow 脚本或 Agent Team 任务板作为核心编排层。

DSH Host 是单 owner。当前核心版正好是单 Owner、单机、可信本地；这可行。未来的多用户必须运行产品自己的后端，在其下使用 DSH worker；直接暴露 DSH Host 不是团队产品。

### 10.2 核心架构

```text
英文 Web UI（owner 单机）
   │ 产品 API
   ▼
项目服务
   ├── 模板库/项目流程副本
   ├── 节点状态/轮次/通过方式
   ├── AI Worker 自动运行
   ├── 评审/返工/重开/评论/收件箱/事件
   ├── workspace/ 与 progress/ 文件
   └── DSH worker
          └── progress/runtime/dsh/
```

- 模型/工具调用通过 DSH worker；核心服务管理流程规则。
- 核心服务是进度状态的唯一写者；DSH 会话/运行日志写入项目内独立的 runtime 区域。
- 核心服务可在本机运行；模板库在应用级位置。
- 没有用户系统、没有远程服务、没有数据库服务器依赖。
- 未来的多用户后端需要增加认证和权限，但不应改变节点/流程模型。

### 10.3 提示词与输入输出

- 节点提示词定义 AI 任务、产出要求和验收质量。
- 输入/输出是硬边界；AI 只读声明输入，只写声明产物；不能批准或改变转移。
- AI Worker 失败/超时/重试耗尽时节点 failed；owner 可手动重试。
- AI 返工必须获得未解决的修改意见/评论和当前产物；否则不能合理修稿。
- 没有手动 Generate；只要节点进入 running 且配置 AI Worker，就自动执行。

## 11. UI 与交付方式

### 11.1 UI 页面

1. **Projects** — 项目列表、模板来源、当前节点/状态/round/phase。
2. **Project** — 固定流程节点图，显示每个节点的 status、round、phase；owner；流程只读；Start 按钮。
3. **Agent / Review** — 当前节点输入、必需产物、AI Worker 状态、通过方式、Approve / Request changes / Reject / Reopen / Retry 操作、评论、评审记录文件。
4. **Artifacts / Files** — Markdown/文本查看与编辑；打开 workspace 文件；当前记录文件；不提供版本历史或 diff。
5. **Inbox** — owner 的待办：待评审、AI 草稿就绪、失败节点、缺输入。
6. **Template Library** — 本地模板列表、新建/复制、编辑；拖拽节点、转移和返工边；配置通过方式、AI Worker、输入输出、最大轮次、重试。
7. **Settings** — 模型/API 配置、打开项目目录；没有用户管理/团队/权限。

### 11.2 交互约定

- 没有登录、注册、邀请、团队、角色、参与者或 @mention 界面。
- 没有 Generate/Regenerate 按钮；节点进入 running 时 AI 自动运行。
- 节点状态用文字标签；round 与 phase 组合显示，例如 `Running · Round 2 · Awaiting review`。
- 评审记录文件由系统生成；owner 不需要手工填写一份“评审产物”。
- 产物直接编辑；不提供版本、diff、回滚。
- 模板节点是静态定义；运行状态只出现在项目/节点视图。
- UI 为 English-first；用户产物内容可为任意语言。
- Reopen 影响范围按 6.4（连带重开下游 passed 节点）；直接改文件不会自动重开。

### 11.3 开发与交付顺序

- UI 先开发；在核心服务就绪前可以使用 mock 数据驱动界面。
- 但 v0.4 的交付是**前后端核心一起验收**，不是纯前端成品。
- 最终验收必须覆盖核心服务、节点状态、AI Worker、评审、返工、文件/DSH 状态和 UI。
- 模板库、项目复制、Start、节点动作和文件布局要实现到可运行。
- 未来多人用户管理、实时协作和外部通知在后续阶段；不计入当前核心验收（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。

## 12. 非功能需求

- **单机可信**：无账号/权限/远程；只在本机可信环境使用，不能暴露给不信任网络。
- **本地轻量**：项目是 workspace/ + progress/；无数据库服务器依赖；模板库是本地文件；DSH 只有项目 worker。
- **可移植**：workspace、progress 和项目内 DSH 会话状态随项目复制；DSH 安装/profile 插件/凭据不随项目走。
- **耐久**：项目节点状态、round、评审、评论、收件箱、事件在服务/DSH 重启后恢复。
- **无版本**：不保存产物版本、diff、回滚；覆盖即丢失旧内容；owner 需要自行备份。
- **英文优先**：UI、模板标识、schema 键、路径用英文；PRD 用中文；用户内容任意语言。
- **性能**：支持数十个节点、数百条评论/事件的本地项目；不一次把整个目录读入浏览器。
- **安全**：只读声明输入、只写声明产物；无 Shell/任意网络；凭据不随项目复制；没有认证意味着不能多人共享。
- **长期扩展**：项目/节点/owner id 保留供未来多用户映射；不要将单机假设固化为不可迁移的模型。

## 13. 验收标准（单负责人核心）

| ID | 标准 |
|---|---|
| AC-01 | 本地模板库可以创建/编辑 Requirements Development 模板，包含节点、AI Worker、通过方式、转移、返工路径、最大轮次和重试设置；模板编辑器支持拖拽。 |
| AC-02 | 从模板库创建项目会复制模板为项目流程；项目流程创建后只读；模板后续修改不影响已有项目。 |
| AC-03 | 项目没有 Run 层；无 `runs/` 目录；节点返工通过 Reopen/Retry/Request changes 和 round 表达。 |
| AC-04 | 项目开始时节点为 not_run、round=0、owner 点击 Start 后第一节点进入 running；若配置 AI Worker 则自动运行。 |
| AC-05 | 每个节点显示四个顶层状态之一、round 和 running 时的 phase；UI 显示如 `Running · Round 2`。 |
| AC-06 | 首次运行 round=1；Request changes、Reopen、失败后手动 Retry 使相应节点 round+1；AI 内部技术重试只增加 attempt，不增加 round；跨节点返工时评审节点和目标节点分别加轮。 |
| AC-07 | 每个节点可配置最大轮次，默认 3；超过最大轮次时节点 failed；owner 可手动 Retry；节点可配置 AI 重试次数/超时（默认 2/30 分钟）。 |
| AC-08 | AI Worker 在节点进入 running 时自动运行，没有手动 Generate；AI 输出必须落到声明产物；失败/超时按重试策略；耗尽后 failed。 |
| AC-09 | 节点通过方式在模板中配置为 owner_submit / ai_ready / review；没有多评审人/审批规则；owner 既是评审人也是批准人。 |
| AC-10 | owner 可以 Approve、Request changes（必填意见）、Reject、Reopen、Retry；Reject 直接 failed；Request changes 按模板返回返工节点。 |
| AC-11 | AI 返工输入包含当前产物、未解决的修改意见/评论、阶段提示词和声明输入。 |
| AC-12 | 评审/批准后系统自动生成可读记录文件到 `workspace/records/`，同时保留结构化事件；没有版本历史。 |
| AC-13 | 产物没有版本：应用内编辑和直接修改 workspace 文件都可用；修改文件不自动改变节点状态；passed 节点修改文件不自动重开；只有显式 Request changes/Reopen 才重开。 |
| AC-14 | 核心版没有登录、账号、参与者、角色分配、评审人列表、团队/权限、@mention、外部通知；只有本机 owner 和 owner inbox。外部通知自 v0.12 起为默认关闭的可选能力（显式配置通道后单向通知 + 深链，见 `docs/PRD-Owner-Notifications-v0.12.md`），仍无 @mention/多人。 |
| AC-15 | 项目目录结构包含 workspace/progress 和 `progress/runtime/dsh/`；DSH 会话/运行状态在项目内；DSH 安装/profile 插件/凭据不在项目内。 |
| AC-16 | UI 为 English-first；所有节点状态、动作、模板/schema 键符合英文命名；PRD 使用中文。 |
| AC-17 | 最终验收同时覆盖 UI、核心服务、DSH worker、节点状态、评审/返工、模板库复制、文件/DSH 状态；不以纯前端 mock 作为最终交付。 |
| AC-18 | 项目状态由节点派生：not_run/failed/running/passed 规则符合 6.5；手动 Retry/Reopen 后状态恢复正确。 |
| AC-19 | 没有产物版本历史、没有 Run、没有用户管理界面；这些能力的缺失在 UI 和文档中被明确标注为当前版本范围。 |
| AC-20 | 补充规则：项目创建后需 owner 点击 Start 才开始；Reopen 一个 passed 节点会连带重开所有已 passed 的下游节点并各自开启新轮；`ai_drafting` 期间应用内编辑禁用，直接改文件可能被 AI 覆盖；模板库在应用级本地目录，项目内只有 workflow 副本。 |

## 14. 风险与已知限制

### 14.1 风险与限制

- **没有认证和多人身份**：核心版只能单机可信使用；不能作为团队服务器暴露到不可信网络。
- **没有版本历史和回滚**：产物会被覆盖/直接修改；误改或 AI 输出错误无法恢复旧内容；用户需自行备份。
- **AI 与 owner 并发修改**：`ai_drafting` 期间应用内编辑被禁用；直接修改 workspace 文件没有冲突合并或版本保护，可能被 AI 覆盖。
- **Reopen 的连带影响**：Reopen 会连带重开下游依赖节点；这可能触发多次 AI 重新生成和额外成本。UI 必须在确认前列出受影响节点。
- **最大轮次的语义**：超过上限后 failed，但 owner 手动 Retry 可继续；上限是保护，不是不可逆终止。
- **模板库位置**：当前本地模板库在应用级目录，不在单个项目内；项目只带流程副本，模板共享/导入导出后续再做。
- **DSH 状态体积**：会话日志保存在项目内，可能影响备份和可移植性；profile/插件/凭据在部署层。
- **单 owner 验证版不是多人产品**：用户管理、身份、角色、权限、多人评审和实时协作尚未实现，长期路线仍需补。
- **文件格式**：AI 产物只保证 Markdown/纯文本；Office/PDF/OCR 后续再做。
- **模板修改**：修改模板不影响现有项目；要变更流程需新建项目；模板库版本管理后续再做。

## 15. 下一步

1. 按 v0.4 实现 Requirements Development 核心：本地模板库、项目复制、节点状态/round、AI 自动生成、通过方式、评审/返工/拒绝/重开、评审记录文件、owner 收件箱、workspace/progress/DSH 状态。
2. UI 先行开发，但最终前后端一起验收；可以使用 mock 数据驱动界面开发，确保 API 契约与最终核心一致。
3. 先验证单负责人闭环和节点状态机，再评估多人协作阶段：真实身份、参与者/角色/评审人分配、权限、共享访问、通知与实时能力。
4. 不在核心版中加入用户管理、版本历史、Run、实时协作或外部通知；这些属于后续阶段（外部通知自 v0.12 起为可选能力：默认关闭，显式配置通道（P0：QQ 邮箱）后启用，仅单向通知 + 深链；见 `docs/PRD-Owner-Notifications-v0.12.md`）。
