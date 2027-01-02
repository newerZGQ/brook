---
title: 真实 DSH worker 配置
source: docs/README-FULL.md#real-dsh-worker-setup
---

# 真实 DSH worker 配置

DSH 适配器是内置的（`@brook/adapter-dsh`），通过官方 `@deepseek-ai/dsh-sdk-client`（
`DeepSeekHarness` 及其 JSON-RPC 客户端）驱动 DSH。部署层拥有 DSH 安装、worker profile、插件与凭证；
项目只保存复制过来的 workflow 状态与自己的会话日志。适配器在首次健康检查/attempt 时会在其 profile
home（默认 `DSH_HOME`）自动配置 `workflow-worker` profile，并把内置的 `@brook/dsh-worker-plugin`
链接进去，全新安装无需手动安装 profile。

当可写的 `profileHome` 与部署 `home` 不同时，生成的 profile 会在 `<home>/.credentials.yaml` 存在时
引用它，因此凭证留在部署 DSH home，不会复制到项目或应用数据中。

可选的部署脚本可以显式预配置或校验 profile：

```sh
pnpm --filter @brook/dsh-worker-plugin build
pnpm --filter @brook/adapter-dsh build
DSH_HOME=/path/to/dsh-home node deploy/adapters/dsh/install-profile.mjs
```

生成的 `workflow-worker` profile 基于 `@deepseek-ai/dsh-sdk-minimal`，它会：

- 启用原生文件与 shell 工具（`tool-fs` 读/写/编辑，以及持久 shell），沙箱设为 `workspace-write`
  并作用于 agent 工作区与已配置的读写 `context.paths`；原生文件工具使用强制沙箱的
  `@deepseek-ai/dsh-fs-sandbox` 后端；
- 挂载 `@brook/dsh-worker-plugin`，通过 per-attempt 的 Attempt Tool API 提供四个 workflow I/O 工具
  与有条件的 `workflow_ask_user` 工具；
- 挂载 `@deepseek-ai/dsh-credentials-local`，使 worker 从 `DSH_HOME/.credentials.yaml` 解析部署层
  凭证；
- 不使用交互式回答者、子 agent 或 Web 搜索；用户选中的 MCP server 只对当前 agent attempt 挂载。
  worker plugin 的守卫会拒绝 agent 工具授权之外的 MCP 工具调用。唯一的 owner 提问通道是
  `workflow_ask_user`。Brook skill 以 prompt 段落形式从项目冻结的 skill 快照注入，选中的 MCP 定义
  以 attempt 作用域的 MCP server 挂载。模型可以用原生工具读写声明的工作区路径，由阶段 prompt 决定
  是否需要修改输入。

默认配置包含 `dsh` 与 `codex` runtime 条目，内置 SDK 立即可选；runtime 凭证与端点在 Settings 页或
`<app-data>/config.yaml` 中编辑。workflow agent 与可复用 agent 直接选择 agent runtime 与模型；
`provider` 与 `model` 可选，省略时使用 SDK 默认值。最小示例：

```yaml
agentRuntimes:
  dsh:
    adapter: "builtin:dsh"
    options:
      workerProfile: "workflow-worker"
      # profileHome: "/path/to/app-data/dsh-home"
      # dshBin: "/opt/dsh/npm/lib/node_modules/@deepseek-ai/dsh/lib/bin.js"
      # providerRoutes:
      #   opencode-go:
      #     apiKeyEnv: OPENCODE_API_KEY
      #     baseURL: "https://opencode.ai/inference/go/openai/v1"
      # defaultProvider: "opencode-go"
      # defaultModel: "deepseek-v4.1-flash"
```

agent 直接配置 runtime/模型，例如：

```yaml
ai:
  agent: dsh
  provider: "deepseek-official"
  model: "deepseek-flash"
  prompt: "..."
```

DSH 适配器每次 attempt 通过 SDK 启动一个 DSH runtime 进程，带 worker profile 与 per-attempt 启动
补丁：

```text
agent <dsh-bin> --profile workflow-worker --patch <project>/progress/runtime/attempts/<attempt>/dsh-launch.patch.yml
```

启动补丁把 DSH JSONL 会话根指向 `<project>/progress/runtime/dsh/sessions`。attempt token 与 Attempt
Tool API 地址只通过子进程环境传递，不写入项目文件或日志。超时/中止时 SDK 关闭/回收 runtime 进程
（协议关闭、stdin EOF、SIGTERM、SIGKILL），此时内核已撤销 token。旧的 `executable` 选项在指向 DSH
Agent CLI 入口时仍被接受；`dshBin` 是直接且首选的选项。

当 agent 的 `provider` / `model` 省略时，DSH SDK 应用自己的默认路线（DSH 0.3.x 中为
`deepseek-official` / `deepseek-v4-flash`）。显式 id 必须来自生成 profile 中可用的 provider 路线。
profile 的基础 bundle 只带 `deepseek-official`；要使用 pi-ai 路线（如 `opencode-go`）或已安装 DSH
自带的其它 provider，请设置 `providerRoutes` 并在 agent 或会话上选择该 provider。`apiKeyEnv` 从部署
的 DSH 凭证库（或子进程环境）解析，因此密钥应以该名称保存。
