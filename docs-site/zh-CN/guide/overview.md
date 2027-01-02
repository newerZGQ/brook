---
title: 概览
source: docs/README-FULL.md#product-intent-capture-execute-improve
---

# 概览

本页是 Brook 使用文档的入口：环境变量、资产格式、API 概览、触发器、通知、测试分层与已知限制。
简短版见根目录的 [README](https://github.com/newerZGQ/brook/blob/main/README.md)。

Brook 是一个本地、单 owner 的产品：把企业已有的经验变成可复用的工作流资产，再让工作流与多个 AI
agent 直接干活。它把固定的长流程、AI 自动化、人工门禁、显式轮次与文件状态组合起来——团队把
"如何界定需求、如何评审方案、如何处理某条约定"写一次，成为 Skill、MCP server、Agent、Workflow
或 Blueprint；之后每个用到它的项目都会通过 AI agent、确定性脚本、文件转运与 owner 决定执行这份
经验。

## 产品意图：沉淀、执行、改进

Brook 的存在理由是帮助企业对已有经验**沉淀、执行、改进**：

1. **沉淀**：把已有做法写进应用级资产——Skill 存标准与指令，MCP server 存可复用外部工具，
   Agent 存一个步骤的输入、参数、提示词、自动化、runtime 与限制，Workflow 存有序流程与人工门禁，
   Blueprint 把多个 workflow 组装成一个项目。项目特有的上下文留在项目工作区。沉淀是显式的：
   owner 编辑资产，或由 Agent 对话通过受校验的 Brook 工具完成修改。
2. **执行**：创建项目时这些定义被编译成一份冻结的 workflow。节点可以调用 AI agent、确定性脚本或
   push/pull 文件转运，需要判断的地方保留 owner 提交/评审门禁；不同节点可以选 DSH、Codex 或其他
   已注册 runtime 与模型，自动节点可以派发到远程 worker。
3. **改进**：问题与回答、评审意见、coordinator 决定、重试备注、记录、事件与工作区文件都以可读
   文件留在项目里，说明流程或指令哪里需要改。owner（或 Agent 对话）更新库、复制资产做变体，或
   组合新的 blueprint；新项目采用新定义，已有项目保持自己的冻结快照。

这里的"多 Agent"指**由工作流组织的执行**，不是没有约束的 agent 团队：一个 workflow 可以为不同节点
选择不同 runtime，多个 worker 可以跑不同项目和阶段，Agent 对话可以作为作者/运营入口通过 Brook
工具操作；但单个项目同一时刻只有一个活跃自动 attempt，owner 门禁始终是批准与最终决定的权威。
详见[产品初衷与定位](../product/vision.md)。

## 超长任务目标

Brook 的目标是让一个项目跨越多次 agent 会话与跨天等待，持续数天、数周甚至约一个月。
"超长"指日历时间与项目生命周期，而不是让单个 agent 无人运行：每个 attempt 与节点仍受输入、输出、
模型、上下文与预算约束。目标要求项目：

- **可恢复**：重启、崩溃、worker 更换或失败 attempt 都在项目文件里留下清晰状态，项目从该状态继续，
  或以明确原因失败。
- **可等待**：人工门禁可能等待数天；系统持久记录在等什么、等谁、从何时开始、如何被提醒；打开的
  浏览器不是事实来源。
- **可审计**：`progress/`、`workspace/records/`、事件与决定能说明为什么停在这里、谁决定了什么、
  下一步做什么。
- **可交接**：新的会话、worker 或经手人只凭项目文件就能接手，不需要原对话或模型上下文。
- **有界**：时间、轮次、模型成本与等待都计入预算，并有显式停止与升级规则。

当前 v0.11 实现了单 owner 的文件核心：事件 journal 重放、重启恢复、人工门禁、coordinator 重试、
循环、远程 worker 与可选外部通知。外部通知默认关闭：配置通道（P0 为 QQ 邮箱）后只发送单向、
纯文本提醒并带深链回到 Brook，动作始终在 Brook 内完成。Inbox 与外部通知是同一"需要 owner 关注"
维度的两种呈现（`packages/core/src/attention.ts`），两者条目与 id 完全一致。完整的超长任务运行时
尚未齐备：没有提醒/升级、通知动作回传、owner 委托、多用户角色与成本账本；Agent 对话未完成的 turn
与工具轨迹不保证重启后可恢复。目标与当前边界见[核心准则](../product/principles.md)准则 04。

## 版本演进

本仓库实现了 v0.4 的单 owner 核心、v0.5 的 agent 提问、v0.6 的多机执行与项目 blueprint、v0.7 的
单注册 worker 与项目内 push/pull 转运、v0.8 的 Agent 对话；v0.9 用单次手动重试与 per-workflow
coordinator 取代旧的 rework 模型并加入 workflow 级循环次数；v0.10 允许对话 agent 组装 workflow 并
声明 outputs；v0.11 加入受管的 MCP server 库与按 Agent 显式授予工具。

## 延伸阅读

内部设计记录（需求文档、技术方案、调研与实现记录）保存在仓库中以便追溯，不随本使用文档站公开。
早期 v0.4/v0.5 文档沿用旧术语：可复用步骤现在叫 **Agent**，工作流模板现在叫 **Workflow**，
blueprint 与 project 名称不变。当前产品、用法与边界以本站与 [核心准则](../product/principles.md)、
[产品初衷与定位](../product/vision.md)为准。
