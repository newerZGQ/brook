---
title: 测试与验证
source: docs/README-FULL.md#testing-and-verification
---

# 测试与验证

```sh
pnpm test       # 全部包测试
pnpm verify     # 构建 + 测试
```

已实现的测试分层：

- `packages/core/test/state-machine.test.ts`：workflow 状态机测试——启动、激活、评审/AI 阶段、
  缺失输入/参数的启动失败、重试子树重置、人工决定锁、coordinator 预算重置、`not_run` 门控，以及无轮次
  上限的执行计数。
- `packages/core/test/agents.test.ts`：agent 测试——校验（含提问级别与字符串参数）、内置 agent、
  带 revision 的更新与复制。
- `packages/core/test/workflow-planning.test.ts`：worker 放置优先级、返回路径继承与缺失下游返回
  选择的拒绝。
- `packages/core/test/config-migration.test.ts`：旧库路径键与目录向 `workflows` / `agents` 的迁移。
- `packages/agent-adapter-kit/test/kit.test.ts`：共享 adapter-kit 的 prompt 段落（含 skill）、环境
  过滤与健康缓存测试。
- `packages/agent-adapter-kit/test/mcp.test.ts`：stdio MCP 夹具测试——工具探测、仅环境变量的启动
  环境、缺失凭证与预检工具检查。
- `packages/core/test/mcp.test.ts`：MCP 库校验与增删改查、秘密边界、agent 绑定、重复与不支持 runtime
  规则。
- `apps/server/test/mcp.test.ts`：API 级 MCP 增删改查/探测、项目快照、引用删除保护，以及交给 attempt
  的 MCP 定义与环境。
- `apps/server/test/integration.test.ts`：使用 fake agent 的服务/API 集成测试——完整 Requirements
  Development 流程、评审记录、事件审计、AI 超时、拒绝与手动重试、coordinator retry/no-op 与人工决定
  锁、per-agent coordinator 调用预算、blueprint 的 coordinator 作用域、AI 起草期的工作区编辑、直接
  上传输入、同源 host 映射访问、workflow 校验/乐观并发、agent 增删改查与组装进 workflow、agent 提问
  （回答/恢复、暂停超时、级别上限、legacy off 行为、停止 agent、重试上下文、服务重启恢复）、agent
  设置脱敏/更新/热加载，以及适配器目录与默认 SDK profile/runtime 健康、skill 增删改查与项目 skill
  快照、实时 agent/workflow/blueprint 引用与引用删除保护、blueprint 组装/校验、worker 注册/派发/
  完成，以及等待 worker 的取消。
- `packages/adapters/dsh/test/adapter.test.ts`：17 个 DSH SDK 适配器测试（stub DSH Agent CLI）——
  健康/profile 检查、SDK JSON-RPC 生命周期、per-attempt 环境与工具桥凭证、项目内会话存储、失败处理、
  中止/进程终止、提问 prompt/env 注入、带 provider 路线与默认 provider/model 的自动 worker profile
  配置、coordinator 模式的 prompt/env/只读补丁、token 用量上报，以及用户 MCP 补丁生成、守卫策略
  环境、预检失败与不含秘密的启动补丁。
- `packages/adapters/codex/test/adapter.test.ts`：11 个 Codex SDK 适配器测试（stub Codex CLI）——
  健康、agent 工作区内的线程执行、目录输入、MCP 配置、stdio `workflow_ask_user` / coordinator
  决定协议测试、用户 MCP 启动器/header 配置、预检失败与不含秘密的配置值。
- `packages/adapters/dsh-worker-plugin/test/plugin.test.ts`：5 个插件测试——条件注册提问/coordinator
  工具、Attempt Tool API 转发与 MCP 工具授权守卫。
- `apps/server/test/conversations.test.ts`：Agent 会话文件、新建/发送/隔离/409/取消、重启重载、内部
  工具鉴权、Skill 更新、项目创建 + 启动，以及通过 turn 作用域工具 API 的项目文件读写。
- `apps/server/test/conversation-mcp.test.ts`：stdio MCP 桥的 initialize、tools/list 与 tools/call
  转发（经内部会话 HTTP API）。
- DSH 适配器测试还覆盖受限 `brook-agent` profile、per-turn MCP 补丁（文件不含秘密值）、resume 与
  `turn/end` 错误映射；Codex 测试覆盖会话线程/MCP 配置、resume 与 shell 特性关闭；DSH 会话测试还
  覆盖可选开启的共享 Context 读写路径：fs-sandbox、workspace-write、additionalWritableRoots，以及
  缺失/相对根路径的校验。

本实现环境中的手工/真实验收（DSH 0.3.0-rc.3）：

- 把 worker profile 安装进临时部署 `DSH_HOME`，用 `dsh --profile workflow-worker --dump-config`
  确认 shell/文件工具行被关闭且 Brook worker 行被组合。
- 启动绑定 DSH profile 的产品服务，通过 HTTP API 创建单 agent AI 冒烟项目，观察到真实 DSH worker 通过
  `workflow_write_artifact` 产出 `artifacts/smoke.md`，agent 在第 1 轮通过；DSH JSONL 会话文件写在
  `<project>/progress/runtime/dsh/sessions`，项目内没有凭证或 profile 文件。
- 启动真实 coordinator 与独立 worker 进程；agent 先停在 `waiting_for_worker`，注册后在 worker 上
  运行、回答了 coordinator 侧的 agent 提问，并把工作区文件写入 worker 本地项目工作区。

`e2e/` 中的 Playwright 规格端到端覆盖 SPA（创建/启动项目、文件上传、AI 起草、评审记录、重试确认、
Inbox、workflow 编辑器校验/保存）。本环境无法下载 Chromium 二进制，因此这些规格未在此执行；
`pnpm exec playwright test --list` 确认套件可加载。运行方式：

```sh
pnpm exec playwright install chromium   # 或 BROOK_E2E_CHROMIUM=/path/to/chrome
pnpm e2e
```
