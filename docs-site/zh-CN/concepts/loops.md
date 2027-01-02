---
title: 工作流级循环
source: docs/README-FULL.md#workflow-level-loops
---

# 工作流级循环

workflow 定义可以设置 `loop: { count, budget? }`。每个 workflow 自己决定是否允许循环：写了
`loop` 即允许循环，`loop.count` 是该循环的迭代上限次数。允许循环时 `loop.count` 必填，取值为
正整数，不设最大次数上限；省略 `loop` 表示只执行一次。整个 workflow 段运行 `count` 次；每个
agent（包括 owner 门禁）在每轮迭代都重新运行；工作区文件在迭代间共享，attempt prompt 会包含当前
迭代序号与总数。agent 的 `round` 仍是执行计数器，持续增长。

当该段所有 agent 都通过后，循环通过重置 agent 并重启入口 agent 进入下一轮；在最后一轮则标记循环
通过并释放所有出向 handoff。失败的 agent 不会推进循环：owner 或 coordinator 重试仍停留在当前迭代。
循环通过后，在其段内做 owner 重试会重新打开最后一轮迭代，而不是重新开始计数。

在 blueprint 中，每个被引用的 workflow 独立循环，并在其最后一轮通过后才释放 handoff；blueprint
自身没有循环。`loop.budget` 可以限制该 workflow 所有迭代的 coordinator 调用次数与/或 token（与
per-agent coordinator 预算分开）。owner 重试会重置受影响段的循环级预算。

项目页显示每个循环 workflow 的迭代序号与 **Stop loop** 动作。Stop loop 是 workflow 级且立即生效的：
该段中活跃的 attempt 与 coordinator attempt 被中止，运行中的 agent 以 `loop_stopped` 失败，未决
问题被关闭，不再开始新的迭代，handoff 保持挂起。在该段做 owner 重试会清除停止并继续当前迭代。循环
状态保存在 `progress/loops.yaml`；没有循环状态文件的已有项目视为 `count = 1`。循环进入下一轮时，
workflow 的 coordinator gate 计数器（`gate_returns`、`gate_consultations`、`gate_return_bonus`）
会被重置。
