---
title: Agent 适配器架构
source: docs/README-FULL.md#agent-adapter-architecture
---

# Agent 适配器架构

产品内核只认识 `@brook/agent-runtime` 中的适配器 SPI 与通用的 `agentRuntimes` 配置；旧的
`agentProfiles` 条目仍作为旧项目 workflow 副本的兼容别名被接受：

```text
core (workflow, scheduler, storage)
  └─ AgentAdapter  (kind + createRuntime(config))
       ├─ @brook/adapter-fake
       ├─ @brook/adapter-dsh  → @deepseek-ai/dsh-sdk-client + worker profile plugin
       └─ @brook/adapter-codex → @openai/codex-sdk + bundled MCP question server
```

每个 SDK 适配器导出一个 `adapter` manifest，并把各自部件放在 `packages/adapters/<sdk>/src/`：

- `config.ts`：部署选项类型；
- `binary.ts` / `env.ts`：SDK 可执行文件与子进程环境；
- `prompt.ts`：使用 `@brook/agent-adapter-kit` 的 SDK 专用 prompt 渲染；
- `runtime.ts`：attempt 生命周期、健康检查与结果映射；
- SDK 专有产物（例如 `dsh/src/profile.ts` 与 `codex/src/mcp/`）。

`@brook/agent-adapter-kit` 提供与 SDK 无关的 prompt 段落、环境过滤与健康缓存辅助。服务通过一个
`AgentAdapterCatalog`（适配器 id → 适配器包）加载适配器，因此新增 SDK 不会触及内核状态、workflow 或
调度器。
