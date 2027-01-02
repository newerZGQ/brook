---
title: Agent 与 Workflow
source: docs/README-FULL.md#agents-and-workflows
---

# Agent 与 Workflow

Agent 库保存**可复用 agent**，位于 `<app-data>/agents/`，记录一个 agent 的通过方式、声明的输入与输出、
字符串参数、自动化（无、AI、TypeScript 脚本或转运）、AI prompt、agent runtime、模型、超时、
`ask_user_level`、选用的 skill、MCP server/工具授权与 worker 覆盖。Workflow 保存 agent id、边、一个
workflow coordinator 和可选的 workflow 级循环次数；它引用 Agent 库而不是复制 agent 定义。在 workflow
编辑器中从 **Agents** 面板点击 agent 即可引用，然后在画布上连线。编辑被引用的 agent 会打开其 Agent
Library 页。对 agent 的修改作用于所有引用它的 workflow 以及之后创建的项目；已有项目保持自己的冻结
快照。要做按 workflow 的变体，先在库中复制该 agent。Runtime 凭证与端点配置在 Settings。

## Skill

**Skills** 页管理 `<app-data>/skills/` 下可复用的指令块。AI agent 按 id 选择 skill，选中的指令会进入
其 attempt 的 prompt。Skill 只包含指令（不含脚本或工具），且是实时共享的：修改 skill 会改变所有选用
它的 agent 与 workflow。创建项目时选中的 skill 会被快照到 `progress/skills/`，因此已有项目保留原始
指令。仍被 agent 引用的 skill 不能删除。

内置 agent 包括 `owner-submit`、`ai-draft`、`review` 以及内置 Requirements Development workflow 使用
的 agent。Agent、workflow 与 blueprint 的 id 在创建条目时生成（来自可读名称的 slug，冲突时加短随机
后缀），因此 UI 只询问名称。名称在每个库内唯一；改名时 id 不变。复制条目会生成新 id 与唯一的
`(copy)` 名称。仍被 workflow 引用的 agent、仍被 blueprint 引用的 workflow 在解除引用前不能删除。已有
项目保留自己编译的 workflow 与 skill 快照。被删除的内置条目不会在重启后重新创建。

## MCP server

**MCP** 页管理 `<app-data>/mcp-servers/` 下的连接定义。定义支持 stdio（`command`、`args` 与 `env`
映射）或 Streamable HTTP（`url`、静态 `headers` 与凭证 header）。它只保存环境变量名，从不保存凭证
值；例如 stdio 映射 `GITHUB_PERSONAL_ACCESS_TOKEN: GITHUB_MCP_TOKEN` 会在 attempt 时从执行机器的
共享环境解析。运行时保留的变量名（`BROOK_*`、`DSH_*`、`CODEX_*`、`OPENAI_*`、`DEEPSEEK_*`、
`PATH`、`HOME`、代理与 loader 变量）不能作为 MCP 启动变量引用，因此定义无法覆盖工具桥或 runtime
凭证。

AI agent 通过 `ai.mcp` 显式选择 server 与工具：

```yaml
ai:
  agent: dsh
  prompt: Draft the PRD.
  mcp:
    - server: github
      tools: [search_issues, get_issue]
```

`tools` 是非空的原始工具名列表或字面量 `all`，从不隐式授权。由于无人值守的 attempt 没有逐次审批
弹窗，工具授权就是授权边界。Codex 用 `enabled_tools` 强制选中工具；DSH 通过 worker-plugin 守卫
`mcp__<server>__<tool>` 调用。只有声明支持 MCP 的 runtime 上的 AI agent 才能绑定 server；fake
runtime、coordinator、脚本、转运与 Agent 对话助手不执行用户 MCP 工具，但对话助手可以通过 Brook 工具
创建/编辑 MCP 资产、绑定到 agent 并探测工具列表。

每个 attempt 只启动选中的 server，先做连接与工具列表预检，再启动 runtime 自身的 MCP 连接。选中工具
在 server 上不存在会在模型运行前使 attempt 失败，失败原因记为 `mcp_server_unavailable`、
`mcp_credentials_missing`、`mcp_tool_missing` 等。server 进程以 attempt 工作区为工作目录，环境为选中
的环境变量值。server 自身的说明与工具结果仍是不可信的外部输入。

创建项目时选中的 server 定义被快照到 `progress/mcp-servers/`，并把哈希记入 `project.yaml`
（`mcp_snapshots`）。库修改只影响之后创建的项目。项目快照冻结连接定义与工具授权，但不冻结远端
server 之后暴露的工具：显式指定的工具消失会失败，`all` 则接受服务端新增的工具。仍被 agent 引用的
server 不能删除。不支持交互式 OAuth，请通过共享环境提供预置 token。**Probe and list tools** 按钮探测
连接并列出工具（不调用工具）；stdio 探测会执行配置的命令。
