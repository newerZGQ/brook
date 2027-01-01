# 技术方案 — 会话 Agent 组装节点与动态工作流（v0.10）

> **Historical design record.** This document captures an internal design or research stage of
> Brook at a point in time; it is kept for background and traceability and is not current
> product documentation — parts of it were superseded by later versions. References to internal
> working files that are not part of this repository (for example `artifacts/...` drafts or
> review-gate names) are historical context only. For the current product, usage, and scope,
> start from [README](../README.md).

| 项目 | 内容 |
|---|---|
| 对应需求 | 会话 agent 按需组装节点并生成编排好的工作流；节点声明输出文件 |
| 版本 | v0.10-design.1 |
| 日期 | 2026-12-29 |
| 状态 | 已实现（待验收） |
| 基线 | `README.md` v0.9、`docs/PRINCIPLES.md`、`docs/PRODUCT-VISION.md` |
| 本版变更 | Agent 增加 `outputs`；ai/script 自动化结束后校验输出文件；会话 agent 用现有工具组装节点并生成工作流；不新增编译层、plan、组件层或动态引擎 |

---

## 1. 目标

1. Agent 可以声明 `outputs`，每个输出只有路径和描述；`inputs` 规则保持不变。
2. 节点仍然只有一个统一指令块：`ai.prompt`。不拆 per-port prompt section，不拆 goal/instructions。
3. 会话 agent 可以直接用 `brook_create` 创建新节点（进入应用级节点库，不必先由 UI 预建），也可以复用现有节点，再生成引用这些节点的 `Workflow`（以及既有 `Blueprint`），不需要预先存在的模板工作流。
4. ai/script 节点自动化成功后，引擎校验声明的 `outputs` 是否真实存在；缺失时节点失败，原因 `missing_outputs`。
5. 保持现有边界：文件为真源、项目快照冻结、owner 门禁、workflow 状态机不变。
6. `inputs` / `outputs` 只由会话 agent 通过工具维护；UI 对这两个字段只读展示，不提供人工编辑控件。
7. Prompt 不单独建库，仍存于节点的 `ai.prompt`；跨节点复用的规则/指令片段放 Skill，整段 prompt 复用则复用或复制节点。

**“动态”的边界：** 本方案中的动态是**作者阶段动态**——会话 agent 在用户提出需求时组装节点、生成工作流；项目创建后仍冻结为快照，执行期不改流程。不是运行期动态改图，也不是 agent 自组织团队。

## 2. 非目标

明确不引入：

- 单独的 Contract / Task / Goal / Instructions 分层；
- 每个端口的 instruction section、`prompt.inputs` / `prompt.outputs` 嵌套结构；
- AgentSpec / Component / Binding 双层，或组件库、tags、检索元数据；
- 独立 Plan 对象、workflow 编译器、plan provenance、组件 revision/hash 绑定；
- ExecutionProfile 资产，runtime/model/timeout 仍留在 agent；
- 独立的 Prompt 库、Prompt 模板或 Prompt 变量绑定；
- 输入输出变量、端口 alias；
- 新 agent 工具、plan 审批 UI；
- 静态 I/O wiring 校验（仍由运行前 `missing_inputs` 和运行后 `missing_outputs` 兜底）；
- push/pull、owner_submit、review 节点的 outputs 校验；
- 旧 agent 迁移逻辑；
- 运行期动态工作流、动态 agent 团队、节点内部自编排。
- 本次只调整 inputs/outputs 的 UI 展示；其他节点字段的编辑范围不在本方案内。

## 3. 最小模型

```yaml
inputs:
  - path: inputs/requirements.md
    required: true
    description: 需求笔记
outputs:
  - path: artifacts/prd.md
    description: PRD 草稿
ai:
  agent: dsh
  prompt: |
    先分析 inputs/requirements.md，提取目标、用户、约束；
    按所选 Skill 写成 PRD，写到 artifacts/prd.md。
  skills: [prd-style]
  ask_user_level: medium
```

约定：

- `inputs`：`path`、`required`、`description`，保持现状。
- `outputs`：`path`、`description`。**声明即要求存在**，不设 `required` 字段。
- `ai.prompt` 是唯一指令块；所有“先分析什么、怎么写、输出到哪、约束”都写在 prompt 里。
- 端口只负责声明、描述和校验，不承载指令，也不生成独立的 prompt section。
- Agent 本身就是复用单元；Workflow 通过 agent id 引用 Agent。不新增 Component 或 Binding 层。
- 需要不同输入输出路径时，复制/新建一个 Agent；不引入端口变量或 alias。
- 输出路径由节点 prompt 直接引用；引擎不自动改写 prompt，也不自动注入 output 路径。

## 4. Schema 与校验

### 4.1 contracts

`packages/contracts/src/workflow.ts`：

- 新增：

```ts
export const outputSpecSchema = z.object({
  path: z.string().min(1),
  description: z.string().default(''),
});
export type OutputSpec = z.infer<typeof outputSpecSchema>;
```

- `agentSchema` 增加 `outputs: z.array(outputSpecSchema).default([])`。
- `workflowAgentSchema` 增加 `outputs: z.array(outputSpecSchema).default([])`。
- `agentSummarySchema` 增加 `outputs`。
- `ioSpecSchema` 保持不变。

`packages/contracts/src/agent.ts`：

- `failureReasonSchema` 增加 `missing_outputs`。

`packages/agent-runtime/src/protocol.ts`：

- `TaskPackage` 增加：

```ts
outputs: Array<{ path: string; description?: string }>;
```

适配器不强制使用该字段；它用于执行侧在自动化结束后做输出校验。

### 4.2 节点校验（`packages/core/src/agent-definition.ts` 与 `packages/core/src/workflow.ts`）

对每个 output：

- 调用 `checkIoPath(io.path, 'output')`；非法路径报 `invalid_output_path`。
- 调用 `isReservedWorkspacePath(io.path)`；命中 `records/` 同样报 `invalid_output_path`。
- 允许文件路径和目录路径（目录以 `/` 结尾）。
- `outputs` 非空但节点没有 `ai` 或 `script` 自动化时，报 `outputs_without_automation`。

同一套规则同时用于 reusable agent 校验和 workflow agent 校验。

其他规则：

- 不检查 outputs 与 inputs 是否同路径；允许原地修改，由 prompt 说明。
- 不检查输出文件内容、格式或新鲜度。
- 不做跨节点静态 wiring 校验。
- `workflowAgentFromAgent` 复制 `outputs`；`normalizeWorkflowDefinition` 给缺失值补空数组；`agentToSummary` 带上 `outputs`。

`Runtime` / `WorkerJobPayload` / `AttemptRequest` 通过 `TaskPackage` 自然携带 `outputs`，不需要新增传输字段。

## 5. 执行侧输出校验

### 5.1 查询 helper

`packages/core/src/workspace-probe.ts` 增加：

```ts
export function missingOutputs(
  workspaceDir: string,
  outputs: Array<{ path: string }>,
): string[];
```

语义与输入一致：

- 文件：路径存在；
- 目录：路径存在且非空；
- 返回缺失路径列表。

### 5.2 本地 attempt

`packages/core/src/scheduler.ts` 的本地执行路径：

- `runtime.start` 返回成功后、调用 `finishAttempt` 前；
- 对 `role === 'agent'`、非 transfer、`task.outputs` 非空的 attempt 调用 `missingOutputs(job.request.materials.workspaceDir, job.request.task.outputs)`；
- 非空时把结果改为：

```ts
{
  status: 'failed',
  code: 'missing_outputs',
  message: `declared outputs are missing: ${missing.join(', ')}`,
}
```

### 5.3 远程 worker

`apps/server/src/worker.ts` 的 `runJob`：

- `runtime.start` 成功、返回 completion 前做同样的检查；
- 使用 worker 自己的 `workspaceDir` 和 `request.task.outputs`；
- 失败时返回 `missing_outputs`，由 coordinator 映射到节点失败。

### 5.4 失败原因映射

`packages/core/src/project-actor.ts` 的 attempt 完成处理：

```ts
if (failure.code === 'missing_inputs') {
  failAgent(engine, agent, 'missing_inputs');
} else if (failure.code === 'missing_outputs') {
  failAgent(engine, agent, 'missing_outputs');
} else {
  failAgent(engine, agent, 'agent_failed');
}
```

适用范围：

- 只对 ai/script 节点执行（与校验阶段的 `outputs_without_automation` 一致）；
- 不论 pass_method 是 `ai_ready`、`review` 还是 `owner_submit`，都在自动化成功后先校验；
- 缺失时节点失败，不进入 passed / awaiting_review / human_work；
- push/pull 使用自己的 source/target；coordinator 任务不检查 outputs。

### 5.5 attempt manifest

`project-actor.ts` 写 attempt manifest 时，与 `inputs` 并列记录 `outputs: def.outputs`，供审计。

## 6. 会话 Agent 的组装方式

不新增工具。会话 agent 继续使用现有工具：

1. `brook_list` / `brook_get` 读取现有节点、Skill 和 workflow；
2. 复用现有节点，或用 `brook_create` / `brook_update` 新建/修改节点（带 inputs、outputs、prompt）；
3. `brook_validate` 校验节点；
4. `brook_create` / `brook_update` 创建或修改 workflow，引用节点 id、写 edges 和 coordinator；
5. `brook_create_project` 从生成的 workflow（或 blueprint）创建项目，不自动 start。

`brook_create` 的 `agents` kind 已经支持直接创建完整节点：`value.id` 省略时由服务端生成 id，创建后返回 revision。因此不需要新工具，也不需要先通过 UI 创建节点；UI 对 inputs/outputs 只读展示不影响 agent 通过工具写入。

要更新的只有内置操作指南：

- `brook-author-agent`：说明 `outputs` 字段、仅 ai/script、声明即要求、prompt 需引用输出路径。
- `brook-author-workflow`：说明会话 agent 可以按需新建节点再组装 workflow，不必只引用已有模板。

约束：

- prompt 仍然是 `ai.prompt` 一个字符串；
- prompt 不单独存储；Agent 是复用单元。需要整段 prompt 复用时复制节点；跨节点共享的规则或指令片段放 Skill；
- inputs/outputs 只做声明、描述、校验，不生成 prompt section；
- inputs/outputs 由会话 agent 通过 `brook_create` / `brook_update` 写入；UI 只读展示，不提供添加、删除或编辑控件；
- 不新增 plan/compiler，不记录额外 provenance；
- 项目创建时继续冻结 workflow 和 skills 快照。

### 6.1 复用已有节点，还是构造新节点

**复用已有节点**不调用创建：在 workflow 的 `agents` 中直接引用已有 agent id 即可。原有节点可以同时被多个 workflow 引用，不需要复制。

**`brook_create` 只用于构造新节点**，不是“创建已有节点”。新节点传入完整对象，`id` 省略时由服务端生成。例子：

```json
{
  "kind": "agents",
  "value": {
    "name": "PRD Draft",
    "pass_method": "ai_ready",
    "inputs": [
      { "path": "inputs/requirements.md", "required": true, "description": "需求笔记" }
    ],
    "outputs": [
      { "path": "artifacts/prd.md", "description": "PRD 草稿" }
    ],
    "ai": {
      "agent": "dsh",
      "prompt": "先分析 inputs/requirements.md，提取目标、用户、约束；按所选 Skill 写成 PRD，写到 artifacts/prd.md。",
      "skills": ["prd-style"],
      "ask_user_level": "medium"
    }
  }
}
```

如果要以已有节点为起点构造新节点：

- `brook_get` 读取原节点，复制并修改字段后 `brook_create`；
- 或 `brook_duplicate` 复制成新节点，再 `brook_update`。

如果要修改原节点本身，用 `brook_update`；它改的是库，未来项目生效，已有项目快照不变。

### 6.2 节点库归属

会话 agent 用 `brook_create` 创建的节点与 UI/API 创建的节点相同，写入应用级节点库 `<app-data>/agents/<id>.yaml`，并出现在 Agent Library；不是项目临时对象。Workflow 通过 agent id 引用；项目创建时把引用节点编译进项目快照。

这意味着复用和库沉淀，同时也意味着一次性的动态节点也会进库。当前版本不提供项目临时节点或 workflow inline agent；被 workflow 引用的节点不能删除，删除引用后可 `brook_delete`；已有项目快照不受影响。若以后需要“只属于某项目、不进库”的节点，必须单独引入 project-scoped agent/inline agent 机制，这是另一个设计。

## 7. 改动文件

| 文件 | 改动 |
|---|---|
| `packages/contracts/src/workflow.ts` | 增加 `outputSpecSchema`；agent/workflow agent/summary 增加 `outputs` |
| `packages/contracts/src/agent.ts` | 增加 `missing_outputs` 失败原因 |
| `packages/agent-runtime/src/protocol.ts` | `TaskPackage` 增加 `outputs` |
| `packages/core/src/agent-definition.ts` | outputs 校验、summary、`workflowAgentFromAgent` |
| `packages/core/src/workflow.ts` | 规范化时保留 outputs；workflow agent 纳入 outputs 校验 |
| `packages/core/src/workspace-probe.ts` | 增加 `missingOutputs` |
| `packages/core/src/project-actor.ts` | buildTask 带 outputs；manifest 记录；missing_outputs 映射 |
| `packages/core/src/scheduler.ts` | 本地 attempt 成功后校验 outputs |
| `apps/server/src/worker.ts` | 远程 worker attempt 成功后校验 outputs |
| `apps/server/src/conversation-skills.ts` | 更新 `brook-author-agent` / `brook-author-workflow` 指南 |
| `apps/web/src/pages/AgentEditorPage.tsx` | inputs/outputs 改为只读展示；移除或禁用人工添加、删除、编辑控件 |
| `apps/web/src/pages/AgentPage.tsx` | 展示 declared outputs；增加 `missing_outputs` 标签 |
| `README.md` | 删除“没有 outputs”的说明；说明 inputs/outputs 由会话 agent 维护、UI 只读展示，并补充校验规则 |

不需要改：状态机主流程、workflow/blueprint 编译结构、project 快照格式、agent adapter 协议（除 TaskPackage 字段）、conversation 工具定义。

## 8. 测试计划

1. **Contracts**：agent/workflow agent/summary 解析 `outputs`；缺省为空数组；`missing_outputs` 枚举。
2. **Validation**：合法 output 路径；绝对路径/`..`/`records/` 被拒绝；无 ai/script 却声明 outputs 被拒绝。
3. **Compile**：reusable agent → workflow agent 复制 outputs；项目快照保留 outputs。
4. **Workspace probe**：文件存在/缺失；目录存在但为空；多层路径。
5. **Runtime**：
   - ai/script 节点成功且 outputs 存在 → 正常 pass 或进入 review；
   - outputs 缺失 → 失败原因 `missing_outputs`，不进入 passed/awaiting_review；
   - 无 outputs 的节点行为不变；
   - 本地 scheduler 与远程 worker 两条路径都覆盖。
6. **Conversation tools**：创建带 outputs 的节点、生成引用该节点的 workflow，validate/create 均通过。
7. **UI / e2e**：节点编辑器和节点页对 inputs/outputs 只读展示，没有添加/删除/编辑控件；节点页显示 outputs 和失败原因。

## 9. 验收标准

- Agent 定义支持 `outputs`（path + description）；inputs/outputs 在 UI 只读展示，由会话 agent 写入；项目快照保留。
- inputs 规则不变；prompt 仍为单个 `ai.prompt`，没有 per-port section 或新的 prompt 结构。
- ai/script 节点在自动化成功后校验声明的 outputs；缺失时节点以 `missing_outputs` 失败。
- push/pull、owner_submit、review 节点不参与 outputs 校验；无 outputs 的节点行为不变。
- 会话 agent 不依赖新工具，即可创建/复用节点并生成 workflow；工作流执行期仍冻结。
- 没有引入 Component/Binding/Plan/Compiler/ExecutionProfile/端口变量/静态 wiring 校验。

## 10. 已知边界与后续

- outputs 只检查存在性；不检查是否本轮新生成、内容格式或正确性。已有旧文件可能满足检查。
- outputs 只允许 ai/script；push/pull 已有 source/target，人工门禁节点不产出自动化文件。
- prompt 不自动注入 outputs；节点 prompt 必须自己写出输出路径，否则可能触发 `missing_outputs`。
- 允许 input/output 使用同一路径；不新增原地修改标志。
- 当前不提供 Prompt 库；若以后需要参数化 Prompt 资产，再单独设计。
- 后续如确有需要，再单独评估：输出内容校验、新鲜度校验、transfer 输出、静态 wiring 校验、输入输出变量绑定。
