---
title: Codex SDK worker 配置
source: docs/README-FULL.md#codex-sdk-worker-setup
---

# Codex SDK worker 配置

Codex 支持是内置的（`@brook/adapter-codex`），使用官方 `@openai/codex-sdk`。Codex 以 per-attempt
的 SDK 线程直接在 agent 工作区运行，`workspace-write`、无网络、无 Web 搜索、无审批弹窗。工作区文件
原地读写，`records/` 只读。配置的读写 `context.paths` 作为 `--add-dir` 目录传入线程。agent 选中的
MCP server 按 attempt 添加：stdio server 通过一个只传映射环境变量的小型启动器；HTTP 凭证 header 使用
Codex `env_http_headers`，由该 attempt 的进程变量提供。Codex 用 `enabled_tools` 强制显式工具列表。

```yaml
agentRuntimes:
  codex:
    adapter: "builtin:codex"
    options:
      sandboxMode: "workspace-write"
      # 可选：agent 或会话 model 留空时使用的模型
      defaultModel: "gpt-6.2-sol"
```

agent 直接配置 Codex：

```yaml
ai:
  agent: codex
  model: "gpt-5-codex"
  reasoningEffort: "high"
  prompt: "..."
```

凭证留在部署层：适配器传递过滤后的环境（含 `CODEX_HOME`、`CODEX_API_KEY`/`OPENAI_API_KEY`，以及
设置时的 `OPENAI_BASE_URL`），从不把凭证复制到项目文件。Settings 页也可以在 `config.yaml` 中保存
Codex API key/base URL；保存的秘密不会被 API 返回，API key 显示为 `********`，输入新值会替换它，
清空字段并保存会删除已保存的 key（共享环境与 DSH 凭证文件不受影响）。可从
`deploy/config.codex.example.yaml` 开始。每个 workflow agent 或可复用 agent 直接选择 runtime，因此
一个 workflow 可以混用 DSH 与 Codex agent（例如 Codex 做实现、DSH 做规格草稿）。旧项目 workflow
副本里仍带 legacy profile id 时，在没有同名 runtime 的情况下继续通过 `agentProfiles` 解析。
