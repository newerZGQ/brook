---
title: Coordinator 与执行 worker
source: docs/README-FULL.md#coordinator-and-execution-workers
---

# Coordinator 与执行 worker

coordinator 拥有项目、blueprint、workflow、agent、UI 与全部调度。同一个可执行文件也可以作为执行
worker 运行：

```sh
BROOK_ROLE=worker \
BROOK_WORKER_NAME=build-1 \
BROOK_COORDINATOR_URL=http://coordinator-host:8787 \
BROOK_APP_DATA=/path/to/worker-config \
node apps/server/dist/main.js
```

worker 向 coordinator 发起出站连接，按名称注册，公布本地 agent runtime 与槽位数量，并轮询 attempt。
一个 worker 名称只对应一个活跃注册：同名的新进程注册会立即替换旧注册；被替换的进程会被隔离
（心跳、轮询与完成均被拒绝，它随之中止而不是再次注册）。同一名称只应用于同一个持久的 worker 工作区；
替换进程接管该工作区。指向该名称的 agent 会被派发到唯一当前注册，前提是它公布了所需 runtime 且有
空槽。每个 worker 进程有自己的注册实例 id，因此心跳与任务轮询限定在该进程内；用同一实例 id 重新
注册会更新既有注册。worker 没有 UI，也不持有项目状态。每个 worker 保有一份持久的本地项目工作区，
相对目录结构与项目工作区相同（`<worker-app-data>/projects/<projectId>/workspace`）。runtime 安装与
provider 凭证位于 worker 上。缺失的文件输入会被预置进该工作区；所有文件写入都留在 worker 本地工作区。
v0.6 的信任边界是可信私网，worker 没有鉴权或配对。

**Workers** 页管理 `<app-data>/worker-presets.json` 中的预定义 worker 名称。preset 可以在任何
worker 以该名称注册前创建；workflow 编辑器从本地 worker、这些 preset 与当前已注册的 worker 名称中
选择执行 worker，而不是接受自由文本。

workflow 有默认执行 worker，workflow agent 可以覆盖。没有显式目标的自动 agent 在内置 `local` worker
上运行。worker 离线或已满时，agent 停在 `waiting_for_worker`，不创建 attempt 也不开始执行超时；
owner 可以取消该等待。中途丢失的 attempt 以 `worker_lost` 失败；之后的 owner 或 coordinator 重试
沿用同一目标名称，因此此后接管该名称的另一个注册也可能接收它。派发从不回退到别的 worker 名称。
问答、owner 动作与所有项目写入都留在 coordinator。

attempt 元数据、文件输入种子、日志与会话记录以 JSON 传递。写在 worker 上的工作区文件留在 worker
本地工作区，不会返回 coordinator。当另一个 worker 需要文件时，用 **push** 与 **pull** 转运 agent
在 worker 工作区与 coordinator 项目工作区之间移动文件或目录：push 从 agent 的 worker 工作区复制到
coordinator 路径，pull 从 coordinator 路径复制到 agent 的 worker 工作区。转运在两侧使用相同的工作区
相对路径，原地覆盖已存在目标，不保留版本历史。日志与会话记录仍受 coordinator 的 HTTP 请求上限约束；
超大的完成会报 `return_payload_rejected` 失败。

同时运行 Vite 与 API 服务的开发方式：

```sh
pnpm dev          # builds workspace packages, then runs server + web dev concurrently
```

Vite 在 `http://127.0.0.1:5173` 提供 SPA，并把 `/api` 与 `/internal` 代理到 8787 端口上的服务。
