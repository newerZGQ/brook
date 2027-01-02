---
title: 工作区
source: docs/README-FULL.md#workspaces-one-deployment-many-isolated-workspaces
---

# 工作区

一个部署（`app-data` 根目录）可以容纳多个**工作区**。每个工作区是自包含的目录
`workspaces/<workspaceId>/`，拥有自己的配置（`context`、`environment`、`assistant`、
`ai.concurrency`、`workflow.maxLoopCount`、`paths`、可选 `notifications`）、资产库（`skills/ agents/ workflows/
blueprints/ mcp-servers/ agent-skills/ worker-presets.json`）、项目（`projects.json`、
`projects/<prj_id>/`）、会话、DSH profile home（`dsh-home/`）、可选 `notifications/`
投递记录与 `locks/`。

```text
<app-data>/                        # 部署级
  config.yaml                      # app-config/v2: server, agentRuntimes, agentProfiles
  workspaces-index.yaml            # workspace-registry/v1: defaultWorkspace, current, workspaces[]
  locks/                           # 迁移与注册表锁
  workspaces/
    ws_default/                    # 默认工作区（首次启动/迁移时创建）
      workspace.yaml               # workspace/v1: id, name, createdAt, copiedFrom?
      config.yaml                  # workspace-config/v1: context, environment, assistant, ai, workflow, paths, notifications
      skills/ agents/ workflows/ blueprints/ mcp-servers/ agent-skills/
      worker-presets.json
      projects.json                # projects-registry/v1
      projects/<prj_id>/           # workspace/ + progress/（布局不变）
      notifications/               # 可选外部通知（启用后才创建）
      conversations/
      dsh-home/
      locks/
```

要点：

- 既有的"项目"（`projects.json`、`projects/<prj_id>/`、`/api/projects/*`、`prj_*`）名称与语义不变，
  只是位于当前工作区内。
- 每个数据 API 在服务端解析**当前工作区**（`/api/deployment/current-workspace`）；工作区 id 绝不从
  请求体、查询参数、工具参数或模型输出中读取。
- 当前工作区持久化在 `workspaces-index.yaml`。切换工作区不会打断已经运行的 attempt 或会话 turn：
  它们仍绑定在创建时记录的工作区上。
- 旧版单工作区的 `app-data` 目录会在首次启动时自动迁移：先写备份到
  `<launch-dir>/app-data-backup-<timestamp>/`，数据目录移入 `workspaces/ws_default/`，绝对
  `paths.*` 改为工作区相对路径，根 `config.yaml` 变为 `app-config/v2`。迁移只移动文件，不执行
  工作区配置。
- 工作区 `config.yaml` 可以覆盖 `agentRuntimes.<id>.options`（凭证、模型路由、`profileHome`）；
  部署级 `agentRuntimes` 仍是默认值，`home`（部署级 `DSH_HOME`）不能按工作区覆盖，工作区
  `profileHome` 必须留在该工作区内。工作区配置文件以 `0600` 写入，工作区目录为 `0700`。
- 迁移/重定位 app-data 目录（`PUT /api/system/app-data`）会同时改写各工作区的 `config.yaml` 与
  `projects.json` 中的路径。
