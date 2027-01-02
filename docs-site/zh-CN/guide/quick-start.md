---
title: 快速开始
source: docs/README-FULL.md#quick-start-fake-agent-no-credentials
---

# 快速开始

需要 Node.js 24.22.3+（内置 DSH SDK runtime 要求）与 pnpm 12+。

```sh
pnpm install
pnpm build
pnpm start
```

打开 <http://127.0.0.1:8787>。首次启动会创建 `./app-data/config.yaml`、
`./app-data/workspaces-index.yaml` 和默认工作区 `./app-data/workspaces/ws_default/`（含其
`workspace.yaml`、`config.yaml`、各类库与空的 `projects.json`）。内置工作流直接选用 `fake` agent
runtime 与模型，因此整条流程无需模型凭证即可跑通。生成的配置里同时提供 `dsh` 与 `codex` runtime
条目；每个 workflow agent 或可复用 agent 直接选择自己的 runtime 与模型，workflow coordinator 也是
如此。

常用环境变量：

| 变量 | 默认值 | 含义 |
|---|---|---|
| `BROOK_APP_DATA` | `./app-data` | 部署级数据的启动目录（配置、工作区注册表、部署锁）；目录内的 locator 文件可以重定向到另一个数据目录 |
| `BROOK_WORKSPACE_ID` | worker 模式必填 | worker 绑定的工作区（例如 `ws_default`）；worker 只读该工作区的配置与数据 |
| `BROOK_HOST` | 配置 `server.host` | 监听地址，默认 `127.0.0.1` |
| `BROOK_PORT` | 配置 `server.port` | 监听端口，默认 `8787` |
| `BROOK_WEB_DIST` | `apps/web/dist` | 构建后的 SPA 目录 |
| `BROOK_ROLE` | `coordinator` | 进程角色：`coordinator` 或 `worker` |
| `BROOK_WORKER_NAME` | worker 模式必填 | 执行目标名称；多个 worker 可同名；`local` 保留 |
| `BROOK_COORDINATOR_URL` | worker 模式必填 | worker 连接的 coordinator 地址 |
| `BROOK_WORKER_CONCURRENCY` | `1` | worker 并发执行的最大 attempt 数 |

## 首次运行

1. 用 `Requirements Development` workflow（或引用它的 blueprint，UI 在存在 blueprint 时默认选它）
   创建项目。项目在点击 **Start project** 之前是 `not_run`。
2. 在 **Files** 里创建 `inputs/requirement-notes.md` 并写入需求说明（或补充其它上下文文件），再创建
   入口文件 `artifacts/requirement-brief.md`。
3. 打开 **Requirement Intake** 并点击 **Submit**。`PRD Draft` 进入 `Running`，AI 自动化自动起草
   ——没有 Generate 按钮。
4. 评审并 **Approve** 或 **Reject**。Reject 让该 agent 失败，且不推进下游 agent。
5. 评审记录出现在 `workspace/records/` 下。它们是生成物、只读，下一次决定会覆盖（无版本历史）。
6. 任何 passed 或 failed 的 agent 都可以在其 Agent 页 **Retry**。重试会重置该 agent 以及所有可达的
   下游 agent（包括已通过的 review gate），并按依赖顺序重新执行。可选的重试备注会进入目标下一次
   attempt 的提示词。
7. agent 失败时，workflow 的 **coordinator** 自动运行：它可以在其 workflow 段内重试一个符合条件的
   agent，或不采取动作，次数受 per-agent 调用预算约束。Reject、Stop agent 与 Cancel waiting 会锁住
   该 agent 及其祖先，直到 owner 手动重试。

内置的 Requirements Development workflow 是：Requirement Intake → PRD Draft → PRD Review →
Technical Design → Technical Review → Final Approval。
