# Agent 对话与受控操作 — v0.8（MVP，已实现）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项目 | 内容 |
|---|---|
| 版本 | v0.8（增量，基于 v0.7） |
| 日期 | 2026-12-21 |
| 状态 | MVP 已实现 |
| 基线 | `README.md`、`docs/PRINCIPLES.md`、`docs/PRODUCT-VISION.md`、现有 DSH / Codex 适配器 |
| 适用范围 | 应用级 Agent 对话；修改 Skill / Agent / Workflow / Blueprint 库；操作 Project |

> v0.9 更新：项目恢复动作已统一为 `retry`，并新增工作流协调者。旧的
> `request-changes`、`reopen`、`rework`、`brook_impact` 已删除。当前工具与动作以
> [`PRD-Coordinator-Retry-v0.9.md`](PRD-Coordinator-Retry-v0.9.md) 和 `README.md` 为准。

## 0. 摘要

Brook 的产品初衷是辅助企业沉淀已有经验，再让工作流和多 Agent 直接完成工作。
v0.4–v0.7 已经提供了可复用的 Skill / Agent / Workflow / Blueprint、工作流状态机、人工门禁、
Agent 问答和多机 worker 执行；v0.8 的 Agent 对话把这个闭环变成 owner 可以直接委派工作的
入口：Agent 不只是回答问题，而是在受控工具桥内维护经验库、创建和操作项目、执行 owner
动作。执行仍由工作流、ProjectActor 和状态机负责，Agent 不能绕过它们。当前产品定位见
`docs/PRODUCT-VISION.md`。

全局壳层的左侧会话栏在所有页面常驻，允许 owner 新建会话并进入任意会话；会话页允许 owner
通过自然语言修改作者库和操作项目，右侧可收起的 Sidebar 展示该会话关联的项目（Related
projects）。新会话不再每次弹窗选择：runtime（DSH、Codex 或配置好的其他支持对话的
runtime）以及可选的 model、provider、reasoning effort 由 **Settings → Assistant conversation
defaults** 统一配置（`config.yaml` 的 `assistant` 段），点 **New conversation** 直接用这套默认值创建会话。
会话栏随 app shell 常驻，切换页面不会卸载，因此可以在任何页面回到或新建会话。会话上下文由运行时的
原生 SDK session 保存和恢复，Brook 只保存：

1. `conversation.yaml`：runtime/model 路由和 SDK session 指针；
2. `messages.jsonl`：仅用于 UI 展示的 user / assistant 最终消息。

Brook 不保存 turn 文件、工具调用记录、工具结果或额外的操作审计日志。当前进行中的 turn 只在
服务进程内存里；重启后进行中的 turn 不会恢复。工具调用统一通过 Brook MCP 工具桥执行，
写入仍然经过 `ProductService` 的校验、revision、ProjectActor 和 journal；Agent 默认没有
通用 shell，也不能直接写 `progress/`、`config.yaml`、凭据或项目冻结快照（除非 owner 在
Context 中配置了可写 accessible paths，见 §4.3）。

**确认策略（MVP）：** 没有服务端挂起的确认 UI。/删除/项目状态动作等由内置操作 skill 要求
Agent 在对话中先向 owner 确认，但这是模型指令，不是强制闸门。服务端仍然强制执行校验、
revision 冲突、impact token 和状态机前置条件。

## 1. 目标与非目标

### 目标

- 新建会话；会话列表可以从磁盘恢复；消息显示不因刷新或进程重启丢失。
- 新建会话时复用 `agentRuntimes` 配置，只使用声明了 `conversation: true` 的 runtime；
  Settings 里的 Assistant 默认值决定新会话的 runtime / model / provider / reasoning effort。
- Agent 能读取/校验/创建/修改/复制/删除 Skill、Agent、Workflow、Blueprint。
- Agent 能查看项目快照、创建项目、执行 owner 动作、读写项目工作区文件、管理评论。
- 所有持久内容都是可读文件；模型上下文不依赖 Brook 重放消息文件。

### 非目标

- 多用户、远程访问、权限角色、多人协作。
- 服务端强制审批 UI；turn 文件、工具调用审计、撤销/回滚、文件版本历史。
- 修改 `config.yaml` / `.env` / 凭据 / 应用数据目录 / `progress/` / 项目冻结快照。
- 对话中切换 runtime 或 model（换会话即可），或恢复一个被外部删除的 SDK session。
- 默认不开放通用 shell 或任意路径文件访问；只有 owner 在 Context 中配置了可写
  accessible paths 时，允许的目录才启用原生文件/shell 工具写入。

## 2. 用户可见行为

- 取消主导航 **Agent** tab。全局壳层改为三栏布局：左侧常驻会话栏（品牌、New conversation、
  会话搜索、会话列表、左下角 More 导航面板），中间为当前路由内容（会话路由下为会话面板），
  右侧为可收起的 Sidebar（仅会话路由，展示 Related projects）。原顶栏除 Conversations 外的
  入口与 Settings 收进左下角 More 面板（Workspace / Library / System 三组）；旧的 `/agent`、
  `/agent/:conversationId` 书签重定向到 `/conversations`、`/conversations/:conversationId`。
  本行为由 v0.12 布局重构（左会话栏 + 中会话 + 右可收起侧栏）取代，详见该 PRD。
- **New** 直接用 **Settings → Assistant conversation defaults** 里配置的 runtime、model
  （以及可选的 Provider / Reasoning effort）创建并打开新会话，不再弹窗选择；runtime 留空时
  按 DSH → Codex → 其他 → 模拟 runtime 的顺序取第一个可用的对话 runtime，model 留空时用
  runtime 自己的默认模型。runtime/model 在会话创建后固定。默认值存于 `config.yaml` 的
  `assistant` 段，通过 `GET/PUT /api/assistant-settings` 读写。
- 左侧会话列表显示派生标题（首条 user 消息）、相对时间、运行中徽标与绑定目标，并提供
  New conversation 入口。
- 发送消息后立即显示 user 消息和“Agent is working…”；会话面板在 `running` 时轮询详情并用
  全局 SSE 的 `conversation.changed` 事件刷新。不显示或保存工具轨迹。
- 打开任一会话（点击会话列表、直接访问 `/conversations/:conversationId` 或在新会话里发出
  首条消息后）时，消息区直接停在**最新**的一条消息，不做滚动动画，也不会先闪出最早的一条。
  会话打开期间到达的新消息与“Agent is working…”只在用户仍停留在底部时跟随滚动；用户向上
  翻看历史时不会被拉回底部。
- 输入框禁用至 turn 完成；**Stop** 调用取消接口。刷新页面时如果服务进程仍在，可以继续看到
  running 状态；服务进程重启后，未回复的最后一条 user 消息会被标记为 **unanswered**。
- 失败消息（runtime 不可用、session 丢失、provider 错误等）只在本进程内存中显示。重启后
  这些错误不保留；最后一条未回答的 user 消息仍会显示通用提示。
- “New conversation” 不会复制旧会话上下文。新会话需要重新说明目标；Agent 会重新读取文件。
- Agent 会先对照现有 Workflow / Blueprint 检查 owner 的目标，即使 owner 没有明确要求也
  可以主动推荐最合适的一个，说明覆盖该需求的 Agent 或步骤，并询问是否创建/启动项目；
  没有合适项时才组装新工作流。推荐前必须读取对象，不能只凭名称判断。

## 3. 文件布局

所有新增内容在应用级数据目录中，不改变项目 `workspace/` 或 `progress/`：

```text
<app-data>/
  agent-skills/
    brook-core.md
    brook-author-skill.md
    brook-author-agent.md
    brook-author-workflow.md
    brook-author-blueprint.md
    brook-operate-project.md
  conversations/
    conv-<16 hex>/
      conversation.yaml
      messages.jsonl
      workspace/                # 空 scratch 目录，SDK 的 cwd
      runtime/
        patches/<turn>.patch.yml  # DSH 每个 turn 的 sessions/MCP patch，无秘密值
        dsh/sessions/...          # DSH 原生会话文件（由 DSH 自己写）
```

### `conversation.yaml`

```yaml
schema: agent-conversation/v1
id: conv-...
runtime: dsh
session_ref: session-...    # SDK 会话指针；缺失时下一轮会新建 SDK session
model: ...                  # 可选
provider: ...               # 可选
reasoning_effort: ...       # 可选
project_id: ...             # 可选 UI 上下文，不是权限范围
created_at: ...
updated_at: ...
```

- `session_ref` 由 SDK 返回，用于 `DeepSeekHarness.resumeSession` / `Codex.resumeThread`。
  Agent 拿到新 id 时，管理器通过串行 metadata 更新立即写入，不等整轮结束。
- 不保存凭据、token 或系统提示。credential 仍来自 runtime 配置 / DSH 凭据文件 / 环境变量。

### `messages.jsonl`

```json
{"role":"user","text":"...","at":"..."}
{"role":"assistant","text":"...","at":"..."}
```

只追加最终 user / assistant 文本。**它只是 UI 展示镜像，不会作为下一轮 prompt 重放给模型。**
流式 delta、错误、工具调用和工具结果都不写这个文件，也没有单独的事件/turn 文件。

### 恢复与中断

- `conversation.yaml` 和 `messages.jsonl` 是会话在磁盘上的全部内容。
- 启动时不扫描中断 turn（因为没有持久 turn）；没有回复的 user 消息由前端从消息末端推导提示。
- 会话同时最多一个 active turn（内存锁）；再次发送返回 409。服务重启后内存锁自然消失。
- 新 session 的 `session_ref` 在最坏情况下可能在拿到前丢失（极短窗口）；下一轮会新建 SDK
  session，不从消息文件伪造上下文。

## 4. 运行时

### 4.1 Conversation SPI

`packages/agent-runtime/src/conversation.ts` 定义了与 attempt 无关的平行接口：

```ts
interface ConversationTurnRequest {
  conversationId: string;
  turnId: string;
  profile: ResolvedAgentProfile; // runtime 配置 + 会话固定的 model/provider/effort
  prompt: string;
  systemPrompt: string;
  sessionRef?: string;
  workspaceDir: string;
  runtimeDir: string;
  tools: ConversationToolServer;
}

interface ConversationTurnHost {
  signal: AbortSignal;
  setSessionRef(ref: string): void;
}

type ConversationTurnResult =
  | { status: 'succeeded'; text: string; sessionRef?: string }
  | { status: 'failed'; code: string; message: string; sessionRef?: string }
  | { status: 'aborted'; message?: string; sessionRef?: string };
```

`AgentRuntime.startConversationTurn?` 是可选方法；`capabilities.conversation === true` 的
runtime 出现在新会话选择器。Fake、DSH、Codex 都实现了它。`start()`/`AttemptRequest` 不变。

### 4.2 每个 turn 的状态

`ConversationManager`（`apps/server/src/conversations.ts`）每个 turn：

1. 先把 user 消息追加到 `messages.jsonl`，写 `updated_at`，设内存 active turn，返回 202。
2. 新建 `workspace/`、`runtime/` 目录，构造 system prompt 和 turn 工具环境。
3. 调 `runtime.startConversationTurn`；新会话调 `host.setSessionRef`，并尽快持久化。
4. 成功时仅追加最终 assistant 文本到 `messages.jsonl`；error / aborted 记入进程内
   `lastErrors`，不写消息文件。
5. 清除内存 active turn，广播 `conversation.changed`。

消息与 metadata 用 `appendLinesFsync` / 原子替换先落盘再发 SSE。当前对话、running 状态和
错误不是真源文件，但只是明确标注的临时 UI 状态；所有跨重启保留的状态都是文件。

### 4.3 DSH

- 新增 `chatProfile` 配置（默认 `brook-agent`）；自动创建基于 `dsh-sdk-minimal` 的 profile。
- **未配置任何 accessible path（默认）**：禁用 persistent bash / pwsh；关闭 `tool-fs` 的
  read/readImage/write/edit；sandbox 设成 read-only；credentials-local 从部署 DSH home
  读取凭据（与 worker profile 同样方式）。
- **只配置了只读 accessible paths**：禁用 persistent bash / pwsh；`tool-fs` 仅开启
  read/readImage，关闭 write/edit；sandbox 设成 read-only；禁用 `dsh-fs-local` 并插入
  `@deepseek-ai/dsh-fs-sandbox`。此时 Assistant 可以读取文件，但不能写入或执行 shell。
- **配置了可写的 Context accessible paths**：owner 在 Context 中提供一组已存在的绝对目录
  （不允许 symlink，read/write 标记）。每个 turn 会按当前 `context.paths` 重写 managed
  profile，并：
  - 启用 `tool-fs` 的 read/readImage/write/edit 与平台对应的 persistent bash/pwsh；
  - 禁用 `dsh-fs-local` 并插入 `@deepseek-ai/dsh-fs-sandbox`；
  - 设 sandbox `mode: workspace-write`，`additionalWritableRoots` 为这些目录的物理绝对路径；
  - 写入只允许会话 workspace、这些目录和 OS temp；其它路径保持只读；**DSH 的
    sandbox 不限制读取**，所以启用文件工具后模型能读取 OS 用户可读的任意文件。这个限制
    必须在 UI/文档里明确，不能声称它是“仅这些目录可读”。
  - 没有 read/write 路径但仍有只读路径时，下一 turn 回到只读文件工具；没有任何
    accessible path 后回到无文件/shell 工具的 read-only profile。
- 每个 turn 写一个 `runtime/patches/<turnId>.patch.yml`：sessions 根放到该会话 runtime 下；
  `@deepseek-ai/dsh-mcp-client` 用 stdio 连接共享工具进程，`serverName: brook`，env 用
  `!!js process.env.BROOK_*` 引用；token 不写进 patch。
- 使用 `DeepSeekHarness.session()` + `client.prompt` + `session/wait`；续聊用
  `client.resumeSession(sessionRef)` 后再 prompt。`DSH_SYSTEM_PROMPT` 环境变量传操作说明。
- 订阅 session-tree notification，取最后的 `assistant/message` 文本；识别 `turn/end` 的
  error reason 并返回 `agent_error`，而不是静默成功。
- 捕获 AbortSignal 并关闭 harness；取消/恢复失败会分 `aborted` / `session_missing`。

### 4.4 Codex

- `Codex.startThread` / `Codex.resumeThread(id)`，`thread.runStreamed()` 消费事件：
  `thread.started` 存指针、`item.completed` 的 `agent_message` 取文本、`turn.failed` / error
  记为失败。
- 会话 thread 的 cwd 是空的 `conversations/<id>/workspace`，`sandboxMode: 'read-only'`、
  `approvalPolicy: 'never'`、网络关闭；同时通过 `features.shell_tool=false` 和
  `features.unified_exec=false` 尽量移除内置 shell 工具。
- 合并已有 `config.mcp_servers`，增加 `brook` MCP server（env_vars 白名单列出 BROOK_ 键），
  thread 首次输入增加操作说明；续聊只发用户原文，上下文由已恢复的 thread 保持。
- Codex 的原生 thread 保存在其运行时的 `CODEX_HOME` 下；Brook 真源仍是会话指针 +
  `messages.jsonl`。

## 5. Brook 工具桥

`apps/server/conversation-mcp.mjs` 是一个最小 stdio MCP bridge，不含业务逻辑：
`tools/list` (GET) 和 `tools/call` (POST) 转发到：

```text
GET  /internal/conversations/:id/tools
POST /internal/conversations/:id/tool   { turnId, tool, args }
```

鉴权：每个 active turn 的内存版随机 token（Bearer）+ `X-Agent-Protocol-Version`；校验
conversation 当前确有 active turn，且请求 turnId 与 active id 相同，token 用时间安全比较。
token 只在子进程 env / 内存中，不写会话文件，不写工具/消息日志。

`apps/server/src/conversation-tools.ts` 通过 `ProductService` 执行工具。工具是通用分组接口，
不是另一个旁路数据层：

| 工具 | 用途 |
|---|---|
| `brook_overview` | runtime 列表、对象计数、库与项目摘要、内置操作 skill 索引 |
| `brook_list` / `brook_get` | 读 `skills` / `agents` / `workflows` / `blueprints` / `projects` |
| `brook_validate` | 用 Service 规则校验完整草稿 |
| `brook_create` / `brook_update` / `brook_duplicate` / `brook_delete` | 库增删改查；`update` 必填读取时的 revision |
| `brook_agent_skills` / `brook_load_skill` | 列出/读取内置操作指南 |
| `brook_create_project` | 从 workflowId 或 blueprintId 创建项目，不自动 start |
| `brook_project_action` | start / submit / approve / request-changes / reject / retry / stop-agent / cancel-waiting / answer-question / reopen / rework |
| `brook_impact` | 取 reopen / rework 的影响预览与 impactToken |
| `brook_comment` | 评论、解决或重新打开评论 |
| `brook_file_list` / `brook_file_read` / `brook_file_write` | 经 `ProjectFiles` 访问项目 workspace；不推进节点状态 |

Revision 语义（沿用现有 Service）：

- 库 update/delete 用 `brook_get` 返回的 revision。
- 项目 `start` 用项目 snapshot 的 `project.revision`。
- 所有 agent 动作（submit/approve/retry/reopen/rework 等）用 `agents[agentId].revision`，不是
  项目 revision。`brook_get` 项目会返回 `agents` map（含每个 agent 的 revision）。
- 409 / revision_conflict / 失效 impactToken 直接返回给模型；Agent 必须重新读取再计划。
- 工具不提供 `config.yaml`、凭据、应用数据目录、`progress/` 或任意 shell；文件工具只走
  `ProjectFiles`，`records/` 仍只读且输出锁定规则仍由 Service 执行。

## 6. 内置操作 Skill

这 6 份是 **operator skills**，不是 Agent 级 Skill 库。它们写入
`<app-data>/agent-skills/*.md`，由 `brook_agent_skills` / `brook_load_skill` 按需读取；既
不会出现在 Agent 的 Skill 选择器里，也不进入节点的 skill 快照。完整文本在
`apps/server/src/conversation-skills.ts`：

| Skill | 内容 |
|---|---|
| `brook-core` | Context 会话范围、核心约束、先读后写、完整对象、validate→update、revision 规则、禁止直接写文件/凭据/progress、处理 409 |
| `brook-author-skill` | Skill 字段、纯指令限制、引用删除保护、已有项目快照 |
| `brook-author-agent` | 单自动化模式、inputs 与描述、string_params 文件与描述、AI runtime/skill/ask_user_level、校验 |
| `brook-author-workflow` | 引用 agent id、DAG、节点 I/O 由节点声明、validate、已有项目不受影响 |
| `brook-author-blueprint` | segment 引用 workflow id、handoff/rework、validate |
| `brook-operate-project` | 查快照、正确的 revision 选择、impact flow、状态动作、评论、文件、快照不可变 |

System prompt 始终注入 Context 提示词作为会话功能与范围、会话的两个核心功能（维护 Brook 资产；优先推荐合适的现有 Workflow/Blueprint，否则分析已有 Agent/Skill 并为用户需求组装或复用工作流，以及主动推荐合适工作流的规则）、`brook-core` 和其余 skill 的简短索引；模型在编辑前调用
`brook_load_skill`。skill 文本是给模型的操作方法，**不是安全执行机制**；安全边界由工具白名单、
Service 校验、revision、actor/journal 和内部 API 鉴权承担。

## 7. API

```text
GET    /api/conversations                  → { conversations: ConversationSummary[] }
POST   /api/conversations                  → { runtime?, model?, provider?, reasoning_effort?, project_id? }
GET    /api/conversations/:id              → ConversationDetail
POST   /api/conversations/:id/messages     → 202 { ok, turnId }
POST   /api/conversations/:id/cancel       → { cancelled: boolean }
GET    /api/assistant-settings             → { runtime, model, provider, reasoningEffort }
PUT    /api/assistant-settings             → { runtime?, model?, provider?, reasoningEffort? }
```

`ConversationDetail` = 会话元数据 + `messages` + `running` +（进程内）`error` + `unanswered`。
runtime/model 等输入用 zod 校验；409 表示同一会话已有 active turn。全局 SSE 增加
`conversation.changed`（带 `conversationId`）和 `assistant.changed`，现有前端全局流只把它们当作失效提示。

`POST /api/conversations` 省略 `runtime` 时使用 Settings 的 Assistant 默认值；省略
model/provider/reasoning effort 时，如果会话运行在配置的默认 runtime 上就继承对应默认值，
显式指定其他 runtime 时不继承默认 model。`PUT /api/assistant-settings` 只更新传入的字段并写回
`config.yaml` 的 `assistant` 段；非对话 runtime 或未知 runtime 返回 400。

没有持久 turn / event API；没有对话删除、重命名或 runtime 切换 API。

## 8. 安全、恢复和已知边界

- **DSH 默认无文件/shell 工具**；配置只读 accessible paths 时仅启用只读 `tool-fs`，配置
  可写 accessible paths 时才启用 `tool-fs` + persistent shell。写入由 `dsh-fs-sandbox` +
  workspace-write + additionalWritableRoots 限定在允许目录、会话 workspace 和 OS temp；
  读取不受 DSH sandbox 限制。Codex 使用空 cwd + read-only sandbox + shell feature
  disabled，并把共享 Context paths 作为只读 additional directories；但仍加载用户的
  `CODEX_HOME` 配置/plugins/MCP，不能当作同等隔离环境。
- **不破坏项目边界**：`progress/`、冻结的 workflow/skill 快照不可由 Agent 写；项目动作必须
  符合状态机前置条件，仍由 ProjectActor 串行写并留 journal/events。
- **并发**：同一会话单 active turn；库/节点 revision 与 project actor 依旧防止 UI / Agent
  并发覆盖。服务端不自动用新 revision 重试 Agent 的旧计划。
- **不把消息当上下文**：`messages.jsonl` 只是 UI mirror。SDK session 找不到时返回 failed，
  不清空旧消息、不自动重拼 prompt。
- **重启**：active turn 丢失；未回答的 user 消息由 UI 显示通用提示；下一次发送尝试恢复 SDK
  session，`session_missing` 时提示新建会话。
- **Stop 边界**：取消后立刻拒绝新的工具调用；一个已经进入 Service 的工具操作仍可能完成并原子落盘，无法回滚。
- **已知 MVP 限制**：没有服务端强制确认、工具调用审计或撤销；会话没有删除/重命名；Codex
  session 文件的位置由运行时的 `CODEX_HOME` 决定；真实 provider 需要有效凭据，测试里的
  DSH/Codex 适配器行为由 stub CLI 覆盖。

## 9. 实现与测试位置

- `packages/contracts/src/conversation.ts` — 会话与消息 schema。
- `packages/agent-runtime/src/conversation.ts` — Conversation SPI。
- `packages/adapters/dsh/src/runtime.ts` / `profile.ts` — DSH chat profile、会话 turn 与
  共享 Context 可写路径的 fs-sandbox/additionalWritableRoots 配置。
- `packages/adapters/codex/src/runtime.ts` — Codex thread、MCP config、shell 限制。
- `packages/adapters/fake/src/index.ts` — 测试用会话 runtime。
- `apps/server/src/conversations.ts` — 文件存储、turn 生命周期、token 鉴权。
- `apps/server/src/conversation-tools.ts` — Brook 工具定义与执行。
- `apps/server/src/conversation-mcp.mjs` — 共享 stdio MCP bridge。
- `apps/server/src/conversation-skills.ts` — 6 份 operator skills 与种子。
- `apps/web/src/pages/conversations/ConversationList.tsx` — 左侧常驻会话栏里的会话列表
  （新建、搜索、时间分组）。
- `apps/web/src/pages/conversations/ConversationPanel.tsx` — 会话面板（消息 / 停止 / 轮询 / 输入区）。
- `apps/web/src/pages/conversations/ConversationMessages.tsx` — 消息区（Markdown 渲染与打开会话
  即定位到最新一条消息的滚动行为）。
- `apps/web/src/shell/AppShell.tsx` — 三栏 app shell（左会话栏、中路由内容、右可收起 Sidebar、
  窄屏抽屉与 More 导航面板）。
- `apps/web/src/App.tsx` — 路由表与 layout route；挂载 AppShell。

测试覆盖：

- `apps/server/test/conversations.test.ts` — 新建/发送/隔离/409/取消/重启磁盘恢复/内部工具鉴权/
  Skill 更新、项目创建+start、文件读写。
- `apps/server/test/conversation-mcp.test.ts` — stdio MCP 到内部 HTTP 的 tools/call 转发。
- `packages/adapters/dsh/test/adapter.test.ts` — 受限 chat profile、MCP patch 无 token 泄漏、
  新会话与 resume、turn/end error 映射，以及共享 Context 可写路径触发 fs-sandbox/
  workspace-write/additionalWritableRoots 与无效路径拒绝。
- `packages/adapters/codex/test/adapter.test.ts` — 新线程/恢复线程、read-only/禁 shell 配置、
  MCP env_vars、操作说明只在首轮输入。
- `e2e/conversations.spec.ts` — 会话中心端到端：打开/切换会话后消息区位于最新一条（底部），
  上翻历史保持不动。
