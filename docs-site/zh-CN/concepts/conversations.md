---
title: Agent 会话
source: docs/README-FULL.md#agent-conversations-v08
---

# Agent 会话

**会话中心**是嵌入应用外壳三栏布局的本地 owner 工作区：常驻左侧会话栏（品牌、New conversation、
搜索、会话列表与左下角 More 导航面板）、中间当前路由内容（`/conversations[/:conversationId]` 的会话
面板）、以及会话路由上可折叠的右侧栏（Related projects）。旧的顶部标签与 **Settings** 移入 **More**，
分为 Workspace / Library / System；旧的 `/agent` 书签重定向到 `/conversations`。新会话使用
**Settings** 中的 **Assistant conversation defaults**，不再弹窗询问：runtime（任意声明
`capabilities.conversation: true` 的已注册 runtime；内置 DSH、Codex 与 fake 都满足）、可选的 model、
provider 与 reasoning effort，使用与 workflow agent 相同的 `agentRuntimes` 配置和凭证。runtime 留空
会选择第一个可用的会话 runtime（DSH 优先于 Codex）。会话创建后 runtime 与 model 固定；要换路线请新建
会话。

默认值保存在 `config.yaml` 的 `assistant` 下，可通过 `GET/PUT /api/assistant-settings` 读写：

```yaml
assistant:
  runtime: dsh                 # 空白：第一个可用的会话 runtime
  model: ...                   # 空白：runtime 的默认模型
  provider: ...                # 可选，主要用于 DSH
  reasoningEffort: ...          # 可选
```

`POST /api/conversations` 接受 `{ runtime?, model?, provider?, reasoning_effort?, project_id? }`：省略
`runtime` 使用配置的默认值；当会话运行在配置的默认 runtime 上时，省略 model/provider/reasoning
effort 会继承配置的默认值；指定了不同 runtime 的请求只使用它发送的字段。

会话存储刻意保持最小：

```text
<app-data>/
  agent-skills/<id>.md                 # 七个内置运营指南（初始生成、可编辑）
  conversations/<conv-id>/
    conversation.yaml                  # runtime/model 路线 + SDK session_ref + 时间戳
    messages.jsonl                     # 最终的用户/助手文本，仅用于 UI 展示
    workspace/                         # 空的 SDK 临时 cwd
    runtime/...                        # DSH 补丁与原生 DSH 会话文件
```

- **SDK 会话才是模型上下文**：DSH 用 `DeepSeekHarness.resumeSession`、Codex 用
  `Codex.resumeThread` 按 `session_ref` 恢复；Brook 的 `messages.jsonl` 只是展示镜像，从不作为
  prompt 上下文重放。会话无法恢复时该 turn 以 `session_missing` 失败，而不是静默以空上下文开局。
- **没有工具/turn 审计文件**：只有最终用户与助手消息写入 `messages.jsonl`；流式文本、工具调用、
  错误与运行状态只存在于服务进程内存，重启即丢失。会话元数据与可见消息可跨重启保留；未完成的 turn
  只会留下一条 UI 标记为未回答的末条用户消息。
- **agent 通过 Brook 工具写入**：stdio MCP 桥（`apps/server/conversation-mcp.mjs`）把 `brook_*`
  调用转发到 turn 作用域的内部 HTTP 端点；端点校验当前 turn token 后调用与 UI 相同的
  `ProductService` / `ProjectFiles` 方法（库的增删改查与校验、项目创建与 owner 动作——含重试与询问
  coordinator、评论、工作区文件访问）。库更新必须带上读取返回的 revision；agent 动作使用该 agent 的
  revision，`start` 使用项目 revision。冲突时返回 409，模型必须重新读取后再试。
- **DSH 的原生文件/Shell 工具是可选开启的，并使用共享 Context 路径**：默认自动配置的
  `brook-agent` profile 关闭 shell 与文件系统工具、以只读运行，因此会话只通过 Brook 工具写入。
  在 **Context → Accessible paths** 添加既有绝对目录（不可为符号链接）为 **Read / write** 条目，
  该列表同时作用于 DSH workflow attempt 与 Assistant。存在可访问路径后，下一次会话 turn 会在
  `brook-agent` profile 中启用原生文件工具：只有只读路径时开启 read/readImage；出现读写路径时
  profile 切到 `workspace-write` 并带 `additionalWritableRoots`、启用原生 bash/PowerShell 工具；
  两种模式都把 fs 后端替换为 `@deepseek-ai/dsh-fs-sandbox`。写入只允许在读写根、会话工作区与系统
  临时目录内，其它路径只读。启用文件工具后 DSH 不限制读取范围：OS 用户可读的文件都能读。移除全部
  可访问路径即回到无工具的只读 profile。只读 Context 路径也会作为引用写进 Assistant 的系统 prompt。
  项目状态仍归 `ProductService`；agent 从不直接编辑 `progress/`、冻结的项目快照、`config.yaml` 或
  凭证。
- **Codex 目前的隔离弱于 DSH**：Codex 会话在空的会话工作区运行，只读沙箱、无网络、关闭 shell 特性
  开关，共享 Context 路径作为额外只读目录传入；但 CLI 仍会加载用户的 `CODEX_HOME`（`~/.codex`）配置、
  hooks、插件、skills 与 MCP server。在 `CODEX_HOME` 隔离实现之前，应把它视为本地 Codex 环境，而不是
  与 DSH 等价的受限 profile。
- **运营指南（operator skills）**独立于 Agent Skill 库，位于 `<app-data>/agent-skills/`：
  `brook-core`、`brook-author-skill`、`brook-author-agent`、`brook-author-workflow`、
  `brook-author-blueprint`、`brook-author-mcp`、`brook-operate-project`。系统 prompt 携带 Context
  prompt 作为会话范围、两项核心职能（维护 Brook 资产；主动推荐契合 owner 需求的既有 Workflow 或
  Blueprint，或分析既有 Agent/Skill 并为其组装/复用 workflow）、核心指南与其它指南的索引；agent 在
  编辑每类资产前调用 `brook_load_skill`。它们是指引，不是安全边界。MVP 没有服务端强制的确认 UI——
  指南要求 agent 在对话中与 owner 确认破坏性动作，而校验、revision、重试/coordinator 门禁与状态机
  规则由服务端强制。
- **UI 只显示消息**：Agent drawer 挂在应用外壳上，因此在任何页面都可用。它从选择器挑选会话、新建
  会话、显示最终消息记录、在 `running` 时轮询，并提供 Send / Stop。它不显示工具轨迹（没有可读来源）。
- **记录默认停在最新消息**：选中会话时会在首帧前把记录视口放到最底部，让 owner 看到最新 turn 而不是
  最早的；会话打开期间到达的更新（新 turn、运行指示）只在读者未向上滚动时跟随底部，回看历史消息时
  不会被拉回底部。

标题取自第一条用户消息；目前没有重命名/删除 UI。只要所选 runtime 的原生会话仍存在，服务重启后仍可从
文件继续会话。完整契约与工具清单记录在内部设计记录中（未公开）。
