---
title: 手动重试与 workflow coordinator
source: docs/README-FULL.md#manual-retry-and-workflow-coordinator
---

# 手动重试与 workflow coordinator

每个 workflow 定义一个 **coordinator**。它是 workflow 级的特殊角色，拥有 prompt、agent runtime、可选
模型参数、超时与 per-agent 失败预算（默认 3 次调用，可选累计 token 上限）。它不是 DAG 中的 agent，
没有 pass/fail 状态。agent 定义不再有 `retries` 与 `max_rounds`；一个自动化每轮只获得一个 attempt。

当某 agent 进入 `failed`，它的失败事件自动触发 coordinator；owner 也可以就失败 agent 询问
coordinator。coordinator 会收到冻结的 workflow、workflow 目标/描述、本段 agent 定义与原始 prompt、
当前状态、最近的失败 attempt、评论/问题、可选目标以及之前的 coordinator 决定。它可以读取工作区
文件，但不能创建、修改、删除文件或改动 workflow 定义。它通过 workflow 工具桥提交**恰好一个**结构化
决定：`retry` 某个目标 agent，或 `noop`。理由会被记录；重试时理由会注入目标 agent 下一次 attempt 的
prompt。coordinator attempt 使用与 agent 相同的 runtime 注册表；DSH worker plugin 与 Codex MCP
server 通过该工具桥暴露 coordinator 决定工具，且 coordinator attempt 没有工作区写权限。DSH、
Codex 与 fake runtime 在可用时上报 token 用量。

coordinator 自动运行，不需要 owner 确认。它可以指向本 workflow 段内已经运行过的 passed 或 failed
agent。重试会重置该目标及所有已运行的可达下游 agent（包括已通过的 review gate），中止该子树中活跃
的 attempt，并按正常依赖门禁重新执行目标。目标子树之外的并行分支不受影响。owner 做过 Reject、Stop
agent 或 Cancel waiting 之后，coordinator 不能指向该 agent 或任何重试会重跑它的祖先；owner 的手动
重试会清除这些锁。

coordinator 调用按触发 agent 独立计数。`max_calls` 默认 3，在 workflow coordinator 上配置；可选的
`max_tokens` 按同一 agent 的失败事件统计 coordinator runtime 上报的 token 用量。重试后再次失败不会
重置任一预算；agent 通过或 owner 重试则同时重置。任一预算耗尽后不再安排自动 coordinator 调用，
owner 可以手动重试。

owner 可以在任意 passed 或 failed agent 上 **Retry from this agent…**。手动重试是显式动作：它会清除
受影响 agent 的人工决定锁与 coordinator 预算；可选的重试备注只注入目标下一次 attempt 的 prompt。
目标与所有受影响 agent 按正常依赖门禁重新推进；轮次只统计执行次数，没有上限。

Blueprint 保留跨 workflow 的 handoff，自身没有 coordinator；每个被引用的 workflow 在自己的段内保留
coordinator。coordinator 与重试目标不能跨段；跨段恢复由 owner 决定。经由 handoff 的正常依赖传播
仍然生效。

v0.9 模型移除了 Request changes、Reopen、通用 rework、impact token、change request、max rounds、
per-agent retry 设置与自动 attempt 重试；已有项目不迁移。

## Coordinator 完成门禁（可选，默认关闭）

coordinator 的职责可以从"处理失败"扩展为"决定已完成的 agent 能否继续"。workflow 通过
`coordinator.gate` 启用：

```yaml
coordinator:
  agent: dsh
  prompt: |-
    …judge whether this node may continue…
  gate:
    enabled: true
    max_returns: 3   # default 3, hard limit 20
```

门禁**默认关闭**：没有 `gate` 的 workflow 保持事件流、轮次、prompt 与失败路径的 coordinator 行为不变，
已有项目不迁移。启用后，每个带 `pass_method: ai_ready` 的自动 agent（`ai`、`script`、`push`、`pull`）
在完成并产出声明输出后不会立即通过：它进入 `phase: awaiting_gate`（状态仍为 `running`），由一次 gate
咨询询问该段 coordinator 流程是否可以继续。人工门禁（`pass_method: review` / `owner_submit`）、失败
的 agent 与 `missing_outputs` 失败不进入门禁。

在 gate 咨询中 coordinator 提交一个决定：

| 决定 | 效果 |
| --- | --- |
| `{"action":"proceed","reason":"…"}` | 节点通过（`agent.passed`，`by: "gate"`），下游解锁。 |
| `{"action":"retry","target_agent_id":"…","reason":"…"}` | 把上游 AI agent 送回：`applyRetry` 重置目标及所有可达下游（含发起节点），开启新一轮，并把理由注入目标下一次 prompt（`## Recovery instruction`）。 |
| `{"action":"noop","reason":"…"}` | 不自动动作：节点保持 `awaiting_gate`，等待 owner。 |

返回次数按触发 agent 受 `gate.max_returns` 约束（按触发 agent id 持久化为 `progress/loops.yaml` 中的
`gate_returns`，`gate_consultations` 统计咨询次数）。每个触发返回的 agent 有自己的配额，因此耗尽一个
agent 的返回次数不会阻塞另一个。重试目标必须是同一段中发起节点的上游祖先、带 AI worker、已运行过、
当前未运行，且未被人工 Reject/Stop/Cancel 锁阻塞。触发 agent 的返回上限用尽后，重试不再生效：节点保持
`awaiting_gate` 并带 `agent.gate.blocked_reason`，Inbox 出现 `gate_blocked` 条目，owner 有三种动作：
`accept-gate`（让它通过）、`reopen-gate`（给该触发 agent 追加一次返回并再次咨询）、`stop-gate`
（以 `aborted_by_owner` 让节点失败，节点及其祖先进入人工锁）。coordinator 失败、超时、未做决定或
选了无效目标时，门禁同样停止并等待 owner，而不是静默通过；服务重启打断咨询时也是如此。

gate 咨询计入 `loop.coordinator_calls` / `loop.coordinator_tokens`（循环级预算），但不计入 per-agent
失败事件的 `coordinator.calls`。进入下一个 `loop` 迭代会重置 `gate_returns`、`gate_consultations`
与 `gate_return_bonus`。事件 `agent.gate.requested` / `returned` / `proceeded` / `blocked` 只保留引用
与简短理由摘录（`reason_excerpt` ≤ 200 字符）。项目页显示每个启用门禁的 per-agent 返回次数、咨询
次数与被阻塞节点，并提供三个 owner 按钮；workflow 编辑器提供门禁开关与返回上限。
