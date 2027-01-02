---
title: Agent 输入与工作区文件
source: docs/README-FULL.md#agent-inputs-string-parameters-and-workspace-files
---

# Agent 输入与工作区文件

Workflow 只包含 agent 引用、边、一个 coordinator 和可选循环；它没有 workflow 级输入、输出、字符串
参数或默认配置。每个 agent 拥有自己声明的 `inputs`、`outputs`、`string_params`、prompt、自动化设置
与限制。agent 可以声明零个输入、零个输出和零个字符串参数。

**文件输入**是工作区相对的文件或目录路径，带必填标记与说明。

**文件输出**是工作区相对的文件或目录路径，带说明。所有声明的输出都是必填的。只有带 AI 或
TypeScript 脚本自动化的 agent 才能声明输出；自动化成功后 Brook 检查每个声明输出是否存在于工作区，
缺失会以 `missing_outputs` 让 agent 失败。

输入与输出由 Agent drawer 通过 Brook 工具维护；Agent Library 编辑器以只读方式显示它们。

**字符串参数**是带唯一名称、初始值、必填标记与可编辑说明的条目。一个 agent 的全部字符串参数保存在
一个工作区 JSON 文件中，路径为 `string_params.path`（扁平的 `{"name":"value"}` 对象）。创建项目时
会按声明路径写入每个 agent 的参数文件。Agent prompt 用 `{{name}}` 引用取值；取值在 attempt 时从
当前工作区 JSON 读取，因此 owner 可以在 **Files** 中编辑。说明在 Agent Library 中编辑，不写入 JSON
文件。脚本 agent 可以直接读取参数文件（例如 `ctx.readArtifact('inputs/params.json')`）。

自动化仍可在工作区中创建或修改除系统管理的 `records/` 之外的其它文件；阶段 prompt 指明要产出或
修改的文件。声明的输出必须在 prompt 中写明，agent 才知道写到哪里；引擎不会改写 prompt 或注入输出
路径。

排在最前的 agent 就是起始 agent，没有特殊的初始 agent 类型。它声明的输入就是项目的初始输入：先在
**Files** 页面（或文件 API）于项目 `workspace/` 中创建这些文件。agent 启动前 Brook 会检查每个必填
文件输入与必填字符串参数：必填文件或非空目录缺失、必填参数在 JSON 中缺失或为空时，agent 立即以
`missing_inputs` 失败；补齐文件或取值后 **Retry** 开启新轮次。可选项不会阻塞 agent。创建项目不会
预置文件输入，只写入各 agent 配置的字符串参数 JSON 文件。

超时定义在负责该步骤自动化的 agent 上，未设置时为 1800 秒。没有自动 attempt 重试，也没有最大轮次
限制。每个 agent 每轮一个 attempt；重试是 owner 或 coordinator 显式发起的动作。

Agent 输入接受任意工作区相对路径，没有强制的目录布局：不同团队可用不同目录；只有 `records/` 是系统
生成的保留路径。输入可以是文件或目录，自动化可以原地读写；阶段 prompt 决定是否需要修改输入。输入
不会被复制进 attempt 材料，目录也不会被 workflow 的发现工具枚举。

每个执行 worker 使用自己持久的本地工作区（相同相对目录结构）。目录内容必须存在于运行该 agent 的
worker 本地。远程 worker 工作区中缺失的文件输入可以从 coordinator 预置。工作区修改直接写入当前活跃
worker 的工作区。因此 **push** 与 **pull** 转运 agent 有方向：push 必须在持有源文件的 worker 上
运行并写入 coordinator 工作区；pull 在需要接收文件的 worker 上运行。
