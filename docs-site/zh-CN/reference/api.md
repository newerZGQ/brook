---
title: API 概览
source: docs/README-FULL.md#api-overview
---

# API 概览

主要端点（除 SSE 外均为 JSON）：

- Agent 库：`GET/POST /api/agents`、`GET/PUT /api/agents/:id`、`DELETE /api/agents/:id`、
  `POST /api/agents/:id/duplicate`、`POST /api/agents/validate`
- Skill 库：`GET/POST /api/skills`、`GET/PUT /api/skills/:id`、`DELETE /api/skills/:id`、
  `POST /api/skills/:id/duplicate`、`POST /api/skills/validate`
- MCP server 库：`GET/POST /api/mcp-servers`、`GET/PUT /api/mcp-servers/:id`、
  `DELETE /api/mcp-servers/:id`、`POST /api/mcp-servers/:id/duplicate`、
  `POST /api/mcp-servers/validate`、`POST /api/mcp-servers/probe`
- Workflow：`GET/POST /api/workflows`、`GET/PUT /api/workflows/:id`、`DELETE /api/workflows/:id`、
  `POST /api/workflows/:id/duplicate`、`POST /api/workflows/validate`
- 创建请求省略 `id` 时库 id 由服务端生成；显式 `id` 仍被接受。`POST .../:id/duplicate` 的 body 可以
  带 `name`；与同库其它条目冲突的名称会被拒绝。
- Blueprint：`GET/POST /api/blueprints`、`GET/PUT /api/blueprints/:id`、
  `DELETE /api/blueprints/:id`、`POST /api/blueprints/:id/duplicate`、
  `POST /api/blueprints/validate`
- Worker：`GET /api/workers` 列出每个 worker 名称的唯一活跃注册（含实例 id 与注册时间）、内置 local
  worker 与 worker preset；`GET/POST /api/worker-presets` 与 `DELETE /api/worker-presets/:name`
  管理 workflow 可用的预定义 worker 名称。
- Runtime 自省：`GET /api/agent-runtimes`、`GET /api/agent-profiles`
- Context：`GET/PUT /api/context`——当前工作区的 prompt 与可访问路径；Context 路径不能指向
  `<app-data>/workspaces/`、`<app-data>` 本身或其祖先（`400`）。
- 环境变量：`GET/PUT /api/environment`——共享的非秘密环境变量；疑似秘密的值在响应中掩码。
- Agent 设置：`GET/PUT /api/agent-settings`——脱敏的 runtime 配置；秘密只写，更新值无需重启即作用于
  后续 attempt。
- AI 并发：`GET/PUT /api/ai-settings`，`{ concurrency }`（1–64）——并发 AI attempt 的全局上限；与
  其它配置修改不同，它立即作用于运行中的 coordinator（提高会启动排队的 attempt，降低会让进行中的
  attempt 先完成）。
- Agent 会话：`GET/POST /api/conversations`、`GET /api/conversations/:id`、
  `POST /api/conversations/:id/messages`、`POST /api/conversations/:id/cancel`。
- 工作区（部署级）：`GET /api/deployment/workspaces`（仅元数据：id、name、status、createdAt、
  current）、`POST /api/deployment/workspaces`（`{ name, copyAssetsFrom? }`，创建并切换；
  `copyAssetsFrom` 只复制资产库）、`DELETE /api/deployment/workspaces/:workspaceId`（停止运行、移除
  注册表项并删除 `workspaces/<id>`；当前或最后一个工作区返回 `400`，未知 id 返回 `404`；返回
  `{ current, workspaces }`）、`GET /api/deployment/current-workspace`、
  `POST /api/deployment/current-workspace`（`{ workspaceId }` 切换）。名称去掉首尾空白后长度 1–60，
  允许重名；只能在活跃工作区之间切换。
- 系统：`GET /api/system` 包含部署 app data 目录、`currentWorkspace`（`id`、`name`、`dir`）、工作区
  数量、`workspaceBoundary.denied` 与待处理的位置信息；库目录与 `configFile` 字段指向**当前工作区**。
  `PUT /api/system/app-data`（`{ appDataDir, copy? }`）保存下次启动使用的目录。
- 项目：`GET/POST /api/projects`、`GET /api/projects/:id`、`POST /api/projects/:id/start`、
  `GET /api/projects/:id/events`、`GET /api/projects/:id/stream`；创建项目接受 `workflowId` 或
  `blueprintId`。
- 项目 agent：`GET /api/projects/:id/agents/:agentId`，以及 `submit`、`approve`、`reject`、`retry`
  （可选 `note`）、`coordinator`（就失败 agent 询问 workflow coordinator）、`stop-agent`、
  `cancel-waiting`、`accept-gate`、`reopen-gate`、`stop-gate`（owner 对被阻塞 coordinator 门禁的
  决定）、`comments` 与
  `POST /api/projects/:id/agents/:agentId/questions/:questionId/answer`
- 文件：`GET /api/projects/:id/files`、`GET .../files/content`、`GET .../files/download`、
  `PUT .../files/content`、`POST .../files`
- Inbox：`GET /api/inbox`、`GET /api/projects/:id/inbox`（与通知投递相同的关注条目，以 Inbox 自己的
  字段与交互动作投影）
- 通知（默认关闭）：`GET/PUT /api/notifications/settings`（凭证掩码，掩码值保留已存凭证）、
  `GET /api/notifications/deliveries`（仅元数据，默认 50）、
  `POST /api/notifications/channels/:id/test`
- 内部 Attempt Tool API：`POST /internal/attempts/:attemptId/tool`，带 per-attempt bearer token 与
  `X-Agent-Protocol-Version`；只有所属的活跃 attempt 可以使用。它提供 workflow I/O 工具、阻塞式
  `askUser`/`workflow_ask_user` 提问工具，以及 coordinator attempt 的 coordinator 决定工具（只能
  读文件并提交一个决定）。
- 内部会话工具 API：`GET /internal/conversations/:id/tools` 与
  `POST /internal/conversations/:id/tool`，带当前 turn 的 bearer token、协议头与匹配的 turnId；
  这是会话 MCP 桥到 Brook 工具的唯一路径。
- 内部 worker 协议（v5）：注册（必须带 worker 的 `workspaceId`）、心跳、长轮询取任务、attempt 状态
  与完成，位于 `/internal/workers/*`。worker 向 coordinator 发起连接、携带 `X-Brook-Workspace-Id`，
  并拒绝发给其它工作区的任务。
- SSE：每项目与全局的失效流。事件只是提示，客户端会重新拉取权威状态。

改变状态的 agent/workflow/blueprint/skill/项目请求需要带当前 revision 的 `If-Match`。
`GET /api/workflows/:id` 返回引用条目及其解析后的 agent；`GET /api/blueprints/:id` 返回引用条目
及其解析后的 workflow 与 agent。作者库按当前定义编辑；项目始终保留自己编译的快照。
