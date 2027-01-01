# 技术方案 — 长任务协作工作流 v0.4（单负责人核心版）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项目 | 内容 |
|---|---|
| 对应 PRD | `docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md` |
| 版本 | v0.4-design.2 |
| 日期 | 2026-12-18 |
| 状态 | 待评审 / 待实现 |
| 产品语言 | UI、动作、schema 键、路径英文；文档中文 |
| 集成基线 | DeepSeek Harness 0.3.x（当前安装 0.3.0-rc.3，SDK stdio JSON-RPC + 项目内 JSONL 会话存储） |
| 本版变更 | 引入 Agent Runtime SPI：模板只绑定逻辑 Agent Profile，DSH 作为首个适配器；后续其他 agent 以适配器接入，核心状态机与项目格式不变 |

---

## 1. 范围

本方案实现 PRD v0.4 的单负责人核心版：本地模板库、项目创建与流程复制、四态节点状态、round/phase、AI Worker 自动执行、owner 人工门禁、评审/返工/重开/重试、评审记录、owner 收件箱、workspace/progress 文件布局，以及项目内各 agent runtime 的会话状态（v0.4 首个适配器为 DSH）。

不在本方案内：登录与账号、多用户/角色/权限、产物版本与 diff/回滚、独立 Run 层、实时协作、@mention 与外部通知、Office/PDF 生成、通用集成平台、多机共享模板库。

**核心实现原则**

1. 产品服务（下称 **Service**）是节点状态、round、phase、评审、事件和收件箱的唯一写者。
2. 流程编排由产品自己的状态机完成；AI 执行通过 **Agent Runtime SPI** 交给适配器实现。v0.4 的首个适配器是 DSH，模板与项目只引用逻辑 Agent Profile，不绑定具体 agent runtime。
3. 项目状态保存在可读文件里，不依赖数据库服务；各 agent runtime 的安装、profile、插件和凭据留在部署层；会话/运行轨迹按适配器约定保存在项目 `progress/runtime/<runtime-id>/`。
4. Agent 对 workspace 的读写只能经产品工具桥或产品提供的受限 sandbox，且先写入本次 attempt 的材料区；attempt 成功并通过输出契约后才由 Service 提交，避免失败/超时的半成品污染当前产物。

---

## 2. 关键设计决策

| # | 决策 | 选择 | 理由 |
|---|---|---|---|
| D1 | 产品形态 | 独立的本地 Web 应用：Node/TypeScript Service + React SPA；**不是** DSH Web 插件 | 产品拥有流程、状态和 UI；DSH Web 的单 owner HOST 不作为团队后端，也不暴露给网络；避免耦合 DSH Web 内部实现。 |
| D2 | Agent 运行时接入 | 产品定义 `AgentRuntime` SPI 和逻辑 Agent Profile；模板节点用 `ai.agent` 引用 profile，部署层把 profile 绑定到具体 runtime。v0.4 只内置 DSH 适配器；每次 attempt 由适配器执行，同一项目同一时刻一个 attempt，全局默认并发 1 | 后续接入其他 agent 只需新增部署层适配器，不改状态机、项目格式和模板。每个 attempt 独立隔离，取消/超时语义由适配器统一收敛。 |
| D3 | DSH 状态位置 | DSH 适配器的 `DSH_HOME`（profile、插件、凭据）在部署层；会话持久化 root 通过每次启动的 launch patch 指向 `<project>/progress/runtime/dsh/sessions` | 满足“项目内保存会话日志/运行状态，安装和凭据不随项目走”；其他适配器沿用 `progress/runtime/<runtime-id>/` 约定。 |
| D4 | 状态存储 | 文件系统：YAML 检查点（project/workflow/agent）+ 追加式 `events.jsonl` + 小命令日志（journal）；无数据库 | 本地轻量、可读、可携带；满足 AC-15、S8。 |
| D5 | 写入模型 | 单例 Service + 每项目一个串行 actor/命令队列；命令日志保证跨文件写入可恢复；节点 revision 做乐观并发控制 | 消除并发写；防止双击、陈旧 UI 造成重复 Approve/重试。 |
| D6 | AI 写入隔离 | attempt 开始时生成只读输入/当前产物快照和可写 staging；Agent 只能通过工具桥或受限 sandbox 接触这些材料；attempt 成功并通过输出契约后，Service 原子提交到 workspace 中声明的输出路径 | 超时/崩溃不会留下半成品；不产生版本历史；不同适配器共享同一输出契约。 |
| D7 | Agent 安全基线 | 所有适配器必须满足：无未受控 shell/任意网络、只读声明输入、只写声明产物、无人工交互、可取消、凭据只在部署层。DSH 用专用 worker profile + 工具 guard；文件编辑型 agent 可通过真实隔离 sandbox 接入；无法满足基线的不得启用 | 后续接入其他 agent 时不降低 PRD 的 I/O 与安全保证；适配器通过统一的 conformance 测试。 |
| D8 | 返工传播 | Reopen 与 Request changes 统一使用“失效 + 依赖门控”的调度：被影响节点进入新一轮，按依赖拓扑依次重新执行；请求评审的节点在新内容到齐后进入新评审轮 | 避免上游已改、下游仍是旧 passed 内容的脏通过；与 PRD 的 Reopen 连带和评审节点加轮规则一致。细节见 §6.7。 |
| D9 | 派生数据 | 收件箱、评审记录文件、项目状态均为派生投影；可从节点状态 + 事件重建 | 文件可被直接编辑；派生文件出错不影响真实状态。 |
| D10 | 开发/验收 | 先冻结 API 契约、schema 和 Agent SPI，UI 可用 fake agent adapter 开发；最终验收必须跑真实 DSH 适配器 + 完整 UI | 对应 PRD “UI-first 但前后端一起交付”，同时验证适配器边界。 |
| D11 | Agent 扩展点 | 新适配器以部署层包/插件实现 SPI（协议版本化），不进入项目、不改变模板；Agent Profile 与 runtime 选项在应用配置中定义 | “后续集成其他 agent”不需要修改核心；模板跨 runtime 可携带。 |

---

## 3. 总体架构

```text
┌────────────────────────────────────────────────────────────┐
│ Browser: English-first React SPA                           │
│ Projects / Project / Agent        Files / Inbox / Templates │
└───────────────────────────┬────────────────────────────────┘
                            │ REST + SSE (127.0.0.1)
┌───────────────────────────▼────────────────────────────────┐
│ Product Service (Agent/TS, single process)                  │
│                                                            │
 │  HTTP API ──▶ Project Actor(s) ──▶ State machine           │
 │                   │                    │                   │
 │                   ▼              Template Library         │
 │           File store (workspace/ + progress/)              │
 │                   │                                        │
 │  AI Job Scheduler ──▶ Agent Runtime Registry (SPI)         │
 │   per-project FIFO     logical Agent Profile → adapter     │
 │   concurrency cap      ├─ dsh adapter (v0.4 built-in)      │
 │                        └─ future adapters (deployment)     │
 │  Attempt materials + Worker Tool API (per attempt)         │
 └──────────────────────────────┬─────────────────────────────┘
                                │ adapter protocol
              ┌─────────────────┼───────────────────┐
              ▼                 ▼                   ▼
    ┌──────────────────┐ ┌──────────────┐ ┌──────────────────┐
    │ DSH worker       │ │ future agent │ │ future agent     │
    │ (per attempt)    │ │ in sandbox   │ │ remote service   │
    └────────┬─────────┘ └──────┬───────┘ └────────┬─────────┘
             │ DSH_HOME          │ runtime install/  │ deployment
             │ (deployment)      │ config            │ config
             ▼                   ▼                   ▼
    deployment layer: runtime installs, profiles, plugins, credentials

Project directory:
  workspace/   inputs, artifacts, records
  progress/    workflow copy, agent states, comments, change requests,
               inbox projection, events, runtime/dsh sessions, attempts
```

组件职责：

| 组件 | 职责 |
|---|---|
| Web SPA | 所有页面与交互；只调用产品 API 和 SSE；不直接读写文件系统。 |
| Product Service | 唯一状态写者；模板库、项目、状态机、动作校验、文件 API、收件箱、事件、SSE、attempt 调度。 |
| Project Actor | 每个项目一个串行执行队列，所有命令在该队列中校验、计算、持久化、广播。 |
| Agent Runtime Registry | 解析逻辑 Agent Profile 到适配器与 runtime 选项；健康检查、版本/能力校验；不包含任何 runtime 私有逻辑。 |
| Agent Runtime Adapter | 实现 Agent SPI：负责启动/驱动/取消具体 agent，绑定工具桥或 sandbox，保存会话轨迹，执行安全基线。v0.4 为 DSH 适配器。 |
| Worker Tool API | Service 拥有的 attempt 级 I/O 桥（列输入、读输入/当前产物、写 staging）；任何适配器都必须经过它或受控 sandbox 接触材料。 |
| DSH Worker | DSH 适配器启动的节点作用域 Agent；只通过 `workflow_*` 工具和 Worker Tool API 接触项目文件。 |
| Deployment Layer | 各 agent runtime 的安装、`DSH_HOME`/其他 runtime 配置、profile、插件、模型适配器/凭据。 |
| Project Files | 用户可见的 workspace 与 progress；可直接备份、复制。 |

---

## 4. 技术选型与代码组织

### 4.1 选型

| 层 | 选型 | 说明 |
|---|---|---|
| 运行时 | Node.js 22+，ESM，TypeScript | 与 DSH 同生态；利用 child_process、标准文件 API、结构化 JSON。 |
| 服务端 | Fastify（或等价轻量框架） | 类型化路由、SSE、JSON schema 校验；默认只监听 `127.0.0.1`。 |
| 校验/契约 | Zod + JSON Schema 导出 | 模板、节点状态、API 请求共用的 schema；生成前端类型。 |
| 前端 | React + TypeScript + Vite + React Router + TanStack Query | 常规 SPA；SSE 驱动缓存失效与重取。 |
| 流程画布 | React Flow | 模板编辑器支持节点拖拽和连线；项目页只读渲染。 |
| 文本编辑 | CodeMirror 6（或轻量 textarea + 预览） | 只编辑 Markdown/纯文本；不做 diff/版本。 |
| 持久化 | YAML + JSON + JSONL 文件 | 无数据库。原子写：临时文件 + fsync + rename。 |
| 测试 | Vitest、Playwright、临时目录集成测试、fake agent adapter、DSH 协议假 worker、适配器 conformance 套件 | 状态机、API、UI、适配器 SPI、DSH 适配器分层测试。 |

### 4.2 代码结构（建议）

```text
apps/
  server/                 # HTTP API、SSE、attempt 调度、Worker Tool API
  web/                    # React SPA
packages/
  contracts/              # zod schema、API 类型、事件类型、错误码
  core/                   # 状态机、模板校验、project actor、文件持久化、投影
  agent-runtime/          # AgentRuntime SPI、profile 解析、adapter registry、conformance 套件
  adapters/dsh/           # DSH 适配器：进程、JSON-RPC client、launch patch、会话 root
  adapters/dsh-worker-plugin/  # DSH profile 插件：workflow_* 工具 + guard（部署层制品）
  adapters/fake/          # 测试/开发用 fake agent adapter
deploy/
  adapters/dsh/worker-profile/  # DSH worker profile 说明/启动脚本/校验；不含凭据
docs/
```

`contracts` 是 UI 与服务端的单一契约来源；`agent-runtime` 是核心与各适配器之间的稳定契约。`adapters/dsh-worker-plugin` 是部署层制品，随产品版本发布，安装到 `DSH_HOME` 的 `workflow-worker` profile，不写入任何项目。未来新增 agent 时新增 `adapters/<name>` 与对应部署配置，不修改 `core`。

---

## 5. 文件与数据结构

### 5.1 应用级目录

```text
<app-data>/
  config.yaml                 # 服务配置、模型预设、路径
  templates/                  # 本地模板库，应用级
    <template-id>.yaml
  projects.json               # 项目注册表：id、name、path、模板来源、时间
  locks/service.lock          # 单实例锁
```

凭据不在 `<app-data>` 的项目相关文件中；由部署层的环境变量/`DSH_HOME` 解析。`<app-data>` 本身属于部署层，可包含非敏感配置。

### 5.2 项目布局

```text
<project>/
├── workspace/
│   ├── records/              # 派生的人读评审/批准记录（系统保留）
│   └── ...                   # 任意工作区相对路径；输入和产物可位于任意团队目录
└── progress/
    ├── project.yaml
    ├── workflow.yaml         # 创建时复制的固定流程定义
    ├── agents/
    │   └── <agent-id>/agent.yaml
    ├── comments/<agent-id>.json
    ├── change-requests/<cr-id>.json
    ├── inbox/inbox.json      # 派生投影
    ├── events.jsonl          # 只追加事件
    └── runtime/
        ├── journal/<command-id>.json
        ├── attempts/<attempt-id>/
        │   ├── manifest.json      # runtime/profile/输入输出快照与状态
        │   ├── inputs/            # 声明输入的只读快照
        │   ├── current/           # 声明输出的当前内容（只读）
        │   ├── staging/           # 本次 attempt 可写输出区
        │   └── ...                # 适配器私有文件（如 DSH launch patch / 日志）
        ├── dsh/
        │   └── sessions/          # DSH JSONL 会话存储 root（项目内）
        └── <runtime-id>/          # 其他适配器的会话/轨迹（如有）
```

与 PRD 9.1 的差异说明：增加 `progress/change-requests/`（Change Request 是独立领域对象）和 `progress/runtime/attempts/`（AI attempt 的临时工作区/运行元数据）；不增加 `runs/`，attempt 不是 Run 领域对象。attempt 目录在结束后只保留很小的 manifest/日志，inputs/current/staging 内容删除。DSH 的位置固定为 `progress/runtime/dsh/sessions`；其他适配器使用 `progress/runtime/<runtime-id>/`。

### 5.3 模板 / 流程定义

模板文件示例：

```yaml
schema: workflow-template/v1
id: requirements-development
name: Requirements Development
revision: 1
description: Requirements intake to final approval.
defaults:
  max_rounds: 3
  ai_retries: 2
  ai_timeout_seconds: 1800
agents:
  - id: requirement-intake
    title: Requirement Intake
    pass_method: owner_submit
    inputs:
      - { path: inputs/requirement-notes.md, required: true }
      - { path: inputs/, required: false, description: "Additional context files" }
    outputs:
      - { path: artifacts/requirement-brief.md, required: true }
  - id: prd-draft
    title: PRD Draft
    pass_method: ai_ready
    inputs:
      - { path: artifacts/requirement-brief.md, required: true }
      - { path: inputs/, required: false }
    outputs:
      - { path: artifacts/prd.md, required: true }
    ai:
      agent: product-writer
      prompt: |
        Draft the PRD from the Requirement Brief and declared context.
        Write the complete PRD to artifacts/prd.md.
      retries: 2
      timeout_seconds: 1800
  - id: prd-review
    title: PRD Review
    pass_method: review
    inputs:
      - { path: artifacts/prd.md, required: true }
    outputs: []
  - id: technical-design
    title: Technical Design
    pass_method: ai_ready
    inputs:
      - { path: artifacts/prd.md, required: true }
    outputs:
      - { path: artifacts/technical-design.md, required: true }
    ai:
      agent: engineering
      prompt: |
        Draft the Technical Design from the PRD.
        Write it to artifacts/technical-design.md.
      retries: 2
      timeout_seconds: 1800
  - id: technical-review
    title: Technical Review
    pass_method: review
    inputs:
      - { path: artifacts/technical-design.md, required: true }
    outputs: []
  - id: final-approval
    title: Final Approval
    pass_method: review
    inputs:
      - { path: artifacts/prd.md, required: true }
      - { path: artifacts/technical-design.md, required: true }
    outputs: []
edges:
  - { from: requirement-intake, to: prd-draft }
  - { from: prd-draft, to: prd-review }
  - { from: prd-review, to: technical-design }
  - { from: technical-design, to: technical-review }
  - { from: technical-review, to: final-approval }
rework:
  prd-review: prd-draft
  technical-review: technical-design
  final-approval: technical-design
```

字段约束：

- `agents[].pass_method`：`owner_submit`、`ai_ready`、`review`。
- `ai` 可选；出现时必须含非空 `prompt`、`agent`（逻辑 Agent Profile id）、非负 `retries`、正 `timeout_seconds`。模板不记录 runtime 类型、模型或凭据，这些由部署层的 Agent Profile 绑定。
- `inputs` 和 `outputs` 路径相对 workspace，不得使用绝对路径、反斜杠、`..` 或越出工作区；不得要求固定的目录前缀。输入可以是文件或目录（目录以 `/` 结尾），输出必须是文件；`records/` 由系统保留，不得作为输出或初始输入路径。
- `edges` 定义普通后续关系；节点在所有入边来源都 passed 后才可开始。多条入边即 AND 汇聚。
- `rework[agent]` 仅 review 节点声明，目标必须位于该节点出发的反向祖先集合中（通过 `edges` 可到达 review 节点）；否则返回模板校验错误。
- Reopen 的行为固定为“连带重开所有 passed 下游”，不在模板中配置。
- 模板 revision 用于编辑时的乐观并发控制；项目创建时复制完整定义。

### 5.4 项目文件

`progress/project.yaml`：

```yaml
schema: project/v1
id: prj_01J...
name: "Payments PRD"
owner:
  id: local-owner
  display_name: "alice"
created_at: 2026-12-18T10:00:00Z
started_at: null
template:
  id: requirements-development
  name: Requirements Development
  revision: 1
copied_at: 2026-12-18T10:00:00Z
workflow_sha256: "<copied workflow.yaml digest>"
revision: 1
```

`progress/workflow.yaml` 是模板的固定副本，格式为 `workflow/v1`（内容与模板 agent/edge/rework 部分相同，带 `source_template`）。项目创建后通过 API 只读；启动时校验 `workflow_sha256`，文件被外部改动则项目进入“配置损坏”只读错误态，拒绝继续变更流程状态，避免流程被悄悄改掉。

`progress/agents/<agent-id>/agent.yaml`：

```yaml
schema: agent-state/v1
agent_id: prd-review
status: running            # not_run | running | passed | failed
round: 2
phase: awaiting_review     # 仅 running 时存在
revision: 8
waiting_reason: null       # missing_inputs | upstream_rework | review_rework
round_pending: false       # 仅请求评审节点等待新内容时为 true
failure_reason: null       # rejected | max_rounds | ai_retries_exhausted
ai:
  attempt: 0
  completed_round: 1
  active_attempt_id: null
last_decision:
  decision: request_changes
  round: 1
  at: 2026-12-18T11:00:00Z
  by: local-owner
  comment_id: cr_01J...
  content_digest:
    - path: artifacts/prd.md
      sha256: "..."
      bytes: 12345
updated_at: 2026-12-18T11:00:00Z
```

- `status`、`round`、`phase`、`waiting_reason`、`failure_reason` 是状态机持久字段。
- `revision` 每次节点状态变化递增；API 写动作用 `If-Match` 携带它。
- `phase` 只在 `running` 时写入。`round` 在 `not_run` 时为 0。
- 当前产物不复制进 agent.yaml；由 workflow 声明 + workspace 中对应输出路径的当前文件决定。

### 5.5 评论、变更请求、事件

`progress/comments/<agent-id>.json`：节点评论列表（当前状态，可被重建/覆盖式更新）：

```json
[
  {
    "id": "cmt_...",
    "agentId": "prd-draft",
    "author": "local-owner",
    "createdAt": "2026-12-18T10:30:00Z",
    "body": "Make the rollout section explicit.",
    "status": "open",
    "resolvedAt": null
  }
]
```

`progress/change-requests/<cr-id>.json`：

```json
{
  "id": "cr_...",
  "sourceAgent": "prd-review",
  "targetAgent": "prd-draft",
  "sourceRound": 1,
  "comment": "The metrics section is not measurable.",
  "createdAt": "2026-12-18T11:00:00Z",
  "status": "open",
  "resolvedAt": null
}
```

`progress/events.jsonl` 每行一个事件：

```json
{"seq":42,"commandId":"cmd_...","at":"2026-12-18T11:00:00Z","actor":{"kind":"owner","id":"local-owner"},"type":"review.request_changes","agentId":"prd-review","round":1,"data":{"comment":"...","changeRequestId":"cr_..."}}
```

事件是只追加的动作审计记录。计划事件类型：

`project.created`、`project.started`、`agent.started`、`agent.phase_changed`、`agent.ai.attempt_started`、`agent.ai.attempt_finished`、`agent.outputs_committed`、`agent.passed`、`agent.failed`、`agent.invalidated`、`agent.reopened`、`agent.retried`、`agent.gated`、`review.approved`、`review.changes_requested`、`review.rejected`、`change_request.created`、`change_request.resolved`、`comment.added`、`comment.resolved`。

事件不做删除/压缩；用于审计和恢复派生投影。产物内容不写入事件（只写路径、字节数、sha256）。

### 5.6 应用配置

```yaml
schema: app-config/v1
server: { host: 127.0.0.1, port: 8787 }
agentRuntimes:
  dsh:
    adapter: "builtin:dsh"
    options:
      executable: "dsh"
      home: "/path/to/deployment/dsh-home"
      workerProfile: "workflow-worker"
agentProfiles:
  default:
    runtime: dsh
    options:
      provider: deepseek-official
      model: deepseek-v4-flash
      reasoningEffort: null
      maxTokens: 32768
  product-writer:
    runtime: dsh
    options:
      provider: deepseek-official
      model: deepseek-v4-flash
      reasoningEffort: null
      maxTokens: 32768
  engineering:
    runtime: dsh
    options:
      provider: deepseek-official
      model: deepseek-v4-flash
      maxTokens: 32768
ai:
  concurrency: 1
paths:
  templates: "<app-data>/templates"
  projects: "<configured projects root>"
```

模板的 `ai.agent` 引用 `agentProfiles` 中的逻辑 profile；profile 再绑定 `agentRuntimes` 中的 runtime 和 runtime 私有选项。Service 只负责选择 profile 并把解析结果交给适配器，不解释 DSH 或未来 runtime 的模型参数；凭据由部署层解析，不写进项目。未来新增 agent 时在 `agentRuntimes`/`agentProfiles` 中注册，模板内容不变。

---

## 6. 状态机与流程语义

### 6.1 顶层状态与 phase

| status | 含义 | round |
|---|---|---|
| `not_run` | 尚未开始 | 0 |
| `running` | 当前轮进行中，用 phase 表示在做什么/等什么 | ≥1 |
| `passed` | 当前内容满足通过条件 | 保留完成时的 round |
| `failed` | 本轮失败 | 保留失败时的 round |

phase（仅 running）：

| phase | 语义 |
|---|---|
| `ai_drafting` | AI Worker 已调度或正在生成；attempt 是否排队见节点详情 |
| `human_work` | 等待 owner 编写/编辑/提交（含 AI 草稿完成后的 owner_submit 节点） |
| `awaiting_review` | 内容就绪，等待 owner Approve / Request changes / Reject |
| `changes_requested` | 已请求修改/受上游返工影响，等待返工内容 |
| `waiting_for_human` | 缺少必需输入（核心版唯一用途） |

`waiting_reason`：`missing_inputs`、`upstream_rework`、`review_rework`。`round_pending=true` 只出现在被请求返工的 review 节点（请求节点）：它等新内容到达后才进入下一轮。

### 6.2 节点开始/恢复的相位选择

节点进入 active（有轮次且不再被门控）时：

1. 检查必需输入（文件存在或目录非空）。缺失 → `phase: waiting_for_human, waiting_reason: missing_inputs`，不启动 AI。
2. 输入满足后：
   - 有 AI Worker 且本轮的 AI 尚未完成（`ai.completed_round != round`）→ `ai_drafting`，调度 attempt；
   - 否则 `owner_submit` → `human_work`；`review` → `awaiting_review`；
   - `ai_ready` 必须配置 AI Worker（模板校验保证）。
3. AI attempt 成功提交产物后：
   - `ai_ready` → 自动 `passed`（`by: ai_ready`）；
   - `review` → `awaiting_review`；
   - `owner_submit` → `human_work`。

review 节点如果配置了 AI Worker，每轮同样是“先自动起草，再到 awaiting_review”；通过仍必须 owner Approve。

### 6.3 owner 动作与转移

| 动作 | 前置条件 | 结果 |
|---|---|---|
| Start | 项目尚未启动；所有节点 `not_run` | 设置 `started_at`；入口节点（无入边）进入 running/round=1；按 §6.2 进入相位 |
| Submit | `pass_method=owner_submit`；running；非 `ai_drafting`、非 `waiting_for_human`；必需输入满足；声明为 required 的输出存在且非空 | `passed`，触发后续节点 |
| Approve | `pass_method=review`；running 且 `phase=awaiting_review`；必需输入满足；required 输出存在 | `passed`；解析该节点作为 source 的 open CR；生成记录文件；触发后续节点 |
| Request changes | review；running 且 `awaiting_review`；comment 去空白后非空 | 创建 CR；节点进入 `changes_requested`（`round_pending=true`，round 暂不加）；按 §6.7 触发返工；生成记录文件 |
| Reject | review；running 且 `awaiting_review` | `failed`，`failure_reason=rejected`；生成记录文件；不创建下游新执行 |
| Retry | `failed` | running，`round+1`（**显式覆盖 max_rounds**），清失败原因；按 §6.2 进入相位并重置 AI attempt |
| Reopen | `passed`；先执行影响预检并确认 | 按 §6.8 连带重开；受影响节点 round+1、进入 running，按依赖门控执行；生成事件 |
| Add comment | 任意状态 | 仅记录评论，不改变 status/round/phase |
| Resolve comment | 评论存在 | 更新评论状态，不改变节点状态 |

其它约束：

- 修改 workspace 文件（应用内或直接编辑）不触发节点 pass/fail，也不自动 Reopen。
- 缺少必需输入时，输入出现后 Service 重新评估该 running 节点：状态仍为 running，但 phase 可从 `waiting_for_human` 进入正常相位/AI 调度（例如 `human_work` 或 `ai_drafting`）。这只是输入门解锁，不改变 passed/failed。
- 直接编辑文件与应用内编辑的冲突规则见 §8.7。

### 6.4 轮次与最大轮次

- 首次进入 running：round=1。
- 以下情况使节点进入新的 round：Request changes 的目标和受影响的 passed 下游；Reopen 及其连带节点；失败的节点被 Retry；评审节点在新内容到齐后恢复评审；任何自动流程推进导致的再次执行。
- AI attempt 重置次数仅增加 `ai.attempt`，不增加 round。
- 除显式 Retry 外，任何进入新轮的行为都先检查 `max_rounds`（默认 3）。会导致 `round > max_rounds` 时，该节点直接进入 `failed`、`failure_reason=max_rounds`，不再执行；owner 可 Retry。
- 请求中的 review 节点在恢复新评审轮时也做同样检查；超限则 failed(max_rounds)。

### 6.5 AI attempt、重试与超时

- `ai.retries` 默认 2，表示自动重试 2 次；因此 `max_attempts = retries + 1`（默认 3 次）。
- 每轮开始时 attempt 计数归零。只有真正启动（调用适配器 `start`）的 attempt 才消耗次数；在全局队列中排队的任务不消耗。
- 单次超时默认 1800 秒，从调用适配器 `start` 开始计（包含 runtime 启动/初始化），排队时间不计入。
- attempt 失败类型：模型/适配器错误、agent/runtime 异常退出、超时、输出契约不满足（必需输出未在本 attempt 写入或内容非法）、Service 重启导致 attempt 丢失。
- 未达 max_attempts → 在保持 `ai_drafting` 的同时立即（或短暂退避后）启动下一 attempt；达到上限 → 节点 `failed`、`failure_reason=ai_retries_exhausted`。
- 失败的 attempt 不改 round。owner Retry 后新一轮重新开始 attempt 计数。
- 没有手动 Generate/Regenerate 动作；owner 能做的只有失败后的 Retry，以及 passed 节点的 Reopen。

### 6.6 推进、门控与项目状态

节点通过时，`onAgentPassed(N)`：

1. 对所有以 N 等为前置的 `not_run` 节点：若所有前置都 passed，则激活（round=1，§6.2）。
2. 对所有处于门控状态的节点：若其所有前置都已 passed，则恢复：
   - 若 `round_pending=true`（请求中的 review 节点）：检查 max_rounds → round+1 → 进入相位；
   - 否则（已被失效、round 已加）：直接进入相位，不再加轮。
3. 不激活已有失败节点；失败节点的下游继续等待，直到 owner Retry 成功。

项目状态派生（不持久化）：

- 所有节点 `not_run` → `not_run`；
- 任一节点 `failed` → `failed`；
- 所有节点 `passed` → `passed`；
- 其它 → `running`。

### 6.7 Request changes 的返工传播（D8）

设请求评审节点为 R（`pass_method=review`），模板 `rework[R] = T`。触发时：

1. 创建 Change Request（source=R，target=T，comment）。
2. R：`phase=changes_requested`、`waiting_reason=review_rework`、`round_pending=true`；R 的 round 暂不增加，等待新内容。
3. 失效集合 `I`：从 T 出发沿 `edges` 可达、当前为 `passed`、且不是 R 的节点（包含 T 本身）。这些节点原先的通过结论因 T 的内容将改变而失效。
4. 对 `I` 中每个节点：round ← round+1（若超过 max_rounds 则 failed(max_rounds)）；status=running；若前置都已 passed 则立即进入 active 相位，否则 `phase=changes_requested, waiting_reason=upstream_rework`。
5. 典型情况下 T 的前置仍 passed，T 立即开始新一轮（AI 节点自动调度）。其它中间节点（如 Technical Review）在自己所有前置重新 passed 后恢复；R 在自身所有前置重新 passed 后 round+1，进入下一评审轮。
6. R 的 open CR 在 R 最终 Approve 时全部解析（`resolved`）。

这样不会出现“上游已返工、下游仍显示 passed”的脏状态；也避免了中途重新评审旧内容。对于 PRD 内置流程：Final Approval 的 `rework` 目标设为 `technical-design` 时，Technical Review 会按上述规则先重新评审，再轮到 Final Approval。

### 6.8 Reopen 传播

- 仅允许对 `passed` 节点发起。
- 预检：计算从该节点出发沿 `edges` 可达的所有 `passed` 节点（含所选节点）；返回受影响列表及将产生的轮次/可能触发 max_rounds 的节点。UI 必须先展示该列表，用户确认后提交（带 impact token，状态变化则 409 重算）。
- 应用：对每个受影响节点 round+1（超限则 failed(max_rounds)）；status=running；若前置都已 passed 则进入 active 相位（AI 节点自动启动新 attempt），否则进入 `changes_requested` 门控；不改变未被影响的节点。
- Reopen 不修改已存在的 Change Request 或评论；后续仍可创建新 CR。

### 6.9 通过记录与收件箱派生

**评审记录文件**（`workspace/records/<agent-id>.md`）：

- 在 Approve / Request changes / Reject 后生成或覆盖，永不保留历史版本。
- 内容：项目/节点/round/决策/时间/owner、决策时 current 输入输出的路径 + 大小 + sha256、评论/CR 文本、当前 open 评论摘要、以及“本文件会在下次决策时覆盖，不保存版本”的提示。
- 记录文件是派生的：Service 在启动和决策后重建；失败不影响状态正确性。结构化决策保存在 events.jsonl 与 agent.yaml 的 `last_decision`。

**收件箱投影**（`progress/inbox/inbox.json`，可按项目重建和聚合）：

| kind | 产生条件 |
|---|---|
| `review_due` | review 节点 running、phase=awaiting_review；`aiDraft=true` 表示本轮有 AI 草稿完成 |
| `draft_ready` | owner_submit 节点 running、phase=human_work，且本轮 AI 已成功产出（`ai.completed_round == round`） |
| `node_failed` | 节点 status=failed |
| `missing_input` | 节点 running、phase=waiting_for_human、waiting_reason=missing_inputs |

条目随节点状态变化或输入到达自动消失，不需要手动“完成”。

---

## 7. Agent 运行时集成（DSH 为首个适配器）

### 7.1 目标与边界

核心不直接依赖 DSH API，只依赖一套 **AgentRuntime SPI**。DSH 是 v0.4 内置的第一个适配器；后续接入其他 agent（CLI agent、function-calling SDK、MCP 型 agent、远程 agent 服务等）时，只新增适配器与部署配置，不修改：

- 节点状态机、round/attempt/重试/超时；
- attempt 材料区与输出契约；
- 模板 schema、项目文件格式、API 与 UI 主流程。

职责切分：

| 层 | 负责 |
|---|---|
| 核心（core） | 解析逻辑 Agent Profile；创建 attempt 材料；调度 attempt；强制超时/重试；校验输入输出契约；提交产物；更新状态与事件。 |
| 适配器（adapter） | 启动并驱动具体 agent；把 canonical 工具桥或 sandbox 暴露给 agent；传播取消；保存会话/轨迹；做 runtime 健康检查；解析该 runtime 的凭据与模型参数。 |
| 模板 / 项目 | 只用逻辑 profile id（`ai.agent`）；不记录 runtime 类型、模型、凭据。 |
| 部署层 | 安装 runtime、配置 `agentRuntimes` / `agentProfiles`、插件、模型适配器与凭据。 |

适配器不负责节点状态、round、通过方式、评审、转移、记录/收件箱或 owner 身份；这些始终由核心决定。

DSH 适配器可以任意使用 DSH 的 SDK JSON-RPC、profile、launch patch、worker 插件；这些细节不得泄漏到核心。核心代码中不出现 `dsh` 分支。

### 7.2 AgentRuntime SPI

建议接口（TypeScript）：

```ts
interface AgentRuntime {
  readonly id: string;              // 例如 dsh
  readonly adapterVersion: string;  // 适配器实现版本
  readonly protocolVersion: number; // SPI/工具桥协议版本
  describe(): AgentRuntimeDescriptor;
  health(profile: ResolvedAgentProfile): Promise<RuntimeHealth>;
  start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult>;
  dispose?(): Promise<void>;
}

interface AttemptRequest {
  attemptId: string;
  projectId: string;
  agentId: string;
  round: number;
  attempt: number;
  profile: ResolvedAgentProfile;    // runtime 选项、模型路由等；对核心不透明
  task: TaskPackage;                // 节点 prompt、输入输出清单、open 意见、规则
  materials: AttemptMaterials;      // inputs/current/staging 路径与只读/可写约定
  timeoutMs: number;
}

interface AttemptHost {
  signal: AbortSignal;              // 超时、Service 停止等
  tools: WorkerToolset;             // canonical 语义操作，绑定当前 attempt
  report(event: AttemptEvent): void; // 可选进度/诊断，不参与状态判定
  runtimeDir: string;               // 项目内 progress/runtime/<runtime-id>/
}

type AttemptResult =
  | { status: 'succeeded'; summary?: string; sessionRef?: string }
  | { status: 'failed'; code: string; message: string; sessionRef?: string }
  | { status: 'aborted'; message?: string; sessionRef?: string };
```

- `TaskPackage` 是 runtime 无关的结构化任务：节点 prompt、声明输入清单、输出契约、open Change Request/评论文本和执行规则；**不包含**某个 runtime 的工具名或调用语法。适配器负责把它渲染为具体 agent 的 prompt/system message，并绑定工具。
- `WorkerToolset` 是四个 canonical 语义操作：`listInputs`、`readInput`、`readArtifact`、`writeArtifact`。不同 agent 的暴露方式不同（DSH 插件工具、MCP server、function calling 回调），语义与校验由核心统一负责。
- `AttemptResult` 只报告本次 attempt 的执行结果；节点 pass/fail 由核心根据 `pass_method` 与输出契约决定，适配器无权设置。
- `AttemptHost.signal` 触发后，适配器必须尽快停止 agent 并让 `start` 结束。核心会在触发 signal 的同时吊销 attempt 的工具 token，因此即使外部 agent 未及时停止，也无法写产品状态；超时后适配器未在宽限内收敛时，该 profile 标记为 unhealthy，暂停新 attempt 直到健康检查通过。

### 7.3 适配器能力与安全基线

任何适配器在启用前必须声明能力并通过 conformance 测试：

```ts
interface AgentRuntimeDescriptor {
  id: string;
  displayName: string;
  capabilities: {
    ioBindings: ('tool-bridge' | 'sandbox-fs')[];
    sessionTrace: 'project-jsonl' | 'project-files' | 'project-ref' | 'none';
    progressEvents: boolean;
    cancellation: 'native' | 'process' | 'container' | 'remote-api';
  };
}
```

**必须满足的安全/语义基线（不可选）**：

1. Agent 只能访问本次 attempt 声明的输入、当前声明产物和可写 staging；不能读取 workspace 其他文件或 progress。
2. 不向模型暴露可访问宿主资源、未声明文件或任意网络的 shell/网络能力。v0.4 按 PRD 的“无 Shell”执行：DSH 适配器不提供 shell；`sandbox-fs` 只接不暴露 shell 的文件编辑型 agent。模型到 LLM provider 的连接由适配器/runtime 管理，不计入任意网络工具。
3. 不提供人工交互/审批；需要人工响应的行为必须 fail closed。
4. 可取消：响应 `signal`，并在超时/停机时释放进程、容器或远程调用。
5. 输出只进入 staging；由核心按输出契约校验并提交。
6. 凭据只从部署层解析，不进入核心请求、项目文件或日志。
7. 健康检查能反映可执行依赖、版本和关键能力是否可用。

两种 I/O 绑定级别：

| 绑定 | 适用 | 边界如何保证 |
|---|---|---|
| `tool-bridge`（首选） | 支持自定义工具/函数的 agent（DSH 插件、MCP、native function calling） | Agent 没有文件/shell 工具；只能调用四个 canonical 操作，核心按 attempt、路径、状态校验；I/O 不落地到 agent 可见目录。 |
| `sandbox-fs`（后备） | 只有原生文件编辑能力（不暴露 shell/网络工具）的 agent | 适配器必须在真正的隔离环境（容器/VM/OS sandbox）中运行 agent，只挂载本次 attempt 的 `inputs/`（只读）、`current/`（只读）、`staging/`（可写）；禁止挂载宿主目录和网络（模型端点除外）。仅设置 cwd 不算隔离，不能通过 conformance。 |

两种方式共用 §7.4 的材料布局和同一输出契约；模板与状态机不感知绑定方式。无法满足基线的 agent 不能启用，而不是降级运行。若后续要接入自带 shell 的 CLI agent，需要在产品层新增并确认单独的 sandbox 安全 profile（允许受控 shell、禁止宿主/任意网络/未声明文件）；它不属于 v0.4 基线，不得悄悄放宽。

### 7.4 Attempt 材料与 Worker Tool API

核心在 attempt 开始时生成统一材料：

```text
progress/runtime/attempts/<attempt-id>/
  manifest.json                 # 项目/节点/round/attempt、runtime/profile 解析结果、白名单、状态
  inputs/<workspace-relative>   # 声明输入快照（只读）
  current/<workspace-relative>  # 声明输出的当前内容（只读）
  staging/<workspace-relative>  # 本次 attempt 写的输出（初始为空，可写）
  ...                           # 适配器私有文件
```

路径保持 workspace 相对路径，例如：

- 输入 `inputs/requirement-notes.md` → `attempts/<id>/inputs/inputs/requirement-notes.md`
- 输入 `artifacts/requirement-brief.md` → `attempts/<id>/inputs/artifacts/requirement-brief.md`
- 当前输出 `artifacts/prd.md` → `attempts/<id>/current/artifacts/prd.md`
- 新输出 → `attempts/<id>/staging/artifacts/prd.md`

canonical 操作：

| 操作 | 行为 |
|---|---|
| `listInputs` | 列出声明输入（路径、类型、大小、必需性） |
| `readInput(path)` | 读 `inputs/` 快照中的声明输入文本；二进制/不存在返回工具错误 |
| `readArtifact(path)` | 读 `current/` 中当前声明输出 |
| `writeArtifact(path, content)` | 写 `staging/` 中声明输出路径；记录“本次已产出”；路径必须在白名单内 |

核心统一校验：

- 输入只读；不允许写 inputs/current；
- 输出只接受声明的输出路径；
- staging 中未声明的文件不提交（记录并丢弃）；
- attempt 结束且必需输出均在本 attempt 写入、内容为合法 UTF-8 文本时，核心按声明的输出路径提交 staging 到 workspace；
- 提交与状态更新在项目 actor 内串行进行，token/路径在 attempt 失效后拒绝访问。

对 out-of-process 适配器，Worker Tool API 还提供本机 HTTP 入口 `POST /internal/attempts/:attemptId/tool`（attempt token + 协议版本头）；工具插件/MCP server 通过它访问。对 in-process 适配器，可以直接调用 `AttemptHost.tools`。未来适配器无论使用哪种 transport，都必须实现相同的四个操作和校验语义。

### 7.5 Agent Profile、模板与部署绑定

- 模板节点写 `ai.agent: <profile-id>`（如 `product-writer`、`engineering`）。
- 应用配置中的 `agentProfiles` 把逻辑 profile 绑定到 `runtime` 与 runtime 私有选项；`agentRuntimes` 描述 runtime 的适配器与运行环境。
- attempt 开始时解析 profile：记录实际 `runtimeId`、适配器版本、runtime 配置版本/摘要、模型路由（不含凭据）到 `manifest.json` 和事件；解析失败时显式动作返回 503/422，不改变状态。
- 修改部署层 profile 绑定并不修改项目 workflow；已有项目下一次 attempt 会使用新的绑定。这是为“不重建项目即可接入/切换 agent”留的扩展点，代价是每次都要在 attempt 记录中追溯解析结果（见 §18 的确认项）。
- 模板编辑器从可用 profiles 下拉选择；交付给其他环境时，需要目标环境也配置同名 profile。

### 7.6 适配器注册与版本

- 内置适配器：`fake`（开发/测试）、`dsh`（v0.4 产品适配器）。
- 外部适配器以部署层包提供，带 manifest（id、SPI protocolVersion、入口、配置 schema）。由 Service 启动时加载和校验；不放进项目，也不能由 AI 安装/启用。
- SPI/protocol 版本不兼容的适配器拒绝启用；attempt manifest 记录适配器版本，便于审计与迁移。
- 新适配器变更不需要改动项目目录格式；Settings 展示已注册 runtime、profile 与健康状态。

### 7.7 DSH 适配器实现（v0.4 内置）

适配器 id：`dsh`；默认 I/O 绑定：`tool-bridge`；会话轨迹：`project-jsonl`；取消方式：终止进程。

**Worker profile**：部署层安装专用 `workflow-worker` profile，组合只包含：

- DSH SDK stdio JSON-RPC server（`@deepseek-ai/dsh-sdk-app` 或等价 server row）；
- agent loop、模型适配器、会话持久化（JSONL backend）；
- 工作目录上下文（可选）；
- 产品提供的 worker 工具插件（`adapters/dsh-worker-plugin`），把 canonical 操作暴露为 `workflow_*` 工具并做工具 guard。

明确不挂载 bash/pwsh、文件 read/write/edit、Web 搜索/抓取、browser、computer use、MCP、subagent、Agent Teams、plugin manager、skills、schedule、goal 等会提供额外能力或交互的模块；它不能沿用默认 `sdk` 组合（后者包含 shell）。两层强制：组合层面不提供；插件 guard 拒绝非 `workflow_*` 工具执行。worker 不设 interaction answerer（初始化的 `approvalRequests=false`、`userQuestions=false`，需要人工响应时 fail closed）。

**每次 attempt 的进程生命周期**：

1. 核心创建 attempt 材料与一次性 token，调用 DSH 适配器 `start`。
2. 适配器生成 launch patch（只设置 JSONL 会话持久化 root 为 `<project>/progress/runtime/dsh/sessions` 等部署配置），写入 attempt 目录。
3. 启动 `dsh --profile workflow-worker --patch <launch.patch.yml>`，显式传入 `DSH_HOME` 与最小环境变量（另传 Worker Tool API base URL、attemptId、token、协议版本）。token 不写入项目文件/日志。
4. 通过 stdio 发送 JSON-RPC `initialize`（provider/model/effort/maxTokens 来自解析后的 profile），校验 `serverInfo`。
5. 用该 attempt 专属 sessionId 发送 `session/prompt`，持续读取通知；完成条件为 `session/wait` 返回、根 Agent idle。
6. 正常完成：适配器返回 `succeeded`；核心校验输出契约、提交 staging。适配器结束进程。
7. 超时/需要放弃：DSH 0.3.x SDK 协议没有 cancel/session-close；适配器按文档约定通过终止 worker 进程放弃 turn。先 SIGTERM（给 DSH flush 机会），宽限 5 秒后 SIGKILL；核心在此之前已吊销 token。
8. 无论成功失败，进程退出并清理 attempt 临时材料；DSH 会话日志保留在项目内。同一项目同一时刻最多一个 attempt，全局同时最多 `ai.concurrency` 个（默认 1）。

**Worker 工具映射**：DSH 插件把 canonical 操作映射为：

| canonical 操作 | DSH 工具名 |
|---|---|
| `listInputs` | `workflow_list_inputs` |
| `readInput` | `workflow_read_input` |
| `readArtifact` | `workflow_read_artifact` |
| `writeArtifact` | `workflow_write_artifact` |

工具通过 Worker Tool API 访问；模型收到工具错误可以在当次 attempt 内修正；结束时仍未满足契约才按失败重试。DSH 适配器把核心的 `TaskPackage` 渲染成带工具使用说明的 prompt。

**会话存储**：DSH JSONL 持久化 root 指向项目内 `progress/runtime/dsh/sessions`。`DSH_HOME`（profile、插件、模型适配器、凭据/设置）保持部署层，不进入项目、不随项目复制。项目复制会带上会话日志；另一台机器需要相同的 worker profile/插件与模型凭据（或通过适配器配置切换）。会话日志可能包含 prompt、工具参数和产物内容，是执行轨迹，**不是产品版本历史**；其大小与保留由用户/运维负责，v0.4 不自动清理（见 §17）。

**健康检查**：检查可执行文件、`DSH_HOME`、`workflow-worker` profile、worker 插件协议版本、会话存储能力。适配器依赖 SDK stdio 协议与 JSONL persistence root 配置；版本兼容范围随产品发布声明，升级需跑适配器集成测试。

### 7.8 后续接入其他 agent

常见接入模式（都应实现同一 SPI）：

| Agent 形态 | 推荐接入方式 |
|---|---|
| 支持 MCP/tool 的 agent | 适配器为每次 attempt 提供本地 MCP server 或工具回调，暴露四个 canonical 操作；关闭其文件/shell/Web 工具；`tool-bridge`。 |
| 支持 function calling 的 SDK/API | 适配器把 canonical 操作注册为函数工具；`tool-bridge`。 |
| 只有文件编辑能力的 CLI agent（无 shell/网络工具） | 在隔离容器/sandbox 中运行，挂载 attempt 材料；`sandbox-fs`。自带 shell 的 CLI agent 需要上述单独确认的 sandbox 安全 profile。 |
| 远程托管 agent 服务 | 适配器调用其 API；工具通过回调/MCP 桥暴露；会话引用与可见轨迹写入 `progress/runtime/<runtime-id>/`；取消走远程 API；仍必须满足 I/O 与安全基线。 |

接入步骤：

1. 实现 `AgentRuntime`，声明 capabilities，并通过适配器 conformance 套件。
2. 在部署层把 runtime 与 profile 加入 `agentRuntimes`/`agentProfiles`；模板只改 `ai.agent` 或在编辑器中选择 profile。
3. 增加该适配器的真实 e2e smoke（成功、缺输出、超时/取消、未声明文件、会话轨迹位置）。

核心不变；适配器只需要把 `TaskPackage`/材料/工具桥适配到其 agent 的表达方式，并遵守输出契约。远程 agent 若不能把会话全文留在项目内，可声明 `sessionTrace: project-ref`，但必须在项目内保存可追溯的引用与摘要；不得声称是本地会话日志。

### 7.9 健康检查、预检与兼容性

- Service 启动和 Settings 展示各 runtime/profile 的状态：可用性、版本、能力、最近错误。
- 对会立即触发 attempt 的显式动作（Start、可能导致 AI 新轮的 Request changes/Reopen/Retry），Service 先对所需 profile 做轻量 health preflight；不可用则 503 且不改变状态。后台自动推进（上一节点通过后激活下一个 AI 节点）若 profile 不可用，按 attempt 失败/重试处理。
- 超时/取消未在宽限期收敛的 runtime/profile 标记 unhealthy，暂停新 attempt直到健康检查通过；已被吊销 token 的旧调用无法写状态。

---

## 8. AI Worker 执行设计

### 8.1 attempt 模型

attempt 属于 `(agent, round, attemptNumber)`，不是领域 Run。状态只存在于运行时：

```text
queued ──▶ running ──▶ succeeded
              │
              ├──▶ failed(agent/contract)
              └──▶ aborted(timeout/stop)
```

`agent.yaml` 记录 `ai.attempt`、`completed_round`、`active_attempt_id`；attempt 的完整元数据（含解析后的 runtime、profile、在 `AgentRuntime` 的返回或 abort 结果）在 `attempts/<attemptId>/manifest.json`，事件记录开始/结束。服务重启后依据 agent 状态与 active attempt 恢复到“有 AI 要跑”这一事实，而不是恢复半截会话。

### 8.2 Attempt 材料与输出提交

attempt 开始（调用适配器 `start` 前）：

1. 复制声明的输入（文件或目录）到 `attempts/<id>/inputs/`，作为只读快照。目录输入递归复制被声明的内容；不读取任何未声明路径。
2. 复制当前已存在的声明输出到 `attempts/<id>/current/`，作为只读的“当前产物”；`staging/` 以空目录开始，只接收本 attempt 新写的输出。
3. 记录 `manifest.json`：agent、round、attempt、runtime/profile 解析结果、输入/输出白名单、快照摘要、状态、开始时间。
4. 生成 runtime 无关的 `TaskPackage`，交给适配器渲染和绑定工具。

结束时：

- 成功且契约满足：只把 `staging/` 中**声明的输出路径**原子提交到 workspace 中对应路径（临时文件 + rename + fsync）。未写的输出保持现状；staging 中未声明的文件丢弃。
- 失败/超时/取消：不提交任何输出。
- inputs/current/staging 和临时文件删除；不保留产物副本（不形成版本历史）。

必需输出判定：所有 `required: true` 的 output 必须在本 attempt 被写进 staging（不能只依赖 current 里的旧文件存在），且为合法 UTF-8 文本、非空。可选输出被写则一并提交。判定由核心执行，适配器只负责报告/转交写操作或 staging 内容。

### 8.3 Prompt 组装

核心为每次 attempt 生成 runtime 无关的 `TaskPackage`，内容包含：

- 项目/节点/round/attempt 上下文（只给标识与用途，不给未声明文件内容）；
- 模板节点 `ai.prompt`（阶段任务与质量要求）；
- 声明输入清单（路径、必需性、描述；文件内容由工具读取）；
- 当前 artifact 清单及哪些是 required；
- 本轮可用的 Change Request（target 为该节点，状态 open）文本，以及该节点 open 评论文本；
- 执行规则：只能访问声明的输入/当前产物、必须写入所有 required outputs、用 Markdown/纯文本、不要询问用户、最终回复摘要不替代产物。

具体 agent 的 prompt/system message 渲染由适配器负责：适配器把 `TaskPackage` 转成自己的指令格式，说明工具如何绑定，以及如何调用 canonical 操作。DSH 适配器会渲染成带 `workflow_*` 工具说明的 prompt。核心不写死任何工具的调用语法。

不把其他节点的历史、runtime 旧会话或未声明文件注入上下文。review 节点如有 AI Worker，同样规则，只是通过仍需 owner。

### 8.4 一次 attempt 的时序

```text
Actor          Scheduler        AgentRuntime adapter        Agent/runtime        Worker Tool API
 │ 激活 AI 节点    │                    │                     │                    │
 │───────────────▶│ 生成 attempt 材料   │                     │                    │
 │                │ 解析 profile        │                     │                    │
 │                │───────────────────▶│ start(request)      │                    │
 │                │                    │────────────────────▶│ 渲染 TaskPackage   │
 │                │                    │                     │ 调用工具/读文件     │
 │                │                    │◀────────────────────│                    │
 │                │                    │ 工具桥（DSH: HTTP） ───────────────────▶│
 │                │                    │◀─────────────────────────────────────────│
 │                │                    │ 报告结果/abort      │                    │
 │                │◀───────────────────│                     │                    │
 │ 校验输出契约     │                    │                     │                    │
 │ 提交 artifacts   │                    │                     │                    │
 │ 更新 agent/event  │                    │                     │                    │
 │◀───────────────│                    │                     │                    │
```

超时路径：Scheduler 触发 `AttemptHost.signal` → 适配器停止 agent（DSH 适配器终止进程）→ attempt=aborted(timeout) → 按 §6.5 重试或节点失败；staging 丢弃，token 在 signal 发出时立即失效，晚到的工具回调被拒绝。具体工具通道/进程管理由适配器实现，图中 DSH 只是其中一例。

### 8.5 失败分类

| 原因 | 处理 |
|---|---|
| `agent_unavailable` | runtime/profile 健康检查失败或启动失败；计一次 attempt（显式动作的 preflight 直接 503 除外） |
| `agent_error` | 适配器报告 agent 失败、协议错误或提前退出；细节在 `data.detail`；计一次 attempt |
| `adapter_error` | 适配器自身异常/超时未收敛；计一次 attempt，必要时将 profile 标记 unhealthy |
| `timeout` | 超过单次超时，signal 后未完成；计一次 attempt |
| `output_contract_failed` | 必需输出缺失或内容非法；计一次 attempt |
| `agent_lost_on_restart` | Service 重启时发现运行中 attempt；按失败处理，进入重试/耗尽 |
| `service_stopping` | 正常停机主动终止；恢复时视同 agent_lost_on_restart |

适配器的具体错误码放在事件数据的 `detail` 中，不进入核心状态枚举。所有失败原因、attempt 编号和时间写入事件；`agent.yaml` 只记录 active attempt 和最终 failure_reason。

### 8.6 幂等与晚到调用

- 每个 attempt 的 token 仅在 active 状态有效；attempt 结束/节点离开 ai_drafting 后，工具 API 拒绝读写。
- 适配器只能拿到当前 attempt 的 `AttemptHost`；跨 attempt/allocation 的其他工具访问被核心拒绝；token 与 attempt 状态绑定。
- 提交产物与更新节点状态都在项目 actor 内串行执行；提交前再次确认 attempt 仍是当前 active attempt。
- Agent 成功与 owner 动作冲突时以 actor 内状态为准：owner 对 ai_drafting 节点的编辑/提交动作会被 precondition 拒绝；直接改文件不经过 API，可能被成功 attempt 覆盖（PRD 已声明）。

### 8.7 编辑与并发

- 应用内编辑：文件属于某个节点的声明输出且该节点 status=running、phase=ai_drafting 时，写接口返回 409（UI 禁用编辑器）；其它 workspace 文件可编辑。
- 直接文件修改：永远可用；不会自动改变节点状态或触发 Reopen。若发生在 ai_drafting 且落在声明输出上，成功 attempt 会覆盖它；若发生在上游产物上，正在进行的 attempt 使用输入快照，不受当前次影响。
- 记录文件通过 API 只读（由系统重建）；直接修改会在下次决策或重建时被覆盖。
- 输入文件在 AI 运行期间可编辑；快照隔离当前 attempt，下次 attempt 才看到新内容。

---

## 9. 核心服务内部设计

### 9.1 单实例与项目 Actor

- Service 启动获取 `<app-data>/locks/service.lock`，避免两个进程管理同一应用目录。
- 每个已打开项目有一个 `ProjectActor`：串行处理所有命令（owner API、Agent attempt 完成、文件事件触发的输入门解锁、恢复任务）。
- 读 API 使用内存中的已加载状态/磁盘只读文件，不阻塞 AI 长任务。
- 项目可懒加载并空闲卸载；卸载前确保无 active attempt，或由适配器通过 signal 终止。

### 9.2 命令提交与恢复

命令在 actor 内执行：

1. 校验 `If-Match` revision、当前状态、动作前置条件和模板。
2. 计算结果：新的节点状态、评论/CR、事件、需要重建的投影。
3. 写 `runtime/journal/<commandId>.json`（内容变换、事件的摘要，fsync）——命令日志是提交意图。
4. 追加事件到 `events.jsonl`（按 commandId 去重，fsync）。
5. 原子写 agent/project/comment/CR 检查点（临时文件 + fsync + rename）。
6. 删除 journal 条目。
7. 更新内存状态，发送 SSE 失效，安排 AI/后续推进任务。

启动恢复：

- 先重放未完成的 journal（状态写幂等、事件按 commandId 去重）；
- 校验/修复检查点与事件 revision 的一致性；
- 重建派生的收件箱、评审记录文件；
- 对 `status=running` 的节点重新判断门控/输入；运行中的 Agent attempt 无法保证跨 Service 重启存活，且旧 token 已失效，按 §8.5 `agent_lost_on_restart` 处理并决定重试或失败；
- 清理残留 inputs/current/staging 和过期临时文件；
- 重新把需要 AI 的节点排入调度队列。

命令日志只保存状态/事件变更的元数据，不保存产物正文，因此不是产物版本历史。

### 9.3 文件变更监听

- Service 递归 watch `workspace/`，去掉临时文件与自身写入的自触发，debounce（约 200ms）。
- 文件变化只做两件事：向 UI 发 `workspace.changed` 失效；对 `waiting_for_human(missing_inputs)` 的节点重新评估输入是否已满足（状态仍 running）。
- 不因为文件变化调用 pass/fail/Reopen。progress/ 不监听外部编辑（不属于产品支持的直接编辑范围）。

### 9.4 投影与重建

- 收件箱、记录文件、项目状态均为派生；`inbox.json` 只是缓存投影。启动、状态命令后、按需读取时可重建。
- 记录的“当前内容”引用用路径 + 大小 + sha256，不复制正文。
- 历史动作只在 events.jsonl；评论/CR 当前态在各自 JSON 文件，完整历史由事件记录。

### 9.5 调度

- 每个项目一个 FIFO AI 队列；只有节点 phase=ai_drafting 且无 active attempt 时才入队。
- 全局并发信号量默认 1（可在配置中调大，也可按 runtime 配置上限）；attempt 启动后占一个槽位直到结束。
- 超时计时从调用适配器 `start` 开始；排队时间不计入。
- 服务关闭时先停止接收新工作，向所有 active attempt 发 signal/终止并标记 `service_stopping`，确保状态可恢复。

---

## 10. API 契约

### 10.1 约定

- 默认 `http://127.0.0.1:<port>`；JSON 请求/响应；错误结构：

```json
{ "error": { "code": "state_conflict", "message": "...", "details": {} } }
```

- 状态变更请求带 `If-Match: "<agent-revision>"`（项目级动作用 project revision，模板动作用 template revision）；不匹配返回 409。
- 典型错误：400 格式错误、404 不存在、409 状态冲突/版本冲突、422 业务前置不满足（如缺 comment、缺 required output）、503 agent runtime/profile 不可用。
- 动作是同步的：在 actor 持久化状态后返回；AI 执行异步进行，通过 SSE/轮询体现。所有动作服务端二次校验，不依赖 UI 禁用。

### 10.2 模板与项目

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/templates` | 模板列表 |
| POST | `/api/templates` | 新建模板（服务端校验） |
| GET | `/api/templates/:id` | 模板详情（含 revision） |
| PUT | `/api/templates/:id` | 更新模板（If-Match） |
| POST | `/api/templates/:id/duplicate` | 复制为新 id |
| POST | `/api/templates/validate` | 校验草稿并返回 errors/warnings |
| GET | `/api/agent-runtimes`、`/api/agent-profiles` | 已注册 runtime/profile 列表、能力与健康状态（Settings、模板编辑器用） |
| GET | `/api/projects` | 项目列表 + 派生状态 + 当前运行/失败节点摘要 |
| POST | `/api/projects` | `{name, templateId}`：复制 workflow，初始化 not_run 节点，注册项目；不启动 |
| GET | `/api/projects/:id` | 项目、只读流程定义、节点状态、派生项目状态、收件箱摘要 |
| POST | `/api/projects/:id/start` | 启动项目（If-Match project revision） |
| GET | `/api/projects/:id/events?after=&limit=` | 事件分页（只追加） |
| GET | `/api/projects/:id/stream` | SSE 失效通知 |

### 10.3 节点动作

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/agents/:agentId` | 定义 + 状态 + 输入可用性 + 输出 + open 评论/CR + attempt 信息 + 记录文件引用 |
| POST | `/api/projects/:id/agents/:agentId/submit` | `{}`，If-Match |
| POST | `/api/projects/:id/agents/:agentId/approve` | 可选 comment，If-Match |
| POST | `/api/projects/:id/agents/:agentId/request-changes` | 必填 comment，If-Match |
| POST | `/api/projects/:id/agents/:agentId/reject` | 可选 comment，If-Match |
| POST | `/api/projects/:id/agents/:agentId/retry` | `{}`，If-Match |
| GET | `/api/projects/:id/agents/:agentId/reopen-impact` | 受影响节点、将增加的轮次 |
| POST | `/api/projects/:id/agents/:agentId/reopen` | 带确认影响 token，If-Match |
| POST | `/api/projects/:id/agents/:agentId/comments` | `{body}`，追加评论 |
| PATCH | `/api/projects/:id/agents/:agentId/comments/:commentId` | `{status: open|resolved}` |

### 10.4 文件与收件箱

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/files?path=` | 懒加载目录树 |
| GET | `/api/projects/:id/files/content?path=` | 读取文本，或返回二进制下载元数据 |
| PUT | `/api/projects/:id/files/content` | 写文本；仅 workspace；ai_drafting 节点输出 409；records 只读 |
| POST | `/api/projects/:id/files` | 新建文本文件/上传输入文件（可指定任意工作区相对路径，`records/` 除外） |
| GET | `/api/inbox`、`/api/projects/:id/inbox` | 汇总/单项目收件箱 |

路径校验：规范化并解析 symlink 后必须仍在 workspace 内；拒绝 `..`、绝对路径、越界链接。上传文件流式写临时文件后 rename。

### 10.5 内部 Worker Tool API（适配器使用）

`POST /internal/attempts/:attemptId/tool`，仅本机，`Authorization: Bearer <per-attempt-token>`，带 `X-Agent-Protocol-Version`；请求 `{tool, args}`，响应工具结果/错误。该接口与 runtime 无关：DSH 插件、MCP server 或其他 out-of-process 适配器都通过它访问 attempt 材料。Service 校验 attempt active、token、路径白名单、attempt 的 round 与节点状态；所有错误只回给调用方，不泄露未声明文件内容。in-process 适配器可直接使用 `AttemptHost.tools`。

SSE 事件只做失效通知（`project.changed`、`agent.changed`、`inbox.changed`、`workspace.changed`、`attempt.changed`、`template.changed`），不承担可靠事件流；断线后客户端重新拉取。项目事件审计以 `/events` 为准。

---

## 11. UI 设计

### 11.1 路由

| 路由 | 页面 |
|---|---|
| `/projects` | Projects：列表、模板来源、派生状态、当前节点摘要；新建项目 |
| `/projects/:id` | Project：只读流程节点图 + 每节点 `status/round/phase` + owner + Start |
| `/projects/:id/agents/:agentId` | Agent / Review：输入、必需输出、AI 状态、通过方式、动作、评论、CR、记录文件 |
| `/projects/:id/files` | Artifacts / Files：workspace 树、文本查看/编辑、输入上传、记录文件只读 |
| `/inbox` | Inbox：所有项目待办聚合 |
| `/templates`、`/templates/:id` | Template Library / 模版编辑器 |
| `/settings` | Settings：Agent Runtimes / Agent Profiles（含模型/健康状态）、目录/端口信息，DSH 为已注册 runtime 之一；无用户管理 |

English-first：导航、动作、状态标签、模板与 schema 键、路径全部英文；用户产物内容任意语言。

### 11.2 状态展示

- 节点徽标：`Not run`、`Running · Round 2 · Awaiting review`、`Passed · Round 1`、`Failed · Round 3`（失败原因显示在详情）。
- 项目状态徽标读取派生状态；同时显示当前 running/failed 节点摘要。
- `changes_requested` 显示 `Changes requested`；门控节点在 hover/详情中说明“waiting for upstream rework”。
- AI attempt 在节点详情显示 attempt 进度（queued/running、attempt/max、上次失败原因、解析到的 runtime/profile、运行时/会话引用）；不提供 Generate/Regenerate。

### 11.3 动作矩阵

| 节点情况 | UI 可用动作 |
|---|---|
| review + awaiting_review | Approve、Request changes（必填意见）、Reject |
| owner_submit + human_work | Submit |
| failed | Retry |
| passed | Reopen（先弹影响清单确认） |
| ai_drafting | 无通过动作；声明输出编辑禁用；只可评论 |
| waiting_for_human | 提示缺失输入；可编辑/上传输入 |
| 任意 | 评论、打开文件、查看事件/记录 |

UI 禁用只是提示；Service 仍校验。动作返回 409 时提示并刷新当前节点。

### 11.4 文件编辑器

- CodeMirror 6 文本编辑 + Markdown 安全预览；禁用原始 HTML 执行。
- 编辑只针对 UTF-8 文本；二进制输入只支持上传/下载。
- 编辑器顶部提示“Changes are saved directly; no version history”；ai_drafting 时显示锁定原因。
- 记录文件只读展示，附下载/打开 workspace 目录链接。
- 不提供 diff、回滚、版本切换。

### 11.5 模板编辑器

- React Flow 画布：拖拽节点、创建/删除普通边；rework 边以虚线回边展示并绑定到 review 节点的 `rework` 配置。
- 侧栏表单：id/title、pass_method、inputs/outputs（路径、required）、AI（agent profile、prompt、retries、timeout）、max_rounds、rework 目标。agent profile 从部署层可用 profile 中选择。
- 保存前调用 validate 接口，展示错误（含不可达、循环、缺少 prompt、ai_ready 缺 AI/输出、目标不存在等）。
- 画布是模板编辑的便利视图；所有配置仍写入 YAML 文件，打开已有 YAML 自动布局。

### 11.6 模板校验规则（服务端）

1. schema/字段类型正确；agent id 唯一且匹配安全字符集；路径规范且不越界。
2. 至少一个入口节点、至少一个终止节点；所有节点从入口可达。
3. `edges` 无环、目标存在。
4. AI 节点有非空 prompt 和非空 `agent` profile id；`ai_ready` 必须有 AI 配置且至少一个 required output；有 AI 配置的节点至少有一个 output。
5. `owner_submit`/`review` 不要求 output；`review` 必须声明 `rework` 目标，目标存在、不是自身、且为经 `edges` 可达的祖先；非 review 节点不允许 `rework` 配置。
6. `max_rounds` 正整数；`retries` 非负；`timeout_seconds` 正整数。
7. 输入路径可指向 workspace 中任意文件或目录（不限制目录前缀）；output 路径唯一归属一个节点（避免两个节点声明写同一文件）。`records/` 不得作为输出或初始输入。
8. 不包含运行时可变的模型决定转移；流程转移全在定义中。
9. `agent` 只校验非空/格式；具体 profile 是否存在由部署层在 attempt 解析时校验。编辑器在能获取 runtime/profile 列表时提示未知 profile。

---

## 12. 评审、评论与 Change Request 语义

- 评论是节点上的异步反馈；没有 @mention、参与者、通知路由。
- Request changes 每次产生一条 Change Request（source、target、comment、status）；同一 review 节点多次 Request changes 会保留多条 open CR，直到该评审节点最终 Approve 时一起 resolved。Reject 不自动解析 CR。
- 评论由 owner 手动 resolve；AI 不修改评论状态。AI 输入只取 open 评论和 target 为自身节点的 open CR（文本），不读取未声明节点。
- Approve 时解析该评审节点创建的 open CR；创建记录文件；节点 passed。
- Reject 不创建下游执行；节点 failed(rejected)；owner 可 Retry。
- 评论/CR 与事件都是结构化记录；评审记录文件是派生的人读视图。

---

## 13. 安全与边界

| 面 | 措施 |
|---|---|
| 访问面 | 默认只绑定 `127.0.0.1`；Core 不做认证（PRD 范围）；文档/UI 明确不能暴露到不可信网络。不提供多用户。 |
| 浏览器跨站请求 | 限制允许的 Origin；变更接口要求 JSON Content-Type；SSE 同理；本地仅同源页面使用。 |
| Agent 隔离 | 所有适配器通过统一 conformance：无 shell/文件/网络工具或真正隔离的 sandbox、工具桥白名单、每次 attempt 一次性 token、同一项目单 attempt、内部 API 仅本机。DSH 用专用 profile + 工具 guard。 |
| 输入输出边界 | attempt 材料区分只读 inputs/current 与可写 staging；工具桥或 sandbox 校验路径白名单、attempt active、节点和 round 匹配；拒绝越界/符号链接逃逸；只读声明输入、只写 staging 中的声明输出。 |
| 适配器安全边界 | 新 runtime 不能因功能需要降低基线；无法满足的适配器禁用。`sandbox-fs` 必须是真实隔离环境，仅 cwd 隔离不合格。 |
| 凭据 | 只来自部署层（`DSH_HOME` 或其他 runtime 的部署配置/环境）；不入项目文件、API 响应、日志；Settings 不展示密钥。 |
| 产品进程操作 | 打开项目目录等 OS 操作由 Service 执行，不授予任何 agent；不是模型工具。 |
| 内容渲染 | Markdown 预览净化 HTML；链接不自动执行；记录/提示中的 AI 文本按普通文本渲染。 |
| 本地数据 | 无版本、无回滚；UI 明确提示误覆盖风险；用户自行备份。 |

---

## 14. 耐久、恢复与可携带

- 命令串行 + journal + 原子替换 + 事件去重，保证 Service 或各 agent runtime 重启后状态、round、评审、评论、收件箱、事件可恢复。
- 运行中的 attempt 不跨重启续跑；按失败 attempt 处理并重试/失败。各适配器的会话日志/轨迹保留，可用于诊断，但不作为状态来源。
- 项目根只有 `workspace/` 与 `progress/`；agent runtime 的安装/profile/插件/凭据不在项目内。复制项目目录可带走项目内会话轨迹与流程副本；另一环境需要产品安装、相同名称的 Agent Profile 及其 runtime 配置（否则该 profile 不可用）。
- 模板库在应用级目录；修改模板不影响已创建项目；项目 workflow 有摘要校验。
- 不保存产物版本/diff/回滚。inputs/current/staging、attempt 临时内容在结束后删除；记录文件覆盖更新。
- 性能：数十节点、数百评论/事件可接受；文件树/事件分页懒加载；编辑大文件设上限；单项目 actor 不阻塞读；AI 并发默认 1，可通过配置调整。

---

## 15. 测试与验收

### 15.1 测试层次

1. **状态机单测**：每个动作 × 每个状态的前置/结果；round/attempt/max_rounds；门控恢复；Reopen 传播；项目派生状态；缺输入解锁。
2. **模板校验单测**：PRD 要求的全部校验 + DAG/可达性/rework 祖先/输出唯一。
3. **核心服务集成测试**：临时项目目录 + fake agent adapter（可模拟成功、缺输出、超时、崩溃、晚到回调）；API 契约、文件锁、记录/收件箱投影、journal 重放、重启恢复。
4. **AgentRuntime SPI conformance 套件**：对所有适配器验证生命周期、AttemptResult、`tool-bridge` 工具语义、`sandbox-fs` 材料隔离、只读/越界拒绝、无人工交互、取消/超时、token 吊销、会话轨迹位置、凭据不泄漏。新适配器必须通过。
5. **DSH 适配器集成测试**：真实 DSH worker profile + 本地 stub 模型端点；验证 JSON-RPC 流程、工具 guard、会话日志写入项目、超时进程终止、token 失效、stdout 无污染。模型凭据不可用时跳过并显式报告。
6. **Playwright E2E**：模板创建/复制、项目创建、Start、AI 草稿、评审、Request changes、Reopen 影响确认、Reject/Retry、文件编辑锁、收件箱、记录文件；用 fake agent adapter 做稳定 UI 测试，最终验收跑真实 DSH 适配器。
7. **真实 DSH 验收**：Requirements Development 从需求输入到 PRD、Technical Design、最终批准；检查项目内 `runtime/dsh` 会话文件与部署层隔离。

### 15.2 验收标准覆盖

| AC | 主要验证 |
|---|---|
| AC-01 | 模板库/编辑器/拖拽、字段校验、内置 Requirements Development 模板 |
| AC-02 | 创建项目复制 workflow、副本哈希、模板后续修改不影响项目 |
| AC-03 | 无 `runs/`；rework/round 行为；attempt 仅运行时 |
| AC-04 | not_run→Start→入口节点 running；AI 自动启动 |
| AC-05 | 四态、round、running phase、UI 文案 |
| AC-06 | round 规则、attempt 不增 round、跨节点加轮 |
| AC-07 | max_rounds、failed、Retry 覆盖、AI retries/timeout 配置 |
| AC-08 | AI 自动执行、工具输出、失败重试/耗尽 |
| AC-09 | 三种 pass_method；owner 兼评审/批准 |
| AC-10 | Approve/Request changes/Reject/Reopen/Retry 动作与转移 |
| AC-11 | AI 返工输入含当前产物、open 意见、prompt、声明输入 |
| AC-12 | 决策后记录文件 + 结构化事件；无版本 |
| AC-13 | 应用内/直接编辑、状态不变、passed 不自动重开、ai_drafting 锁 |
| AC-14 | 无登录/用户/角色/评审人/通知界面与 API |
| AC-15 | workspace/progress/runtime/dsh 布局与部署层隔离 |
| AC-16 | English-first 文案/schema/路径 |
| AC-17 | 真实 DSH + 全链路验收；非纯前端 mock |
| AC-18 | 项目状态派生；Retry/Reopen 后恢复 |
| AC-19 | 无版本历史/Run/用户管理；UI 说明缺失能力 |
| AC-20 | Start 手动、Reopen 连带、ai_drafting 编辑锁、模板库位置 |

---

## 16. 实施阶段

1. **契约与骨架**：monorepo、contracts（schema/API/事件/错误码）、`AgentRuntime` SPI、fake agent adapter、fixture 项目/模板。UI 可用 fake API 先行。
2. **核心服务**：模板库与校验、项目创建/复制、ProjectActor、状态机全部动作、agent/comment/CR/events、文件 API、记录/收件箱/项目状态投影、journal/恢复。
3. **UI 主流程**：Projects、Project 图、Agent/Review、Files、Inbox，接真实 Service + fake agent adapter。
4. **DSH 适配器（首个适配器）**：实现 SPI；DSH worker profile/插件、进程与 JSON-RPC、launch patch/会话 root、attempt 材料与输出提交、超时终止、健康检查、Worker Tool API、恢复语义。
5. **模板编辑器与设置**：画布、校验反馈、Agent Profiles/Runtimes 管理及健康状态界面。
6. **验收与加固**：真实 DSH 端到端、崩溃/超时/并发测试、适配器 conformance、安全边界、AC 逐项校验。

UI 阶段可在契约冻结后与核心服务并行；最终交付必须同时包含真实 agent 适配器（v0.4 为 DSH）和 UI。

---

## 17. 风险与限制

| 风险 | 影响 | 缓解 |
|---|---|---|
| DSH 0.3.x 是 RC，协议/profile 可能变化 | DSH 适配失效 | 锁定测试版本、启动握手/插件协议版本校验、升级前跑集成测试；不把 DSH 内部日志当状态 |
| SDK 无 cancel/close | 超时必须杀进程 | 每 attempt 独立进程、超时后 token 失效、清理 staging、恢复重试 |
| DSH worker profile 被误扩展出 shell/工具 | 突破 I/O 边界 | 固定 profile 组合 + 工具 guard + 集成测试断言工具清单；部署制品版本化 |
| 新 agent 适配器不支持工具桥或隔离 sandbox | 无法满足 I/O/安全基线 | 强制 conformance 套件；不合格适配器禁用，不降低基线；文件型 agent 必须使用真实隔离 sandbox |
| 部署层修改 Agent Profile 绑定（如切换 runtime/模型） | 已有项目下次 attempt 行为变化 | 每次 attempt 记录解析结果（runtime/版本/profile/模型路由）并写入事件；模板 workflow 不变；如需项目级固定，见 §18 |
| 直接文件编辑与 AI 写入冲突 | 用户内容被覆盖 | ai_drafting 应用内编辑锁；staging 成功才提交；文档提示无版本/无合并 |
| Reopen/Request changes 连带重跑 | 多次 AI 成本与等待 | 预检展示影响、显式确认、全局并发限制 |
| 多中间节点的返工/轮次语义复杂 | 状态错误 | §6.7 统一失效/门控算法 + 表驱动测试；模板校验限制 rework 为 review 的祖先 |
| 无认证 | 本机其他进程可调用 | 只绑定 loopback、Origin 限制、Worker Tool API 单独 attempt token；明确不暴露网络 |
| 会话日志包含内容且体积大 | 隐私/备份体积/非预期“历史” | 文档说明非版本；用户/运维可自行清理；项目备份已知包含日志 |
| 多文件提交期间崩溃 | 部分 artifact 已写、状态未变 | 每个文件原子替换；恢复后重试 attempt；无版本时声明为可接受风险 |
| 全局并发 1 | 大项目等待 | 配置可调；按项目队列可观察排队状态；v0.4 以正确性优先 |

---

## 18. 需确认的边界语义（默认实现）

以下不是 PRD 的逐字规则，而是本方案为实现完整状态机采用的默认解释；建议按默认实现，除非产品另行确认。

1. **Request changes 的下游失效**：默认按 §6.7，失效 T 到 R 之间所有已 passed 的可达节点并让它们按依赖重新执行，避免旧内容 keep passed。若只接受“只重启目标节点”，则中间节点返工/评审语义需要另行定义，且可能出现陈旧通过。
2. **Reopen / 返工超过 max_rounds**：默认除显式 Retry 外都受 max_rounds 限制，超限节点 failed(max_rounds)，owner 可 Retry。若希望 Reopen 本身也像“人工明确继续”一样豁免上限，需要调整 §6.4。
3. **内置模板 Final Approval 的 rework 目标**：默认 `technical-design`，因此 Technical Review 会先按 §6.7 重新评审，再回到 Final Approval。若期望返回 `prd-draft`，只改模板 `rework` 即可，算法不变。
4. **review 节点配置 AI Worker 时的恢复行为**：默认每次进入新评审轮都会先自动起草（因其进入新的 running round），再等待 owner。如果希望返工后只在 owner 要求时由 AI 再起草，则需要新增显式动作（与“无 Generate 按钮”冲突，建议保持默认）。
5. **缺失输入的文件出现后**：默认自动解除 `waiting_for_human`（phase 变化，status 仍 running）并继续；不自动改变 passed/failed。若要求所有解锁都必须人工触发，需要新增显式控制。
6. **Agent Profile 绑定是否进项目**：默认 Agent Profile 到 runtime/模型的绑定属于部署层配置，不写入项目 workflow；已有项目的下一次 attempt 会使用当前绑定。若要求项目固定 runtime/模型以保证复现，需要在项目创建时快照 profile 解析结果或允许模板显式覆盖（会牺牲“不重建项目即切换 agent”的能力）。
