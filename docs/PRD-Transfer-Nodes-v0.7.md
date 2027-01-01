# 单注册 worker 与项目内文件转运节点 — 产品需求文档（PRD）v0.7（增量，已实现）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项目 | 内容 |
|---|---|
| 版本 | v0.7（增量，基于 v0.6） |
| 日期 | 2026-12-21 |
| 状态 | 已实现 |
| 基线 | 多机协作 v0.6 |
| 本版主题 | 每个 worker 名只保留一个当前注册；项目内 push/pull 文件转运节点 |

## 0. 摘要

本版做两件事：

1. **一个 worker 名只有一台在线注册。** 新进程用同名注册时立即顶掉旧注册；旧注册被隔离，
   不能再心跳、拉取任务、提交结果或重新注册。同名替换只能发生在同一台机器、同一份持久
   workspace 上；worker 名因此可以作为该 workspace 的稳定执行位置标识。
2. **增加 push / pull 两个自动节点。** push 把执行 worker workspace 中的文件或目录上传到
   coordinator 的项目 workspace；pull 把 coordinator 项目 workspace 中的文件或目录下载到
   执行 worker 的 workspace。两者只允许在同一个项目内使用，不做版本管理，目标已存在时覆盖。

## 1. 为什么需要

远程节点产出的文件留在执行 worker 的本地 workspace，coordinator 和其他 worker 看不到。
当一个下游节点在另一台 worker 上执行、并且需要上游产物时，需要显式的转运步骤：

```text
worker A: 上游节点 → push(source → coordinator target)
coordinator: 项目 workspace 中的文件
worker B: pull(coordinator source → target) → 下游节点
```

push 节点必须在持有源文件的 worker 上执行；pull 节点在接收文件的目标 worker 上执行。
由于一个 worker 名现在只有一个当前注册，节点只需配置 worker 名，不再需要绑定注册实例。

## 2. Push / Pull 节点语义

- 节点自动化模式增加 `push` 与 `pull`。一个节点只能有一种自动化模式（AI、script、push、pull）。
- 路径都是 workspace 相对的；末尾 `/` 表示目录。source 和 target 必须同为文件或同为目录。
- **push**：source 在执行 worker 的 workspace；target 在 coordinator 项目 workspace。
- **pull**：source 在 coordinator 项目 workspace；target 在执行 worker 的 workspace。
- 两个节点都必须使用 `Automation ready`（`ai_ready`）通过方式；传输成功后自动通过。
- 目标已存在时直接覆盖；目录采用合并覆盖（同名文件覆盖，目标中多余的文件保留）。
- 不保留历史版本，不建立 artifact 标识，不做跨项目访问。
- source 缺失、路径非法、hash 不匹配或传输失败时节点按现有重试/超时规则失败。
- push 的声明输出在 coordinator 上校验（上传完成之后）；pull 的声明输出在目标 worker 上校验。

## 3. 传输与安全约束

- 仍由 coordinator 中转，worker 不监听入站端口，不直接互连。
- 文件按块读取/写入（每块 512 KiB），传输工具调用复用 attempt token 和 Attempt Tool API。
- 路径必须位于项目 workspace 内，拒绝绝对路径、`..`、反斜杠和 `records/`。
- 源和目标中的符号链接被拒绝；特殊文件不传输。
- push 的每个文件在最后一块携带 SHA-256，coordinator 校验通过才认为该文件写完。

## 4. Worker 注册

- `WorkerManager` 每个 worker 名至多保留一个远程注册。
- 新注册与当前注册同名但实例不同时：旧注册立即失效，旧的在途尝试按 `worker_lost` 失败，
  待派发任务失败，调度器按既有规则重试。
- 被顶掉的实例 id 被加入隔离集合；它再注册会得到 409，旧 worker 进程停止而不是重新争夺名字。
- 同名替换要求同一台机器、同一 `BROOK_APP_DATA`，否则持久 workspace 不一致。

## 5. 非目标

- 跨项目文件传输、共享外部目录、S3/对象存储。
- 文件版本、历史、冲突合并策略、传输队列或中心化 artifact 库。
- 多 coordinator、worker 认证、公网暴露。
