---
title: 架构
source: docs/README-FULL.md#architecture
---

# 架构

```text
apps/
  server/                  Fastify API、SSE、Attempt Tool API、Agent 会话管理器/MCP 桥、coordinator/worker 角色
  web/                     React + Vite SPA（英文优先）
packages/
  contracts/               Zod schema 与共享类型（workflow、agent、状态、事件、API）
  core/                    Agent/Workflow/Blueprint/Skill/MCP 库与校验、状态机、ProjectActor、journal、
                           projections、scheduler、worker manager、Attempt Tool API 工具、文件
  agent-runtime/           AgentRuntime + 会话 SPI、协议版本、注册表
  agent-adapter-kit/       共享适配器辅助：prompt 段落、环境白名单、MCP 探测/预检、健康缓存
  adapters/
    fake/                  开发/测试用的确定性 fake agent
    dsh/                   DSH SDK 适配器（@deepseek-ai/dsh-sdk-client）+ worker/对话 profile
    codex/                 Codex SDK 适配器（@openai/codex-sdk）+ 内置 MCP 提问服务
    dsh-worker-plugin/     暴露 workflow_* 工具与 workflow_ask_user 的 DSH profile 插件
deploy/
  adapters/dsh/            可选的 worker profile 预配置/校验脚本
  config.dsh.example.yaml  DSH 部署绑定示例
  config.codex.example.yaml Codex 部署绑定示例
e2e/                       Playwright 规格（浏览器二进制需单独安装）
```

实现的核心规则：

- 五种 agent 状态：`not_run`、`running`、`paused`、`passed`、`failed`（`paused` 表示项目被暂停——
  暂停的 agent 不是失败）；`round` 是独立的数值字段；`running` 的 agent 带 `phase`。
- 唯一的恢复动作是 `retry(agentId, note?)`：重置目标及所有已运行的可达下游，中止其活跃 attempt，
  不动尚未运行的下游，并经正常依赖门禁重新执行；目标子树之外的并行分支不受影响。手动重试清除受影响
  agent 的人工决定锁与 coordinator 预算。
- `Reject` 以 `rejected` 让 agent 失败，且不推进下游 agent。
- 每个 workflow 有一个 workflow 级 coordinator（不是 DAG 中的 agent）：任何 agent 进入 `failed` 时
  自动运行，并在其 per-agent 调用预算内重试本段内一个可重试的目标，或不采取动作。per-agent 预算
  默认 3 次 coordinator 调用，agent 通过或 owner 重试时重置。人工的 Reject、Stop agent 与
  Cancel waiting 会锁住该 agent 及其祖先，直到 owner 手动重试。
- 没有自动 attempt 重试，也没有最大轮次上限。超时、自动化失败与重启丢失都在该轮唯一的 attempt 之后
  让 agent 失败。
- attempt 直接读写工作区文件；失败的 attempt 可能留下部分修改。AI/脚本自动化成功后，Brook 检查每个
  声明输出是否存在，缺失时以 `missing_outputs` 让 agent 失败。
- 服务是 `progress/` 的唯一写者：owner API、AI 完成、watcher 解锁与恢复都经过每个项目一个串行的
  `ProjectActor`；变更使用 agent/project/workflow revision 做乐观并发。
- 每次状态变化都会写 journal（`progress/runtime/journal/`），以序号追加到 `progress/events.jsonl`
  （重放时去重），并原子写入。启动时重放未完成的 journal、重建 Inbox 与记录投影，并把被中断的
  attempt 视为失败的 attempt（`agent_lost_on_restart`）。
- 每个项目的 AI attempt 串行（一个项目一个 attempt）；全局上限是 `ai.concurrency`（默认 1），可在
  **Settings** 编辑并立即作用于运行中的 coordinator，无需重启。
- 编辑文件从不 pass/fail/retry 一个 agent。自动化运行期间仍可改工作区，但成功的 attempt 可能覆盖它们。
  记录通过 API 只读。
- workflow、agent、blueprint、skill 与 MCP 库位于应用级数据目录，按 id 互相引用。创建项目时把这些
  引用解析成一份冻结的 `progress/workflow.yaml`，把选中的 skill 复制到 `progress/skills/`、MCP
  定义复制到 `progress/mcp-servers/`，并记录 workflow 的 SHA-256；之后的库修改不影响已有项目。改动
  复制过去的 workflow 会让项目变为只读（摘要不匹配）。

项目布局：

```text
workspace/
  ...            # 任意工作区路径，包括 agent 参数文件
  records/       # 系统生成的记录（通过 API 只读）
progress/
  project.yaml
  workflow.yaml
  loops.yaml
  skills/<skill-id>.yaml
  mcp-servers/<server-id>.yaml
  agents/<agent-id>/agent.yaml
  comments/<agent-id>.json
  inbox/inbox.json
  events.jsonl
  runtime/
    journal/
    attempts/<attempt-id>/{manifest.json,...}
    dsh/sessions/...
```

没有 `runs/`，没有产物版本，没有参与者/角色/评审人列表，也没有 @mention 子系统。可选外部通知位于
当前工作区的数据目录（`notifications/deliveries.jsonl` 与 `notifications/state.json`），从不在项目
内。

产品有自己的 Node/TypeScript 服务与 React SPA。DeepSeek Harness（DSH）与 OpenAI Codex 是版本化
Agent Runtime SPI 之后的 AI 执行与会话 runtime，而不是产品 UI 或 workflow 引擎；两个适配器都使用
官方 SDK 客户端（`@deepseek-ai/dsh-sdk-client` 与 `@openai/codex-sdk`）。
