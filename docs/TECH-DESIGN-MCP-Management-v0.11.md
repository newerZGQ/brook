# MCP 服务器库与 Agent 工具组装 — 需求分析与技术方案（v0.11）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项目 | 内容 |
|---|---|
| 版本 | v0.11-design.1 |
| 日期 | 2026-12-30 |
| 状态 | 已实现（待验收） |
| 基线 | `README.md`、`docs/PRINCIPLES.md`、`docs/TECH-DESIGN-Agent-Assembled-Workflows-v0.10.md` |
| 范围 | 应用级 MCP 服务器库；Agent 选择 MCP 服务器和工具；DSH / Codex 每次 attempt 注入；项目快照；UI、API 和 Agent 作者工具 |

## 0. 结论

新增一个独立的 **MCP** 资产管理模块，而不是把 MCP 塞进 Skill 或 Context：

- **MCP 服务器是连接资产**：它回答“如何连接一个 MCP server”，只含非秘密的连接定义。
- **Agent 的 MCP 绑定是能力授权**：它回答“哪个 Agent 可以使用哪台服务器的哪些工具”。没有绑定就不注入。
- **环境变量独立于 Context**：MCP 只引用共享环境变量名，不保存变量值；Context 管理实例提示词、可访问路径和应用数据目录。
- **项目快照冻结连接定义和工具授权**：已有项目不会被库的后续编辑改变；但远端服务器实际提供的工具仍可能变化，因此每次 attempt 都要校验。
- **每次 attempt 启动独立连接**：不维护全局常驻 MCP 进程池；attempt 结束、失败或被取消时关闭连接和 stdio 子进程。
- **只在 AI 自动化 Agent 上启用**：协调者、脚本、传输、手动节点以及 Agent 对话助手不在本期获得外部 MCP 工具。

这个拆分是本期方案的核心。Skill 是“写给 Agent 的指令”，Context 是“Agent 可访问的运行资源”，MCP 是“Agent 可以调用的外部工具”。后者的配置可执行、带凭据、会产生外部副作用，不能沿用 Skill 的“选中即注入文本”的简单模型。

## 1. 现状与缺口

当前应用级库包括：

| 资产 | 文件位置 | Agent 如何获得 |
|---|---|---|
| Skill | `<app-data>/skills/<id>.yaml` | `ai.skills` 按 id 选择，项目创建时快照，执行时注入 prompt |
| Agent | `<app-data>/agents/<id>.yaml` | Workflow 通过 id 引用 |
| Workflow / Blueprint | 其他应用级库 | Workflow 引用 Agent，Blueprint 引用 Workflow |
| Context | `config.yaml` 的 `context.prompt`、`context.paths` 和应用数据目录 | 全局生效；Agent 的文件声明在 Agent 编辑页维护 |
| 环境变量 | `config.yaml` 的 `environment` | Settings 配置；脚本、prompt 插值和 MCP 引用 |

已有 MCP 代码都是产品内部桥接：

- `apps/server/conversation-mcp.mjs` 把 Agent 对话的工具调用转发给 Brook；
- DSH / Codex 适配器内置用于 owner question 和 coordinator decision 的 MCP server；
- 这些 MCP 配置由适配器生成，用户不可见、不可复用，也不作为 Agent 的普通能力。

目前没有：

1. 用户可创建、编辑、复制、测试的连接定义；
2. Agent 级别的 MCP 选择和工具授权；
3. DSH / Codex 的用户 MCP 注入；
4. 项目创建时的 MCP 快照；
5. 对话 Agent 通过 Brook 工具组装 MCP 的路径。

## 2. 需求分析

### 2.1 要解决的问题

一个企业团队希望把公司内部系统或现成的 MCP server 接给 Brook：

- 同一个 GitHub / 工单 / 数据库 MCP server 被多个 Agent 复用，而不是每个 Agent 复制一份命令和 URL；
- 只让需要它的 Agent 拿到它，并且只开放需要的工具；
- 凭据只存在一个地方，可以轮换，不进入项目文件、快照、日志或 Agent 输入；
- 本机 Agent 和远端 worker 上运行的 Agent 使用同一个项目定义；
- 已运行的项目保持原定义，不会因为有人编辑库而悄悄换连接；
- 出问题时，用户能看懂是连接失败、变量缺失、工具不存在还是被策略拒绝；
- 用户也可以在 Agent 对话里说“给这个 Agent 接上某 MCP server”，由助手完成库编辑和 Agent 绑定。

### 2.2 功能要求

| 编号 | 要求 |
|---|---|
| R1 | 应用级 MCP 库支持列表、查看、创建、修改、复制、删除和校验。 |
| R2 | 一个 MCP 服务器定义支持 stdio 与 Streamable HTTP 两种传输。 |
| R3 | Agent 通过稳定的 server id 绑定 MCP 服务器，不需要在 Agent 中复制连接配置。 |
| R4 | 绑定必须指定工具范围：显式工具列表，或显式选择 `all`。不能默认隐式授权全部工具。 |
| R5 | MCP 定义没有专用秘密字段；stdio 环境变量和 HTTP 认证头只能通过 共享环境变量名引用；静态请求头只用于非秘密元数据。 |
| R6 | 创建项目时复制所引用的服务器定义并校验；已有项目使用自己的快照。 |
| R7 | DSH 和 Codex 适配器仅向 attempt 注入当前 Agent 绑定的服务器，并在运行时强制工具范围。 |
| R8 | attempt 结束时关闭连接；取消、超时和失败都不能遗留 stdio 子进程。 |
| R9 | 连接失败、环境变量缺失、工具不存在、工具调用被策略拒绝都有明确错误。 |
| R10 | 提供只读探测能力：列出工具，不调用工具；它可以在保存前测试草稿。 |
| R11 | Web UI 提供 MCP 页面和 Agent 编辑器里的绑定/工具选择。 |
| R12 | Agent 对话的 Brook 工具支持 MCP 资源的 CRUD、校验和探测，并更新内置操作说明。 |
| R13 | MCP 的修改、项目快照和删除规则与 Skill 保持一致：库内共享、项目内冻结、被 Agent 引用时不可删。 |

### 2.3 非目标

以下不在 v0.11 范围内：

- 交互式 OAuth 授权、浏览器回调、自动刷新 OAuth token；
- MCP registry 浏览、市场、远程共享、多用户权限；
- 长驻 MCP 连接池、跨 attempt 共享服务器会话；
- 每个工具单独的运行时人工确认 UI；
- 以 MCP resources、prompts、sampling、elicitation 作为产品契约；本期只承诺 tools；
- 把 MCP 授权给 coordinator、脚本 Agent、传输 Agent 或 Agent 对话助手自己执行；
- 项目内单独覆盖 MCP 定义，或项目创建后升级快照；
- 自动把共享环境中的所有环境变量传给 MCP server；
- 对任意第三方 MCP 服务器做安全审查或内容脱敏。

### 2.4 关键约束

**约束 A：无人值守的 attempt 没有逐次审批。**  
工作流 Agent 在后台自动执行，不能在某个 MCP 工具调用发生时停下来等 owner 点击“允许”。因此，**Agent 绑定中的工具范围就是授权**。它必须由 owner 显式选择，并在每次调用时由适配器强制执行；不能只依赖“模型不会调用”或 MCP 工具的 `readOnlyHint`。MCP annotation 是服务器自报的提示，不是可信权限来源。

**约束 B：MCP 服务器是可执行代码。**  
stdio 服务器由运行 attempt 的机器启动，继承 worker 的操作系统权限；它不是工作区沙箱里的命令。选择 stdio server 等同于信任该命令及其依赖。UI 必须写明这一点。命令按数组直接 `spawn`，不经过 shell 拼接。

**约束 C：一个项目可能不存在唯一的执行环境。**  
本地 attempt 在 coordinator 机器执行，远端 attempt 在 worker 自己的 workspace 执行。MCP server 命令、网络可达性、共享环境变量都在执行机器上解析。项目和任务可以携带**不含秘密值**的连接定义，但不能把 coordinator 的秘密带给 worker。每个 worker 需要自己具备命令、网络和变量值。

**约束 D：可以冻结定义，不能冻结远端行为。**  
项目快照能冻结 URL、命令、参数、环境变量引用和工具白名单；不能冻结远端服务器升级后新增、删除或改变行为的工具。因此：

- 显式工具列表在工具消失或调用被拒时失败；
- `all` 明确接受“服务器以后新增的工具也自动可用”；
- 每次 attempt 开始前要确认连接可用和所选工具存在，不能静默退化成“没有 MCP 工具继续跑”。

**约束 E：MCP 认证值只有一个入口。**  
MCP 的认证值只来自执行机器配置中的 共享环境变量。MCP 定义只记录变量名。值不进入 `<app-data>/mcp-servers`、`project.yaml`、`progress/workflow.yaml`、attempt manifest、launch patch、Codex 配置文件或 UI 返回值。静态请求头、命令参数和 URL 只允许非秘密内容；它们不能完全靠自动校验识别隐藏的 token，必须由 owner 遵守，校验器对常见认证头和凭据形态给出错误或警告。

**约束 F：MCP server 不应继承 runtime 的模型凭据。**  
stdio server 不能看到 DSH / Codex 自己的模型 provider API key、工具桥 token 或其他未声明的进程环境变量。适配器必须验证所用 runtime 能清除环境后再注入绑定变量；若某个 runtime 无法做到这一点，就不能安全地支持 stdio MCP，或必须用可验证的环境隔离方式启动。

### 2.5 被否决的替代方案

| 方案 | 问题 | 结论 |
|---|---|---|
| MCP 配置直接写在 Agent 上 | 重复配置、凭据可能被复制、无法查看使用情况、无法统一测试 | 否决 |
| 把 MCP 作为 Context 的一部分，默认所有 Agent 可用 | Context 是全局共享资源；MCP 带外部副作用和工具权限，不能默认继承 | 否决 |
| 把 MCP 当 Skill 管理 | Skill 只注入指令，不启动进程、不处理 HTTP、不授权工具 | 否决 |
| 由 Brook 统一托管所有 MCP 连接，再经网关暴露给 Agent | 能统一审计和过滤，但本地 stdio 服务器必须在执行机器上运行；远端 worker 和 workspace 依赖会变成跨机代理 | 本期否决 |
| 每次 attempt 由各 runtime 原生注入 | 与 DSH / Codex 的现有能力吻合，配置不落地到项目，生命周期跟随 attempt | **采用** |

## 3. 产品方案

### 3.1 MCP 页面

主导航新增 **MCP**。页面像 Skill 页面一样列出服务器，每行至少显示：

- 名称和 id；
- stdio / streamable-http；
- 被多少个 Agent 使用；
- 依赖的 共享环境变量名，以及这些变量当前是否已配置（只显示状态，不显示值）；
- 校验状态。

编辑器包含：

- 名称、描述、传输类型；
- stdio：命令、参数、环境变量映射；
- Streamable HTTP：URL、普通请求头、认证头到 共享环境变量的映射；
- “探测”按钮：连接一次，列出工具及简介，随后关闭；不调用任何工具；
- 复制、删除和版本冲突提示。

MCP 资产没有全局 `enabled` 开关。**是否启用由某个 Agent 是否绑定它决定**。这样不会存在“库里启用但不知道哪些 Agent 能调用”的隐式状态。

### 3.2 Agent 编辑器

Agent 的 AI 配置下新增 **MCP servers** 区域：

- 从已有 MCP 库选择服务器；
- 每个绑定选择工具范围：
  - **Selected tools**：勾选具体工具；
  - **All tools**：明确选择，并提示未来新增工具也会自动暴露；
- 显示工具名显示为服务器原始工具名；运行时看到的 `mcp__<server>__<tool>` 命名由适配器生成；
- 可以链接到 MCP 页面查看连接配置；
- 如果服务器的工具清单还没加载，需要先探测或显式选择 `all`，不能静默保存为空授权；
- Agent 运行时若不支持 MCP，编辑器显示错误并阻止保存。

工具范围保存在 Agent 上，因此复用的 Agent 在它出现的每个 Workflow 中得到相同授权。需要不同工具集合时，复制或新建 Agent，而不是在 Workflow 上覆盖。

### 3.3 Context 与 Settings 页面

- 共享环境变量仍是唯一输入秘密值的地方；
- Settings 可以只读展示哪些 MCP 服务器引用了某个环境变量，便于在轮换或删除前知道影响范围；
- 不把 MCP 定义、工具范围或服务器运行状态放进 Context；
- MCP 页面不提供一个可直接看到明文秘密的输入框。

### 3.4 探测和错误可见性

探测是 owner 触发的、非持久化的只读操作。它：

- 启动一次 stdio 命令或连接 HTTP 地址；
- 执行 MCP 初始化并 `tools/list`；
- 不执行 `tools/call`；
- 返回工具名、标题、描述和原始 annotation（annotation 明确标注为服务器自报，不代表授权）；
- 返回后关闭连接和进程；
- 不把结果写成项目状态，不缓存为事实来源；
- 错误中不包含解析后的秘密值。

因为 stdio 探测会执行本机命令，UI 必须提示“探测会启动服务器进程”。Agent 对话中的探测工具也遵守同样限制，并且操作说明要求先向 owner 确认；该确认仍是模型约束，不是强制的服务端审批闸门，与现有 Agent 对话策略一致。

## 4. 数据模型

### 4.1 MCP 服务器定义

建议新增 `packages/contracts/src/mcp.ts`，schema 为 `mcp-server/v1`：

```yaml
schema: mcp-server/v1
id: github
name: GitHub
revision: 1
description: GitHub issues and pull requests

transport: stdio
command: npx
args: ["-y", "@modelcontextprotocol/server-github"]
env:
  # 子进程环境变量名: 共享环境变量名
  GITHUB_PERSONAL_ACCESS_TOKEN: GITHUB_MCP_TOKEN
```

```yaml
schema: mcp-server/v1
id: docs
name: Docs MCP
revision: 1
description: Read-only docs search

transport: streamable-http
url: https://mcp.example.internal/mcp
headers:
  X-Brook-Client: "1"
credentials:
  # 请求头名: 从哪个 共享环境变量取值
  Authorization:
    env: DOCS_MCP_TOKEN
    prefix: "Bearer "
```

约定：

| 字段 | 规则 |
|---|---|
| `id` | 与库 id 相同，固定不可改；使用 `^[a-z0-9][a-z0-9-]{0,31}$`。DSH 的 server namespace 最长为 32 个字符，直接用 id 作为 namespace，避免额外映射。 |
| `name` | 库内唯一，可按现有规则改名。 |
| `revision` | 每次更新递增，写入冲突检查使用它。 |
| `transport` | `stdio` 或 `streamable-http`。旧式 HTTP+SSE 不在本期支持。 |
| `command` / `args` | 只用于 stdio；按数组直接启动，不经过 shell，不做 `${ENV}` 等模板展开。 |
| `env` | 只用于 stdio；映射“子进程变量名 → 环境变量名”，不存值。 |
| `url` | 只用于 streamable-http；校验为 http/https URL，不内嵌账号密码。 |
| `headers` | 只放非秘密的静态请求头；认证用的头必须走 `credentials`。根据常见认证头名称做校验/警告，防止把 `Authorization`、`Cookie` 等直接写进静态头。 |
| `credentials` | 映射“HTTP 头名 → `{ env, prefix? }`”；`env` 是 环境变量名。只支持把变量值放入请求头，不支持把秘密放进 URL 或命令行参数。 |
| 变量命名 | `env` / `credentials` 引用的 环境变量名不能是运行时或桥接保留名（`BROOK_*`、`DSH_*`、`CODEX_*`、`OPENAI_*`、`DEEPSEEK_*`、`PATH`、`HOME` 等），避免覆盖工具桥 token、模型凭据或运行时进程环境。 |
| 大小限制 | 名称、描述、参数数量、参数长度、URL、头数量等沿用库字段的合理上限；工具名称和数量不在定义中硬编码。 |

秘密值不支持的路径要明确：如果某个 MCP server 只能通过启动参数接收 token，应使用读取环境变量的启动包装脚本，或等待后续版本；本期不提供 `${SECRET}` 参数替换。

特殊 id：`brook`、`brook_ask` 以及以 `brook-` / `brook_` 开头的 id 保留给适配器内置 MCP 桥，库校验不允许使用，避免与系统工具命名空间冲突。

### 4.2 Agent 中的绑定

`aiSpecSchema` 增加：

```ts
export const mcpBindingSchema = z.object({
  server: z.string().min(1),
  tools: z.union([
    z.literal('all'),
    z.array(z.string().min(1)).min(1),
  ]),
});

// aiSpecSchema
mcp: z.array(mcpBindingSchema).default([]),
```

Agent 文件示例：

```yaml
ai:
  agent: dsh
  prompt: ...
  skills: [prd-style]
  mcp:
    - server: github
      tools: [search_issues, get_issue]
    - server: docs
      tools: all
```

规则：

- `tools` 必填；不能省略，也不能是空数组；`all` 必须显式写出；
- 同一 Agent 不能重复绑定同一 `server`；
- `server` 必须存在于应用级 MCP 库；
- 只有具有 `ai` 自动化的 Agent 可以有 `mcp`；脚本、push、pull 节点设置 `mcp` 是校验错误；
- `mcp` 只存在 Agent 定义中，不新增 Workflow 级 MCP 配置；
- Coordinator 的 schema 不增加 MCP；项目创建不会把 Agent 的 MCP 授权给协调者；
- Agent 复制会复制绑定；Agent 改名不影响绑定，因为引用的是 server id。

`tools` 中的名字是 MCP server 返回的**原始工具名**，不是 DSH/Codex 加上 namespace 后的模型可见名。这样 Agent 定义不依赖某个 runtime 的命名和归一化规则。

### 4.3 项目快照

项目创建时，收集冻结 Workflow 中所有 Agent 的 `ai.mcp[].server`，去重后：

1. 从 MCP 库读取当前定义；
2. 任一缺失则项目创建失败，并列出 Agent / server；
3. 将定义复制到：
   `progress/mcp-servers/<server-id>.yaml`；
4. 在 `project.yaml` 中记录，例如：

```yaml
mcp_snapshots:
  - id: github
    name: GitHub
    revision: 3
    sha256: "..."
    path: progress/mcp-servers/github.yaml
```

`workflow.yaml` 仍然只保留 Agent 的绑定（server id 和 tools），不复制定义。执行时由项目快照解析定义。这样保持与 Skill 相同的引用结构：

- 编辑库：影响之后新创建的项目；不影响已有项目；
- 删除库：被 Agent 引用时不允许；已有项目仍有自己的快照；
- 已有项目需要新 MCP：没有“就地升级”操作；按当前规则创建新项目或复制项目流程重新生成。

注意快照只冻结非秘密定义。`env` 和 `credentials` 中的变量名会随快照保存，变量值不会。执行机器上的共享环境变化会立即影响已有项目对变量的解析，这是有意的凭据轮换能力。

### 4.4 执行协议

`TaskPackage` 增加只含非秘密信息的 MCP 绑定：

```ts
export interface TaskMcpServer {
  id: string;
  name: string;
  revision: number;
  sha256: string;
  transport: 'stdio' | 'streamable-http';
  command?: string;
  args?: string[];
  env?: Record<string, string>; // 子进程变量名 -> 环境变量名
  url?: string;
  headers?: Record<string, string>;
  credentials?: Record<string, { env: string; prefix?: string }>;
  tools: 'all' | string[];
}
```

`AttemptRequest` 还携带当前执行机器上解析出的**仅被本次绑定引用**的变量值。该字段不写入 attempt manifest，不经过项目文件。远端 worker 用自己的 `config.yaml` 解析变量，coordinator 不把变量值随任务发送。

流程：

1. 项目快照和 Agent 绑定确定本次授权；
2. 执行机器解析需要引用到的 环境变量；
3. 适配器在启动模型前做 MCP 预检：连接、列出工具、确认显式工具存在；
4. 连接不足或工具缺失则 attempt 失败，不启动模型；
5. 预检通过后，runtime 以原生方式配置 MCP server，并再次建立自己的连接；
6. 模型执行期间，适配器强制检查每次工具调用是否在绑定范围内；
7. attempt 结束、失败或取消时释放连接和进程。

预检会增加一次短暂连接，某些 stdio server 会被启动两次（预检一次，runtime 再启动一次；DSH 自身还可能做一次 stdio 协商探测）。这是为了保证“失败在模型运行前明确发生”。如果以后需要优化启动耗时，可以引入受控的每 attempt MCP broker，但不在本期引入全局常驻池。

MCP 启动、认证、工具缺失或授权拒绝都按普通 attempt 失败处理：Agent 进入现有的 `failed` / `agent_failed`，协调者仍可诊断并请求重试。具体错误以 `mcp_server_unavailable`、`mcp_credentials_missing`、`mcp_tool_missing`、`mcp_tool_denied` 等 attempt / event 错误码记录，不新增工作流状态或失败原因；重试会建立新的 MCP 会话。错误详情必须能在项目的事件或 runtime trace 中检查，不能让模型只看到“没有这个工具”而用户不知道原因。

### 4.4.1 “动态配置”的边界

这里的“动态”只发生在作者阶段，不发生在执行中的模型回合里：

- **Agent 之间可以不同**：每个 Agent 的 `ai.mcp` 独立，可以绑定不同服务器、不同工具集合；一个 Agent 也可以同时绑定多个服务器。
- **作者可以随时改**：通过 UI / API / Agent 对话助手修改 Agent 的 MCP 绑定。改动对引用该 Agent 的后续项目生效；已有项目继续使用创建时的冻结绑定。
- **模型可以在已授权工具中动态选择**：一次 attempt 可以同时拥有多个 MCP server 的多个工具，模型根据任务选择调用哪个工具；工具列表或工具内容可以动态加载，但服务器集合和授权集合不变。
- **模型不能在运行中新增或切换服务器**：attempt 开始时绑定被固定。模型不能自己启动一个新的 MCP server、改变连接配置、扩大工具白名单或申请新的凭据。要使用另一个服务器，必须先修改 Agent 或换一个 Agent，再进入下一次项目 / attempt。
- **同一 Agent 没有项目级 MCP 覆盖**：项目只解析并冻结 Agent 已有的绑定，不在项目内另加 `mcp` 配置。若同一个 Agent 在不同项目需要不同 MCP，应使用不同的 Agent（复制后修改），或在流程中安排不同 Agent。

这是有意的边界：工作流 attempt 无人值守，不能在想扩大权限时等待 owner 审批；如果运行中的模型可以临时增加服务器，就会绕过项目快照、工具授权和凭据引用规则。若以后确实需要运行期激活，应先设计“预先声明可激活池 + owner 审批”的机制，而不是让模型直接创建任意连接。

### 4.5 生命周期与执行位置

- 连接的 scope 是一次 attempt。不同 attempt、不同 Agent 使用不同的 MCP 会话；
- 同一 attempt 中，同一 server 的多个工具调用共享该次连接；
- stdio server 的工作目录是本次 attempt 的 Agent workspace；
- stdio 子进程使用执行机器上的操作系统权限，不受 workspace sandbox 约束；它的环境只包含适配器的最小基线和绑定明确引用的变量；
- HTTP server 的认证头由 runtime 在发请求时组装，不写入项目文件；
- 远端 worker 自行启动服务器；worker 没有对应命令、网络或 环境变量时，attempt 以清晰的 MCP 错误失败；
- 取消和超时必须终止 stdio 子进程并关闭 HTTP 连接；不能把孤儿进程留给下一个 attempt。

### 4.6 工具授权强制执行

工具范围不能只靠把工具从 prompt / tool list 中过滤来实现。

- **Codex**：在生成的 MCP 配置中使用原生工具白名单（`enabled_tools`）限制可调用工具；`all` 不设置白名单。
- **DSH**：`dsh-mcp-client` 的 MCP server 配置本身不提供按 server 的工具白名单。通过 Brook 自己的 `@brook/dsh-worker-plugin` 为该 attempt 安装执行前 guard，拒绝不在绑定中的 `mcp__<server>__<tool>` 调用。要覆盖 DSH 的 eager 和 on-demand 两种工具加载路径，不能只依赖工具列表过滤；on-demand 加载出来的工具也必须经过 guard。
- **其他 runtime**：如果无法在调用时强制范围，Agent 校验必须视为不支持该绑定，不能降级为“暴露全部工具”。
- **工具摘要**：显式列表中的工具在服务器端消失时，预检失败；`all` 允许服务器新增或删除工具，但 guard 仍只放行当前 `all` 语义下的工具。
- **工具身份**：白名单比较使用 MCP 原始 `(server, tool)` 身份。runtime 的公开工具名归一化/哈希不能作为配置里保存的授权键。

MCP server 的 `readOnlyHint`、`destructiveHint` 等 annotation 只用于展示，不能自动改变授权，也不能自动放行或拒绝调用。

## 5. 适配器设计

### 5.1 Runtime capability

在 `AgentRuntimeDescriptor.capabilities` 增加 MCP 能力声明，例如：

```ts
mcp: {
  stdio: true;
  streamableHttp: true;
  toolFilter: 'guard' | 'config' | 'none';
}
```

Agent / Workflow 校验时，如果已知 runtime 的 `toolFilter` 为 `none` 或不支持所选 transport，应报错误。`fake` 和未实现 MCP 的自定义 runtime 不声明能力。

### 5.2 DSH

每次 attempt 生成的 `dsh-launch.patch.yml` 中按绑定的 server 追加 `@deepseek-ai/dsh-mcp-client` 条目：

- `serverName` 使用 MCP 库 id；
- stdio 使用 `command` / `args`，并把选定变量以对 `process.env` 的引用传给 mcp-client 的 `env`，不在 patch 中写秘密值；
- streamable-http 使用 `url` / `headers`；认证头通过环境引用/凭据模板解析，启用运行时的脱敏能力，不能把 token 展开到项目文件；
- 只追加当前 Agent 绑定的 server，不能沿用部署环境中碰巧已存在的其他 MCP server；
- 启动失败必须显式导致 attempt 失败，不能依赖 DSH 启动策略在 MCP 失败时静默降级；
- 工具范围由 worker plugin 的 guard 实施，而不是只修改工具列表；
- coordinator 和 conversation 的既有补丁不注入用户 MCP。

### 5.3 Codex

在 Codex 线程的 MCP 配置中合并用户绑定的 server，不能用用户配置覆盖内置 `brook_ask` / `brook` server，也不能让用户 server 使用保留命名空间：

- stdio 使用 command/args/env/env_vars 映射；
- streamable-http 使用 URL 和原生 headers / 环境头映射能力；
- 显式工具写入 `enabled_tools`；`all` 不写；
- 需要的变量由执行机器注入 Codex 子进程环境，值不进入线程配置或项目文件；
- 采用“显式工具授权即执行授权”的 unattended 模式；不能在后台等待交互式审批，否则工具调用应失败而不是静默挂起。

DSH / Codex 的实际字段名、审批模式和可用的环境头机制，要在实现前用当前安装版本做适配器 spike 验证；本方案不以猜测的 SDK 字段作为验收依据。

### 5.4 运行时之间的兼容边界

- 本期两种传输在 DSH 和 Codex 都支持后才宣布通用；任何一方未验证的能力，不得仅在 UI 上显示为可用；
- 工具导致的结果内容、图片、资源链接的支持按 runtime 自身能力处理，不纳入跨 runtime 的一致性承诺；
- 某个 runtime 不支持 MCP 资源/提示模板/elicitation 时，不改变 MCP tools 的授权语义；
- 预检和 guard 共用一套原始工具名和 server id，不能把 runtime 归一化后的名字当作配置真值。

## 6. API、文件与 UI 接口

### 6.1 文件与配置

新增：

- `<app-data>/mcp-servers/<id>.yaml`；
- `AppConfig.paths.mcpServers`（可选，默认 `<app-data>/mcp-servers`）；
- 项目内 `progress/mcp-servers/<id>.yaml`；
- `project.yaml` 的 `mcp_snapshots`。

不新增项目运行状态文件。MCP 服务器没有常驻健康状态；探测结果不是事实来源。执行期间的 MCP 调用轨迹仍由 runtime 的 session trace 记录。

### 6.2 HTTP API

与 Skill API 对齐：

- `GET /api/mcp-servers`
- `POST /api/mcp-servers`
- `GET /api/mcp-servers/:id`
- `PUT /api/mcp-servers/:id`
- `DELETE /api/mcp-servers/:id`
- `POST /api/mcp-servers/:id/duplicate`
- `POST /api/mcp-servers/validate`
- `POST /api/mcp-servers/probe`（请求体是完整草稿，不要求先保存）

状态变更沿用现有 `If-Match` / revision 冲突语义。SSE 增加 `mcp.changed`。列表不返回任何变量值；只返回变量名及其是否已配置。

### 6.3 Agent 作者工具

扩展 Brook 对话工具：

- 通用 `brook_overview` / `brook_list` / `brook_get` / `brook_validate` / `brook_create` / `brook_update` / `brook_duplicate` / `brook_delete` 的资源种类增加 `mcp-servers`；
- 新增受限的 `brook_probe_mcp_server`，用于列出工具，不调用工具；
- 操作说明增加 `brook-author-mcp`，要求编辑前先读取指南，并提醒探测会执行本机命令、修改共享服务器会影响未来项目；
- `brook_get` 永远不返回 环境变量值；Agent 只能看到变量名和 `configured` 状态。

### 6.4 客户端页面

- 新增 `/mcp` 路由和导航；
- MCP 列表、编辑器、探测结果和影响面板；
- Agent 编辑器加入绑定区域，并链接到对应 MCP 详情；
- Settings 页的环境变量行可显示被哪些 MCP server 引用；
- 不增加独立的 MCP 运行监控页；运行结果通过 attempt / session trace 查看。

## 7. 安全与可见性边界

1. **秘密不进入快照**。快照中的 `env` / `credentials` 只保存变量名；attempt manifest 只保存 server id、工具范围和配置摘要。测试需要扫描所有项目文件和适配器启动文件，确保不含解析后的变量。
2. **只按需传递变量**。不能因为共享环境中设置了 20 个变量，就把它们全部传给每个 MCP server。只把该绑定实际引用的变量加入该 attempt 的环境。
3. **stdio 不是沙箱**。owner 选择 stdio server 就是允许执行该命令；MCP server 可以访问本机权限允许的资源。不能把 MCP 页面的“已授权工具”误解为“已沙箱化服务器”。
4. **MCP 返回内容是不可信输入**。server instructions、工具描述、工具结果可能包含提示注入；它们进入模型上下文，不成为 Brook 的系统规则。产品不能承诺自动脱敏这些内容；凭据不得由 server 返回，也不应让 server 返回凭据。
5. **服务器定义本身也是可执行配置**。Agent 对话可以创建定义，但本地探测和实际 attempt 才会启动它；操作说明要求先向 owner 确认。没有交互式审批 UI 时，不得宣称服务端已强制确认。
6. **授权变更的影响范围要可见**。编辑库中的 server 只会改变未来项目或未来 attempt 中从当前库解析出的定义；已有项目使用冻结快照。Agent 的 `all` 工具范围在服务器新增工具时自动扩大，UI 必须提前说明。
7. **环境变量轮换是显式运维动作**。已有项目快照里只有变量名，因此轮换值会在下一次 attempt 生效；不要通过把秘密写入 server 定义来“固定”它。
8. **管理员/worker 边界**。远端 worker 用自己的共享环境和机器环境；coordinator 的探测不能代表 worker 的可用性。UI 的探测结果要标明默认在当前 coordinator 本机执行。

## 8. 验收场景

至少覆盖：

1. 创建一个 stdio MCP 服务器，引用 `GITHUB_MCP_TOKEN`，共享环境中有该变量；探测列出工具，关闭进程，不调用任何工具。
2. 创建一个 Streamable HTTP 服务器，认证头引用 环境变量；保存、列表、编辑、复制和 revision 冲突行为与 Skill 一致。
3. Agent 绑定该 server，显式只选两个工具；Agent 校验通过；使用不存在的 server、重复绑定、对无 AI 的节点绑定、使用不支持 MCP 的 runtime 都被拒绝。
4. 创建项目时把 server 定义复制到 `progress/mcp-servers/`，并把 `mcp_snapshots` 写入 `project.yaml`；修改库不改变已有项目；新项目使用新版本。
5. 删除被 Agent 引用的 server 被拒绝；删除未被引用的 server 不影响已有项目快照。
6. DSH / Codex 生成的启动配置包含且只包含该 Agent 的 MCP 绑定；配置文件、项目文件、manifest 和日志不包含变量值。
7. 显式工具列表中不存在的工具在模型运行前导致 attempt 失败；`all` 可以运行服务器当前存在的工具；未选中的工具被运行时 guard 拒绝。
8. MCP server 启动失败、认证头变量缺失、超时、取消都给出明确错误并清理进程；重试会建立新的 MCP 会话。
9. 远端 worker 用自己的共享环境解析变量；缺少变量或本地没有命令时，在 worker 上失败，coordinator 不把值传给 worker。
10. Agent 对话能够通过 Brook 工具创建、校验、更新、复制、删除 MCP 定义并绑定到 Agent；`brook_probe_mcp_server` 只列工具、不调用工具。
11. Settings 页面能看到变量被哪些 MCP 引用；API 不返回变量值。
12. 旧项目、旧 Agent、旧 Workflow 在无 `mcp` 字段时行为不变。

## 9. 实施顺序

建议按以下顺序实现，先验证 adapter 能力，再扩大产品面：

### 阶段 0：可行性 spike

- 用当前安装的 DSH / Codex 版本验证用户 MCP 的注入方式、环境引用、工具白名单和失败行为；
- 验证 DSH worker plugin 能否对 tools 执行 guard，覆盖 eager 和 on-demand 加载；
- 验证取消 attempt 时 stdio 进程清理和 HTTP 连接关闭；
- 验证工具名原始身份与 runtime 公共名的映射。

如果 DSH guard 或 Codex 工具范围无法可靠实现，先缩小发布范围（例如只支持某些 runtime / 只支持显式 `all` 作为受限组合），不能以“注释提醒”代替执行约束。

### 阶段 1：领域模型与持久化

- `contracts`：MCP schema、Agent 绑定、快照、SSE 事件；
- `core`：MCP 库、CRUD、校验、Agent 校验、环境变量引用检查；
- 项目创建快照、删除保护、TaskPackage 和 AttemptRequest 的非秘密定义；
- API、revision、错误码和单元测试。

### 阶段 2：执行适配

- DSH launch patch 和 worker plugin guard；
- Codex MCP 配置合并和工具白名单；
- 预检、取消清理、环境变量按需解析、worker 本地解析；
- adapter 测试、stub MCP fixture 和秘密泄漏检查。

### 阶段 3：UI 与作者工具

- MCP 页面、Agent 编辑器、探测、Context 引用展示；
- Brook 对话资源类型和 `brook_probe_mcp_server`；
- `brook-author-mcp` 操作说明和 `brook-core` 索引。

### 阶段 4：验收与文档

- E2E / 手工验收场景；
- README、产品愿景、文件地图和 MCP 运行说明；
- 明确 DSH / Codex 的实际支持矩阵。

## 10. 需要确认的产品决定

以下决定按推荐值写入本方案，确认后即可实现：

1. **工具范围必须是显式选择，且允许 `all`。**  
   推荐：默认不让 Agent 继承服务器全部工具；需要全量时由 owner 显式选择 `all`。不提供省略 `tools` 的隐式全量。
2. **秘密只从共享环境变量引用。**
   推荐：stdio 只用名字映射，HTTP 只用认证头映射；不支持命令行参数、URL 中的秘密插值，也不新增独立密钥库。
3. **本期的执行对象只有 AI 自动化 Agent。**  
   推荐：协调者、脚本、传输、手动节点和 Agent 对话助手不获得用户 MCP 工具；Agent 对话助手只作为 MCP 资产的作者和操作者。
4. **交互式 OAuth 延后。**  
   推荐：v0.11 只接受预置 token（放共享环境并通过 env/header 引用）；OAuth 的授权、刷新和浏览器回调另立方案。
5. **采用每 attempt 独立启动，不做常驻 MCP 服务。**  
   推荐：接受启动成本和一次预检连接，换取隔离、清理简单和远端 worker 的一致语义。
6. **项目快照冻结定义但不冻结外部工具目录。**  
   推荐：显式工具在缺失时明确失败；`all` 接受远端工具变化。如需完全可复现，由 owner 通过固定服务器版本或固定工具列表实现。

另外建议同步修订 `docs/PRINCIPLES.md`：在准则 03 的资产清单中加入 MCP，并补充“MCP 连接定义与 Agent 工具授权分离；工具授权必须显式、可执行地约束，不能靠提示词或远端 annotation 代替”。这会改变产品级术语，因此不在本次方案文档中直接修改准则。

## 11. 风险与待验证点

| 风险 | 处理 |
|---|---|
| DSH 当前版本无法按 server 过滤工具 | 用 `@brook/dsh-worker-plugin` 的 guard 验证；验证失败则该组合不支持，不做静默降级。 |
| MCP server 在 DSH 启动策略中失败但 harness 仍启动 | 适配器预检 + 显式启动失败路径；不能只依赖 `failOnStartupError`。 |
| 同一 attempt 多次启动 stdio 服务器，耗时或副作用不可接受 | 本期接受；以探测和预检的明确语义优先，后续评估每 attempt broker 或缓存。 |
| MCP 工具过多导致模型上下文膨胀 | 显式工具白名单是一等能力；`all` 必须在 UI 显示工具数量告警。 |
| 远端 worker 缺少命令、网络或变量 | worker 本地解析并在 attempt 阶段失败；探测页标注本机范围。 |
| 日志泄露解析后的认证信息 | 只传递变量引用；使用 runtime 的脱敏/环境引用机制；秘密扫描测试。 |
| MCP 返回内容包含提示注入或秘密 | 视为不可信外部内容；配置层不承诺内容脱敏，文档提示不要通过 MCP 返回凭据。 |
| stdio server 继承到模型 provider key 或未引用的环境变量 | 实现前验证 runtime 的环境清理；不满足时该 runtime 不启用用户 stdio MCP，不能用“服务器自己会忽略”作为理由。 |
| 工具范围与服务器实际工具列表在预检后变化 | guard 仍按绑定强制；显式缺失在预检失败，`all` 接受变化。 |
| 用户把 token 写进参数、URL 或静态 header | 校验拒绝常见认证头/内嵌凭据；UI 明确提示只能用共享环境变量引用；参数中的任意秘密无法完全自动识别。 |

## 12. 实现与验证记录

- `packages/contracts`：新增 `mcp.ts` schema，Agent `ai.mcp` 绑定，项目 `mcp_snapshots`，MCP 变更事件；MCP 定义校验包含运行时保留变量名、认证头和传输字段边界。
- `packages/core`：新增 MCP 库、CRUD、名称/ID 规则、Agent/Workflow 校验、项目快照、任务与 attempt 的 MCP 定义/环境传递；项目和任务不携带秘密值。
- `packages/agent-adapter-kit`：新增 MCP 探测、预检、环境变量引用解析、缺失工具和缺失凭据错误。
- `packages/adapters/dsh`：按 attempt 注入 `@deepseek-ai/dsh-mcp-client`，通过 worker-plugin guard 强制工具范围；拒绝覆盖桥接环境变量。
- `packages/adapters/codex`：按 attempt 注入 MCP 配置，stdio 通过只透传映射变量的启动器运行；HTTP 凭据使用 `env_http_headers`；工具范围使用 `enabled_tools`。
- `apps/server`：MCP HTTP API、探测、Agent 对话工具和 `brook-author-mcp` 操作指南。
- `apps/web`：MCP 页面、Agent 编辑器绑定/工具选择、探测、共享环境变量引用展示。
- 测试覆盖：MCP 库/校验、Agent 绑定、项目快照与删除保护、尝试传递、探测/预检、DSH/Codex 注入、DSH 工具 guard、秘密值不进入文件，以及对话作者工具。`pnpm verify` 通过（构建、类型检查、各包测试、Web 构建）。
