---
title: Blueprint 与项目组合
source: docs/README-FULL.md#blueprints-and-project-composition
---

# Blueprint 与项目组合

workflow agent 可以选择执行 worker：使用 workflow 默认值，或由 agent 覆盖。编辑器提供包含 `local`、
worker preset 与当前已注册 worker 名称的选择列表。preset 可以在 worker 以该名称注册前先在 Workers
页创建。远程 attempt 在工作机本地工作区写文件，除非有 push 转运 agent 把它们复制到 coordinator，
否则这些文件不会回到 coordinator。目标 worker 上的 pull 转运 agent 会把 coordinator 的文件复制进
本地工作区。

**Blueprint** 把一个或多个 workflow 引用组合成可复用的项目流程。Blueprint 遵循与 agent、workflow
相同的名称唯一性与自动 id 规则。Blueprint 位于 `<app-data>/blueprints/`，可以多次包含同一个
workflow，并增加跨 workflow 的 handoff。每个 workflow 条目按 id 引用 workflow，因此 workflow 与
agent 的编辑立刻在 blueprint 中生效。创建项目时引用的 workflow 被编译成项目级 agent id、一份冻结
workflow 以及冻结的 skill 与 MCP server 快照。

blueprint 编辑器与 workflow 编辑器使用同一套拖拽画布。每个 workflow 是一个可拖拽容器，显示其 agent
与内部边；从一个 agent 拖到另一个 workflow 的 agent 即建立 handoff。workflow agent 在 workflow
编辑器中编辑，不在 blueprint 内编辑；右侧栏显示被引用的 workflow 名称、连接与只读 agent 信息，不暴露
内部连接键或 workflow id。

被引用的 workflow 变化时 blueprint 跟随变化；指向已删除 agent 的连接会被报为无效，并阻止创建项目
直到 owner 修复。每个被引用的 workflow 在自己的段内保留自己的 coordinator；blueprint 本身没有
coordinator，也没有跨段 coordinator。每个被引用的 workflow 也会先完成自己的循环迭代再释放 handoff。
已有项目永不变化；若旧的组合仍需用于未来项目，请复制 blueprint。
