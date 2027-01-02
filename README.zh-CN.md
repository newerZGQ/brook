# Brook

[![Node >=24.22.3](https://img.shields.io/badge/node-%3E%3D24.22.3-5FA04E?logo=nodedotjs&logoColor=white)](package.json)
[![pnpm 12.29.0](https://img.shields.io/badge/pnpm-12.29.0-F69220?logo=pnpm&logoColor=white)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Docs: GitHub Pages](https://img.shields.io/badge/docs-newerzgq.github.io%2Fbrook-2f6feb?logo=github&logoColor=white)](https://newerzgq.github.io/brook/)

[English](./README.md) · **简体中文**

Brook 是一个本地、单 owner 的执行系统：把企业已有的经验固化成可复用、可阅读的**资产**——Skill、
MCP server、Agent、Workflow 与 Blueprint——再让工作流和多个 AI agent 真正把活干出来。它不是单次
对话的聊天助手：项目会把这些资产编译成一份冻结的工作流，并交由 AI agent、确定性脚本、文件转运与
可追责的人工门禁推进数天乃至数周。

## 系统总览

```mermaid
flowchart TB
  web["apps/web<br/>React + Vite SPA"]
  subgraph server["apps/server"]
    api["Fastify API + SSE"]
    roles["coordinator / worker roles"]
  end
  core["packages/core<br/>ProjectActor, journal, projections<br/>scheduler, workers, triggers"]
  contracts["packages/contracts<br/>Zod schemas"]
  spi["packages/agent-runtime<br/>Agent Runtime SPI"]
  kit["packages/agent-adapter-kit"]
  fake["packages/adapters/fake<br/>id = 'fake'"]
  dsh["packages/adapters/dsh<br/>id = 'dsh' + dsh-worker-plugin"]
  codex["packages/adapters/codex<br/>id = 'codex'"]
  deploy["deploy/<br/>runtime bindings, local run"]
  docs["docs/ + docs-site/<br/>documentation sources"]

  web -->|"HTTP / SSE"| api
  api --> core
  roles --> core
  core --> contracts
  core --> spi
  spi --> fake
  spi --> dsh
  spi --> codex
  dsh --> kit
  codex --> kit
  deploy -.->|"binds runtime profiles"| dsh
```

文字版：`apps/web` 的浏览器 SPA 通过 HTTP/SSE 访问 `apps/server`，由它驱动 `packages/core`
（ProjectActor、journal、projections、scheduler、workers、triggers）。`core` 依赖
`packages/contracts`（Zod schema）与 `packages/agent-runtime` 中的 Agent Runtime SPI；该 SPI 由
`packages/adapters/fake`、`…/dsh`（外加 `…/dsh-worker-plugin`）与 `…/codex` 实现，它们共享
`packages/agent-adapter-kit`。`deploy/` 绑定 runtime profile；`docs/` 与 `docs-site/` 存放文档源。

## 核心特性

- **资产库。** Skill 存指令，MCP server 存外部工具连接（stdio / Streamable HTTP，按 Agent 显式
  授权工具），Agent 存一个步骤的输入、输出、字符串参数、prompt、自动化、runtime、模型、限制与
  worker，Workflow 存 agent 引用、边、一个 coordinator 与可选循环，Blueprint 把多个 workflow 组合成
  一个可复用的项目流程。资产按 id 引用，从不复制。
- **项目即冻结快照。** 创建项目时把引用的资产编译成一份 `progress/workflow.yaml` 以及带哈希记录的
  skill 与 MCP 快照。库的修改只影响之后创建的项目；已有项目保留自己的冻结副本并保持可审计。
- **通过方式与自动化。** 每个 Agent 声明 `pass_method`（`owner_submit`、`ai_ready` 或 `review`），并可
  携带 AI、TypeScript 脚本、push 或 pull 自动化；详见下方"Agent：状态、阶段与自动化"中的表格。
- **人工门禁仍是人工。** Owner submit 与 review 门禁把批准权留在人；AI Agent 也可以通过
  `ask_user_level` 向 owner 提出有界的自由文本问题，等待期间 attempt 超时暂停。问题、回答与评审意见
  都保存在项目文件里。
- **为恢复而设计。** 一次手动 `retry(agentId, note?)` 会重置该 agent 以及所有已运行的可达下游。每个
  workflow 的 coordinator 在 agent 失败时自动运行，在 per-agent 预算内决定 `retry`、`noop` 或
  `proceed`（默认 `DEFAULT_COORDINATOR_MAX_CALLS = 3`，可被 `budget.max_calls` 覆盖）。没有静默的自动
  attempt 重试，也没有轮次上限；详见下方"Agent 生命周期与重试"。
- **多机 worker。** 自动化的 agent 可以派发到已注册的 worker；远程 attempt 的文件留在 worker 本地，
  需要时由转运 agent 搬运。
- **Agent 会话。** 内置的对话助手通过 Brook 工具编写与修改资产库、操作项目，遵循与 UI 相同的校验与
  状态机。
- **需要 owner 关注的事集中在一处。** Inbox 列出所有需要 owner 处理的事项；可选的外部通知（默认
  关闭，例如 QQ 邮箱）发送带深链的单向提醒，指回 Brook。
- **触发器。** 排期（cron + 时区）或 GitHub 事件可以触发 Workflow 或 Blueprint，通过与手动启动相同
  的路径创建并启动项目。
- **一个部署，多个隔离工作区。** 每个工作区拥有自己的配置、资产库、项目、会话与 runtime profile。

## 资产

资产按 id 引用，从不复制。

| 资产 | 承载内容 | 关键字段 | Schema |
|---|---|---|---|
| Skill | 供 AI agent 使用的可复用指令 | `name`、`instructions`、`revision`、`description` | `skill/v1`（`packages/contracts/src/skill.ts`） |
| MCP server | 到外部工具服务器的连接 | `transport`（`stdio` / `streamable-http`）、`command` / `args` / `env`、`url` / `headers`、`revision` | `mcp-server/v1`（`packages/contracts/src/mcp.ts`） |
| Agent | 一个步骤的可复用配置 | `pass_method`、`inputs`、`outputs`、`string_params`、`ai`、`script`、`push`、`pull`、`worker` | `agent/v1`（`packages/contracts/src/workflow.ts`） |
| Workflow | 引用 Agent 并连成 DAG | `agents`、`edges`、`coordinator`、`loop`、`worker` | `workflow-definition/v2`（`packages/contracts/src/workflow.ts`） |
| Blueprint | 组合多个 workflow 段 | `segments`、`handoffs` | `blueprint/v2`（`packages/contracts/src/blueprint.ts`） |

Workflow 库条目把 `agents` 存为 Agent id 列表（`workflowLibraryEntrySchema`）。解析条目时会把
Agent 定义内联为项目内 workflow（`workflowDefinitionSchema`），它的 schema 是
`workflow-definition/v1`。

`Context` **不是**资产库中的条目：它是实例级的单一视图（`contextViewSchema`，`schema: 'context/v2'`，
`packages/contracts/src/context.ts`），承载实例 prompt、可访问路径与应用数据目录。

### 应用已批准的资产提案（dry-run / apply）

库资产改动提案（`asset-patches.json`）由 owner 显式应用到工作区库。命令行入口默认只做只读
dry-run，打印每条提案的当前 / 基准 revision、是否可应用与字段级变化摘要，不写任何文件。确认后
带上 `apply` 子命令与提案编号才会写入：写入复用库的 schema 校验、revision 守卫与原子写，写入前
备份目标文件，并向工作区的 `asset-proposals/applied.jsonl` 追加应用记录。

```sh
# 只读预览：显示每条提案的差异与是否可应用
pnpm proposals:apply dry-run --patch-source /path/to/asset-patches.json --app-data ./app-data --workspace ws_default

# 显式应用选定提案；不带 apply 时始终是 dry-run
pnpm proposals:apply apply --patch-source /path/to/asset-patches.json --app-data ./app-data --workspace ws_default --prop PROP-1
```

## Agent：状态、阶段与自动化

| 状态 | 含义 | 离开该状态的条件 |
|---|---|---|
| `not_run` | 本轮中该 agent 尚未运行 | owner 启动或重试到达它（`running`） |
| `running` | attempt 或等待进行中，带 `phase` | 步骤通过（`passed`）、失败（`failed`），或项目被暂停（`paused`） |
| `paused` | 项目被暂停；被暂停的 agent **不是**失败（`agentPausedInfoSchema`） | 项目恢复（`running`，同一轮次） |
| `passed` | 步骤被接受 | `retry(agentId, note?)` 将其重置为 `not_run` |
| `failed` | 步骤失败，带 `failure_reason`（`rejected`、`aborted_by_owner`、`dispatch_cancelled`、`missing_inputs`、`missing_outputs`、`agent_failed`、`loop_stopped`） | `retry(agentId, note?)` 将其重置为 `not_run` |

`running` 时，`phase` 取 `agentPhaseSchema` 的取值——`ai_drafting`（AI drafting）、
`waiting_for_worker`（Waiting for worker）、`awaiting_answer`（Awaiting answer）、`human_work`
（Human work）、`awaiting_review`（Awaiting review）、`awaiting_gate`（Awaiting coordinator）——
展示名来自 `phaseLabels`。`round` 是独立的执行计数（`agentStateSchema.round`）；编辑文件从不 pass、
fail 或 retry 一个 agent。

| `pass_method` | 含义 | 自动化要求 |
|---|---|---|
| `owner_submit` | 由 owner 提交该步骤 | 不需要自动化规格 |
| `ai_ready` | AI、脚本或转运自动化让该步骤就绪 | **至少需要一个** `ai` / `script` / `push` / `pull`（否则校验错误 `ai_ready_without_ai`，`packages/core/src/workflow.ts`） |
| `review` | 由 owner 评审并批准 | 不需要自动化规格 |

| 自动化规格 | 由谁运行 | 关键字段 | 约束 |
|---|---|---|---|
| `ai` | 已注册的 agent runtime（`ai.agent` 即 runtime id） | `agent`、`model`、`provider`、`prompt`、`timeout_seconds`、`ask_user_level` | 超时默认 `DEFAULT_AI_TIMEOUT_SECONDS = 1800` |
| `script` | 确定性脚本 | `scriptSpecSchema`（`language: 'typescript'`） | — |
| `push` | 把文件从 worker 复制到 coordinator 路径 | `transferSpecSchema`（`source`、`target`） | **必须**使用 `pass_method: ai_ready`（错误 `transfer_pass_method`） |
| `pull` | 把文件从 coordinator 复制到 worker | 同上 | 同上；文件/目录不匹配报 `transfer_kind_mismatch` |

coordinator 的行为是预算制：`DEFAULT_COORDINATOR_MAX_CALLS = 3`，可由
`coordinatorSpecSchema.budget.max_calls`（`coordinatorBudgetSchema`）覆盖；决策为 `retry`、`noop` 或
`proceed`（`coordinatorDecisionSchema`）。完成门禁另有 `DEFAULT_GATE_MAX_RETURNS = 3` /
`MAX_GATE_RETURNS = 20`（`coordinatorGateSchema`）。

## Agent 生命周期与重试

```mermaid
stateDiagram-v2
  [*] --> not_run
  not_run --> running: attempt starts
  running --> passed: round accepted
  running --> failed: failure_reason
  running --> paused: project paused
  paused --> running: project resumed
  passed --> not_run: retry(agentId, note?)
  failed --> not_run: retry(agentId, note?)
  not_run --> running: coordinator retry (calls < max_calls)
```

文字版：`agentStatusSchema` 有五个状态——`not_run`、`running`、`paused`、`passed`、`failed`。只有
`running` 带 `phase`（`agentPhaseSchema`：`ai_drafting`、`waiting_for_worker`、`awaiting_answer`、
`human_work`、`awaiting_review`、`awaiting_gate`）；`round` 统计执行次数，与状态相互独立。`paused`
表示项目被暂停——被暂停的 agent 不是失败。`retry(agentId, note?)` 会把目标及所有已运行的可达下游重置为
`not_run`；`note` 只传入目标的下一次 attempt。agent 失败时，workflow 的 coordinator 会在预算内
（`DEFAULT_COORDINATOR_MAX_CALLS = 3`，可被 `budget.max_calls` 覆盖）决定 `retry` / `noop` /
`proceed`，按触发 agent 计数，并在 agent 通过或 owner 重试时重置。

## 运行时

| Runtime id | 包 | attempt 在哪里运行 | 凭证 |
|---|---|---|---|
| `fake` | `@brook/adapter-fake` | 在 coordinator 进程内，确定性 | 无——内置工作流开箱即用它跑通 |
| `dsh` | `@brook/adapter-dsh`（+ `@brook/dsh-worker-plugin`） | 通过 `@deepseek-ai/dsh-sdk-client` 驱动 DeepSeek Harness，使用 `workflow-worker` profile | 部署层 `DSH_HOME/.credentials.yaml`（`DEEPSEEK_API_KEY` 等） |
| `codex` | `@brook/adapter-codex` | 通过 `@openai/codex-sdk` 的 Codex SDK 线程 | `CODEX_HOME`、`CODEX_API_KEY` / `OPENAI_API_KEY` |

`packages/adapters/dsh-worker-plugin` 是 DSH worker 插件，不是 runtime。runtime 凭证与端点在
**Settings**（`<app-data>/config.yaml`）中编辑，从不写进项目。

## 架构

```mermaid
flowchart LR
  lib["library assets<br/>Skill · MCP server · Agent · Workflow · Blueprint"]
  compile["project creation compiles the referenced assets"]
  wf["progress/workflow.yaml"]
  skillSnap["skill snapshots<br/>projectSkillSnapshotSchema"]
  mcpSnap["MCP snapshots<br/>projectMcpSnapshotSchema"]
  later["later library edits"]
  future["future projects only"]
  lib --> compile
  compile --> wf
  compile --> skillSnap
  compile --> mcpSnap
  later --> future
```

文字版：创建项目时会把引用的资产编译成一份 `progress/workflow.yaml`，以及带哈希记录的 skill 与 MCP
快照（`projectSkillSnapshotSchema`、`projectMcpSnapshotSchema`）；项目保留这份冻结副本，之后对库的
修改只影响未来的项目。

```text
apps/
  server/        Fastify API、SSE、attempt tool API、Agent 会话管理器、coordinator/worker 角色
  web/           React + Vite SPA
packages/
  contracts/     Zod schema 与共享类型（agents、workflows、state、events、API）
  core/          库与校验、状态机、ProjectActor、journal、projections、
                 scheduler、workers、triggers、notifications、attention
  agent-runtime/ AgentRuntime + 会话 SPI 与注册表
  agent-adapter-kit/  共享适配器辅助（prompt、环境白名单、MCP 预检）
  adapters/      fake、dsh、codex、dsh-worker-plugin
deploy/          部署绑定示例与本地运行脚本
e2e/             Playwright 规格
docs/            准则、产品愿景、PRD 与技术方案
```

## 快速开始

需要 Node.js 24.22.3+ 与 pnpm 12+。

```sh
pnpm install
pnpm build
pnpm start
```

打开 <http://127.0.0.1:8787>。首次启动会创建 `./app-data`，含配置、默认工作区与各类库。内置工作流
使用内置的 `fake` runtime，因此无需任何模型凭证即可跑通全流程；真实使用请在 **Settings** 中配置
DSH 或 Codex。

## 截图

![Brook 项目看板与 Agent 列表](docs/assets/screenshots/project-board.png)

![Brook Agent 抽屉中的自动化设置](docs/assets/screenshots/agent-drawer.png)

![Brook Inbox 列出需要 owner 处理的事项](docs/assets/screenshots/inbox.png)

![Brook 触发器页面与一个排期触发器](docs/assets/screenshots/triggers.png)

## 文档

| 文档 | 语言 | 面向 | 位置 |
|---|---|---|---|
| 文档站 | English、简体中文 | 使用者与部署者 | <https://newerzgq.github.io/brook/> |
| `README.md` | English | 首次访问者 | [README.md](README.md) |
| `README.zh-CN.md` | 简体中文 | 首次访问者 | [README.zh-CN.md](README.zh-CN.md) |
| `docs/README-FULL.md` | English | 单文件参考（正文已拆页进文档站） | [docs/README-FULL.md](docs/README-FULL.md) |
| `docs/PRINCIPLES.md` | 简体中文（源） | 四条核心准则及其边界 | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) |
| `docs/PRODUCT-VISION.md` | 简体中文（源） | 产品初衷、运营闭环与定位 | [docs/PRODUCT-VISION.md](docs/PRODUCT-VISION.md) |
| `CONTRIBUTING.md` | English | 贡献者 | [CONTRIBUTING.md](CONTRIBUTING.md) |
| `SECURITY.md` | English | 漏洞报告者 | [SECURITY.md](SECURITY.md) |

`docs/` 中另保留历史设计记录以便追溯；面向用户的文档是这份 README、文档站与单文件参考。

## 范围

| 方面 | 限制 |
|---|---|
| 账号与角色 | 本地单 owner：没有登录、账号、多用户角色或权限 |
| 实时协作 | 无；单 owner、单机 |
| 产物版本 | 没有产物或定义的版本历史、diff 与回滚 |
| 提醒与升级 | 无 |
| 外部通知 | 默认关闭，只做单向通知（例如 QQ 邮箱通道发送带深链的提醒回到 Brook） |
| MCP 范围 | stdio 与 Streamable HTTP，凭证通过预置环境变量提供；不支持交互式 OAuth、resource/prompt 模板或连接池 |
| Agent 会话 | 没有持久的 turn/工具审计、没有强制审批 UI、没有重命名或删除 |
| 资产库位置 | 本地应用数据目录 |
| Worker | 仅可信私网，且 worker 没有鉴权 |
| Blueprint | 没有历史，不支持嵌套；复制 blueprint 才能保留旧组合 |

完整限制清单见 [`docs/README-FULL.md`](docs/README-FULL.md#scope)。

## 许可证

MIT——见 [LICENSE](LICENSE)。Copyright (c) 2027 Brook contributors。
