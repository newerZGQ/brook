---
title: Agent 自动化
source: docs/README-FULL.md#agent-automation-ai-scripts-and-transfers
---

# Agent 自动化

每个 workflow agent 或可复用 agent 选择一种自动化模式：**None（人工）**、**AI 自动化**、
**TypeScript 脚本**、**Push 文件到 coordinator**、**Pull 文件自 coordinator**。自动模式在 agent
进入 Running（且所需输入就绪）时运行，使用同样的超时与 attempt 追踪，并遵循 agent 的通过方式。
push 与 pull agent 始终使用 `Automation ready`（`ai_ready`），在 agent 选定的执行 worker 上运行。
其路径是工作区相对路径；结尾的斜杠表示目录，source 与 target 必须同为文件或同为目录；已存在的目标
文件会被覆盖。`Owner submit` 与 `Review` 仍然等待 owner。

脚本自动化包含内联 TypeScript 源码。Brook 把源码写入 attempt 材料目录并用 Node.js 执行（启用
TypeScript 转译）。顶层脚本照常运行；默认导出（或命名导出 `run`）会收到上下文对象：元数据、声明
的输入、`env` 中的已配置环境、材料路径，以及 `readInput(path)`、`readArtifact(path)`、
`writeArtifact(path, content)` 辅助函数。例如：

```ts
export default async function (ctx) {
  const notes = await ctx.readInput('inputs/notes.md');
  await ctx.writeArtifact(
    'artifacts/draft.md',
    `# Draft\n\n${notes}\n\nOwner: ${ctx.env.OWNER_NAME}`,
  );
}
```

脚本通过 `process.env` 获得已配置环境（与 `ctx.env` 相同）。脚本以 agent 工作区为工作目录；
`BROOK_INPUTS_DIR`、`BROOK_CURRENT_DIR`、`BROOK_STAGING_DIR`、`BROOK_WORKSPACE_DIR` 都指向该工作区。
`ctx.readInput`、`ctx.readArtifact`、`ctx.writeArtifact` 直接读声明输入、读写工作区文件；`records/`
只读。

**Context** 标签页管理本 Brook 实例的三项共享上下文：

- **Instance prompt**：描述实例核心功能的自由文本 prompt，例如持续改进某代码仓库的需求与功能。
  它会进入 workflow 的 AI attempt，并界定 Assistant 会话的使命。
- **Accessible paths**：agent 与 Assistant 可以访问的项目工作区之外的既有绝对目录（不可为符号
  链接）。每行是 `{ path, access, desc }`，`access` 为 `read` 或 `write`，可选 `desc` 会显示在
  AI agent 旁边的说明中。读写路径授予在本机执行的 AI attempt 与 DSH Assistant 会话 turn：DSH
  worker 与 Assistant 以 `additionalWritableRoots` 收到它们，Codex 线程以
  `additionalDirectories` 收到。工作区之外的读取本来就不受限，此列表授权的是写入。只读路径会作为
  上下文引用写进 prompt，并为 DSH Assistant 会话开启只读原生文件工具。远程 worker 从自己的
  `config.yaml` 读取 `context.paths` 与 prompt；脚本 agent 不沙箱化，忽略该列表。
- **Application data directory**：配置、库、项目注册表与项目的存储目录。当前目录显示在 Context 中；
  修改行为见"应用数据位置"。

每个 agent 声明的工作区文件（输入、输出、字符串参数文件与转运路径）在该 agent 编辑器的 **Agent
files** 区域编辑；Context 标签页不管理环境变量或 agent 文件。

环境变量在 **Settings** 中配置，采用 `.env` 格式（每行 `KEY=value`，支持 `#` 注释与带引号的值），
保存在 `config.yaml` 的 `environment` 下。疑似秘密的名称（匹配 api key / token / secret / password
模式）在 API 响应与 Settings 编辑器中被掩码；保持掩码不变会保留原值，删除一行即删除变量。脚本始终
拿到真实值。AI 阶段 prompt 会展开其中的 `${NAME}` 引用，未知名称保持字面。注入 prompt 的值会发送给
选定的 agent runtime。

同一 **Settings** 页面还保存 **Assistant conversation defaults**（新会话使用的 runtime、model、
provider 与 reasoning effort，存于 `config.yaml` 的 `assistant`）以及全局 **AI 并发**上限（1–64，
存于 `ai.concurrency`）。并发上限是唯一会立即影响运行中 coordinator 的设置：保存后立即提高或降低
所有项目同时运行的 attempt 数，提高会立刻启动排队中的 attempt，降低则让进行中的 attempt 完成后
再启动新的。单个项目仍然一次只跑一个 attempt。
