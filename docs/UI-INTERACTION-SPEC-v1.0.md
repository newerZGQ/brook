# UI 交互规范 · Brook 多 Agent 工作台（v1.0）

> 本规范是**规则集**，不是氛围描述：每条规则都有稳定编号（原则 `UI-P-x`、规则 `UI-R-x`）、可判定的合规标准与「为什么」。逐页改造在 PR 描述里引用规则编号即可被审查。
> 中文撰写；UI 文案、组件名、类名、CSS 变量、文件路径、模式名保留 English。

| 项目 | 内容 |
|---|---|
| 文档 | UI 交互规范（Agent 化多 Agent 工作台）v1.0 |
| 状态 | 生效 — 作为 `apps/web` 逐页改造的唯一依据 |
| 日期 | 2026-12-31 |
| 适用范围 | `apps/web/src` 的全部外壳与页面：`App.tsx`、`shell/*`、`pages/*`、`components.tsx`、`styles.css`、共享编辑器与图标/菜单模块；以及这些页面对应的交互资产（图标、令牌、共享组件） |
| 相关文档 | `README.md`、`docs/PRINCIPLES.md`、`docs/PRODUCT-VISION.md`、`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md`、`docs/PRD-Agent-User-Questions-v0.5.md`、`docs/PRD-Coordinator-Retry-v0.9.md`、`docs/TECH-DESIGN-Agent-Assembled-Workflows-v0.10.md`、`docs/TECH-DESIGN-MCP-Management-v0.11.md` |
| 上游输入 | `artifacts/current-ui-audit.md`（现状审计，问题 UI-1…UI-18）、`artifacts/ux-analysis.md`、`artifacts/pattern-matrix.md`、`artifacts/sources.md`（[1]–[45]）、`inputs/ux-research-brief.md` |
| 基线 | `main@31019b0`（2026-12-31）；正文行号以该 commit 为准，后续提交可能移位 |
| 落盘 | 本文件为规范内容源；仓库文档落盘路径为 `docs/UI-INTERACTION-SPEC-v1.0.md`（迁移时编号与章节结构不变） |
| 作用边界 | 只定义 UI 交互规则；不改变领域模型、API 契约与工作流语义。凡需要服务端字段的条目在正文标「待确认」 |

---

## 0. 使用说明、依据与问题清单

### 0.1 引用记号与证据等级

| 记号 | 含义 |
|---|---|
| `现状 UI-x` | `artifacts/current-ui-audit.md` §5 的问题清单条目；该表同时给出证据路径（`路径:行号`） |
| `[n]` | 外部调研来源编号，一一对应 `artifacts/sources.md`（[1]–[45]）；[39]–[45] 是 Brook 仓库内部材料，**不计入外部做法** |
| 证据等级 | **官方明示**（官方页面/文档写下的规则）/ **界面观察**（官方截图的 alt 文本或演示样机）；**第三方观察：本轮 0 条**（`artifacts/sources.md`「未获取 / 不可达清单」说明搜索引擎不可用） |
| `本规范取值（非来源）` | 数字与阈值是本规范决定的，不是外部来源原文（如 44px、行高、时长） |
| `建议（待验证）` | 尚未被现状证据或外部来源支持，需要原型/实测/走查确认 |
| `待确认` | 依赖需求方决定或上游 API/契约变更，规范不得擅自定死 |

**引用纪律**：每条规则的「为什么」至少给一个依据 —— 现状证据路径（`现状 UI-x` 或仓库 `路径:行号`）或外部编号 `[n]`。两者都没有的，必须写成「建议（待验证）」。外部做法与项目现状**分开陈述**：外部做法只出现在「依据 / 外部参照」里，项目现状只出现在「现状」里。

### 0.2 本规范要解决的问题（来自现状审计）

| ID | 级别 | 问题（摘要） | 规范回应（章节 / 规则编号） |
|---|---|---|---|
| **UI-1** | Blocker | 文字按钮占绝对多数（125 个 `.button` + 16 个 Link/其它 vs 14 个 `.icon-button`）；窄屏页头动作区 + 40px 按钮把首屏压到第二屏；库页每卡 3 个文字动作常显 | §4 `UI-R-29`…`UI-R-48`；§5 `UI-R-51`、`UI-R-52`、`UI-R-56`、`UI-R-58`；§10 各库页 |
| **UI-2** | Blocker | 会话中心/项目列表看不到「哪个 Agent 在跑、第几轮、卡在哪、阻塞谁、谁能解阻塞」；项目名只进 `title`/`aria-label`；项目页列表只有 `status·round·phase` | §3 `UI-R-9`…`UI-R-28` |
| **UI-3** | Blocker | Inbox 里 `review_due` / `agent_failed` / `draft_ready` 只有跳转链接，不能就地 Approve/Reject/Retry；项目页无 owner 动作；Inbox item 无等待原因 | §7 `UI-R-83`…`UI-R-92`；§6 `UI-R-77`、`UI-R-78` |
| **UI-4** | Major | 仅 5 个 SVG，其余字符图标；`×` 双语义（删除 vs 关闭）；More 三种画法；5/14 图标按钮无 `title` | §4 `UI-R-31`、`UI-R-34`、`UI-R-35`、`UI-R-36`、`UI-R-44`、`UI-R-45` |
| **UI-5** | Major | 危险动作与高频动作同级常显；无溢出菜单收纳；会话删除 `×` 常显；`aria-haspopup` 只有 3 处（全为 More） | §4 `UI-R-37`、`UI-R-40`、`UI-R-41`、`UI-R-42`；§9 `UI-R-108`、`UI-R-114` |
| **UI-6** | Major | 桌面会话页重复标题（页头 `Conversations` + 面板标题）；≤760 才隐藏 | §5 `UI-R-53`、`UI-R-55` |
| **UI-7** | Major | 窄屏隐藏 `.conversation-head` 后，runtime/model/创建时间只在不可聚焦 `<div>` 的 `title` 上 | §3 `UI-R-25`、`UI-R-27`；§5 `UI-R-54`；§8 `UI-R-103` |
| **UI-8** | Major | 20 处 `Modal` 无焦点陷阱/初始焦点/关闭回焦，只有 Escape；与 `ShellDrawer`/`MoreMenu` 不一致 | §6 `UI-R-72`；§9 `UI-R-110` |
| **UI-9** | Major | `.link-button`/搜索清除/侧栏展开无最小触摸目标；36px 图标按钮低于 44；删除 `×` opacity .55 → 对比度约 2.12:1 | §9 `UI-R-108`、`UI-R-109`、`UI-R-114`；§4 `UI-R-33` |
| **UI-10** | Major | 全仓没有任何「重试/再次加载」入口；加载只有文本 `Loading…`（27 处）；`ErrorBanner` 在 `AgentPage` 未传 `onDismiss`；空状态两种写法 | §6 `UI-R-74`、`UI-R-75`、`UI-R-82`；§7 `UI-R-94` |
| **UI-11** | Major | 10 个一级目的地全在 More；窄屏到 Inbox/Settings 与新建会话各需 2 步；非会话路由窄屏工具栏无页面标题 | §2 `UI-R-2`；§5 `UI-R-50`、`UI-R-55`；§8 `UI-R-98` |
| **UI-12** | Major | Agent 处于 `paused` 时 AgentPage 无解释、无恢复入口（只能回项目页点 Resume） | §7 `UI-R-91` |
| **UI-13** | Minor | 无控件高度/图标尺寸/间距/层级/断点令牌；97 hex、83 font-size、20 次 `border-radius: 8px` vs `var(--radius)` 3 次；5 个断点值分散 | §5 `UI-R-49`、`UI-R-59`、`UI-R-60`、`UI-R-65` |
| **UI-14** | Minor | `styles.css:3422-3425` 在 ≤760 隐藏 `.conversation-head`，而 `e2e/conversations.spec.ts:572-601` 断言 390px 下 `.conversation-head h2` 可见 —— 静态冲突 | §5 `UI-R-53`、`UI-R-54`；§10.7 `UI-R-120`、`UI-R-121` |
| **UI-15** | Minor | 导航标签与页面 h1 不一致：Agents ↔ Agent Library、Workflows ↔ Workflow Library、Skills ↔ Skill Library、MCP ↔ MCP servers | §5 `UI-R-55` |
| **UI-16** | Minor | 统计卡标签 `Running / Failed` 但内容同时统计 `paused` | §3 `UI-R-17`（同字典渲染）；§10 `ProjectPage` 改造点 |
| **UI-17** | Minor | `--muted` 在 `--bg` 上 4.40:1 低于 AA 4.5；删除 `×` 常显 2.12:1 | §9 `UI-R-108` |
| **UI-18** | Minor | 30+ 未引用 CSS 类；空状态/成功提示/错误关闭写法不一致；Modal 关闭无 `title`；快捷键无 UI 提示 | §4 `UI-R-47`、`UI-R-48`；§8 `UI-R-98`；§10 `UI-R-122` |

> 说明：Blocker 与 Major 条目（UI-1…UI-12）全部有对应规则；Minor 条目（UI-13…UI-18）至少有一条规则或 §10 的逐页改造点承接。

### 0.3 可借鉴的外部模式（带编号）

| 模式 | 做法要点（外部） | 证据 | 证据等级 | 本规范采纳位置 |
|---|---|---|---|---|
| **P1** 图标优先窄屏工具条 | 窄屏工具条只放图标，动作名进 `aria-label` + tooltip；符号优先但 edit 这类保留文字 | [37]、[36]、[35]、[14]、[21]、[33] | 官方明示 / 界面观察 | §4 `UI-R-29`…`UI-R-33`、`UI-R-48` |
| **P2** 颜色 × 形状双通道状态 | 同一状态同时用形状 + 颜色（+ 动效）表达，灰度仍可判读 | [13] 官方明示 | 官方明示 | §3 `UI-R-15`、`UI-R-17`、`UI-R-19` |
| **P3** 状态分组工作清单 | 列表按状态分组，「需要你」优先 | [13]、[15][22][25][31][32] | 官方明示 | §3 `UI-R-16` |
| **P4** 统一「需要我」收件箱 | 所有要人处理的事件汇入 Inbox + 计数徽标 | [25]、[15] | 官方明示 | §3 `UI-R-28`；§7 `UI-R-86` |
| **P5** 行内一句话摘要 + 就地 peek | 列表行只写一行；就地展开/回复，不跳完整转录 | [13]、[17]、[33]、[27] | 官方明示 | §3 `UI-R-9`；§7 `UI-R-96` |
| **P6** composer 模式可见 | 模式在 composer 内或紧邻处显式可见 | [1]、[16]、[14]、[29]、[22] | 官方明示 | §2 `UI-R-4`（先做状态驱动的 Send↔Stop） |
| **P7** 就地审批、答完即恢复 | 审批/权限提示长在等待它的对象里，答完自动继续；审批点唯一 | [1]、[4]、[15][16]、[21]、[32] | 官方明示 | §7 `UI-R-83`、`UI-R-84` |
| **P8** 计划先行 + 显式批准 | 先评审再执行，批准时合并授权级别 | [16]、[22]、[32] | 官方明示 | §7 `UI-R-92`（确认层） |
| **P9** 通知 + 计数徽标 | 只在「需决策 / 完成」打扰，计数常驻 | [1]、[13][14][17]、[28]、[38] | 官方明示 | §3 `UI-R-28`；§7 `UI-R-95` |
| **P10** 多会话标签 | 并行会话并列且带状态 | [26]、[17]、[21] | 官方明示 | §5 `UI-R-50`（不引入 tab bar；状态留在列表） |
| **P11** 任务比客户端活得长 | 状态可恢复、跨端接续 | [1][2][3][9][21][23] | 官方明示 / 界面观察 | §2 `UI-R-8` |
| **P13** 侧面板产物 | 产物/过程证据放侧面板或 sheet，开关本身是状态入口 | [6][17][19][21][27][15] | 官方明示 | §5 `UI-R-50`；§3 `UI-R-13` |
| **P14** 上下文显式化 | `@` / sources / 用量可见 | [29]、[24]、[17] | 官方明示 / 界面观察 | §8 `UI-R-102`（示例提示在 composer） |
| **P18** 密度 opt-in + 命中区下限 | 不默认加密度；48dp 下限 | [36]、[37] | 官方明示 | §5 `UI-R-61`；§9 `UI-R-114` |
| **P19** 先问清楚 | 关键分叉反问并把回答变成输入 | [22]、[1]、[43] | 官方明示 / 内部材料 | §7 `UI-R-77`（沿用现有提问模型） |
| **P20** 单一显式解阻塞动作 | 失败/被拦只给一个人能理解的动作，原因写在旁边 | [44]、[16]、[31]、[32] | 内部材料 / 官方明示 | §7 `UI-R-89`、`UI-R-90` |

不采纳或仅部分采纳的部分（必须写明理由，避免照抄）：

- **tab bar 承载一级导航**：不采纳。10 个目的地会溢出；[38] 官方明示「溢出后的 More tab 更难触达」，且 `moreNav.ts:18-45` 已有三组 10 项。
- **把「第几轮 / phase / 等谁」全塞进列表行**：不采纳。照 [13] 的四层递进（图标 → 一行 → 就地展开 → 完整详情）分层，见 §3.1。
- **hover 才出现的图标动作**：不采纳为触屏方案。[17][33] 的 hover-reveal 只在桌面且必须同时有 `:focus-visible` 与菜单入口（`UI-R-39`）。
- **高密度默认开启**：不采纳。[36] 官方明示不要默认加密度，且会压低命中区（`UI-R-61`）。

### 0.4 领域状态词表（规范必须沿用，不得另造）

| 枚举 | 取值（契约来源） | 用在 |
|---|---|---|
| `AgentStatus` | `not_run` / `running` / `paused` / `passed` / `failed`（`packages/contracts/src/agent.ts:4`） | Agent 行、Agent 页、项目页 Agents 列表 |
| `AgentPhase` | `ai_drafting` / `waiting_for_worker` / `awaiting_answer` / `human_work` / `awaiting_review`（`packages/contracts/src/agent.ts:7-14`） | Agent 的一行摘要、状态条 |
| `WaitingReason` | `worker_unavailable`（`packages/contracts/src/agent.ts:16-18`） | 「等谁」派生（`unblockedBy=worker-offline`） |
| `FailureReason` | `rejected` / `aborted_by_owner` / `dispatch_cancelled` / `missing_inputs` / `missing_outputs` / `agent_failed` / `loop_stopped`（`packages/contracts/src/agent.ts:20-28`） | 失败文案、重试前的原因 |
| `ProjectStatus` | `not_run` / `running` / `paused` / `passed` / `failed`（`packages/contracts/src/project.ts:54`） | 项目卡片、右侧栏、项目页 |
| `InboxItemKind` | `review_due` / `agent_question` / `draft_ready` / `agent_failed`（`packages/contracts/src/project.ts:93-99`） | Inbox 条目、等待原因映射 |

> **已核实的事实**：当前 contracts 里**没有**「skipped」状态，`AgentStatus` 只有以上 5 个值；`InboxItem` 也**没有** `failure_reason` / `waiting_reason` 字段（`packages/contracts/src/project.ts:101-114`）。因此 §3 的「已跳过」只作为**展示态**定义（由 `not_run` 或未来枚举映射），§7 的 Inbox 等待原因先由 `kind` 派生，真实原因字段标注「待确认」。

### 0.5 项目现状与外部做法的边界（强制声明）

- 本规范引用的**项目现状**全部来自 `artifacts/current-ui-audit.md`（基线 `main@31019b0`）与仓库源码只读核对；引用的**外部做法**全部来自 `artifacts/sources.md` 的 [1]–[45]。
- 本轮外部调研的证据等级只有**官方明示**与**界面观察**，**没有第三方观察**（`artifacts/sources.md`「未获取 / 不可达清单」）。因此任何「主流产品都这样做」的表述，都只按 `artifacts/ux-analysis.md` §4.1 的「支持来源数」口径使用，不扩展为全市场断言。
- 规则中的数字（44px、28px、16px、行高、时长、断点）凡标「本规范取值（非来源）」的，都没有外部来源原文支持；`artifacts/ux-analysis.md` §6.2 已明确 E 节为「本规范取值，非来源」。
- **不可确认项**（不在本规范中编造）：Cursor 官方文档不可达；`developers.openai.com` / `platform.openai.com` 403；`docs.github.com` 超时；`w3.org` 403（WCAG 2.5.8 的 24px 下限未核实）；应用商店截图不可得；ChatGPT 手机端 tab 结构未核实（见 `artifacts/sources.md` 文末表）。

### 0.6 改造纪律（先读）

1. **不改领域语义**：`status` / `phase` / `round` / `pass_method` / coordinator / retry 的语义以 `docs/PRD-Agent-User-Questions-v0.5.md`、`docs/PRD-Coordinator-Retry-v0.9.md` 与 `packages/contracts` 为准；UI 只呈现它们。
2. **同步测试契约**：外壳、工具栏、More 面板、会话标题、按钮可访问名都被单测/e2e 锁住（见 §10.7）。改造前先读对应用例，改完必须同步更新；不允许「改前端让测试红着过夜」。
3. **不引入新依赖**：不新增 UI 框架、图标库、CSS 框架。图标用仓库内 SVG 组件（可新增 `apps/web/src/icons.tsx`）；样式只改 `apps/web/src/styles.css`。
4. **改动可追溯**：每个 PR 的说明里列出所落地的 `UI-R-x` 编号；触及测试契约的，列出更新了哪些测试文件与改动理由。

---

## 1. 设计原则（UI-P-1 … UI-P-8）

| 编号 | 一句话 | 外部参照 |
|---|---|---|
| **UI-P-1** | 图标承载高频动作，文字只留给需要明确语义的主行动 | [37][36][35] 官方明示 |
| **UI-P-2** | 首屏只回答三个问题：谁在跑、卡在谁身上、我现在能做的那一个动作 | [13][15] 官方明示 |
| **UI-P-3** | 状态用形状 × 颜色 × 文字三通道，任何单一通道失效仍可判读 | [13] 官方明示 |
| **UI-P-4** | 交接就地完成：等待原因 + 一个主操作 + 后果说明 | [15][21][32] 官方明示 |
| **UI-P-5** | 一个对象只有一个显式解阻塞动作 | [44] 内部材料；[16] 官方明示 |
| **UI-P-6** | 界面随状态变形，而不是换一层皮 | [15][21] 官方明示 |
| **UI-P-7** | 命中区、焦点与可读性优先于压缩密度 | [36][37] 官方明示 |
| **UI-P-8** | 状态词表、图标与令牌只有一个来源 | 现状 UI-4/UI-13/UI-18；[13] 官方明示 |

### UI-P-1 · 图标优先，文字留给需要明确语义的主行动

- **一句话**：高频动作（列表、更多、关闭、返回、搜索、新增、发送、停止、暂停、恢复、重试、刷新、复制、删除、展开/收起、面板切换）用图标；只有破坏性、不可撤销、易混、表单主 CTA 等必须明确语义的动作保留文字。
- **界面上如何体现**：窄屏顶栏全是图标按钮（`aria-label` + `title` 承载动作名）；卡片的 `Duplicate` / `Delete` 收进 `⋯` 菜单（菜单项 = 图标 + 文字）；页头主 CTA 仍是文字（如 `Start project`）。
- **它反对什么**：反对把「列表 / 更多 / 关闭 / 返回」写成文字按钮（`现状 UI-1`/`UI-4`）；反对把 3 个同级文字动作并排（`AgentsPage.tsx:146-176`）；也反对走向另一个极端「全图标化、连 Approve 都变图标」。
- **依据**：现状 UI-1、UI-4；[37] 官方明示（`Prefer simple, recognizable symbols…` 与 `don't use a text label that says Back or Close`）；[36] 官方明示（无障碍名写动作）。

### UI-P-2 · 首屏只回答三个问题

- **一句话**：进入任何一个页面，首屏必须看得出「谁在跑」「卡在谁身上」「我现在能做的那一个动作是什么」；其余信息下沉到展开/详情。
- **界面上如何体现**：会话页首屏是标题 + 消息流 + 常驻 composer；项目页 First screen 是状态/Agents 行，而不是 4 个并排页头按钮；库页首屏是列表行 + 每行 1 个主操作 + 溢出菜单。
- **它反对什么**：反对页头堆叠（面包屑 + h1 + 副标题 + 4 个动作按钮）把有效内容顶到第二屏（`现状 UI-1`、`UI-6`）；反对把元信息塞在 `title` 里（`现状 UI-7`）。
- **依据**：现状 UI-1、UI-6、UI-7；[13] 官方明示（agent view 列表行只留 状态/名字/摘要/时间）；[37] 官方明示（工具栏只保留有意识挑选的项）。

### UI-P-3 · 状态用形状 × 颜色 × 文字三通道

- **一句话**：同一种状态同时用形状（图标）+ 颜色（语义 token）+ 文字/可访问名表达，灰度截图、色盲、动效关闭下都能判读。
- **界面上如何体现**：状态徽标 = `StatusIcon`（形状唯一）+ 语义色 + 一行文案；`prefers-reduced-motion` 下 spinner 停转但形状与文案仍在；不得只靠红/绿。
- **它反对什么**：反对只有颜色变化的圆点/徽标；反对把「第几轮 / phase / 等谁」全塞进列表行（`UX §6.3 A11`）；反对 `×` 同时表示删除与关闭（`现状 UI-4`）。
- **依据**：[13] 官方明示（形状表与颜色表分离，动画=Working）；现状 UI-4、UI-17。

### UI-P-4 · 交接就地完成

- **一句话**：需要 owner 决策的事，在它等待的位置就地给出「等待原因 + 一个主操作 + 后果/范围说明」，答完即恢复；Inbox 是同一动作的汇总通道，不是唯一通道。
- **界面上如何体现**：`QuestionCard`（提问）与 `ApprovalCard`（审批）在 `AgentPage`、`InboxPage`、`ProjectPage` 复用同一组件、同一 API；`Approve` 旁保留禁用原因与后果说明（如 `Approve becomes available after the required inputs exist.`）。
- **它反对什么**：反对 Inbox 里 `review_due` / `agent_failed` / `draft_ready` 只有 `<Link>`（`现状 UI-3`）；反对「在主对话里说继续」就当作已批准（`[15]`）；反对回答与批准合一个按钮（`[41]` 的现有设计不得退回）。
- **依据**：现状 UI-3、UI-12；[15][21][32] 官方明示；[41] 内部材料。

### UI-P-5 · 一个对象只有一个显式解阻塞动作

- **一句话**：一个等待/失败的对象只给一个「人能理解」的主操作（Answer / Approve / Retry / Resume / Submit 之一），失败原因写在动作旁边。
- **界面上如何体现**：`AgentStateRow.primaryAction` 恰好一个；`Retry from this agent…` 只有一个入口；`Retry` 的后果说明保留在动作旁而不是折叠进弹窗。
- **它反对什么**：反对同一屏出现 `Retry / Rerun / Regenerate / Reopen` 多个近似入口（`UX §6.3 A15`；`v0.9` 已收敛为单一 manual retry [44]）；反对只给失败计数不给下一步。
- **依据**：现状 UI-3、UI-12；[44] 内部材料；[16] 官方明示（`/permissions` → `Recently blocked` → approve so Claude may retry）。

### UI-P-6 · 界面随状态变形

- **一句话**：同一个位置按状态换控件或换内容（`Send` 在运行时变成 `Stop`、空会话给示例、完成后计数清零），而不是一套静态按钮永远不变。
- **界面上如何体现**：`ConversationPanel` 的 composer 按钮在 `running` 时变为 `Stop`（现状已实现 `ConversationPanel.tsx:188-206`）；列表行等待时多出「等谁」片段；`AgentPage` 在 `awaiting_answer` 时把提问卡放到最上方。
- **它反对什么**：反对「死板」——所有状态共用同一排按钮、所有页面长得一样（业主原话，`inputs/ux-research-brief.md`）。
- **依据**：[15] 官方明示（`Stop` replaces the send button while the thread is working）；[21] 官方明示（`Start voice chat` 占 `Send` 位，且只在输入框为空时出现）；现状 `ConversationPanel.tsx:188-206`、`AgentPage.tsx:522-564`。

### UI-P-7 · 命中区、焦点与可读性优先于压缩密度

- **一句话**：任何为了「装得下」的压缩，不得把可点区域压到 44px 以下、不得去掉焦点环、不得把正文对比度压到 4.5:1 以下；密度是可选项，不是默认。
- **界面上如何体现**：所有可点元素（含 `.link-button`、搜索清除、面包屑）在触屏下 ≥44×44；`--tap-min: 44px` 令牌化；默认舒适密度。
- **它反对什么**：反对 `.link-button` 没有最小高度（`styles.css:877-890`）、反对 36px 图标按钮（`styles.css:2459-2462`）、反对默认开启紧凑密度（[36] 官方明示）。
- **依据**：现状 UI-9、UI-17；[36] 官方明示（`at least 48dp`、`Don't apply density to icon buttons by default`）；[37] 官方明示。

### UI-P-8 · 状态词表、图标与令牌只有一个来源

- **一句话**：状态枚举来自 `packages/contracts`，图标来自一个 `icons.tsx`，尺寸/间距/层级令牌来自 `styles.css` 的 `:root`；页面不得自造同义状态、自写 SVG、自写魔法数字。
- **界面上如何体现**：`StatusIcon` / `AgentStatusBadge` / `ProjectStatusBadge` 全站共用；每个图标组件在映射表（§4.3）里有唯一名字；`--tap-min`、`--icon-sm`、`--space-*` 等只在 `:root` 定义。
- **它反对什么**：反对 5 个 SVG 散落两处、`×` 双语义、`⋯` 三种画法（`现状 UI-4`）；反对 97 个硬编码 hex、83 处 font-size 字面量（`现状 UI-13`）；反对未引用死样式（`现状 UI-18`）。
- **依据**：现状 UI-4、UI-8、UI-13、UI-18；[13] 官方明示（状态形状表统一）；[42] 内部材料。

### 1.1 原则冲突时的优先级

当规则之间看起来打架时，按下列顺序裁决（写进评审口径，不允许各页面自行解释）：

1. **UI-P-7**（命中区 / 无障碍底线）>
2. **UI-P-3**（状态可判读）>
3. **UI-P-4 / UI-P-5**（交接就地 + 唯一动作）>
4. **UI-P-1**（图标优先）>
5. **UI-P-2**（首屏密度）

例：为了把 4 个页头动作塞进一行而把按钮压到 32px —— 违反 UI-P-7，拒绝；应改为 1 个主操作 + 溢出菜单（`UI-R-40`）。

---

## 2. 交互模型

### 2.1 一次任务的生命周期与一等入口

| 阶段 | 用户的问题 | 界面上的一等入口（目标形态） | 现状（基线） | 落地规则 |
|---|---|---|---|---|
| **A 描述** | 我要做什么？ | 会话页 composer（常驻）+ 示例提示 + `New conversation`（工具栏 / 侧栏 `+` 图标 / 空态 CTA） | `ConversationPanel.tsx:170-208`、`ShellRail.tsx:103-126`（折叠时 `+`）、`ConversationList.tsx:160-167`（文字按钮，仅展开态）、`NarrowToolbar.tsx` **无新建入口**（`现状 UI-11`） | `UI-R-2`、`UI-R-4`、`UI-R-57`、`UI-R-102` |
| **B 选择工作流** | 用什么工作流/Blueprint 跑？ | `New project` Modal 的 `Start from`（Blueprint / Single workflow）+ 选择器（`select`） | 现状已实现 `ProjectsPage.tsx:133-180`；项目创建时冻结快照（沿用，不改） | `UI-R-3` |
| **C 运行** | 谁在跑？第几轮？ | `ProjectPage` 的 Workflow 画布 + Agents 四段式列表 + `ProjectStatusBadge`；`ProjectsPage` 卡片的状态与计数；会话列表的关联项目运行摘要 | 画布有 `ProjectPage.tsx:40-57`；Agents 列表只有 `AgentStatusBadge` + 可选问题预览（`ProjectPage.tsx:570-611`）；列表只有 running 布尔 + 计数（`ConversationList.tsx:84-110`） | §3 全部（`UI-R-9`…`UI-R-28`） |
| **D 交接** | 它在等谁？我现在能做什么？ | `QuestionCard` / `ApprovalCard` / `Retry` 入口，出现在等待的对象里（`AgentPage`、`InboxPage`、`ProjectPage`），`Inbox` 汇总 | 提问已在 Agent 页与 Inbox 就地；审批/重试只在 `AgentPage`（`AgentPage.tsx:587-689`）；Inbox 其余三类只有 `<Link>`（`InboxPage.tsx:150-185`） | §7 全部（`UI-R-83`…`UI-R-97`） |
| **E 完成** | 完成了吗？还有事吗？ | `passed`/`failed` 状态徽标 + Inbox 计数归零 + 完成后的下一步（查看产物 / 重试） | 状态存在于 badges；无完成态「下一步」入口 | `UI-R-6`、`UI-R-28`、`UI-R-95` |
| **F 产物** | 产物在哪？ | `Files` 图标/链接（项目页、Agent 页、Inbox 行）、`records` 与 `State`/`Review record` 侧栏、活动事件 | `ProjectPage.tsx:354-359`、`AgentPage.tsx:515-519` 有 `Files` 文字按钮；Inbox 无产物入口 | `UI-R-7`、`UI-R-97` |

### 2.2 规则

**UI-R-1 · 生命周期每一阶段都要有一等入口**

- 规则：§2.1 表的六个阶段，每个都必须在不依赖「记住某个 URL」的前提下可达；宽屏 1 次点击、窄屏 ≤2 次点击（首页入口到目标）。
- 为什么：长任务跨天/周（`README.md` v0.11 [45]；[45] 内部材料）；入口藏深了，owner 无法在移动端完成交接（`现状 UI-11`）。
- 怎么算合规：评审时对每个阶段给出「从 `/conversations` 开始的最短点击路径」；A/B/C/D 宽屏 1 步；窄屏 A 通过工具栏 1 步（`UI-R-2`），B/C/D 允许 ≤2 步（抽屉 → 动作）。
- 反例：`review_due` 在 Inbox 只能跳 Agent 页再操作（现状）；窄屏新建会话要「开抽屉 → 点 New conversation」两步（`现状 UI-11`）。
- 依据：现状 UI-11；[45] 内部材料；[13] 官方明示（agent view 底部直接「描述新任务」）。

**UI-R-2 · 新建任务是常驻入口，窄屏 1 步可达**

- 规则：`New conversation` 在 `NarrowToolbar` 右侧作为主操作图标（`PlusIcon`，`aria-label="New conversation"`，`title="New conversation"`）+ 侧栏/rail 折叠态的 `+` + 空态 CTA 三处入口；展开态侧栏的 `New conversation` 文字按钮保留可访问名 `New conversation`。
- 为什么：窄屏当前没有新建按钮（`NarrowToolbar.tsx:50-105`），与 `现状 UI-11`；可访问名被 `e2e/layout.spec.ts:222,717` 与 `e2e/conversations.spec.ts:98` 依赖，改图标必须保留名字。
- 怎么算合规：`NarrowToolbar` 打开后 1 次点击创建新会话并导航；`getByRole('button', { name: 'New conversation' })` 仍能定位到；窄屏顶栏无文字节点。
- 反例：把 `+` 只放在会话抽屉顶部不动；或把文字按钮从侧栏删掉但窄屏仍无入口。
- 依据：现状 UI-11（`NarrowToolbar.tsx:50-105`）；[37] 官方明示（符号优先；`+` 为通用新增）；测试契约 `apps/web/test/narrow-toolbar.test.tsx`。

**UI-R-3 · 工作流 / Blueprint 用选择器选，不用自由文本**

- 规则：`New project` 的 `Start from` 只能是 Blueprint / Single workflow 二选一 + `select` 选择；项目创建后 workflow 快照冻结的语义不变。
- 为什么：项目按冻结快照运行，自由文本无法校验；现状已如此（`ProjectsPage.tsx:133-180`），规范锁定不让后续改造退化。
- 怎么算合规：`New project` Modal 中存在 `Start from` 单选与对应 `select`；`Create project` 在未选来源时禁用。
- 反例：把来源改成可自由输入路径；或在项目创建后允许「换 workflow」而没有迁移说明。
- 依据：现状 `ProjectsPage.tsx:107-121, 133-180`；`docs/PRD-Long-Run-Collaborative-Workflow-v0.4.md`（内部材料）。

**UI-R-4 · 运行态在 composer 原位变形：`Send` ↔ `Stop`**

- 规则：会话 composer 的主按钮在 `running` 时替换为 `Stop`，空闲时为 `Send`；两者占据同一位置、同一尺寸；`Stop` 不使用 `primary` 蓝色（避免与发送混淆），改用 danger/中性样式。
- 为什么：状态驱动的控件变形是「不死板」的直接来源（[15] 官方明示 `Stop replaces the send button while the thread is working`）；现状已实现（`ConversationPanel.tsx:188-206`）。
- 怎么算合规：`running` 时 `getByRole('button', { name: 'Stop' })` 可见、`Send` 不可见；空闲时相反；无第三个相似按钮。
- 反例：`running` 时同时显示 `Send` 与 `Stop`；或把 `Stop` 移出 composer 到页头。
- 依据：现状 `ConversationPanel.tsx:188-206`；[15] 官方明示；[21] 官方明示（同名控件按状态换位）。

**UI-R-5 · 三类交接动作统一为卡片/面板，全站复用一组组件**

- 规则：提问 → `QuestionCard`；审批 → `ApprovalCard`；重试 → `RetryPanel`（含可选 note 与后果说明）。三者各自只有一个共享实现（`apps/web/src/handoff.tsx`），`AgentPage`、`InboxPage`、`ProjectPage` 只传 props，不重写 UI。
- 为什么：现状审批/重试只在 `AgentPage.tsx:587-689`，Inbox 只能跳转（`现状 UI-3`）；两处实现必然漂移。
- 怎么算合规：`grep -rn 'Approve</button>' apps/web/src` 只命中 `handoff.tsx`；Inbox 的 `review_due` 与 `agent_failed` 行内出现同一组按钮（用同一 accessible name）。
- 反例：在 Inbox 再复制一份 Approve 按钮但文案/禁用条件不同。
- 依据：现状 UI-3；[15][21][32] 官方明示；`UI-R-77`、`UI-R-78`。

**UI-R-6 · 完成 / 失败 / 暂停都必须可见，并给出下一步**

- 规则：任何对象在 `passed` / `failed` / `paused` 时，状态徽标之外必须有一句下一步：`passed` → `View files` / `Open agent`；`failed` → `Retry` + 失败原因；`paused` → `Resume project`。
- 为什么：`paused` 在 `AgentPage` 没有状态条、无恢复入口（`现状 UI-12`）；`failed` 在 Inbox 看不到下一步（`现状 UI-3`）。
- 怎么算合规：三个状态各在列表与详情出现至少一个可点下一步；下一步是唯一主操作（`UI-R-89`）。
- 反例：只显示 `Failed` 徽标、没有任何操作入口。
- 依据：现状 UI-3、UI-12；[13] 官方明示（Completed / Failed 有明确状态）。

**UI-R-7 · 产物一跳可达**

- 规则：`Files` 从 `ProjectPage` 页头、`AgentPage` 页头、`Inbox` 条目可达；`records` / `State` / `Review record` 在 `AgentPage` 侧栏；`Inbox` 条目的 `Open project` / `Open agent` 链接可见（文字链接，不是唯一主操作）。
- 为什么：产物是任务终点（`README.md` [45]）；现状 Inbox 行只有跳到 Agent 的链接、没有产物入口（`InboxPage.tsx:150-185`）。
- 怎么算合规：任意页面到当前对象的 `Files` ≤1 次点击；`Files` 可访问名为 `Files`。
- 反例：把 `Files` 藏在 More 面板；或让产物入口依赖 hover。
- 依据：现状 `ProjectPage.tsx:354-359`、`AgentPage.tsx:515-519`；[45] 内部材料。

**UI-R-8 · 业务状态来自服务端，刷新可恢复**

- 规则：进行中的运行/等待/暂停状态一律从 API（轮询或 SSE）读取；本地只允许存布局偏好（`brook.conversations.sidebar.collapsed`、`brook.shell.leftRail.collapsed`，见 `shell/layoutStorage.ts`），不得存业务状态副本。
- 为什么：任务跨天存活（[45]；[2][3] 官方明示云端任务独立运行）；`main.tsx:12` 的 `retry: 1` 只保一次自动重试，不能替代可恢复的 UI。
- 怎么算合规：刷新页面后 `running` / `awaiting_review` / `paused` 展示与刷新前一致；localStorage 里除两个布局键外无业务状态。
- 反例：把 `awaiting_review` 存在组件 state 里，刷新后变回 not_run。
- 依据：现状 `shell/layoutStorage.ts`（测试锁键名 `apps/web/test/layout-storage.test.ts:30-52`）；[45] 内部材料。

### 2.3 现状缺口 → 生命周期（速查）

| 缺口 | 阶段 | 对应 |
|---|---|---|
| 窄屏新建需两步 | A | `UI-R-2` |
| 会话页标题重复 | A/C | `UI-R-53` |
| 列表无 Agent 级状态 | C | `UI-R-9`…`UI-R-13` |
| Inbox 不能就地审批/重试 | D | `UI-R-86` |
| 暂停无恢复入口 | D | `UI-R-91` |
| 无产物入口 | F | `UI-R-7` |
| 无失败重试入口 | D | `UI-R-89` |


---

## 3. 多 Agent 可视性

> 目标（`Docs/PRD-Coordinator-Retry-v0.9.md` v0.9 与 `README.md` v0.11 的项目目标）：项目跨数天到数周运行，多个 Agent 并行、多日等待 owner 决策、重试、重启与交接。界面必须让 owner 在**不进入详情页**的情况下判断：哪个 Agent 在跑、第几轮、卡在哪、谁可以解除阻塞、下游是否被阻塞。

### 3.1 四层信息架构（照 [13] 的递进，为 Brook 域改写）

| 层 | 回答什么 | 出现在哪 | 具体形态 |
|---|---|---|---|
| **L1 状态图标** | 它现在是什么状态？ | 任何列表行行首、画布节点、徽标 | `StatusIcon`（形状唯一）+ 语义色 token；16px（工具栏）/14px（行内）/20px（触屏） |
| **L2 四段式状态行** | 谁、在干什么、卡在哪、谁能解 | 项目页 Agents 列表、Inbox 行、会话右侧栏项目行、会话列表摘要 | `AgentStateRow`（§6.2）；窄屏可折 2 行，但四段信息不得删 |
| **L3 就地展开** | 完整原因、受影响的下游、下一步 | 行内展开 / `sheet` / 画布节点点击 | 不跳路由的 `sheet`（`UI-R-96`）；主操作就在 sheet 底部 |
| **L4 完整详情** | 全部记录与审计 | `AgentPage`、`ProjectPage` Activity、`records` 文件、`State` / `Review record` 侧栏 | 现有页面 + 文件（`docs/PRINCIPLES.md` 规则 01：Everything is file） |

**禁止**：把 L4 的信息（attempt 明细、工具调用、完整 prompt）堆进列表行；也**禁止**只有 L4 才能回答 L2 的问题（现状 `UI-2` 的根因）。

### 3.2 状态语义与统一视觉编码（状态字典）

> 颜色 token 来自 `apps/web/src/styles.css:1-28`（`--primary` / `--amber` / `--green` / `--red` / `--muted`）；形状图标为规范新增（`apps/web/src/icons.tsx`）。语义行文案为 UI 英文（沿用现有 UI 语言与 [43] 的词表）。

| UI 状态 | 判定（contracts，可判定） | 形状（图标） | 颜色 token | 动效 | 一行文案（英文） | 谁能解阻塞 |
|---|---|---|---|---|---|---|
| 运行中（AI 工作） | `status=running` + `phase=ai_drafting` | `RunningIcon`（弧形圆环） | `--primary` | 旋转；reduced-motion 停转 | `AI drafting · R{n}` | —（无需人） |
| 等待执行器 | `status=running` + `phase=waiting_for_worker` 或 `waiting_reason=worker_unavailable` | `WaitingIcon`（时钟/沙漏） | `--amber` | 无 | `Waiting for worker <name>` | `worker-offline` |
| 等 owner 回答 | `status=running` + `phase=awaiting_answer` | `QuestionIcon`（问号气泡） | `--amber` | 无 | `Waiting for your answer` | `owner` |
| 等 owner 提交 | `status=running` + `phase=human_work` | `HandIcon`（手/笔） | `--amber` | 无 | `Your work, then Submit` | `owner` |
| 等 owner 审批 | `status=running` + `phase=awaiting_review` | `GateIcon`（闸门/锁） | `--amber` | 无 | `Ready for your review` | `owner` |
| 已暂停 | `status=paused`（`paused.at` 非空） | `PauseIcon`（双竖线） | `--muted` | 无 | `Paused — project paused` | `owner` |
| 失败（可重试） | `status=failed` + `failure_reason` | `FailedIcon`（叉） | `--red` | 无 | `Failed: <reason label>` | `owner` |
| 已通过 | `status=passed` | `PassedIcon`（勾） | `--green` | 无 | `Passed · R{n}` | — |
| 未开始 / 被上游阻塞 | `status=not_run` | `NotRunIcon`（空心圆） | `--muted` | 无 | `Not run`（若上游未过：`Blocked by <name>`） | `upstream` 或 `system` |
| 已停止（展示态） | 仅当 `failure_reason ∈ {aborted_by_owner, dispatch_cancelled, loop_stopped}` 时展示为 `Stopped` | `StoppedIcon`（方块） | `--muted` | 无 | `Stopped: <reason>` | `owner` |
| 已跳过 | **当前 contracts 无此枚举**（`agentStatusSchema` 无 `skipped`） | — | — | — | 不显示；**待确认** | — |

**轮次 / 循环**：

| 字段 | 判定 | 呈现 |
|---|---|---|
| `Round` | `state.round`（>0 时） | `RoundBadge`：`R{n}` 徽标，`aria-label="Round {n}"`，`title="Round {n}"`；详情页保留 `Round {n}` 文本 |
| 循环迭代 | `loops[].iteration` / `loops[].count` | 画布与项目页 `Loop {segment}: {iteration}/{count}`；`LoopBadge`（建议，待验证） |
| 耗时/年龄 | `updated_at` / `started_at` | 列表行显示相对时间（`relativeTime`，现状 `components.tsx:23-35`）；不显示「预计完成时间」（无数据，不得编造） |

**状态徽标文案唯一来源**：`formatAgentStatus`（`packages/contracts/src/agent.ts:156-162`）与 `agentStatusLabels` / `phaseLabels` 继续作为文案来源；**不要**在 UI 里另拼一套词。`formatAgentStatus` 目前输出 `Running · Round 2 · AI drafting` 的整串，列表徽标可继续用；四段式行拆开显示时取各自字段，不要改写枚举含义。

### 3.3 阻塞与解阻塞（`unblockedBy` 派生表）

`unblockedBy` 是一个**可判定枚举**，由 `status` / `phase` / `waiting_reason` / `failure_reason` / `coordinator` 派生；UI 不新增枚举，未知字段不得编造：

| `unblockedBy` | 触发条件（可判定） | 一行文案 | 唯一主操作 | 备注 / 来源 |
|---|---|---|---|---|
| `owner` | `status=running` AND `phase ∈ {awaiting_answer, awaiting_review, human_work}` | `Waiting on: owner` | `Answer` / `Approve` / `Submit`（对应 phase） | 现有 `AgentPage` 动作 `AgentPage.tsx:523-670` |
| `owner` | `status=paused` | `Paused — waiting on: owner` | `Resume project` | 现有 `ProjectPage.tsx:380-389`、`ProjectsPage.tsx:262-271` |
| `owner` | `status=failed`（任意 `failure_reason`） | `Failed — waiting on: owner` | `Retry`（单一 manual retry [44]） | `AgentPage.tsx:671-688` |
| `worker-offline` | `phase=waiting_for_worker` OR `waiting_reason=worker_unavailable` | `Waiting on: worker <name>` | `Open Workers`（链接） 或等待 | `packages/contracts/src/agent.ts:16-18` |
| `coordinator` | `state.coordinator.calls > 0` 或 `state.coordinator.last_decision` 存在 | `Waiting on: coordinator` | `Open coordinator record` | `AgentPage.tsx:1053-1064`（`Ask coordinator`） |
| `upstream` | `status=not_run` 且存在 `edges` 上游未 `passed` | `Blocked by <agentName>` | `Open agent`（上游） | 由 `workflow.edges` 派生（`packages/contracts/src/workflow.ts:296`） |
| `system` | `status=not_run` 且无未通过上游（项目未启动） | `Waiting for project start` | `Start project` | 现有 `ProjectPage.tsx:360-369` |
| `quota` | **当前 contracts 无 quota 字段** | —（不显示） | — | **待确认**：需要上游提供，禁止编造 |

> 注：`artifacts/ux-analysis.md` §6.2 D 的候选枚举含 `system-retry`；Brook 在 v0.9 已收敛为「单一 manual retry」并**没有**系统自动重试（[44] 内部材料），因此本规范以 `owner` 承担重试、以 `system` 表示「未启动/等待启动」。这是一处**按 Brook 域改写**，不是外部原样照搬。

### 3.4 并发与层级

1. **项目 → Agent → attempt / record** 是唯一层级；气泡式多层聊天不引入。
2. **项目卡**（`ProjectsPage`）除聚合计数外，显示至多 3 个 Agent 状态 chip（`AgentStateRow` 的紧凑形态：`StatusIcon + agentName + R{n}`），再多的折叠为 `+N`；数据来自 `ProjectSummary.agents / runningAgents / failedAgents`（`apps/web/src/types.ts`，字段已存在）。
3. **项目页 Agents 列表**按 workflow 顺序排列（与画布一致），不按状态重排；每行显示四段式与上下游徽标。
4. **Inbox** 按项目分组（沿用现状），组内按 `UI-R-16` 优先级排序。
5. **右侧栏**（`ConversationTabPanel`）列出关联项目的 `ProjectStatusBadge` + `N waiting` / `M failed` + 项目入口。
6. **跨页关系**：`AgentPage` 面包屑回到项目（现有 `AgentPage.tsx:501-503`）；项目页「来源会话」入口**待确认** —— 当前 `ProjectMeta` 无 conversation 反向字段，不得在前端凭空猜；若服务端提供则加 `Back to conversation` 文字链接。

### 3.5 关键文本的固定位置（不随文案长度跳动）

| 槽位 | wide（≥1180） | narrow（≤760） | 约束 |
|---|---|---|---|
| 页面标题 | `PageHeader` 左上 `h1` | 顶栏居中 `.shell-toolbar-title` | 窄屏单行省略；`title` 保留全量；元信息另见 `UI-R-54` |
| 对象身份（Agent） | `PageHeader` 的 `title-with-badge`（名称 + `AgentStatusBadge`） | 页面首行同名结构 | 状态徽标紧跟名称、不换行 |
| 轮次 | 名称后 `R{n}` | 同左 | `tabular-nums`、`flex-shrink:0` |
| 计数徽标 | 行尾 / 触发器右上 | 同左 | 不随文案伸缩；0 时隐藏 |
| 主操作 | 页头 trailing / 卡片 trailing | 页头 1 个图标主操作 + 溢出菜单 / sheet 底部固定行 | 每对象恰好 1 个 |
| 次级元信息 | 标题下 1 行 `.muted.small` | 折叠进详情触发器或首屏 1 行 | 不允许只在 `title`（`UI-R-54`） |

### 3.6 规则（UI-R-9 … UI-R-28）

**UI-R-9 · 每个 Agent 行必须有四段式状态行**

- 规则：任何展示 Agent 的列表项（项目页 Agents、画布节点摘要、Inbox 行、会话右侧栏）都必须能读到四段：① 谁（`agentName` + `R{n}`）② 在干什么（`stateLabel`，由 `status` + `phase` 派生）③ 卡在哪（`stuckOn`：`failure_reason` / `waiting_reason` / `phase`；无则省略）④ 谁能解（`unblockedBy`，仅等待/阻塞/失败/暂停时显示）。窄屏允许折 2 行，但 ①②④ 不得隐藏。
- 为什么：`现状 UI-2`（会话中心/项目列表看不到哪个 Agent 在跑、卡在哪、谁能解阻塞）；[13] 官方明示（行 = 状态图标 + 名字 + 一行摘要 + 时间）。
- 怎么算合规：对 `running` / `paused` / `failed` / `awaiting_*` 各取一例，`AgentStateRow` 渲染结果包含四段文本；390px 宽下不横向溢出。
- 反例：项目页 Agents 行只显示 `AgentStatusBadge`（`ProjectPage.tsx:570-611`）；会话列表只有 spinner 与数量。
- 依据：现状 UI-2；[13] 官方明示；[15] 官方明示。

**UI-R-10 · 会话列表要给出可见的运行摘要，不能只放 `title`**

- 规则：会话列表行（`ConversationList.tsx` 第 3 行）在有关联项目运行/等待时显示一行可见摘要（例：`2 projects running · Payments, Onboarding` 或 `Waiting on you · 1`）；`aria-label` / `title` 继续保留完整列表。触发摘要的徽标仍保持 icon-only + 计数（现有测试契约），摘要文本放在其后的 `.meta` 槽。
- 为什么：`现状 UI-2`：项目名与数量只在 `title` / `aria-label`，触屏不可达（`ConversationList.tsx:84-110`、`conversationProjects.ts:77-89`）。
- 怎么算合规：不 hover 也能读到运行项目数与首个项目名；`conversation-list-running-projects.test.tsx:111-226` 的 `aria-label` 与 icon-only 规则仍通过（必要时同步扩展测试，见 `UI-R-121`）。
- 反例：只在 `title` 里放 `A, B`；只显示数字 `2` 没有摘要。
- 依据：现状 UI-2；[13] 官方明示（行摘要）；[39] 内部材料。

**UI-R-11 · 项目页 Agents 列表补齐「原因 + 解阻塞者」**

- 规则：`ProjectPage` 的 Agents 列表每行显示 `UI-R-9` 的四段式，并展示 `waiting_reason` / `failure_reason` 的本地化标签与 `unblockedBy`；`AgentStatusBadge` 可保留在行尾。不得只有 `status · Round N · phase`。
- 为什么：`现状 UI-2`；现状 `ProjectPage.tsx:570-611` 只有 badge + 可选问题预览。
- 怎么算合规：5 种 `phase` 与 3 种状态（`paused` / `failed` / `not_run`）各截图可读到原因与「谁能解」；行内不再只有 `Round n` 纯文本。
- 反例：行内没有 `Waiting on: owner`；问题预览代替等待原因（只有一个问题时）。
- 依据：现状 UI-2；[13][15] 官方明示。

**UI-R-12 · 上下游阻塞用计数徽标 + 可展开清单**

- 规则：列表行在存在依赖时显示 `↑N`（上游未通过数）与 `↓N`（被本 Agent 阻塞的下游数）徽标；`↓N` 可点击/可聚焦打开 popover/sheet 列出受影响的 Agent 名；无依赖时隐藏。计数由 `project.workflow.edges` 派生。
- 为什么：Brook 的 workflow 是 DAG（`packages/contracts/src/workflow.ts:291-302` 有 `edges`）；外部证据里 Claude Code 的分组只表达状态、不表达先后（[13]），因此这是 Brook 必须自己补的一层（`artifacts/ux-analysis.md` §6.1 Q3 也标为推断方案）。
- 怎么算合规：两节点依赖的项目中，上游失败时下游行出现 `↑1`；下游数 >0 的上游行出现 `↓N`；键盘可打开清单。
- 反例：只剩 `Not run`；或把依赖图画成列表嵌套铺满屏。
- 依据：建议（待验证）；`packages/contracts/src/workflow.ts:296`；[13] 官方明示（反面对照）。

**UI-R-13 · 右侧栏项目行用统一徽标并显示等待/失败数**

- 规则：`ConversationTabPanel` 的每个项目行显示 `ProjectStatusBadge`（不是裸 `project.status` 字符串）+ `N waiting` / `M failed`（>0 才显示）；整行可点进入项目。
- 为什么：现状 `ConversationTabPanel.tsx:58-76` 用裸状态字符串；`现状 UI-2`。
- 怎么算合规：右侧栏项目行出现与项目列表一致的徽标；`waiting`/`failed` 数与项目页一致。
- 反例：直接输出 `project.status`；无 `ProjectStatusBadge`。
- 依据：现状 UI-2；[15] 官方明示（Overview pane 状态分组）。

**UI-R-14 · 状态枚举唯一来源是 `packages/contracts`**

- 规则：UI 只使用 §0.4 的枚举值；展示层派生（如 `blocked`、`retryable`、`stopped`）必须是从枚举派生的**纯函数**，不得新增同义 status 字符串；「已跳过」当前无枚举，保留为不显示（待确认）。
- 为什么：现状已经有同名不同写法的趋势（`ProjectPage.tsx:442-449` 的 `Running / Failed` 标签实际含 `paused`，`UI-16`）；状态一旦多源就会漂。
- 怎么算合规：`grep -rn "status === '" apps/web/src` 的取值都在枚举内；新增枚举必须改 `packages/contracts` 与本文档 §0.4，并在 PR 里注明。
- 反例：新增 `'waiting'`、`'blocked'` 作为 status；把 `not_run` 显示为 `Skipped`。
- 依据：`packages/contracts/src/agent.ts:4-31`、`project.ts:54,93-99`；[43] 内部材料。

**UI-R-15 · 状态展示必须走共享 `StatusIcon` / `StatusBadge`**

- 规则：所有状态图标与徽标由共享组件渲染（`StatusIcon`、`AgentStatusBadge`、`ProjectStatusBadge`、`ProjectStatusBadge` 同名导出保留）；页面不得自写状态圆点、状态色 class 或内联 `<svg>`。画布的 `flow-${status}` 只能用同一字典里的值。
- 为什么：现状只有 2 个运行 SVG（`ConversationRunningIcons.tsx`）+ 文字徽标；`ProjectPage.tsx:442-449` 标签与值不符（`UI-16`）。
- 怎么算合规：`grep -rn 'status-' apps/web/src --include='*.tsx'` 仅命中共享组件与经字典渲染的画布类名；`AgentStatusBadge` 输出仍包含 `formatAgentStatus` 文案（现有测试引用）。
- 反例：在 `ProjectsPage` 里手写 `<span className="dot green">`；`ConversationTabPanel` 直接输出 `project.status`。
- 依据：现状 UI-4、UI-16；[13] 官方明示；[42] 内部材料。

**UI-R-16 · 分组顺序：先「需要你」，再运行中，再等他人，最后完成**

- 规则：当列表需要分组时，固定顺序为 `Needs you`（`awaiting_answer` / `awaiting_review` / `human_work` / `failed` 可重试）→ `Running` → `Waiting on others`（`waiting_for_worker` / `paused` / `not_run`）→ `Passed` → `Stopped`。Inbox 保留按项目分组，但组内按上述顺序排序，同一优先级按 `createdAt` 倒序。
- 为什么：[13] 官方明示（`Pinned → Ready for review → Needs input → Working → Completed`）；[15] 官方明示（`Waiting on you`）；现状 Inbox 按项目 Map 插入顺序（`InboxPage.tsx:117-125`）。
- 怎么算合规：一个项目同时有 `agent_question` 与 `agent_failed` 时，问题行在失败行之上；同一项目内不出现「已完成排在等你之前」。
- 反例：把 `review_due` 排到 `agent_failed` 之后；或按时间倒序把所有类型混排。
- 依据：[13][15] 官方明示；现状 `InboxPage.tsx:117-125`。

**UI-R-17 · 状态必须三通道（形状 + 颜色 + 文字/名称），不得只靠颜色**

- 规则：每个状态至少同时具备可见形状（图标）与文字（可见文案或 `aria-label`）；颜色只作强化。文字徽标的 `status-*` 颜色与图标形状必须一一对应（同一状态不得在别处换形状）。
- 为什么：[13] 官方明示（形状表与颜色表分离）；`现状 UI-17` 的对比度问题也说明颜色不可靠；`UX §6.3 A2`。
- 怎么算合规：灰度截图下 10 个展示态两两可区分；每个徽标有 `aria-label` 或可见文案；`status-*` 类只有共享组件使用。
- 反例：`paused` 与 `not_run` 都用灰色实心点；只给绿/红边框。
- 依据：[13] 官方明示；`artifacts/ux-analysis.md` §6.2 C。

**UI-R-18 · 列表用 `R{n}` 紧凑轮次徽标，详情保留完整 `Round n`**

- 规则：列表行以 `RoundBadge`（`R{n}`）显示轮次（`aria-label="Round {n}"`，`title="Round {n}"`）；`AgentPage` 等详情页继续显示 `Round {n}` 文本。`RoundBadge` 使用 `tabular-nums`、不换行。
- 为什么：节省行宽、减少行内文字（`status` 里已有整串）；**建议（待验证）**：`UX §6.4 Q7` 尚未做 A/B（`Round 3` 文本 vs `R3` 徽标）。
- 怎么算合规：列表行出现 `R3` 徽标且可访问名为 `Round 3`；`AgentPage` 仍见 `Round 3`；`InboxPage.tsx:77,181` 不再直接写 `Round {item.round}` 文本（或仅在详情页）。
- 反例：列表行全部写 `Round 3`；或只写 `3` 没有 `R`。
- 依据：现状 `InboxPage.tsx:77,181`；建议（待验证）；[13] 官方明示（`✢` 行显示 run count）。

**UI-R-19 · `prefers-reduced-motion` 下仍可判读状态**

- 规则：所有新动效（运行 spinner、badge 闪烁、sheet 过渡）必须在 `@media (prefers-reduced-motion: reduce)` 下停止或降级；状态仍由形状 + 文案表达。
- 为什么：现状只有 1 个 reduced-motion 块（`styles.css:2995`）且只覆盖运行图标；新增动效若不处理会违反无障碍底线。
- 怎么算合规：开启 reduced-motion 后 `running` 行仍是 `RunningIcon` 静态形状 + `Running` 文案；没有依赖动画才能理解的状态。
- 反例：剩余状态只靠脉冲/闪烁表达。
- 依据：现状 `styles.css:2995-3002`、`ConversationRunningIcons.tsx:9-37`；[13] 官方明示。

**UI-R-20 · 阻塞必须三要素齐全：卡在哪、谁能解、下一步**

- 规则：对任何「卡住」的对象（`awaiting_*`、`waiting_for_worker`、`paused`、`failed`、被上游阻塞的 `not_run`），UI 必须同时可读到：① 卡在哪（`phase` / `failure_reason` / `waiting_reason` 的文案）② 谁能解（`unblockedBy`）③ 下一步（唯一主操作）。三缺一不合规。
- 为什么：`现状 UI-2` 的核心；contracts 已有 `failure_reason` 枚举（`agent.ts:20-28`）与 `waiting_reason`（`agent.ts:16-18`），但 UI 没在列表层用。
- 怎么算合规：5 种阻塞态各自渲染出三要素；`failed` 行至少出现 `Failed: missing_inputs` 之类原因文本；不再只在 `AgentPage.tsx:329-335` 显示。
- 反例：只显示 `Failed`；只显示 `Waiting for your answer` 但无可执行动作。
- 依据：现状 UI-2；[13] 官方明示（Needs input 说明在等什么）；[44] 内部材料。

**UI-R-21 · `unblockedBy` 用固定枚举与派生表，未知显示 `Unknown`**

- 规则：`unblockedBy` 值域 = `{owner, worker-offline, coordinator, upstream, system}`（§3.3）；`quota` 仅保留位，当前无字段不得显示；未知情况显示 `Unknown` 并原样显示 `failure_reason` / `waiting_reason`。派生逻辑实现为纯函数并有单测。
- 为什么：`UX §6.2 D` 要求可判定枚举；Brook 域状态已足够派生（§3.3）；`[44]` 已取消系统自动重试。
- 怎么算合规：枚举外字符串不出现；纯函数单测覆盖 `status × phase × waiting_reason × failure_reason` 的边界；UI 中 `Waiting on:` 之后的值全部来自枚举。
- 反例：写 `Waiting for someone`；把 `quota` 硬编成文案。
- 依据：`packages/contracts/src/agent.ts`；[44]；建议（待验证）——派生函数当前不存在。

**UI-R-22 · 阻塞与解阻塞者在列表层可见**

- 规则：不进入 `AgentPage`，就能在项目页 Agents 列表、Inbox、会话右侧栏项目行看到阻塞与「谁能解」；`AgentPage` 给完整原因与记录链接。
- 为什么：`现状 UI-2`（必须下钻才能看到）；`UX §6.3 A3`（审批/等待只存在于另一个页面）。
- 怎么算合规：关掉详情页后，在项目页仍能回答「哪个 Agent 在等我、等什么」。
- 反例：只有 `title` / `aria-label` 有原因；只在 `AgentPage` 有。
- 依据：现状 UI-2；[15] 官方明示（`Waiting on you`）；[13] 官方明示。

**UI-R-23 · 被上游阻塞必须显式标记，不得只显示 `Not run`**

- 规则：若存在 `edges` 上游未 `passed`，`not_run` 的 Agent 行必须显示 `Blocked by <upstream name>`（或 `↑N` 徽标 + 展开名单）；上游通过后自动消失。
- 为什么：多 Agent 并行的「下游是否被阻塞」是 Brook 特有信息（`UX §6.1 Q3`）；现状完全缺失（`现状 UI-2`）。
- 怎么算合规：A→B 依赖，A `failed` 时 B 行显示 `Blocked by A`；A `passed` 后 B 行不再显示。
- 反例：B 永远显示 `Not run`；只在画布箭头表达。
- 依据：建议（待验证）；`packages/contracts/src/workflow.ts:296`（`edges`）；[13] 官方明示（其分组不表达先后）。

**UI-R-24 · 列表项固定四槽，禁止让文案决定布局**

- 规则：列表项使用固定槽位：`identity`（`StatusIcon` + 名称 + `R{n}`）/ `statusLine`（一行状态或摘要）/ `meta`（可选次级信息）/ `trailing`（计数徽标 + 主操作 + 溢出）。槽位顺序与对齐全站一致；`identity` 用 `minmax(0, 1fr)` 且 `min-width: 0`；`trailing` 不换行；缺省槽位留空而非移位。
- 为什么：`现状 UI-2` 要求固定位置；`现状 UI-1` 的 `flex: 1 1 auto` 正是反例。
- 怎么算合规：同屏两条不同文案长度的行，状态图标、Round 徽标、行尾动作的 x 坐标一致（误差 ≤2px，沿用现有 e2e 的几何断言方式）。
- 反例：按钮按文字长度伸缩；徽标在窄行换行掉到下一行。
- 依据：现状 UI-1、UI-2；[13] 官方明示（固定行字段）；`e2e/layout.spec.ts:458-499`（几何断言先例）。

**UI-R-25 · 标题可省略，状态与原因不可被省略**

- 规则：标题/项目名在窄屏允许单行或 2 行 clamp（按页面：工具栏 1 行、页头允许 2 行），并保留完整文本于 `title` 与可访问名；`statusLine`、等待原因、错误文案**不允许**被 `text-overflow` 截断（应换行或提供展开）。
- 为什么：`现状 UI-7`（`NarrowToolbar.tsx:43-48` 把元信息全塞 `title`）；`现状 UI-2` 要求原因可读。
- 怎么算合规：超长标题显示省略号且 `title` 为全量；超长 `statusLine` 换行显示完整。
- 反例：`Waiting for your answer` 被截成 `Waiting for…`。
- 依据：现状 UI-7；[37] 官方明示（标题可截断的实践）；建议（待验证）对 2 行约束。

**UI-R-26 · 窄屏顶栏：固定的三段与固定的触发位**

- 规则：左 1 个 `Conversation list`、中 1 个居中标题槽（单行省略）、右 `New conversation`（主操作）+ `More`（`Sidebar` 仅在会话路由出现，放左组或右组都要固定）。`NarrowToolbar` 里不得出现 `.button` 文字按钮或页面级 CTA。
- 为什么：`现状 UI-11`（无新建）；`[39]` 现状是「最接近规范」的实现；`[37]` 官方明示（leading / center / trailing）。
- 怎么算合规：`grep -n 'className="button' apps/web/src/shell/NarrowToolbar.tsx` 无命中；三个既有触发器 `aria-label` 保持；新增 `New conversation` 也在 `.icon-button.shell-toolbar-trigger` 上。
- 反例：工具栏放入文字 `More`（`ShellRail.tsx:67-77` 旧写法）；把页面标题换成文字按钮。
- 依据：现状 UI-11；[39] 内部材料；[37] 官方明示；测试 `apps/web/test/narrow-toolbar.test.tsx`（需同步，§10.7）。

**UI-R-27 · 徽标位置固定、`tabular-nums`**

- 规则：`RoundBadge` 紧跟名称；`StatusIcon` 在名称前；计数徽标在行尾或触发器右上角；所有数字徽标 `font-variant-numeric: tabular-nums`，`flex-shrink: 0`；徽标不能因数据出现/消失而推动旁侧内容换行（预留宽度或在固定槽内）。
- 为什么：固定位置（skill 要求）；`styles.css:496-504` 已有右上角 badge 的实现先例；现状 `InboxPage` 的 `Round N` 位置在右上且换行风险。
- 怎么算合规：数据 0 → 3 变化时行内名称位置不变；同一行两次渲染，徽标 x 坐标不变。
- 反例：计数放行尾、下一版本又放标题前；数字宽度不同导致抖动。
- 依据：现状 `styles.css:496-504`；[13] 官方明示（行尾 PR 标签位置固定）；建议（待验证）。

**UI-R-28 · `WaitingCount` 常驻，四处同源**

- 规则：未处理计数来自同一来源（`useInbox().data.items.length`，现状 `AppShell.tsx:29-31`），在四处一致呈现：① 窄屏顶栏 `More` 触发器 badge（保留现有）② `More` 面板 `Inbox` 行 badge（保留现有）③ `InboxPage` 标题区 `N waiting`（新增）④ 左 rail 底部 `More` 按钮 badge（保留现有）。接口失败或为 0 时不显示数字、不追加错误横幅（沿用 `e2e/layout.spec.ts:545-584`）。
- 为什么：`现状 UI-11`；[13] 官方明示（`2 awaiting input · claude agents`）；`[39]` 已有实现。
- 怎么算合规：四个位置读同一数字；`InboxPage` h1 旁出现 `N waiting`；`inbox` 500 时四处都不显示数字。
- 反例：只在 More 上挂数字，进 Inbox 看不到总数；`0` 也显示。
- 依据：现状 `AppShell.tsx:29-31`、`NarrowToolbar.tsx:99-111`、`MoreMenu.tsx:101-103`；[13] 官方明示。

---

## 4. 动作与图标体系

### 4.1 图标优先的适用边界

- **一律图标（icon-only）**：高频、可识别、非破坏性、结构性的动作 —— 列表、侧栏/面板切换、更多、关闭、返回、搜索、新增、发送、停止、暂停、恢复、刷新、展开/收起、筛选、排序、下载/上传。
- **图标 + 文字或纯文字**：破坏性、不可撤销、易混、主 CTA、首次出现——见 §4.2 红线；菜单项一律「图标 + 文字」（菜单位置足够宽，文字消除歧义）。
- **不适用图标化**：表单提交按钮、对话框确认按钮、`Retry`、`Approve`、`Reject`、`Delete`、`Edit`（[37] 官方明示：`except for actions like edit that aren't well-represented by symbols`）。

### 4.2 必须保留文字的 8 类红线

| # | 类别 | 例（Brook） | 依据 |
|---|---|---|---|
| 1 | 破坏性 | `Delete`、`Delete permanently`、`Remove worker preset`、`Reset layout` | 现状 + 直觉；`UX §6.2 A` |
| 2 | 不可撤销 | `Approve`、`Reject` | [16] 官方明示（计划批准三分支）；[44] |
| 3 | 语义相邻易混 | `Retry`、`Retry from this agent…`、`Dismiss` vs `Delete` | [37] 官方明示（`edit` 类符号表达不好）；[44] |
| 4 | 表单提交主 CTA | `Create project`、`Create file`、`Submit answer`、`Save` | [37] 官方明示（`prominent`）+ 现状 |
| 5 | 首次出现的关键动作 | 新建页面的 `New project` / `New workflow` / `New agent` | [37] 官方明示（工具栏项要事先定义） |
| 6 | 把授权范围写进文案 | `Submit` 的 `pass_method=owner_submit` 语义 | [32] 官方明示（`Allow in this task`） |
| 7 | 带数量 / 后果说明 | `Delete project`（提示会停掉全部 Agent） | 现状 `ProjectPage.tsx:472-479` |
| 8 | 符号表达不好的动作 | `Edit agent`、`Duplicate`（菜单项带文字） | [37] 官方明示 |

> 说明：红线不是「不能加图标」——`Approve` 可以带一个勾图标，但**文字必须存在**，可访问名必须仍可被 `getByRole('button', { name: 'Approve' })` 查到（测试锁定，见 §10.7）。

### 4.3 动作 → 图标 → 命名映射表（单一来源）

约定：`图标组件` 全部定义在 `apps/web/src/icons.tsx`（`UI-R-44`）；`aria-label` 写**动作**不写形状（[36] 官方明示）；`title` 是桌面 tooltip 文案（[35] 官方明示）；**已有**表示该图标/名字在基线已存在，不得改名（测试已锁）。

| 动作 | 图标组件 | 图形 | 默认形态 | `aria-label`（英文） | `title`（英文） | 依据 / 备注 |
|---|---|---|---|---|---|---|
| 会话列表 | `ConversationListIcon`（已有） | 三条横线 | icon-only | `Conversation list` | `Conversation list` | [39]；`narrow-toolbar.test.tsx` 锁 3 个 svg 与名字 |
| 侧栏 / 面板开关 | `SidebarPanelIcon`（已有） | 分栏矩形 | icon-only | `Sidebar` | `Sidebar` | [39]；`layout.spec.ts:470` 按名字定位 |
| 更多（导航面板） | `MoreDotsIcon`（已有） | 三点 | icon-only | `More` | `More` | [39]；`layout.spec.ts:40,138` 多处按 `More` 定位 |
| 行内更多动作 | `MoreDotsIcon` | 三点 | icon-only | `More actions for <对象名>` | `More actions` | 新 `OverflowMenu`（`UI-R-37`）；[37] 官方明示（`Add a More menu`） |
| 关闭（弹窗/抽屉/sheet） | `CloseIcon`（新） | × | icon-only | `Close`（弹窗）；`Close sidebar` / `Close More` 保留现有名 | 同 `aria-label` | [37] 官方明示（不要文字 Back/Close）；现状 `components.tsx:199` 无 `title` |
| 清除搜索 | `CloseIcon` | × | icon-only | `Clear search` | `Clear search` | 现状 `ConversationSearch.tsx:23-31`（`×` 字符 + 无 title） |
| 返回（顶栏/面包屑） | `BackIcon`（新） | ← | 顶栏 icon-only；面包屑 `图标 + 对象名` | `Back`（顶栏） | `Back` | [37] 官方明示；现状 `ProjectPage.tsx:345` 的 `← Projects` 为文字链接 |
| 搜索 | `SearchIcon`（新） | 放大镜 | icon-only 触发（窄屏展开输入框） | `Search`（触发器）/ `Search conversations`（输入框，已有） | `Search (⌘/Ctrl+K)` | [37] 官方明示；现状输入名已锁（`ConversationSearch.tsx:16-18`） |
| 新建会话 | `PlusIcon`（新） | ＋ | icon-only（工具栏/rail/侧栏） | `New conversation` | `New conversation` | `e2e/layout.spec.ts:222,717`、`e2e/conversations.spec.ts:98` 锁名字 |
| 新建（页面 CTA） | `PlusIcon` + 文案 | ＋ | 文字 + 图标主按钮 | `New project` / `New workflow` 等 | — | 红线第 5 类：首次出现的主操作带文字 |
| 发送 | `SendIcon`（新） | 向上箭头 | icon-only（composer） | `Send` | `Send (⌘/Ctrl + Enter)` | `e2e/conversations.spec.ts:515,648,671` 用 `name: 'Send', exact: true` 锁定 |
| 停止（会话/Agent） | `StopIcon`（新） | 方块 | icon-only（与 `Send` 同位） | `Stop`（会话）；`Stop agent`（Agent 页文字按钮） | `Stop` | [15] 官方明示（`Stop` 替换 Send）；Agent 页的 `Stop agent` 是 danger 文字按钮（保留） |
| 暂停项目 | `PauseIcon`（新） | 双竖线 | icon-only（页头/项目卡） | `Pause project` / `Pause` | `Pause project` | 现状 `ProjectPage.tsx:370-389`、`ProjectsPage.tsx:262-271` 是文字按钮 |
| 恢复项目 | `PlayIcon`（新） | 三角播放 | icon-only（页头/项目卡） | `Resume project` / `Resume` | `Resume project` | 同上 |
| 启动项目 | `PlayIcon` + 文案 | 三角播放 | 文字主按钮 | `Start project`（保留完整） | — | `e2e/workflow.spec.ts:32-33` 锁定 `Start project` |
| 重试 | `RetryIcon`（新，环形箭头） | 环形箭头 | **文字**（可含图标） | `Retry` / `Retry from this agent…`（保留完整） | `Retry` | 红线第 3 类；[44] 单一 manual retry；`agent-page.test.tsx:256` 锁文案 |
| 刷新 / 重新加载 | `RefreshIcon`（新） | 旋转箭头 | icon-only（工具栏/表头）；错误条用文字 `Try again` | `Refresh`（图标） / `Try again`（错误恢复文字） | `Reload data` | 现状无任何 retry 入口（`现状 UI-10`） |
| 复制 / 分支 | `DuplicateIcon`（新） | 两个叠方块 / 分支 | 菜单项：图标 + 文字 | `Duplicate` | `Duplicate` | [33] 官方明示（branch 图标 + tooltip `Continue in new task`）；`workflow.spec.ts:158` 锁 `Duplicate` 名 |
| 删除（对象） | `TrashIcon`（新） | 垃圾桶 | 菜单项：图标 + 文字；+ 确认层 | `Delete` / `Delete conversation <title>`（保留现有模式） | `Delete` | 红线第 1 类；现状用 `×`（`ConversationList.tsx:142-150`）与 `components.tsx:199` 冲突 |
| 展开/收起（侧栏、rail） | `ChevronLeftIcon` / `ChevronRightIcon`（新） | 折角 | icon-only | `Collapse sidebar` / `Expand sidebar`；`Collapse conversations` / `Expand conversations`（已有） | 同左 | `现状 UI-4`：侧栏展开是 `.button.small` + `‹`、收起是 `.icon-button` + `›`（`ConversationSidebar.tsx:21-31,54-65`） |
| 展开/收起（分组、详情） | `ChevronDownIcon` / `ChevronUpIcon`（新） | 折角 | icon-only | `Expand details` / `Collapse details` | 同左 | [37] 官方明示（符号优先） |
| 编辑 | `EditIcon`（新）+ 文案 | 铅笔 | **文字**（Link / 按钮） | `Edit agent` / `Edit workflow` / `Edit blueprint` | — | [37] 官方明示（edit 保留文字）；现状为 `Link` |
| 批准 | `CheckIcon`（新，可加在文字前） | 勾 | **文字按钮**（primary） | `Approve` | `Approve` | 红线第 2 类；`agent-page.test.tsx:229` 正则锁 `<button ...>Approve</button>` |
| 拒绝 | `XCircleIcon`（新，可加在文字前） | 带圈叉 | **文字按钮**（danger） | `Reject` | `Reject` | 红线第 2 类；`agent-page.test.tsx` 锁 `Reject` |
| 提交（表单 / 手动提交） | —（无需图标） | — | **文字按钮** | `Submit` / `Submit answer` / `Create project` / `Create file` | — | 红线第 4 类；`e2e/workflow.spec.ts` 锁这些文案 |
| 附件 | `AttachIcon`（新） | 回形针 | icon-only | `Attach file` | `Attach file` | [29] 官方明示（`📎` 上传）；**当前未实现**（待做，不在本期必改） |
| 筛选 | `FilterIcon`（新） | 漏斗 | icon-only | `Filter` | `Filter` | [17] 官方明示（`Group and sort` 图标）；More 面板的 Filter 输入保留 |
| 排序 | `SortIcon`（新） | 上下箭头 | icon-only | `Sort` | `Sort` | [17] 官方明示 |
| 设置 | `SettingsIcon`（新） | 齿轮 | 导航项：图标 + 文字 | `Settings` | — | 导航名已存在（`moreNav.ts:43`） |
| 下载 | `DownloadIcon`（新） | 向下箭头入托盘 | icon-only（Files 页） | `Downloads` | `Downloads` | 现状 `FilesPage.tsx:311` 是 `<a className="button">Downloads</a>` |
| 上传 | `UploadIcon`（新） | 向上箭头出托盘 | icon-only | `Upload` | `Upload` | Files 页动作（按 `FilesPage.tsx:227-240` 现状整理） |
| 打开详情 | —（无需图标） | — | 文字链接 / 整行可点 | `Open agent` / `Open project` | — | `UX §6.2 A`：避免点击目标太小；现状 `InboxPage.tsx:106-108`、`145-147` |
| 文件/目录展开 | `ChevronRightIcon` / `ChevronDownIcon` | 折角 | icon-only | `Expand folder <name>` / `Collapse folder <name>` | 同左 | 现状 `FilesPage.tsx` 用 `▸` 字符（`§3.3`） |
| 文件项 | `FileIcon` / `FolderIcon`（新） | 文件 / 文件夹 | 行内图标 + 名称 | 名称（文本） | — | 文件树可读性；`FilesPage.tsx` 的 `·` 前缀替换 |

### 4.4 图标规格（尺寸、描边、热区、模块）

- **单一模块**：新建 `apps/web/src/icons.tsx`（`UI-R-44`）。所有图标组件签名为 `function XxxIcon({ size = 16, className }: { size?: number; className?: string })`；`viewBox="0 0 16 16"`；`fill="none"`；`stroke="currentColor"`；`strokeWidth={1.6}`；`strokeLinecap="round"`；`strokeLinejoin="round"`；`aria-hidden="true"`；`focusable="false"`；`width={size}` `height={size}`。
- **尺寸令牌**（本规范取值，非来源）：`--icon-xs: 14px`（行内状态图标）、`--icon-sm: 16px`（默认/工具栏）、`--icon-md: 20px`（触屏工具栏/主操作）。
- **描边**：统一 1.6（16 网格）；现存 `SidebarPanelIcon` 的 1.5 迁移时对齐 1.6；`ConversationRunningIcons` 的 `stroke-width: 2` 收进 `StatusIcon` 的 14px 规格。
- **热区**：图标按钮的**可点区域**由 `.icon-button` 的 `min-width/min-height` 决定，不由 SVG 决定：窄屏/触屏 44×44（`--tap-min`）、桌面 28×28（`--control-h-sm`）。触屏工具栏的视觉图标 20px 但热区 44px。热区与视觉尺寸分离是强制项。
- **颜色**：图标继承 `currentColor`；图标与其背景对比度 ≥ 3:1（[36] 官方明示）。
- **hover/active**：`.icon-button:hover` 现有背景 `--surface-2`；新增 `:focus-visible` 统一描边（`UI-R-109`）；`:active` 可用 `--surface-2` + 1px 位移（不得只有 hover 状态）。
- **既有 5 个 SVG 的迁移**：`shell/toolbarIcons.tsx` 的 3 个与 `pages/conversations/ConversationRunningIcons.tsx` 的 2 个移入 `icons.tsx` 并在原文件 re-export（避免一次性改所有 import）；`toolbarIcons.tsx` 保留为兼容导出，后续删除。

### 4.5 溢出菜单（`OverflowMenu`，新建 `apps/web/src/OverflowMenu.tsx`）

- **触发**：`.icon-button` + `MoreDotsIcon`（行内与导航统一用此图标）；`aria-haspopup="menu"`、`aria-expanded`、`aria-controls`、`aria-label="More actions for <name>"`、`title="More actions"`。
- **面板**：`role="menu"`；每项 `<button type="button" role="menuitem" className="menu-item">` = `Icon` + `<span>label</span>`；危险项放最后、加分隔线、文字用 danger 语义（`--red`）。
- **行为**：点击/Enter/Space 打开；`ArrowDown/ArrowUp` 移动焦点（循环）；`Home/End` 首尾；`Escape` 关闭并把焦点还给触发按钮；`Tab` 关闭菜单（不困住焦点，除非在 sheet 里）；点击外部关闭（复用 `useOutsidePointerClose`）；关闭后 `aria-expanded=false`。
- **与 More 的区别**：全局导航面板 `MoreMenu` 保持 `role="dialog"`（现状，测试锁定）与三组 10 项；`OverflowMenu` 只承载**当前对象**的次级动作。

### 4.6 规则（UI-R-29 … UI-R-48）

**UI-R-29 · 高频动作一律图标优先**

- 规则：§4.3 映射表中「icon-only」的动作，在窄屏顶栏、列表行、卡片行中必须是图标按钮（`aria-label` + `title` 承载动作名）；不得写成文字按钮。动作清单见 §4.1。
- 为什么：`现状 UI-1`（125 个文字按钮 vs 14 个图标按钮，业主明确痛点）；[37] 官方明示（符号优先）；[36] 官方明示（图标按钮无障碍名）。
- 怎么算合规：`NarrowToolbar`、`ShellRail`（折叠态）、`ConversationList`、库卡片行内、`ProjectPage` 页头均无上述动作的文字按钮；`grep` 结果见 §4.7。
- 反例：`ShellRail.tsx:182-194` 的 `⋯ More` 文字按钮；`ConversationSidebar.tsx:21-31` 的 `.button.small` 展开按钮；`ConversationList.tsx:160-167` 展开态的 `New conversation` 文字按钮（展开态改为图标 + 可访问名，或保留为「首次出现的主操作」带文字——二选一但全站一致，建议折叠/窄屏 icon、展开态文字保留并作为首次引导）。
- 依据：现状 UI-1、UI-4；[37][36][35] 官方明示。

**UI-R-30 · 8 类红线动作必须保留文字**

- 规则：§4.2 的 8 类动作，按钮内必须有可见文字（可加图标前缀）；其可访问名不得只由图标承担。菜单项（`Duplicate`、`Delete`）因自带文字，视为满足。
- 为什么：`[37]` 官方明示（`edit` 类保留文字、不要用文字 Back/Close 的反面即符号不好的要用文字）；误触与不可撤销后果（`现状 UI-5`）。
- 怎么算合规：`Approve` / `Reject` / `Retry` / `Retry from this agent…` / `Delete` / `Edit agent` / `Submit` / `Start project` 在源码中均有文字节点；可访问名与现状测试一致。
- 反例：把 `Approve` 变成只有勾的图标按钮；把 `Retry` 换成环形箭头 icon-only。
- 依据：[37][32][44]；`apps/web/test/agent-page.test.tsx:229,256`；`e2e/workflow.spec.ts:54,91-92`。

**UI-R-31 · 每个图标按钮必须同时有 `aria-label` 与 `title`**

- 规则：每个 `.icon-button` / `.shell-toolbar-trigger` / `.shell-more-button` 的开标签内必须同时出现 `aria-label`（动作型英文短语）与 `title`（同文案或更完整的提示）；`aria-label` 不得复述形状（不写 `three dots`），不得为空字符串。带状态的要带 `aria-expanded` / `aria-controls`；带弹层的带 `aria-haspopup`。
- 为什么：`现状 UI-4`（14 个图标按钮里 5 个无 `title`：`agent-files-editor.tsx:143,180,240`、`components.tsx:199`、`ConversationSidebar.tsx:45`）；[36] 官方明示（无障碍名写动作）；[35] 官方明示（web 端 hover 要 tooltip）。
- 怎么算合规：逐一核对全部 `.icon-button`：`aria-label` 与 `title` 同时存在；`title` 与 `aria-label` 含义一致；无 `title` 时必须有 `aria-describedby` 指向说明元素（仅限计数等动态信息）。
- 反例：`<button className="icon-button" aria-label="Close">×</button>`（无 title）；`aria-label="X"`。
- 依据：现状 UI-4；[35][36] 官方明示。

**UI-R-32 · 图标尺寸与描边统一**

- 规则：默认 16px（`--icon-sm`）；触屏工具栏/主操作 20px（`--icon-md`）；行内状态 14px（`--icon-xs`）；`viewBox="0 0 16 16"`、`strokeWidth=1.6`、`stroke=currentColor`。不得在页面里写 `width="18"` 或自定义 stroke。
- 为什么：现状 16×16 工具栏与 11×11 运行图标 + `font-size: 18px` 字符图标（`styles.css:896-905`）三种尺寸并存（`现状 UI-4`）。
- 怎么算合规：`grep -rn 'width="' apps/web/src --include='*.tsx'` 不出现 `<svg` 自定宽度（图标组件内由 `size` 决定）；`styles.css` 中 `.icon` 规则只有一处。
- 反例：页面里直接写 `<svg width="20" height="20">`。
- 依据：现状 UI-4；[39] 内部材料；`artifacts/ux-analysis.md` §6.2 E。

**UI-R-33 · 可点热区：窄屏/触屏 ≥44×44，桌面 ≥28×28**

- 规则：所有可点元素在窄屏（≤760）或 `(pointer: coarse)` 下热区 ≥ `--tap-min`（44×44 CSS px）；桌面图标按钮 ≥ `--control-h-sm`（28×28）；文字按钮高度 ≥ `--control-h-md`（32）。热区可用 padding 或伪元素扩展，但不得造成相邻可点元素重叠（≥8px 间距，`--space-2`）。图标视觉尺寸独立于热区。
- 为什么：`现状 UI-9`（`.link-button` 无 min-height、`.shell-search-clear` padding 2px 6px、`.sidebar-expand` padding 6px 8px、36px 图标按钮低于 44）；[36] 官方明示（48dp 下限）；本规范取 44（低于 48dp 但高于 24px 的 WCAG 2.5.8 下限——后者未核实）。
- 怎么算合规：在 390px 与 `pointer: coarse` 下逐个元素测量（或 CSS 审阅）热区 ≥44×44；`Dismiss`、`Clear search`、面包屑、`Expand/Collapse` 按钮全部达标；相邻热区不重叠。
- 反例：`padding: 2px 6px` 的清除按钮；36px 图标按钮；只放大图标不扩大热区。
- 依据：现状 UI-9；[36] 官方明示（48dp）；[37]。

**UI-R-34 · 装饰性 SVG 必须 `aria-hidden="true" focusable="false"`**

- 规则：所有图标 SVG 设 `aria-hidden="true"` 与 `focusable="false"`；若图标是唯一信息载体（无文字、无 `aria-label` 的外层按钮），则外层元素必须有 `aria-label`（图标本身仍隐藏）。状态图标由外层 `role="img"` + `aria-label` 承载（沿用现状 `ConversationList.tsx:86-110` 模式）。
- 为什么：现状已如此（`[39]`），保持基线；避免读屏重复朗读路径名。
- 怎么算合规：所有 `<svg>` 有 `aria-hidden="true"`（`grep -rn '<svg' apps/web/src` 逐条核对）；所有图标按钮有 `aria-label`。
- 反例：`<svg role="img" aria-label="Close">` 与按钮 `aria-label="Close"` 双重朗读。
- 依据：现状 `shell/toolbarIcons.tsx:9-16`、`ConversationRunningIcons.tsx`；[39] 内部材料。

**UI-R-35 · 一个动作只有一个图标与一个名字；禁止 `×` 双语义**

- 规则：同一动作全站唯一图标（§4.3）与唯一命名。`Close` 只用 `CloseIcon`（×）；`Delete` 只用 `TrashIcon`（不再用 ×）；`More` 只用 `MoreDotsIcon`（三点横排），不得出现 `⋯` 字符、竖三点或文字 `More` 三种混用。
- 为什么：`现状 UI-4`（`×` 同时是删除会话与关闭/清除；More 三种表达；同一侧栏展开是文字按钮、收起是图标按钮）。
- 怎么算合规：`grep -rn '×' apps/web/src --include='*.tsx'` 只剩图标组件内部（`CloseIcon` 的 path，不是文本节点）；`grep -rn '⋯' apps/web/src --include='*.tsx'` 为 0；`ShellRail.tsx:67-77` 的 `・・・` 字符删除。
- 反例：会话删除继续用 `×`；More 一处用字符、一处用 SVG。
- 依据：现状 UI-4；[37] 官方明示（标准符号）。

**UI-R-36 · 折叠/展开控件统一为 `.icon-button` + chevron**

- 规则：`Collapse/Expand sidebar`、`Collapse/Expand conversations`、文件目录展开全部用 `.icon-button` + `ChevronLeft/Right/Down`；展开态与收起态用同一按钮组件与同一套热区；文案进 `aria-label`/`title`；带 `aria-expanded` 与 `aria-controls`。
- 为什么：`现状 UI-4`：`ConversationSidebar.tsx:21-31` 展开是 `.button.small.sidebar-expand`（文字/字符按钮），收起（`54-65`）是 `.icon-button`；`ShellRail.tsx:147-157` 用 `‹`。
- 怎么算合规：四个折叠按钮（左右栏 × 展开/收起）都是 `.icon-button`，都带 `aria-label` + `title` + `aria-expanded` + `aria-controls`；`grep -n 'sidebar-expand' apps/web/src/styles.css` 不再作为文字按钮样式。
- 反例：`<button className="button small sidebar-expand">‹</button>`。
- 依据：现状 UI-4；[37] 官方明示；`e2e/layout.spec.ts:297-372`（侧栏/抽屉行为，需保持）。

**UI-R-37 · 溢出菜单承载次级动作，菜单项 = 图标 + 文字**

- 规则：每张卡片/每个页头最多 1 个可见主操作；其余动作（`Duplicate`、`Delete`、`Reset layout` 等）收进 `OverflowMenu`；菜单项 = 图标 + 文字；危险项置末位并有分隔；危险项点击后进入确认层（`Modal`）。
- 为什么：`现状 UI-5`（危险动作与高频动作同级常显；`aria-haspopup` 只有 3 处全为 More）；`UX §6.3 A12`/`UX §6.2 A`。
- 怎么算合规：库卡片（Agent/Workflow/Blueprint/Skill/MCP/Worker）与 `ProjectPage` 页头都只有一个可见主操作 + 一个 `⋯` 触发器；菜单打开后出现图标+文字的菜单项；`Delete` 在最后一项。
- 反例：`AgentsPage.tsx:146-176` 的 3 个并排文字按钮；`ProjectPage.tsx:352-398` 的 4 个页头按钮。
- 依据：现状 UI-5；[37] 官方明示（`Add a More menu to contain additional actions`）。

**UI-R-38 · 溢出菜单的键盘与焦点契约**

- 规则：`Enter`/`Space`/点击打开；`ArrowDown`/`ArrowUp` 在菜单项间循环移动；`Home`/`End` 到首尾；`Escape` 关闭并回焦触发按钮；`Tab` 关闭菜单；点击外部关闭；打开时焦点落在第一项；`aria-expanded` 同步；被禁用的菜单项 `aria-disabled="true"` 且不可聚焦。
- 为什么：复用现有 `usePanelFocus` / `useOutsidePointerClose`（`shell/focus.ts:23-121`）的成熟行为；新增菜单不能成为键盘孤岛。
- 怎么算合规：`MoreMenu` 的现有 e2e（`layout.spec.ts:134-175, 204-211`）行为在 `OverflowMenu` 上同样成立；无 Tab 逃逸；关闭后焦点回到触发按钮。
- 反例：只有 hover 才能看到菜单；Esc 后焦点留在 `body`。
- 依据：现状 `shell/focus.ts`、`MoreMenu.tsx`、`e2e/layout.spec.ts:134-175`；[36] 官方明示（键盘可达）。

**UI-R-39 · 禁止 hover-only 动作（触屏不可用）**

- 规则：任何动作在触屏都必须有常驻入口（图标按钮或溢出菜单）。桌面允许 hover 显示，但必须同时 `:focus-visible` 显示、且该动作在溢出菜单里有等价入口。不得把 `删除` 仅做成 hover 才可见的 `×`。
- 为什么：`UX §6.3 A6`（触屏没有 hover）；现状 `ConversationList.tsx:142-150` 删除常显 opacity 0.55 —— 反过来 `styles.css:2933-2942` 的 `:hover`/`:focus-visible` 提亮方案在触屏不可用。
- 怎么算合规：390px 下所有动作可见；键盘 Tab 可达；`ConversationList` 的删除按钮在触屏改为溢出菜单项或常显（≥44 热区、对比度 ≥3:1）。
- 反例：触屏上看不到删除入口；只有 hover 出 `+`/`Duplicate`。
- 依据：现状 UI-5、UI-9；[17][33]（hover-reveal 仅桌面）；`UX §6.3 A6`。

**UI-R-40 · 页头动作区：1 个主操作 + 溢出菜单**

- 规则：`PageHeader.actions` 在宽屏最多 1 个 `.button.primary` + 1–2 个图标链接（`Files`/`Inbox` 用 `<Link className="icon-button">` + `aria-label`）+ 1 个 `OverflowMenu`；窄屏只留 1 个主操作（`Start project` / `Resume project` 等文字主按钮，或图标 + `aria-label`）与溢出菜单；删除/重置一律进溢出菜单。
- 为什么：`现状 UI-1`（`ProjectPage` 页头 4 个文字动作；`styles.css:2555-2557` 让它们各自铺满）；[37] 官方明示（`Only specify one primary action, and put it on the trailing side`）。
- 怎么算合规：`ProjectPage` 页头可见按钮 ≤2（主操作 + `⋯`）；`Files` / `Inbox` 为图标链接且可访问名仍是 `Files` / `Inbox`（`e2e/workflow.spec.ts:35` 锁 `Files` 名）；`Delete project` 在菜单内。
- 反例：页头并排 `Files`、`Inbox`、`Pause`、`Delete` 四个文字按钮；窄屏把 4 个按钮各占一行。
- 依据：现状 UI-1、UI-5；[37] 官方明示；`现状 ProjectPage.tsx:352-398`。

**UI-R-41 · 库卡片：1 个主操作 + 溢出菜单**

- 规则：`AgentsPage` / `WorkflowsPage` / `BlueprintsPage` / `SkillsPage` / `McpPage` / `WorkersPage` 的每张卡片只显示 1 个主操作（`Edit agent` / `Edit workflow` / `Edit blueprint` 等文字链接，或 `Open`），`Duplicate`、`Delete` / `Remove` 收进卡片右上 `OverflowMenu`；卡片头部保持 `card-title` + 状态 pill。
- 为什么：`现状 UI-1`/`UI-5`（每卡 3 个文字按钮，9 个文字按钮/页）；`UX §6.3 A1`（窄屏用整行文字按钮承载高频动作）。
- 怎么算合规：6 个库页每张卡可见按钮 ≤2（主操作 + `⋯`）；`e2e/workflow.spec.ts:158,170` 的 `Duplicate` / `Edit agent` 定位需改为「打开菜单 → 点菜单项」（测试同步，§10.7）。
- 反例：卡片底部 `button-row` 里并排 `Edit` / `Duplicate` / `Delete`。
- 依据：现状 UI-1、UI-5；[37] 官方明示；`UX §6.2 A`。

**UI-R-42 · 危险动作默认不常显，且必须确认**

- 规则：`Delete` / `Remove` / `Reset layout` 默认不可见（在溢出菜单中）或至少不与主操作同级；点击后必须进确认层（`Modal`，含对象名与不可撤销后果）；Demo：会话删除从行内 `×` 改为溢出菜单项 `Delete` + 两步确认（沿用现有两段确认语义）。
- 为什么：`现状 UI-5`（会话删除 `×` 常显、opacity .55 命中区小）；现状 `ProjectPage.tsx:452-479` 的删除确认是正面范例，应保留并复用。
- 怎么算合规：默认视图看不到 `Delete` 主按钮（除模态内确认层）；每个危险动作都有确认层；确认按钮为 danger 且写明对象名。
- 反例：行内常显 `×` 删除；点一下直接删；确认层没有对象名。
- 依据：现状 UI-5；`ProjectPage.tsx:452-479`；[44]。

**UI-R-43 · 图标按钮的状态：默认 / hover / focus-visible / disabled / loading**

- 规则：`.icon-button` 必须有五种状态；`disabled` 时 `opacity: .5` 且 `cursor: not-allowed`（沿用 `.button:disabled` 语义）；`loading` 时按钮 `disabled` + `aria-busy="true"` + 图标替换为静态/旋转 `SpinnerIcon`（reduced-motion 下静态），`aria-label` 不变；`hover` 用 `--surface-2`；`focus-visible` 用统一焦点环（`UI-R-109`）。
- 为什么：现状 `.icon-button:hover` 有但没有 focus/disabled/loading 规定；`styles.css:896-910`；aria-busy 可提示读屏。
- 怎么算合规：每个图标按钮具备五种可测状态（单测或截图）；loading 时点击不触发二次 mutation（沿用 `disabled={pending}` 的现有做法）。
- 反例：loading 时按钮变灰但 aria-label 变成 `Loading…`（丢失动作名）。
- 依据：现状 `styles.css:896-910`、`components.tsx` 的 `.button:disabled` 模式；[36] 官方明示（State layer）。

**UI-R-44 · 图标只从 `apps/web/src/icons.tsx` 导入**

- 规则：新建 `apps/web/src/icons.tsx` 作为唯一图标模块；页面与组件不得再写内联 `<svg>`（ReactFlow 内建图标不计）；现有 5 个 SVG（`shell/toolbarIcons.tsx:7-69`、`pages/conversations/ConversationRunningIcons.tsx:9-53`）移入并在原文件 re-export 过渡；后续删除旧文件前先 grep。
- 为什么：`现状 UI-4`（5 个 SVG 散在 2 处）；`UI-P-8`（单一来源）；[36]/[13]（统一图标资产）。
- 怎么算合规：`grep -rn '<svg' apps/web/src --include='*.tsx' | grep -v 'src/icons.tsx'` 为 0；`grep -rn 'from .*icons'` 覆盖所有图标使用点。
- 反例：在 `ProjectPage.tsx` 里再写一个 `<svg>` 画沙漏。
- 依据：现状 UI-4；[42] 内部材料。

**UI-R-45 · 图标组件命名与默认值约定**

- 规则：组件名 `XxxIcon`（PascalCase，语义 = 动作/对象名，见 §4.3）；默认 `size = 16`；只接受 `size` / `className` 两个可选 props；`viewBox="0 0 16 16"`；不写死颜色；`aria-hidden`/`focusable` 固定在组件内（调用方不再传）。
- 为什么：命名/尺寸一致才能被 §4.3 与测试复用；避免「每个图标一套 props」。
- 怎么算合规：`grep -n 'export function .*Icon' apps/web/src/icons.tsx` 全部匹配 `^[A-Z][A-Za-z]+Icon$`；无图标组件接受颜色 props。
- 反例：`<Trash width={18} color="red" />`；命名 `deleteSvg`。
- 依据：建议（待验证）；[42] 内部材料。

**UI-R-46 · 搜索：图标触发、输入常驻、清除图标化**

- 规则：窄屏搜索入口为图标触发器（打开左抽屉后输入框 `data-panel-autofocus`，现有 `AppShell.tsx:97-105` 行为保留）；`Ctrl/Cmd+K` 继续聚焦搜索（`useShellShortcuts.ts:35-45`）；清除按钮改为 `CloseIcon` 图标按钮（`aria-label="Clear search"` + `title`，44 热区），不得再显示 `×` 文字。
- 为什么：`现状 UI-4`（清除按钮是 `×` 字符、padding 2px 6px）；[37] 官方明示（search 属工具栏项）。
- 怎么算合规：`ConversationSearch.tsx` 的清除是 `.icon-button` 且有 `aria-label` + `title`；`e2e/layout.spec.ts:501-543`（搜索不重新拉数据）仍通过。
- 反例：把搜索做成整行输入框常驻顶栏占空间；清除按钮无热区。
- 依据：现状 `ConversationSearch.tsx`、`useShellShortcuts.ts`；[37] 官方明示。

**UI-R-47 · 文字按钮配额：每屏最多 1 个 primary；行内最多 2 个可见动作**

- 规则：同一屏可见的 `.button.primary` ≤1；同一行可见的文字动作 ≤2（主操作 + 次操作），其余进溢出菜单或 `.icon-button`；`.button` / `.button.ghost` 只用于表单、对话框、错误恢复（`Try again`）与页面主 CTA；`.link-button` 只用于内联文本链接型动作（`Reset layout`、`Dismiss`），并必须补 44 热区（`UI-R-114`）。
- 为什么：`现状 UI-1`（142 文字样式按钮 vs 14 图标）；`现状 UI-5`（3 个同级文字按钮）；Apple 的主操作唯一（[37] 官方明示）。
- 怎么算合规：逐页截图计数：primary ≤1；行内文字按钮 ≤2；`grep -rn 'className="button' apps/web/src/pages` 的输出逐条能对应到「主 CTA / 表单提交 / 对话框 / 取消 / 错误恢复」。
- 反例：Settings 页 4 组 Save 各 1 个（可以，因为不同表单组不在同一屏？实际上长页面同时出现 4 个 `button primary`，视为不同 group；规则补充：`同一表单组内 ≤1 primary`；跨表单组的 4 个保留，但折叠为每组自己区域）。需要写清楚：`同一表单/对话框内 ≤1 primary`；全屏 `primary` >1 时每个必须有明确作用域（卡片内/表单组内）。
- 依据：现状 UI-1、UI-5；[37] 官方明示。

**UI-R-48 · 图标化验收（grep 可判定）**

- 规则：以下命令在 `apps/web/src` 下执行，期望为 0（或列出白名单）：
  - `grep -rn --include='*.tsx' -E '>(List|More|Close|Back)<' .` → 0（不得用文字按钮承载这些动作）
  - `grep -rn --include='*.tsx' 'className="button.*More\|>More<' .` → 0（`More` 必须是图标按钮）
  - `grep -n 'className="button' shell/NarrowToolbar.tsx` → 0
  - `grep -rn --include='*.tsx' '<svg' . | grep -v 'src/icons.tsx'` → 0（在 `UI-R-44` 迁移完成之后）
  - `grep -n 'opacity: 0.55' styles.css` → 0（`UI-R-42`/`UI-R-108`）
  - 人工项：每个 `.icon-button` 同时有 `aria-label` + `title`（脚本或逐条 review）；每个图标按钮在 390px 下热区 ≥44×44。
- 为什么：`现状` 中「很多很常见的按钮比如列表、更多完全可以使用 icon 表示」（业主原话 `inputs/ux-research-brief.md`）；把可 grep 的反例写死在规范里，审查不靠记忆。
- 怎么算合规：CI 或 PR checklist 执行上述 grep 并贴结果；白名单只能包含 §4.2 红线动作。
- 反例：把 `More` 改成 `⋯ More`（仍含文字）；只在 hover 时才出现的删除（`UI-R-39`）。
- 依据：现状 UI-1、UI-4、UI-5；`inputs/ux-research-brief.md`。

### 4.7 反例速查（审查时一眼看）

| 反例 | 为什么不行 | 规则 |
|---|---|---|
| 同一屏 3 个以上同级文字按钮（`AgentsPage.tsx:146-176`） | 占空间、主次不分 | `UI-R-41`、`UI-R-47` |
| 把「列表 / 更多 / 关闭」写成文字按钮 | 业主原话痛点；[37] 官方明示 | `UI-R-29`、`UI-R-48` |
| 只在 hover 才出现的动作 | 触屏不可用（`UX §6.3 A6`） | `UI-R-39` |
| `×` 同时表示删除与关闭 | 语义冲突（`现状 UI-4`） | `UI-R-35` |
| 图标按钮没有 `title` | 桌面无 tooltip、无障碍名不完整（`现状 UI-4`） | `UI-R-31` |
| 图标按钮只有 36px | 触屏低于 44（`现状 UI-9`） | `UI-R-33` |
| 把 `Retry` / `Approve` / `Delete` 做成纯图标 | 红线（易混/不可撤销/破坏性） | `UI-R-30` |
| 同一个动作两套图标（More 三种画法） | 不一致（`现状 UI-4`） | `UI-R-35` |

---

## 5. 布局、密度与响应式

### 5.1 断点与各断点的外壳形态

| 档位 | 宽度 | JS 判定（唯一来源） | 左栏 | 中部 | 右栏 | 顶栏 | More | 底部导航 |
|---|---|---|---|---|---|---|---|---|
| **wide** | ≥ 1180 | `useShellBreakpoint()`（`shell/useLayoutPreferences.ts:20-24`） | `ShellRail` column 260px（可折叠为 60px 图标 rail） | `Outlet`（`PageHeader`） | `ConversationSidebar` 360px（可折叠为 44px 触发条；仅会话路由） | 无（页面页头承担） | 非模态 dialog（rail 底部 `More` 触发） | **禁止** |
| **compact** | 761 – 1179 | 同上 | column rail 220px（≤1179）/ 200px（≤900），可折叠 | `Outlet` | sidebar 320px / 280px，**默认折叠为 44px 触发条** | 无 | 非模态 dialog | **禁止** |
| **narrow** | ≤ 760 | 同上（`max-width: 760px`） | `ShellDrawer` drawer（左） | `NarrowToolbar` sticky + `Outlet` | `ShellDrawer` drawer（右，仅会话路由） | `NarrowToolbar` 图标触发 | 底部 sheet（`aria-modal="true"`） | **禁止** |

**允许的宽度查询值**（收敛 `现状 UI-13` 的 5 个阈值）：

| 值 | 允许用途 | CSS 现状证据 |
|---|---|---|
| **760** | 外壳：drawer、顶栏、页头合并、composer 布局 | `styles.css:2533, 2867, 3034, 3395` |
| **1179** | 外壳：compact 下的 rail/sidebar 宽度与默认折叠 | `styles.css:3381` |
| **900** | **仅**触屏目标、输入字号 ≥16px、`.responsive-table` 卡片化；不得改变布局列数 | `styles.css:2432-2531, 3388` |
| 720 / 1100 | **退役**：并入 760 / 1179，或改写成组件内部查询并在此登记 | `styles.css:1126`（720）、`2396, 2407`（1100） |

触屏判定用 `@media (pointer: coarse)`（或 `(hover: none)`）叠加宽度，不得只看宽度；`pointer: coarse` 下所有可点热区一律 44px（`UI-R-33`）。

### 5.2 页头、标题与元信息

- **wide**：`PageHeader` 单行：可选面包屑 + `h1` + 一句 `subtitle` + 动作区（1 个 `.button.primary` + ≤2 个图标链接 + 1 个溢出菜单）。
- **narrow**：`PageHeader` 只保留动作区一行（≤1 主操作 + 溢出）；页面标题由 `NarrowToolbar` 居中槽显示（`UI-R-55`），`h1` 视觉隐藏（`.sr-only`，保留语义）。
- **会话页**：按 `UI-R-53` 的单一归属；`.conversation-head` 在窄屏只隐藏 `h2`，保留 `.meta` 一行。
- **副标题**：≤1 句 / ≤90 字符；长说明移到 `InfoBanner` 或帮助弹层（`UI-R-52`）。
- **重复信息清理**：同一屏内同一语义不出现两次（标题、项目名、runtime/model/created、Round）。

### 5.3 窄屏首屏规则与 composer

进入任意页面（390×844）首屏必须满足：

1. **顶部有位置**：工具栏可见当前页/会话标题（居中槽，单行省略）。
2. **首屏有内容**：会话页看到至少一条消息或 `EmptyState`；项目页看到状态卡或 Agents 前几行；列表页看到前 5 行；编辑器看到首个配置分组或画布。
3. **有唯一主操作**：页头 1 个主操作或 composer；其余收进溢出菜单。
4. **工具条只留图标**：`NarrowToolbar` 里只有 `.icon-button`（`UI-R-58`）。
5. **composer 常驻**：输入框与 `Send/Stop` 始终在视口内；`⌘/Ctrl + Enter` 提示只出现在桌面指针设备（`UI-R-57`）。
6. **无横向滚动**：`UI-R-66`。
7. **安全区**：`viewport-fit=cover` + `env(safe-area-inset-*)`（`UI-R-64`）。

### 5.4 密度令牌（全部落到 `styles.css` 的 `:root`）

#### 5.4.1 现有 `:root`（22 个自定义属性，`apps/web/src/styles.css:1-29`）

颜色/阴影/圆角 17 个：`--bg`、`--surface`、`--surface-2`、`--border`、`--border-strong`、`--text`、`--muted`、`--primary`、`--primary-soft`、`--green`、`--green-soft`、`--red`、`--red-soft`、`--amber`、`--amber-soft`、`--shadow`、`--radius`；外壳尺寸 5 个：`--shell-rail-w`、`--shell-right-w`、`--shell-right-collapsed-w`、`--shell-rail-collapsed-w`、`--shell-content-pad`。
（审计 §4.8 记为 21 个；按源码 `:root` 实数为 22 个，以源码为准。）

#### 5.4.2 新增令牌（本规范取值，非来源）

| 令牌 | 值 | 用途 |
|---|---|---|
| `--tap-min` | `44px` | 触屏命中区下限（对齐 [36] 48dp 的精神；本规范取 44） |
| `--control-h-sm` | `28px` | 桌面图标按钮最小高度/宽 |
| `--control-h-md` | `32px` | 桌面文字按钮高度 |
| `--control-h-lg` | `40px` | sheet / 对话框主按钮高度 |
| `--control-h-touch` | `44px` | narrow / `pointer: coarse` 下所有可点控件 |
| `--icon-xs` | `14px` | 行内状态图标 |
| `--icon-sm` | `16px` | 工具栏/默认图标（现状 16px [39]） |
| `--icon-md` | `20px` | 触屏工具栏/主操作图标 |
| `--row-h-compact` | `40px` | 紧凑列表行（仅 wide compact 密度） |
| `--row-h-regular` | `48px` | 默认列表行 |
| `--row-h-relaxed` | `64px` | 详情/双行列表行 |
| `--space-1` … `--space-6` | `4 / 8 / 12 / 16 / 24 / 32px` | 间距（padding/gap/margin） |
| `--radius-sm` / `--radius-md` / `--radius-lg` | `6px / 8px / 12px` | 圆角（现状 `8px` 20 次、`var(--radius)` 3 次） |
| `--fs-2xs` / `--fs-xs` / `--fs-sm` / `--fs-md` / `--fs-lg` / `--fs-xl` / `--fs-2xl` | `11 / 12 / 13 / 14 / 16 / 20 / 24px` | 字号 7 档（替代 14 种字面字号） |
| `--z-drawer-scrim` | `55` | `.shell-drawer-scrim`（`styles.css:571`） |
| `--z-drawer` | `60` | `.shell-drawer`（`styles.css:533`） |
| `--z-toolbar` | `62` | `.shell-toolbar`（`styles.css:434`） |
| `--z-sheet-scrim` | `65` | `.shell-more-scrim`（`styles.css:333`） |
| `--z-sheet` | `70` | `.shell-more-panel`（`styles.css:306`） |
| `--z-modal` | `100` | `.modal-overlay`（`styles.css:1140`） |
| `--dur-fast` / `--dur-base` | `120ms / 180ms` | 过渡时长 |
| `--focus-ring` | `2px solid var(--primary)` | 统一焦点环（`UI-R-109`） |
| `--safe-top` / `--safe-right` / `--safe-bottom` / `--safe-left` | `env(safe-area-inset-*)` | 安全区（`UI-R-64`） |

**边框与阴影**：边框只用 `1px solid var(--border)` 或 `var(--border-strong)`（不得写 `#e2e8f0` / `#cbd5e1` 字面量）；阴影只用 `var(--shadow)`，需要更强浮层阴影时先定义 `--shadow-sheet` / `--shadow-modal` 令牌再引用，不得在组件里写 `rgba(...)` 字面量（现状 16 处 `rgba()`）。

#### 5.4.3 字面量替换规则（对照审计 §4.8 的计数）

| 现状（基线计数） | 替换为 | 备注 |
|---|---|---|
| 硬编码 hex 97 处、`rgba()` 16 处 | 语义 token（`:root`）；`#cbd5e1` 直接 → `var(--border-strong)`（语义相同，现存 5 处） | 新增颜色只能进 `:root` 并登记 |
| `font-size` 字面量 83 处（14 种：9–24px） | `--fs-*` 7 档：≤11→`2xs`、12→`xs`、13→`sm`、14→`md`、15–16→`lg`、17–21→`xl`、22–24→`2xl` | 不再新增 7 档之外字号 |
| `border-radius: 8px` 20 次、`var(--radius)` 3 次 | 6px→`--radius-sm`；8–10px→`--radius-md`；≥12px→`--radius-lg`（`--radius` 可保留为别名或改名） | 页面内不得写字面圆角 |
| `z-index` 6 个硬编码值（55/60/62/65/70/100） | §5.4.2 的 `--z-*` 令牌 | 见 `UI-R-65` |
| `padding` 20+ 种字面组合 | `--space-*`；允许 `calc(var(--space-n) * k)` | 1px 边框与 0 可写字面量 |
| `--muted` `#64748b`（对 `--bg` 4.40:1，`现状 UI-17`） | **建议（待验证）**：`--muted: #5b6b82`（按 sRGB 计算：对 `--bg` 5.02:1、对 `--surface-2` 5.19:1、对白 5.43:1） | 见 `UI-R-108` |

### 5.5 表格与长列表的窄屏降级

| 形态 | 规则 | 现状依据 |
|---|---|---|
| 表格 | 优先 `.responsive-table`：≤900px 时 `tr` 变卡片、`td::before` 用 `data-label`（`styles.css:2474-2531` 已实现）；新表格必须带 `data-label` | 现有实现可复用 |
| 宽表（不可卡片化） | 外包 `.table-scroll`（`overflow-x: auto`），内部 `min-width`；不得让页面横向滚动 | `UI-R-66` |
| 长列表 | 上限 20（Activity，现状 `ProjectPage.tsx:340`）或 50 行 + `View all`；不得无限展开 | `UI-R-63` |
| 卡片列 | `card-list` 单列；窄屏不并排多列 | `styles.css:2533` 已有卡片 padding 14 |
| 代码/长文本 | 内部横向滚动或 `overflow-wrap: anywhere`；`pre` 保留 `overflow: auto`（现有 `styles.css:64-73`） | `UI-R-66` |

### 5.6 规则（UI-R-49 … UI-R-66）

**UI-R-49 · 布局断点只有 760 / 1179；其余宽度查询收敛**

- 规则：布局断点唯一来源 = `shell/useLayoutPreferences.ts:20-24`（JS）与 `styles.css:3380-3425`（CSS 注释块）；`720`（`styles.css:1126`）与 `1100`（`2396, 2407`）退役并入 760/1179 或登记为组件级例外；`900` 只允许用于触屏目标、输入字号、`.responsive-table` 卡片化，不得决定布局列数。新增断点等于规范变更。
- 为什么：`现状 UI-13`（5 个断点值散落在 11 个 `@media` 块）。
- 怎么算合规：`grep -n '@media' apps/web/src/styles.css` 的宽度值只剩 760、1179、900（及 `pointer: coarse`、`prefers-reduced-motion`）；900 的每一处都能对照到允许用途。
- 反例：新页面写 `@media (max-width: 720px)`。
- 依据：现状 UI-13；`styles.css:1126, 2396, 2407, 2432, 2533, 2867, 2995, 3034, 3381, 3388, 3395`。

**UI-R-50 · 每个断点的外壳形态固定；不引入底部导航 / tab bar**

- 规则：按 §5.1 表执行。窄屏始终是 `drawer + 顶栏 + More sheet`；**禁止**新增底部 tab bar 导航，或把 10 个目的地拆成底部固定导航。宽屏保持三栏（rail / outlet / sidebar）。
- 为什么：10 个一级目的地会溢出（`moreNav.ts:18-45`）；[38] 官方明示（溢出退化成 More 会更难触达）；[37] 官方明示（工具栏项要预定义折叠顺序）。
- 怎么算合规：断点切换时页面元素与表一致（`e2e/layout.spec.ts` 全篇为基准）；代码中无底部导航组件；`MoreMenu` 仍在（测试锁定）。
- 反例：为了「更移动端」在窄屏加 4 项底部 tab；把 `Projects/Inbox` 挪出 More 但未改导航结构。
- 依据：`moreNav.ts:18-45`；[38] 官方明示；[37] 官方明示；`e2e/layout.spec.ts:309-322, 374-456`。

**UI-R-51 · 页头标题与动作合并；窄屏取消按钮铺满**

- 规则：`PageHeader` 在宽屏为一行（可选面包屑 + `h1` + 一句 `subtitle` + 动作区）；窄屏只保留动作区一行（≤1 主操作 + 溢出），`h1` 视觉隐藏（`.sr-only`）并由 `NarrowToolbar` 居中槽显示标题（`UI-R-55`）。**必须删除** `@media (max-width: 760px) .page-actions > .button { flex: 1 1 auto }`（`styles.css:2555-2557`）与 `.page-actions { width: 100% }` 的拉伸行为；`.page-actions` 允许 `flex-wrap: nowrap` 并在必要时把次要动作收进溢出。
- 为什么：`现状 UI-1`（窄屏页头纵向堆叠 + 4 个按钮铺满；静态推算页头占约 166px 起）。
- 怎么算合规：`grep -n 'page-actions > .button' styles.css` 无命中；390px 下任一页面页头动作区高度 ≤ 一行（约 44px）；`e2e/layout.spec.ts:458-499` 的「消息区距工具栏 ≤32px」保持通过。
- 反例：`ProjectPage` 的 4 个按钮各占一行；`.button { min-height: 40px }` 在窄屏被纵向堆叠成 160px。
- 依据：现状 UI-1；`styles.css:2534-2557`；`e2e/layout.spec.ts:492-498`。

**UI-R-52 · 副标题一句话；长说明移出首屏**

- 规则：`PageHeader.subtitle` ≤ 1 句且 ≤ 90 字符；需要长解释的，把解释放进页面内 `InfoBanner` 或帮助弹层；窄屏下 subtitle 不进入视觉首屏（随 `PageHeader` 一起收为 `.sr-only` 或单行）。不得用 2 句长说明占据窄屏 5 行。
- 为什么：`现状 UI-1`（`WorkersPage.tsx:63-67` 的 2 句副标题在 390px 约 5 行）；[37] 官方明示（减少 toolbar 文本）。
- 怎么算合规：逐页检查 `subtitle` 字符串长度与句数；`WorkersPage`、`SkillsPage`、`McpPage`、`BlueprintEditorPage` 的长说明迁移；`InfoBanner` 承载的说明不遮挡主操作。
- 反例：把 90 字符以上的解释留在 `subtitle`；窄屏 subtitle 折成 5 行。
- 依据：现状 UI-1；`WorkersPage.tsx:63-67`、`McpPage.tsx:252`；[37] 官方明示。

**UI-R-53 · 会话页标题唯一归属（解决 UI-6 与 UI-14 的冲突）**

- 规则（**规范决定，需同步测试**）：
  1. 有 `conversationId` 时，任何断点都**不渲染** `PageHeader title="Conversations"`（`ConversationsPage.tsx:14-19` 的 `showHeader` 逻辑移除）。
  2. 宽屏（≥761）：会话标题由 `.conversation-head h2` 显示（`ConversationPanel.tsx:125-141` 保留）。
  3. 窄屏（≤760）：会话标题**只**由 `NarrowToolbar` 居中槽显示；`.conversation-head h2` 隐藏，但 `.conversation-head` 容器**不再整块 `display:none`**（现 `styles.css:3422-3425`），改为只隐藏 `h2`、保留一行 `.meta`（`UI-R-54`）。
  4. 无 `conversationId`（`/conversations` 空态）：用 `EmptyState` "Start a conversation" 承担页面标题；不渲染 `Conversations` h1。
- 为什么：`现状 UI-6`+`UI-14`：`e2e/layout.spec.ts:492-498` 要求 720px 无会话标题 heading、无 `Conversations` h1；`e2e/conversations.spec.ts:572-601` 却要求 390px `.conversation-head h2` 可见 —— 两条曲线无法同时成立（静态推断，未运行）。
- 怎么算合规：同一断点下标题可见文本只出现 1 次；`getByRole('heading', { name: /会话标题/ })` 在窄屏为 0（标题在工具栏文本）；`.conversation-head h2` 在宽屏可见；`Conversations` h1 不再出现。
- 反例：窄屏同时出现工具栏标题与面板 h2；或宽屏保留 `Conversations` + 会话标题两条标题。
- 依据：现状 UI-6、UI-14；`ConversationsPage.tsx:14-19`、`ConversationPanel.tsx:125-141`、`styles.css:3039-3045, 3422-3425`；`e2e/conversations.spec.ts:572-627`、`e2e/layout.spec.ts:458-499`（测试同步见 §10.7）。

**UI-R-54 · 窄屏会话元信息必须可达**

- 规则：`runtime · model · created_at`（`ConversationPanel.tsx:127-140`）在窄屏不得只放在 `NarrowToolbar` 的 `title`（现有 `AppShell.tsx:157-162`）；按 `UI-R-53` 在 `.conversation-head .meta` 保留一行可见文本（`--fs-xs`、`--muted`、单行省略 + `title` 全量）或提供可聚焦的 `Details` 触发器（`aria-expanded`/`aria-controls`，弹出 popover）；若使用 `title` 提示，必须 `aria-describedby` 指向可读元素。
- 为什么：`现状 UI-7`（信息只在不可聚焦 `<div>` 的 `title`；触屏与键盘不可达）。
- 怎么算合规：390px 打开会话可读到 runtime/model/created（直接可见或键盘可达）；`title` 不再是唯一来源；不破坏 `narrow-toolbar.test.tsx` 对 `.shell-toolbar-title` 的 `title` 断言。
- 反例：把元信息继续塞在 `conversationDetail` 的 `title` 里当作唯一出口。
- 依据：现状 UI-7；`NarrowToolbar.tsx:43-48`、`AppShell.tsx:157-162`、`styles.css:3422-3425`。

**UI-R-55 · 页面标题、导航标签、工具栏标题共用一套词表**

- 规则：`moreNav.ts` 的 `label` == 页面 `PageHeader` 的 `h1` == 窄屏工具栏标题。统一取 `moreNav.ts:32-38` 的短标签：`Agents`、`Workflows`、`Skills`、`MCP`（把现行页面 h1 的 `Agent Library` / `Workflow Library` / `Skill Library` / `MCP servers` 改成同词，`Library` 语义留给 subtitle）；非会话路由的窄屏工具栏必须显示当前页标题（新增 `route → title` 映射或 `PageHeader` 向 shell 注册标题）。
- 为什么：`现状 UI-15`（导航与 h1 不一致）；`现状 UI-11`（非会话路由窄屏顶栏为空，`AppShell.tsx:223-224`）。
- 怎么算合规：`moreNav` 的 10 个 label 与 10 个页面 h1 字符相等（可单测）；`NarrowToolbar` 在 `/projects`、`/inbox`、`/settings` 等路由显示对应标题；`e2e/layout.spec.ts:126` 的导航链接名列表（Projects/Inbox/Workers/Blueprints/Workflows/Agents/Skills/Context/Settings）不受影响。
- 反例：导航 `Agents` 与 h1 `Agent Library` 并存；窄屏 `/settings` 顶栏空白。
- 依据：`moreNav.ts:18-45`、`AgentsPage.tsx:91`、`WorkflowsPage.tsx:91`、`SkillsPage.tsx:98`、`McpPage.tsx:251`、`NarrowToolbar.tsx:67-69`；`e2e/layout.spec.ts:126`。

**UI-R-56 · 首屏三问（390×844 可验收）**

- 规则：任一页面在 390×844 首屏必须可见：① 对象/页面标题（工具栏居中槽或页头）② 首屏内容（会话消息 / 项目状态 + Agents 前几行 / 列表前 5 行 / 编辑器首组）③ 唯一主操作或 composer。页头（工具栏下）到首条内容的高度 ≤ 工具栏 + 1 行标题 + 1 行动作（约 140px，**本规范取值**）。
- 为什么：`现状 UI-1`（静态推算 `ProjectPage` 页头约 166px 起，Workflow 画布要到第二屏下）；`[13][15]` 官方明示（列表优先）。
- 怎么算合规：390×844 截图不滚动可见首条内容与主操作；`ProjectPage` 首屏见到状态卡或 Agents 前几行；`ConversationPage` 首屏见到消息 + composer。
- 反例：首屏只有页头与 4 个按钮；首屏是长 `InfoBanner`。
- 依据：现状 UI-1；`ProjectPage.tsx:344-450`；[13][15] 官方明示。

**UI-R-57 · composer 常驻视口内；快捷键提示仅桌面**

- 规则：会话页 composer 固定在视口底部（消息区独立滚动），软键盘弹出时输入框不得被遮住；底部留 `env(safe-area-inset-bottom)`；`⌘/Ctrl + Enter to send` 提示只在 `(hover: hover) and (pointer: fine)` 显示，触屏隐藏。
- 为什么：`现状 UI-1`（`ConversationPanel.tsx:187` 的提示在触屏占一行）；现有 e2e 已锁 composer 在视口（`layout.spec.ts:678-703`、`conversations.spec.ts:629-676`）。
- 怎么算合规：长会话滚动后 composer 仍在视口（现有 e2e 通过）；390px 下无 `⌘/Ctrl + Enter` 文本节点；真机软键盘行为**建议（待验证）**。
- 反例：composer 随页面滚动；触屏仍显示快捷键提示。
- 依据：现状 `ConversationPanel.tsx:170-208`、`styles.css:3034-3074`；`e2e/layout.spec.ts:678-703`；[37] 官方明示。

**UI-R-58 · 窄屏顶栏只允许图标按钮**

- 规则：`NarrowToolbar` 内只允许 `.icon-button.shell-toolbar-trigger`；不得出现 `.button`、`.link-button` 或文字节点（图标按钮的文本节点为空）；顶栏保持 sticky 于 `y=0`；`padding-top` 兼容安全区。
- 为什么：`现状 UI-1`、`UI-11`；`[39]` 是「最接近规范」的部分；`e2e/layout.spec.ts:374-422, 458-499` 锁顶栏几何。
- 怎么算合规：`grep -n 'className="button' apps/web/src/shell/NarrowToolbar.tsx` 无命中；`toHaveText('')` 仍成立；工具栏内所有按钮均有 `aria-label` + `title`。
- 反例：把 `Start project` 或 `New conversation` 文字按钮放进顶栏。
- 依据：现状 UI-1、UI-11；[39]；[37] 官方明示；`e2e/layout.spec.ts:458-499`。

**UI-R-59 · 密度令牌写入 `:root`，组件只引用变量**

- 规则：§5.4.2 的全部令牌必须在 `apps/web/src/styles.css` 的 `:root` 定义；组件/页面 CSS 只允许 `var(--…)`（`1px` 边框与 `0` 例外）；不得新增未登记变量名。
- 为什么：`现状 UI-13`（无控件高度/图标尺寸/间距/层级/断点令牌；`font-size` 83 处、`border-radius: 8px` 20 次）。
- 怎么算合规：`grep -o 'var(--[a-z0-9-]*)' styles.css | sort -u` 的每个名字都能在 `:root` 找到定义；`:root` 外无 `#[0-9a-f]{3,8}`（除已登记白名单）；评审检查新增值均有令牌。
- 反例：页面写 `style={{ marginBottom: 12 }}`（现有 `ProjectPage.tsx:401` 的内联 style 应改用 `--space-3`）。
- 依据：现状 UI-13；`styles.css:1-29`；`artifacts/ux-analysis.md` §6.2 E。

**UI-R-60 · 字面量替换：hex / 字号 / 圆角 / z-index / 间距**

- 规则：按 §5.4.3 表替换：hex → 语义 token；`#cbd5e1` → `var(--border-strong)`；83 处 font-size → `--fs-*` 7 档；`border-radius` → `--radius-*`；`z-index` → `--z-*`；padding → `--space-*`。新增颜色只进 `:root`。TSX 内联色值（现状 12 处，`ProjectPage.tsx:320,559`、`WorkflowEditorPage.tsx:418-421,780`、`BlueprintEditorPage.tsx:579-598,708`）改为读取 CSS 变量或常量并登记。
- 为什么：`现状 UI-13`；同一语义值多处双写会导致「改一处漏一处」。
- 怎么算合规：`grep -oE '#[0-9a-fA-F]{3,8}' apps/web/src/styles.css` 只命中 `:root`；`grep -n 'border-radius: [0-9]' styles.css` 只命中 `:root` 或白名单；`z-index:` 仅 `:root` 与 `var()`。
- 反例：新组件写 `border-radius: 8px`；`#fef2f2` 再复制一遍。
- 依据：现状 UI-13；`artifacts/current-ui-audit.md` §4.8 计数。

**UI-R-61 · 默认舒适密度；`compact` 仅宽屏 opt-in，触屏不降级**

- 规则：默认（无 `data-density`）= comfortable；仅当 `≥1180` 且 `(hover: hover) and (pointer: fine)` 才允许在 `.app-shell` 上启用 `data-density="compact"`；任何密度下热区不得低于 `--tap-min`（触屏）或 `--control-h-sm`（桌面）；禁止 `transform: scale()` 压缩 UI。
- 为什么：[36] 官方明示（`Don't apply density to icon buttons by default`）；`UX §6.3 A5`；`现状 UI-9`（36px 图标按钮已低于 44）。
- 怎么算合规：390px/触屏即使 localStorage 记录了 compact 也不生效；compact 下桌面图标按钮仍 ≥28×28；无 `scale()` 压缩。
- 反例：默认开启紧凑；把图标按钮做小来「省空间」。
- 依据：[36] 官方明示；`UX §6.3 A5`；现状 UI-9。

**UI-R-62 · 表格窄屏降级：卡片化或内部横向滚动**

- 规则：表格优先用 `.responsive-table` + 每个 `td` 的 `data-label`（≤900px 变卡片，沿用 `styles.css:2474-2531`）；不能卡片化的宽表包 `.table-scroll`（`overflow-x: auto`，必要时 `tabindex="0"` 让键盘可滚动）+ 内部 `min-width`；页面本身不得横向滚动。
- 为什么：`现状 UI-1`（窄屏信息密度）；现有 `.responsive-table` 已实现卡片化，但并非所有表格都用它。
- 怎么算合规：390px 下任一表格页 `document.documentElement.scrollWidth <= clientWidth + 1`；卡片化后每格仍有标签（`data-label`）。
- 反例：把 8 列表格原样塞进 390px；页面整体横向滚动。
- 依据：`styles.css:2474-2531`；`UI-R-66`；`e2e/workflow.spec.ts` 既有横向溢出断言。

**UI-R-63 · 长列表与 Activity 设上限，提供「查看全部」**

- 规则：Activity 默认最多 20 条（现状 `ProjectPage.tsx:340, 620-637`）并给 `View all`（文字链接/按钮）；其它长列表默认 ≤50 行或分页；不得无限拉长首屏。空/加载/错误状态分别用 `EmptyState` / `Loading` / `ErrorBanner`。
- 为什么：`现状 UI-2`（Activity 只显示 20 条且无「查看全部」）；`[31]` 官方明示（n8n 两层执行列表）。
- 怎么算合规：Activity 卡片底部有 `View all` 入口且可访问名明确；无超过 50 行的未分页列表。
- 反例：Activity 追加到 500 条；或只有 20 条却不给查看全部的入口。
- 依据：现状 `ProjectPage.tsx:340,620-637`；[31] 官方明示。

**UI-R-64 · 安全区与动态视口**

- 规则：`apps/web/index.html:5` 的 viewport 增加 `viewport-fit=cover`；`styles.css` 定义 `--safe-top/right/bottom/left`（`env(safe-area-inset-*)`，默认 0）；顶栏 `padding-top: max(8px, var(--safe-top))`；composer、底部 sheet、modal footer 底部 `padding-bottom: max(var(--space-3), var(--safe-bottom))`；保留 `100dvh`（`styles.css:115-116`），不得退回 `100vh`。
- 为什么：审计 §4.10（全仓无 `safe-area`、无 `viewport-fit=cover`）；iOS 刘海/底部手势条可能遮挡（未在真机核实）。
- 怎么算合规：`grep -n 'safe-area' apps/web/src/styles.css` 有命中；`grep -n 'viewport-fit' apps/web/index.html` 有命中；`grep -n '100dvh' apps/web/src/styles.css` 仍有；真机验证标「建议（待验证）」。
- 反例：只给 iPhone 加固定 44px 顶条。
- 依据：现状 UI-1；审计 §4.10；`apps/web/index.html:5`、`styles.css:115-116`。

**UI-R-65 · `z-index` 收为 6 个令牌**

- 规则：把现有 6 个值令牌化（§5.4.2 表）：`55→--z-drawer-scrim`、`60→--z-drawer`、`62→--z-toolbar`、`65→--z-sheet-scrim`、`70→--z-sheet`、`100→--z-modal`。新增浮层必须在 `:root` 选既有层级或新增并登记到本文档，不得写裸数字。
- 为什么：`现状 UI-13`（6 个硬编码 z-index：`styles.css:306,333,434,533,571,1140`）。
- 怎么算合规：`grep -n 'z-index' apps/web/src/styles.css` 只有 `:root` 定义与 `var(--z-*)`。
- 反例：新菜单写 `z-index: 90`。
- 依据：现状 UI-13；`styles.css:306,333,434,533,571,1140`。

**UI-R-66 · 禁止页面级横向滚动；内部滚动代替**

- 规则：任何页面在 390 / 720 / 900 / 1440 下 `documentElement.scrollWidth <= clientWidth + 1`；ReactFlow 画布、表格、代码块、长 URL 使用内部滚动或 `overflow-wrap: anywhere`；窄屏画布保留 460px 高度但需可 pan（现状 `styles.css:2706` 一带），不得把页面撑宽。
- 为什么：审计 §4.10；`e2e/layout.spec.ts:309-322`、`e2e/workflow.spec.ts` 已断言无横向溢出。
- 怎么算合规：逐页在 4 个宽度检查；新增页面必须有同样的溢出断言。
- 反例：长代码块 `white-space: pre` 撑宽页面；画布 `min-width` 撑破窄屏。
- 依据：现状 UI-1、UI-14；`e2e/layout.spec.ts:309-322`；`styles.css:2705-2715`。

---

## 6. 组件契约

### 6.1 共享组件地图（唯一实现）

| 位置 | 包含 |
|---|---|
| `apps/web/src/components.tsx`（扩展） | `PageHeader`、`Button` 样式契约、`IconButton`（新增）、`IconLink`（新增）、`StatusIcon`（新增）、`AgentStatusBadge`、`ProjectStatusBadge`、`CountBadge`（新增）、`EmptyState`、`ErrorBanner`、`InfoBanner`、`Loading`/`Spinner`、`Modal`、`Field` |
| `apps/web/src/icons.tsx`（新建） | 全部 `XxxIcon`（§4.3 映射表） |
| `apps/web/src/OverflowMenu.tsx`（新建） | `OverflowMenu`（行内/页头溢出菜单） |
| `apps/web/src/handoff.tsx`（新建） | `QuestionCard`、`ApprovalCard`、`RetryPanel`（§7） |
| `apps/web/src/AgentStateRow.tsx`（新建） | `AgentStateRow`、`ListItem` 槽位助手、`deriveUnblockedBy` / `deriveBlockedBy` / `deriveDownstreamCount`（纯函数） |
| `apps/web/src/shell/NarrowToolbar.tsx`（扩展） | `Toolbar` 契约（§6.3） |

> `ShellDrawer`、`MoreMenu`、`usePanelFocus`、`useOutsidePointerClose` 继续在 `shell/` 内复用；不新增第二套弹层工具。

### 6.2 规则（UI-R-67 … UI-R-82）

**UI-R-67 · 共享组件只有一份实现，页面不得复制 DOM 结构**

- 规则：§6.1 列出的组件只允许一份实现；页面不得复制其 DOM 结构、class 组合与内联样式（过渡期内允许直接写 `className="icon-button"`，但不得新建第二套同名样式）。新增共享组件必须在 §6.1 登记。
- 为什么：`现状 UI-10`/`UI-18`（空状态两种写法、成功提示不一致、错误关闭缺失）；两份实现必然漂移。
- 怎么算合规：`grep -rn 'className="empty-state' apps/web/src/pages` 为 0（全部走 `EmptyState`）；`grep -rn 'role="alert"' apps/web/src/pages` 为 0（全部走 `ErrorBanner`）；PR 评审确认没有复制组件。
- 反例：在 `InboxPage` 里再写一个 `QuestionCard` 的等价表单；在 `ProjectPage` 自己拼一个 `status badge`。
- 依据：现状 UI-10、UI-18；`components.tsx`。

**UI-R-68 · `Button` 契约（文字按钮）**

- 规则：统一类 `.button`，变体 `primary` / `ghost` / `danger` / `warning`；尺寸默认 `--control-h-md`（32），`small` 为 `--control-h-sm`（28）；narrow / `pointer: coarse` 下 `min-height: --control-h-touch`（44）；高度、padding（`--space-1 --space-3`）字号（`--fs-sm`）全部走令牌。**必须有文字**；`loading` 时原生 `disabled` + `aria-busy="true"`；`disabled` 必须有可见禁用态与原因（`title` 或 `aria-describedby`）。
- 为什么：`现状 UI-1`（文字按钮 40px 高在窄屏铺满）；`styles.css:820-875` 现状 padding 7px 13px、无令牌；`e2e` 用 `getByRole('button', { name })` 定位文字按钮。
- 怎么算合规：`.button` 只含一个主层级；宽度变化在 loading 前后 ≤24px（或设 `min-width`）；禁用原因在 `title`/`aria-describedby` 可见；`grep -n 'padding: 7px 13px' styles.css` 不再出现。
- 反例：`min-height: 40px` 在 390px 下把页头动作推到 1 行以上；loading 时把按钮改名导致 e2e 找不到。
- 依据：现状 UI-1；`styles.css:820-875, 2451-2457`；`e2e/workflow.spec.ts:32-33`。

**UI-R-69 · `IconButton` 契约**

- 规则：TS 类型强制 `label: string`（渲染为 `aria-label`）与 `title: string`（默认 = `label`）；可选 `expanded`（`aria-expanded`）、`controls`（`aria-controls`）、`haspopup`（`aria-haspopup`）、`tone`（`default | danger`）、`size`（`sm | md`）、`loading`、`disabled`、`icon`（`ReactNode`，来自 `icons.tsx`）。样式 `.icon-button`：`display:inline-flex; align-items:center; justify-content:center`，`min-width/min-height` 走 `--control-h-sm`（桌面 28）与 `--tap-min`（窄屏/触屏 44）。导航型用 `IconLink`（React Router `Link` + 同样 props，`onClick` 替代）。
- 为什么：`现状 UI-4`（5/14 图标按钮无 `title`）；`现状 UI-9`（36px 热区）；[36] 官方明示（无障碍名写动作）。
- 怎么算合规：所有图标按钮由 `IconButton`/`IconLink` 渲染；无裸 `<button className="icon-button">` 缺 `aria-label` 或 `title`（逐条 review 或自定义 lint）；触屏 44×44；`title` 默认等于 `aria-label`。
- 反例：`<button className="icon-button" aria-label="Close">×</button>`（无 `title`、用字符）；36px 方形按钮。
- 依据：现状 UI-4、UI-9；[35][36] 官方明示。

**UI-R-70 · `ButtonGroup`（`.button-row` / 对话框 footer）**

- 规则：`role="group"` + `aria-label`（对话框 footer 用 `aria-label="Dialog actions"`）；同组可见文字按钮 ≤2；对话框 footer 顺序 = 次操作（`Cancel`）在左、主操作（`Create project` / `Delete`）在右；间距 `--space-2`；窄屏允许换行但主操作保持右侧/末端。溢出菜单不放在同一组里，作为独立 trailing 元素。
- 为什么：`button-row` 资料 26 处（审计 §3.1）；`现状 UI-5` 3 个同级按钮；[37] 官方明示（primary 在 trailing）。
- 怎么算合规：对每个 `.button-row` 计数可见按钮 ≤2（或含一个 overflow trigger）；对话框 footer 顺序与主次一致；无 3 个文字按钮并排。
- 反例：`AgentsPage` 卡片底部 3 个按钮并排；无 `role=group`。
- 依据：现状 UI-1、UI-5；`styles.css:1094`（`.button-row`）；[37] 官方明示。

**UI-R-71 · `OverflowMenu` 组件契约**

- 规则：`props = { label: string; title?: string; items: MenuItem[]; align?: 'left' | 'right' }`，`MenuItem = { id; label; icon: ReactNode; onSelect(); danger?: boolean; disabled?: boolean; confirm?: ModalProps }`。触发器为 `IconButton` + `MoreDotsIcon`，`aria-haspopup="menu"`；面板 `role="menu"`；项 `role="menuitem"` + 图标 + 文字；`danger` 项置末位 + 分隔线 + 选择后弹出 `confirm`（`Modal`）；键盘行为见 `UI-R-38`。
- 为什么：`现状 UI-5`（全仓无行内溢出菜单；`aria-haspopup` 只有 3 处全是 More）；[37] 官方明示（`More menu` 收次级动作）。
- 怎么算合规：所有次级动作经 `OverflowMenu` 触发；触发器 `aria-haspopup="menu"`；菜单项均为图标 + 文字；`danger` 项在选择后进入确认层；菜单关闭后焦点回触发器。
- 反例：行内并排 `Duplicate`/`Delete`；菜单项只有文字没图标（菜单项契约要求图标 + 文字），或只有图标没文字。
- 依据：现状 UI-5；[37] 官方明示；`shell/focus.ts`。

**UI-R-72 · `Drawer` / `Overlay` / `Modal` 统一焦点与 ARIA**

- 规则：所有模态覆盖层（`ShellDrawer`、窄屏 `MoreMenu`、`Modal`）必须复用 `usePanelFocus`（或行为等价实现）：打开时初始焦点进入面板（优先 `[data-panel-autofocus]`，否则首个可聚焦元素；`initialFocus: 'panel'` 时落在面板容器本身）、`Tab` 陷阱（模态时）、`Escape` 关闭、关闭后焦点回到触发按钮；`Modal` 必须：`aria-labelledby` 指向标题 `h2` 的 `id`（不再只有 `aria-label`）、关闭按钮为 `IconButton`（`CloseIcon`，`aria-label="Close"` + `title="Close"`）、footer 按钮顺序遵循 `UI-R-70`、删除类确认的初始焦点落在 `Cancel`（`data-panel-autofocus`）。
- `MoreMenu` 例外（业主反馈）：More 面板打开时焦点落在面板容器，**不得**聚焦 `Filter navigation` 输入框，`MoreMenu` 的 filter input 不标 `data-panel-autofocus`，以免触屏设备一开面板就弹起软键盘；`Tab` 仍可进入 filter input。
- 为什么：`现状 UI-8`（20 处 `Modal` 只有 Escape，无焦点陷阱/初始焦点/回焦；`ShellDrawer`/`MoreMenu` 已有 `usePanelFocus`）；`现状 UI-4`（Modal 关闭按钮无 `title`）。
- 怎么算合规：`components.tsx` 的 `Modal` 接入 `usePanelFocus`（或等价）；打开/关闭焦点可测（单测或 e2e）；`grep -n 'aria-label={title}' components.tsx` 不再作为唯一命名；关闭按钮有 `title`。
- 反例：弹窗打开后焦点仍在背景页面；Esc 关闭后焦点落 `body`；关闭按钮仍是 `<button aria-label="Close">×</button>`。
- 依据：现状 UI-8；`components.tsx:165-207`、`shell/focus.ts:23-93`；[36] 官方明示（键盘可达）。

**UI-R-73 · `StatusIcon` / `StatusBadge` 契约**

- 规则：`StatusIcon({ state, size })` 按 §3.2 字典返回唯一形状；`StatusBadge({ state, round?, showLabel = true })` 组合「形状 + 文本 + 可选 RoundBadge」；`AgentStatusBadge` / `ProjectStatusBadge` 导出名与文本输出保持（`formatAgentStatus` 继续用）；`iconOnly` 形态只允许在高度密集的行内，且外层 `role="img"` + `aria-label` 必须含状态名（现状 `ConversationList.tsx:86-110` 模式保留）。
- 为什么：`现状 UI-4`（无统一状态图标）；`现状 UI-17`（颜色不可靠）；[13] 官方明示（形状×颜色）。
- 怎么算合规：10 个展示态都能被 `StatusIcon` 渲染；徽标在 `showLabel` 默认下有可见文本；`ProjectStatusBadge` 使用同一字典（`not_run/running/paused/passed/failed` 映射一致）。
- 反例：`ProjectStatusBadge` 与 `AgentStatusBadge` 用不同形状/颜色；只输出颜色无形状。
- 依据：现状 UI-4、UI-17；[13] 官方明示。

**UI-R-74 · `EmptyState` 契约**

- 规则：结构固定：`title`（`h2`）+ 可选 `children` 描述（≤2 句）+ 恰好一个主 `action`（primary 或链接）+ 可选次要链接；页面级/卡片级空态必须使用它，不得用裸 `<p className="muted small">`；菜单内筛选无结果可用 `<p role="status">` 但文案统一。空态必须告诉用户「下一步做什么」。
- 为什么：`现状 UI-10`（`EmptyState` 12 处 vs 裸文本多处：`ConversationList.tsx:176-179`、`ConversationTabPanel.tsx:49-53`、`AgentPage.tsx:850-852`）；`UX §6.3 A13`。
- 怎么算合规：`grep -rn '<EmptyState' apps/web/src` 覆盖所有空态；`grep -rn 'muted small' apps/web/src/pages | grep -i 'no \|empty'` 只剩解释性文字；每个空态有 `action` 或明确说明为何不需要。
- 反例：`<p className="muted small">No conversations yet. Start one with New conversation.</p>`（含动作文案但不可点）。
- 依据：现状 UI-10；`components.tsx:111-127`；[29] 官方明示（给出可执行动作）。

**UI-R-75 · `ErrorBanner` 契约**

- 规则：`props = { message, onRetry?, onDismiss?, retryLabel? }`；`role="alert"`；`onRetry` 存在时显示 `Try again`（文字按钮，不 icon-only，红线第 3 类）；`onDismiss` 存在时可关闭（`IconButton` `CloseIcon` 或 `.link-button`，可访问名 `Dismiss`，热区 44）；**不得自动消失**；重试中按钮禁用并显示 `Retrying…`；查询失败必须有 `onRetry`（例：`ConversationPanel.tsx:96-119`、`ConversationTabPanel.tsx:22-24`）。
- 为什么：`现状 UI-10`（全仓无重试入口；`AgentPage.tsx:521` 未传 `onDismiss`；错误横幅可能永久滞留）。
- 怎么算合规：每个 query 失败分支的 `ErrorBanner` 有 `onRetry`；可关闭的错误都传 `onDismiss`；`grep -rn 'ErrorBanner' apps/web/src` 逐条核对；`e2e/layout.spec.ts:705-723` 的 `Dismiss` 行为仍通过（可访问名不变）。
- 反例：只显示红条没有重试；`Dismiss` 点不了（unmounted）；用 `setTimeout` 自动隐藏。
- 依据：现状 UI-10；`components.tsx:76-94`、`ConversationPanel.tsx:96-119`、`AgentPage.tsx:521`；`e2e/layout.spec.ts:721`。

**UI-R-76 · `RunningIndicator` 契约**

- 规则：`RunningIndicator({ label = 'Running', size = 'sm' })` 由 `StatusIcon`（`RunningIcon`）+ 文本组成；容器 `role="status"` + `aria-live="polite"`；reduced-motion 下停转；**不是**可点元素；行级运行态用 `StatusIcon` + 行文本（不带 aria-live，避免列表逐行播报，整页一个 `aria-live` 区域即可）。
- 为什么：`现状 UI-7`（加载/运行只有布尔文本）；`ConversationMessages.tsx:92-97` 现有 `Assistant is working…` 的 `role=status` 应复用本组件。
- 怎么算合规：运行指示只有一份组件；不出现第二套旋转动画；reduced-motion 静态可读；页面级 `aria-live` 不重复。
- 反例：列表每行都 `aria-live`（读屏轰炸）；运行中只显示文字「…」。
- 依据：现状 `ConversationMessages.tsx:92-97`、`styles.css:2995-3002`；[13] 官方明示。

**UI-R-77 · `QuestionCard` 契约（Inbox 与 AgentPage 共用）**

- 规则：`props = { agentTitle; round; askedAt?; question; answer; onAnswerChange; onSubmit; submitting?; error?; onStop?; stopDisabled?; openAgentHref? }`；结构：`Waiting for your answer` + `RoundBadge` + 提问正文（可展开）+ `Field("Your answer")`（`textarea`）+ 提示 `Sent to the waiting agent attempt. Answering does not approve the agent.` + `Submit answer`（primary；空/提交中禁用）+ `Stop agent`（danger，次位；不进溢出，因为是不可撤销的停止）+ `Open agent`（文字链接，可访问名 `Open agent →` 可保留）+ `ErrorBanner`。Inbox 与 AgentPage 必须渲染同一个 `QuestionCard`。
- 为什么：`现状 UI-3`（Inbox 的提问表单与 Agent 页是两份实现）；`[43]` 的「回答 ≠ 批准」；`agent-page.test.tsx` 断言提交提示与结构。
- 怎么算合规：`grep -rn 'Submit answer' apps/web/src` 只出现在 `handoff.tsx`；Inbox 与 AgentPage 行为一致；textarea 有 `aria-label="Answer question for <agent>"`；提示文案存在；`Stop agent` 仍存在。
- 反例：Inbox 里只有 `Open agent →` 链接；把 `Answer` 与 `Approve` 合成 `Submit`。
- 依据：现状 UI-3；`InboxPage.tsx:67-115`、`AgentPage.tsx:523-564`；[43] 内部材料；[15] 官方明示（审阅点唯一）。

**UI-R-78 · `ApprovalCard` 契约（AgentPage / Inbox / ProjectPage 共用）**

- 规则：`props = { agentTitle; round; summary?; approveDisabledReason?; rejectDisabledReason?; comment; onCommentChange; onApprove; onReject; pending?; error?; openAgentHref? }`；结构：`Ready for your review` + `RoundBadge` + 摘要（产物/输入是否齐备）+ `Field("Review comment")`（可选，**保留现有 hint**「Optional for Approve and Reject. The comment is included in the generated record file.」）+ `Approve`（primary 文字按钮）+ `Reject`（danger 文字按钮）+ 禁用原因文本（保留 `Approve becomes available after the required inputs exist.`）+ `ErrorBanner`。
- 为什么：`现状 UI-3`（Approve/Reject 只在 `AgentPage.tsx:616-654`；项目页与 Inbox 没有）；`agent-page.test.tsx:228-229` 锁 `<button …disabled>Approve</button>` 与禁用提示文案；`e2e/workflow.spec.ts:54` 锁 `Approve` 名。
- 怎么算合规：Inbox 的 `review_due` 行内出现 `Approve`/`Reject`；`ProjectPage` 的 Agents 列表对 `awaiting_review` 的 Agent 提供同一卡（可折叠在行内）；`Approve` 为可见文字按钮且为 primary；禁用时显示原因。
- 反例：Inbox 只有 `Open agent →`；`Approve` 做成图标；Reject 无确认/无后果说明。
- 依据：现状 UI-3；`AgentPage.tsx:616-670`；`apps/web/test/agent-page.test.tsx:228-229`；`e2e/workflow.spec.ts:54`；[15][21] 官方明示。

**UI-R-79 · `ListItem` / `AgentStateRow` 契约**

- 规则：`AgentStateRow` 必填字段：`agentName`、`round`、`state`（§3.2 枚举）、`summary`（≤1 行）、`unblockedBy`（§3.3）、`primaryAction`（**恰好 1 个**：`Answer / Approve / Submit / Retry / Resume / Open` 之一）；可选：`ageOrDuration`、`downstreamBlockedCount`、`blockedBy`。渲染为 `<li>`：四槽（§3.5）；**禁止在 `<a>` 内嵌套按钮**——行链接用 `position: absolute; inset: 0` 的链接覆盖层，trailing 的按钮/菜单在链接之外（或 `stopPropagation` 并保证不在 anchor 内）；`selected` 用 `aria-current="page"`；悬停/聚焦时背景变化，不隐藏动作（`UI-R-39`）。
- 为什么：`现状 UI-2`（缺四段式）；`ProjectPage.tsx:580-609` 现在整行是 `<Link>`，若在其中放 `OverflowMenu` 会形成非法嵌套交互元素。
- 怎么算合规：`ProjectPage` 的 Agents 行、`InboxPage` 的条目、`ConversationList` 行都使用 `AgentStateRow` 或等价 `ListItem`；`document.querySelector('a button')` 为 0；`primaryAction` 数量恰好 1（单测可断言）。
- 反例：把 `<button>` 放进 `<Link>`；行内 3 个并列按钮。
- 依据：现状 UI-2；`ProjectPage.tsx:580-609`；[13] 官方明示。

**UI-R-80 · `Card` 契约**

- 规则：`.card` 由 `card-head`（`h2` + trailing 元信息/动作）+ body 组成；每卡可见主操作 ≤1（其余进 `OverflowMenu`）；不得嵌套卡片；padding 走 `--space-4`（窄屏 `--space-3`）；圆角 `--radius-lg`；卡片内加载用 `Loading`/skeleton、空态用 `EmptyState`、错误用 `ErrorBanner`。
- 为什么：`现状 UI-5`（卡片 3 个按钮）；`现状 UI-18`（无统一卡片动作契约）；`styles.css:620-660` 现状 padding 无令牌。
- 怎么算合规：`grep -rn 'className="card' apps/web/src/pages` 不存在同卡内 2 个 `.button.primary`；无 `.card .card`；`card-head` 必有 `h2`。
- 反例：卡片内再套卡片；卡片头部同时放 `Edit`、`Duplicate`、`Delete`、`Export`。
- 依据：现状 UI-5、UI-18；`components.tsx`（无 Card 组件，现状为 class）。

**UI-R-81 · `Toolbar`（`NarrowToolbar`）契约**

- 规则：`props = { leftOpen; leftTriggerRef; onToggleLeft; showRight; rightOpen; rightTriggerRef; onToggleRight; moreOpen; moreTriggerRef; onToggleMore; inboxCount; conversationTitle?; conversationDetail?; pageTitle?; onNew; creating? }`；渲染：左 `Conversation list` + 可选 `Sidebar`，中 `.shell-toolbar-title`（`conversationTitle ?? pageTitle ?? ''`，`title` 保留全量/详情），右 `New conversation`（`PlusIcon`，`aria-label="New conversation"`）+ `More`（含 Inbox 计数 badge 与 `aria-describedby`）。触发位 3–4 个（会话路由 4 个、非会话路由 3 个：`Conversation list`、`New conversation`、`More`）；只允许 `.icon-button.shell-toolbar-trigger`。
- 为什么：`现状 UI-11`（无新建、无非会话标题）；`[39]` 的现有契约要保留；`narrow-toolbar.test.tsx` 会因新增触发更新（§10.7）。
- 怎么算合规：`NarrowToolbar` 在所有路由显示标题（会话路由显示会话名，其它显示页名）；新建 1 步可达；所有触发 `aria-label` + `title` + `aria-expanded`/`aria-controls`；`grep -n 'className="button' NarrowToolbar.tsx` 为 0。
- 反例：工具栏中放文字按钮；标题槽为空（现状 `AppShell.tsx:223-224`）。
- 依据：现状 UI-11；`NarrowToolbar.tsx:50-112`、`AppShell.tsx:206-226`；`apps/web/test/narrow-toolbar.test.tsx`。

**UI-R-82 · `Loading` / `Spinner` / `Skeleton` 契约**

- 规则：`Loading` 组件改为「`SpinnerIcon`（旋转）+ 标签」；容器 `role="status"` + `aria-live="polite"`；保留现有 `label` prop（默认 `Loading…`），因此 27 处 `<Loading` 自动升级；如需骨架屏，骨架块 `aria-hidden="true"` + 容器 `aria-busy="true"`，文字标签必须保留（读屏可读）；reduced-motion 下 spinner 停转、骨架不闪；错误分支不得继续显示 Loading；Loading 不得代替 EmptyState。
- 为什么：`现状 UI-10`（加载只有一行 `Loading…`，无 spinner/skeleton）；`components.tsx:107-109`、`styles.css:965-970`。
- 怎么算合规：`<Loading>` 渲染包含 spinner 元素与文本；`role=status` 计数 ≥ 每页 loading 状态；`grep -rn 'Loading…' apps/web/src` 只在组件默认值与 `<Loading label=...>` 参数。
- 反例：页面骨架屏没有文字标签；错误时 Loading 永久转圈。
- 依据：现状 UI-10；`components.tsx:107-109`；`main.tsx:12`（`retry: 1`）。

### 6.3 组件契约表（用途 / 结构 / 尺寸 / 状态 / 无障碍 / 禁止）

| 组件 | 用途 | 结构 | 尺寸（令牌） | 状态 | 无障碍 | 禁止 |
|---|---|---|---|---|---|---|
| **Button** `.button` | 明确语义的文字动作 | `<button type=… class="button primary / ghost / danger / warning / small">` + 文字（可加 Icon） | h `--control-h-md`(32) / small `--control-h-sm`(28) / 触屏 `--control-h-touch`(44)；padding `--space-1 --space-3`；`--fs-sm` | default / hover / focus-visible / disabled / loading（disabled + aria-busy） | 文本 = 可访问名；loading 保留动作名 | 图标-only；同组 >1 primary；行内 >2 可见；无禁用原因 |
| **IconButton** `.icon-button` | 图标动作（工具栏/行内/关闭/菜单触发） | `IconButton` 组件：`Icon` + `aria-label` + `title` + 可选 `aria-expanded/controls/haspopup` | 图标 `--icon-sm`(16) / `--icon-md`(20 触屏) / `--icon-xs`(14 状态)；热区 `--control-h-sm`(28) 桌面 / `--tap-min`(44) 触屏 | default / hover / focus-visible / disabled / loading（aria-busy） | 必须有 `aria-label`（动作）+ `title`；svg `aria-hidden` | 无 `title`；`aria-label` 写形状；常显危险动作；热区 <44（触屏） |
| **IconLink**（新） | 导航型图标链接（`Files`、`Inbox`） | `<Link className="icon-button" aria-label title>` | 同 IconButton | default / hover / focus-visible | 链接 role + aria-label；可访问名 = `Files` / `Inbox` | 用于提交/变更动作；无名称 |
| **ButtonGroup** `.button-row` / `.modal-footer` | 动作分组 | `role="group" aria-label`；≤2 可见按钮；footer：Cancel 左、primary 右 | gap `--space-2`；窄屏 `flex-wrap: wrap` | n/a | group 有名称；DOM 顺序即焦点顺序 | 并排 3 个文字按钮；两个 primary；无 group 名称 |
| **OverflowMenu**（新） | 收纳次级/危险动作 | `IconButton` trigger（`aria-haspopup="menu"`）+ `role="menu"` + `role="menuitem"`（图标+文字） | 触发 44（触屏）/28（桌面）；菜单项 h `--row-h-compact`(40)；`--radius-md`；`--z-sheet` | closed / open / item hover / focus / disabled / danger | 键盘（方向键/Home/End/Escape 回焦/Tab 关闭）；触发 `aria-expanded` + `aria-controls` | 菜单项只有文字；危险项不确认；hover-only 打开；Esc 不回焦 |
| **Drawer / Overlay / Modal**（`ShellDrawer`、`Modal`、`MoreMenu`） | 覆盖层（抽屉 / 弹窗 / sheet） | `ShellDrawer`：`role=dialog aria-modal` + scrim；`Modal`：overlay + modal + header/body/footer；`MoreMenu`：dialog（窄屏 modal） | drawer `min(340px, 86vw)` / 右 `min(420px, 90vw)`；`MoreMenu` 面板 `max-height: min(calc(100dvh - 72px), 720px)`（10 个目的地 + 工作区切换 footer 一次看全，不出现内部滚动；面板底边距底 64px、顶边保留 8px）；窄屏 sheet `max-height: min(90dvh, 720px)`；modal 见 `styles.css:1132-1170` | open / closed(`hidden`) / scrim / focus trapped | 复用 `usePanelFocus`；`aria-labelledby`；关闭按钮 `IconButton`+`title`；关闭回焦 | 无焦点陷阱；关闭回焦丢 `body`；`aria-modal` 用在非模态；打开时背景可 Tab |
| **StatusBadge / StatusIcon** | 状态表达（行/徽标/画布） | `StatusIcon`（形状）+ 文本（默认）+ `RoundBadge`（可选） | 图标 `--icon-xs`(14)/`--icon-sm`(16)；徽标 h 20–24、padding 0 6；`--fs-xs` | 按 §3.2 字典（10 展示态） | 可见文本；icon-only 时 `role=img` + `aria-label` 含状态名 | 只靠颜色；同状态多形状；自造 status 字符串；用 `ProjectStatusBadge` 显示 Agent 状态 |
| **EmptyState** | 空/无选择/无结果 | `h2` title + 描述（≤2 句）+ 1 个 action + 可选次链接 | padding `--space-6`（44 24 现有改 token）；`--radius-lg` | 静态 | `h2` 层级；action 可聚焦；装饰图 `aria-hidden` | 裸 `<p class="muted small">`；>1 primary；无下一步 |
| **ErrorBanner** | 错误反馈 | `.banner.error` + `message` + `Try again`（可选）+ `Dismiss`（可选） | padding `--space-2 --space-3`；`--fs-sm`；`--radius-md` | 显示 / 重试中 / 已关闭；不自动消失 | `role="alert"`；按钮名称 `Try again` / `Dismiss`；`Dismiss` 触屏 44 | 无重试；不可关闭（可关闭语义时）；自动消失；只有 `title` |
| **RunningIndicator** | 运行中反馈 | `StatusIcon(RunningIcon)` + label；`role=status aria-live=polite` | `--icon-sm`(16) / `--icon-xs`(14)；`--fs-xs` | running / reduced-motion 静态 | 单一 live 区域；不逐行播报；非按钮 | 作为按钮；逐行 aria-live；仅旋转动画 |
| **QuestionCard**（`handoff.tsx`） | 回答 Agent 提问（Inbox + AgentPage） | 标题 + RoundBadge + 问题 + `Field("Your answer")` + 提示 + `Submit answer` + `Stop agent` + `Open agent` | textarea rows 3；card padding `--space-4`；按钮按 Button/IconButton 契约 | idle / empty（Submit 禁用）/ submitting / error | textarea `aria-label`；`aria-describedby` 提示；error `role=alert` | 回答=批准；只有链接；两份实现 |
| **ApprovalCard**（`handoff.tsx`） | 审批门（AgentPage/Inbox/ProjectPage） | 标题 + RoundBadge + 摘要 + `Review comment` + `Approve`/`Reject` + 禁用原因 + `ErrorBanner` | 同上 | idle / comment / submitting / error / disabled-with-reason | `Approve`/`Reject` 名称固定；禁用原因 `aria-describedby` | 图标化 Approve；无后果说明；在 Inbox 缺失 |
| **ListItem / AgentStateRow** | 列表行（Agent、Inbox、会话） | `<li>` + 4 槽（identity/statusLine/meta/trailing）+ trailing 动作 + OverflowMenu | 行高 `--row-h-regular`(48) / compact 40 / relaxed 64；图标 `--icon-xs/sm` | default / hover / focus-visible / selected(`aria-current`) / loading | 名称 = 链接文本；状态 `role=img`+名称；无嵌套交互元素 |  `<a>` 内放按钮；hover-only 动作；>2 文字按钮；状态只放 `title` |
| **Card** `.card` | 内容分组 | `.card-head`（h2 + trailing）+ body | padding `--space-4` / 窄 `--space-3`；`--radius-lg`；gap `--space-3` | default / loading / empty / error | 标题 `h2`；动作有名称 | 嵌套 card；>1 primary；整卡可点又含按钮 |
| **Toolbar** `NarrowToolbar` | 窄屏顶栏 | 左 `Conversation list`(+`Sidebar`) + 中标题槽 + 右 `New conversation` + `More` | sticky 顶栏；触发 44；图标 `--icon-md`(20)；`padding-top: max(8px, var(--safe-top))` | sticky / drawer open / sheet open / inbox badge | 每个触发 aria-label+title+aria-expanded/controls；`More` 的 `aria-describedby` 计数 | 文字按钮；无标题；无新建；超过 4 个触发 |
| **Loading / Spinner / Skeleton** | 加载态 | `SpinnerIcon` + label + 可选骨架（aria-hidden） | spinner 16/20；label `--fs-sm` | loading / hidden | `role="status"`；`aria-live="polite"`；骨架 + 文本 | 纯文字 `Loading…`；无标签骨架；错误时仍转圈 |

### 6.4 关键组件的字段级契约（TypeScript 形态，落地时以代码为准）

```ts
// components.tsx
export interface IconButtonProps {
  label: string;          // required -> aria-label
  title?: string;         // default = label
  icon: ReactNode;        // from icons.tsx
  onClick?: () => void;
  expanded?: boolean;     // aria-expanded
  controls?: string;      // aria-controls
  haspopup?: 'menu' | 'dialog';
  tone?: 'default' | 'danger';
  size?: 'sm' | 'md';
  loading?: boolean;
  disabled?: boolean;
}

// OverflowMenu.tsx
export interface MenuItem {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  confirm?: { title: string; body: ReactNode; confirmLabel: string };
}
export interface OverflowMenuProps {
  label: string;          // aria-label of trigger: "More actions for <name>"
  title?: string;
  items: MenuItem[];
  align?: 'left' | 'right';
}

// handoff.tsx
export interface AgentStateRowProps {
  agentName: string;
  round: number;
  state: 'running' | 'paused' | 'passed' | 'failed' | 'not_run';
  phase?: 'ai_drafting' | 'waiting_for_worker' | 'awaiting_answer' | 'human_work' | 'awaiting_review' | null;
  summary: string;                    // <= 1 line
  unblockedBy?: 'owner' | 'worker-offline' | 'coordinator' | 'upstream' | 'system';
  blockedBy?: string;
  downstreamBlockedCount?: number;    // derived from workflow.edges
  ageOrDuration?: string;
  primaryAction: 'Answer' | 'Approve' | 'Submit' | 'Retry' | 'Resume' | 'Open';
  onPrimaryAction: () => void;
  href: string;                       // row link target
}
```

> 说明：`AgentStateRowProps.state` / `phase` 的值域必须与 `packages/contracts/src/agent.ts` 的枚举一致（`UI-R-14`）；`summary` 由 `formatAgentStatus` 或等价派生函数生成，不得手拼。

---

## 7. 人机交接与状态反馈

### 7.1 交接卡三件套（每个等待点都要有）

| 要素 | 内容 | 示例（英文 UI 文案） |
|---|---|---|
| 等待原因（一句） | `unblockedBy` + 触发条件（§3.3）→ 一句英文 | `Ready for your review`；`Waiting for your answer`；`Waiting on: owner` |
| 唯一主操作 | 恰好一个主按钮（`Approve` / `Submit answer` / `Retry` / `Resume project` / `Submit`） | `Approve` |
| 后果 / 范围说明 | 动作之后会发生什么；授权范围；不可逆性 | `Approve passes this agent and continues downstream agents.`；`Retry resets this agent and every reachable downstream agent…` |

外部参照：Manus 把授权范围写进按钮（`Allow in this task`）[32]（官方明示）；Claude Code 的权限提示长在线程内、线程一直等 [15]（官方明示）；Cursor 把问题路由给对的人并广播「在等什么」[21]（官方明示）。Brook 的 `Answering does not approve the agent.`（`InboxPage.tsx:85`）即是范围内的说明，不得删。

### 7.2 审批门

- 审批点唯一且绑定等待者：`Approve`/`Reject` 的请求体必须带 `ifMatch: state.revision`（现状 `AgentPage.tsx:374-391, 489-496`），不能从其他入口（会话输入「继续」、Inbox 文字「OK」）绕过。
- 审批在 `AgentPage`（现有）、`InboxPage`（新增）与 `ProjectPage`（Agents 行内，新增）用同一个 `ApprovalCard`（`UI-R-78`），提交同一个 API。
- 审批是唯一由 `owner` 决定通过/拒绝的动作；`Submit` 只用于 `owner_submit`；`Answer` 只回答问题（`UI-R-85`）。
- 审批状态：`awaiting_review` 时 `AgentPage` 状态条 `Ready for your review.`（现状 `AgentPage.tsx:326-328`）保留。

### 7.3 负责人提问（question）

- 现状模型（`docs/PRD-Agent-User-Questions-v0.5.md` [43]）：agent 在 attempt 中提问，owner 回答后**同一 attempt 继续**；回答不改变节点状态、round 或通过方式。
- 就地入口：`AgentPage`（现有 `AgentPage.tsx:523-564`）与 `InboxPage`（现有 `InboxPage.tsx:67-115`）统一 `QuestionCard`。
- 问题来源字段：`questionId`、`questionPreview`、`round`（`InboxItem` 现有字段）；问题全文在 Agent 详情/Inbox 展开中给出。
- 未回答问题在 `ProjectPage` Agents 行保留 `Waiting for your answer: <preview>`（现状 `ProjectPage.tsx:591-595`，升级为 `AgentStateRow.summary` 的一部分）。

### 7.4 重试（Retry）

- 只有**一个** `Retry` 产品动作（`docs/PRD-Coordinator-Retry-v0.9.md` [44]）；按钮文案、可访问名沿用 `Retry` 与 `Retry from this agent…`（测试锁定）。
- 入口：`AgentPage`（现有可能）、`InboxPage` 的 `agent_failed`（新增就地）、`ProjectPage` 的失败 Agent 行（新增，走 `ApprovalCard` 同级的 `RetryPanel`）。
- 选填 `note`：现状 `retryNote`（`AgentPage.tsx:360-361, 490-496`）保留；Inbox 就地重试可复用同一表单。
- 后果说明必须**可见地**写在 Retry 附近，不能只藏在确认弹窗内（现状弹窗在 `AgentPage.tsx:1102-1145`）。
- 重试前需先取最新 revision：Inbox 复用 `InboxQuestionItem` 的先取 `AgentDetail` 再 `ifMatch` 提交模式（`InboxPage.tsx:39-48`）。

### 7.5 暂停 / 恢复（Pause / Resume）

- 项目级：`ProjectPage` 页头主操作 `Pause project` / `Resume project`（现状 `ProjectPage.tsx:370-389`）→ 改为图标按钮（`PauseIcon`/`PlayIcon`）+ 可访问名保持；`ProjectsPage` 卡片保留（现状 `ProjectsPage.tsx:262-271`）。
- Agent 级：`status=paused` 时 `AgentPage` 必须显示暂停说明 + `Resume project` 主操作；`AgentStateRow` 显示 `Paused — waiting on: owner`；`unblockedBy=owner`。
- 暂停数据：`AgentState.paused`（`at` / `phase` / `interrupted_attempt`）已有（`packages/contracts/src/agent.ts:84-100`），UI 可直接展示；`ProjectMeta.paused_at` 已有。

### 7.6 Inbox 通知形态（四类条目的就地处理）

| `kind` | 现有标签 | 等待原因（§7 映射） | 就地主操作 | 次操作 | 现状 |
|---|---|---|---|---|---|
| `review_due` | `Review due` | `Waiting on: owner — review and approve` | `ApprovalCard`: `Approve`（primary） | `Reject` + `Open agent` | 现状只有 `<Link>`（`InboxPage.tsx:158-185`） |
| `agent_question` | `Agent question` | `Waiting on: owner — answer a question` | `QuestionCard`: `Submit answer` | `Stop agent` + `Open agent` | 现状已有内嵌表单（`InboxPage.tsx:67-115`） |
| `draft_ready` | `AI draft ready` | `Waiting on: owner — review the AI draft` | `Review draft` / `Open agent`（若 API 允许，就地展开 draft 预览） | — | 现状只有 `<Link>` 且只有一行 `AI draft available` |
| `agent_failed` | `Agent failed` | `Waiting on: owner — retry the failed agent` | `Retry`（就地，带可选 note） | `Open agent` | 现状只有 `<Link>`，无原因无动作 |

- `InboxItem` 现有字段：`id / projectId / projectName / agentId / agentTitle / kind / round / aiDraft? / questionId? / questionPreview? / createdAt`（`packages/contracts/src/project.ts:101-114`）。
- **待确认**：`failure_reason` / `waiting_reason` 未在 `InboxItem` 中，若需要精确原因需服务端补字段（`UI-R-88`）；在此之前用 `kind` 映射，不编造。

### 7.7 不可逆动作的确认形态

| 动作 | 确认形态 | 备注 |
|---|---|---|
| 删除项目（`ProjectPage`） | `Modal`：「Delete project permanently?」+ 后果长文 + `Cancel`（左、初始焦点）+ `Delete permanently`（danger、右） | 现状 `ProjectPage.tsx:452-479` 即范式，保留并补 `usePanelFocus`（`UI-R-72`） |
| 删除 Agent / Workflow / Blueprint / Skill / MCP / Worker preset | 同形态，对象名进标题/正文 | 现状 7 种删除确认（审计 §3.4） |
| 删除会话（行内） | 两段式（现有 `ConversationList.tsx:118-152`）或溢出菜单 → 确认；默认不可见（`UI-R-42`） | 文字 `Delete` 保留（红线） |
| `Stop agent` | 次位 danger 按钮；可加确认（若在等待回答时容易误触） | 现状 `AgentPage.tsx:554-561` |
| `Retry from this agent…` | `Modal` 二次确认 + note（现有） | 后果说明同时写在卡片上（`UI-R-89`） |
| `Reset layout` | 确认（轻量）或直接执行但可撤销？现状为直接执行（`MoreMenu.tsx:114`）；保留 `Reset layout` 文字按钮 + 44 热区 | 不改行为 |

### 7.8 规则（UI-R-83 … UI-R-97）

**UI-R-83 · 审批点唯一且绑定等待者**

- 规则：`Approve`/`Reject` 只对明确的 `projectId + agentId + revision` 生效，请求必须带 `ifMatch: state.revision`；任何「继续 / OK / 收到」类输入不得替代审批；`Answer` 不得改变审批状态。
- 为什么：[15] 官方明示（thread 在等审批时，在主对话说 proceed，thread 仍然等待）；`[41][43]` 的「回答 ≠ 批准」；现状审批已经有 `ifMatch`（`AgentPage.tsx:374-391`），不得在新增入口丢掉。
- 怎么算合规：全部审批调用都带 revision；新增的 Inbox/ProjectPage 入口复用同一 mutation；无「全局批准」按钮。
- 反例：在会话 composer 输入 `continue` 就把等待中的审批通过；回答问题时顺手 approve。
- 依据：[15] 官方明示；`AgentPage.tsx:374-391, 489-496`；[41][43] 内部材料。

**UI-R-84 · 审批卡必须有三件套（原因、唯一主操作、后果/范围）**

- 规则：每个审批点必须展示：一句等待原因（`Ready for your review`）+ 唯一主操作 `Approve`（`Reject` 为次位 danger）+ 后果/范围说明（批准后该 agent 通过并继续下游；comment 会进入 record 文件）；说明必须是卡片的可见文本，不能只在 `title`。
- 为什么：`[32]` 官方明示（把授权范围写进动作）；`[15]` 官方明示（审批提示要说明在等什么）；`现状 UI-3`（Inbox 无原因无动作）。
- 怎么算合规：`ApprovalCard` 在 `AgentPage`、`InboxPage`、`ProjectPage` 的渲染都包含三件套文本；`Approve` 是唯一 primary。
- 反例：只给一个 `Approve` 按钮，没有说明；`Reject` 与 `Approve` 同级颜色。
- 依据：[15][21][32] 官方明示；`AgentPage.tsx:616-654`。

**UI-R-85 · 回答与批准严格分离，不得合并按钮**

- 规则：`Submit answer`（回答）与 `Approve`（通过）必须是两个按钮、两张卡、两个可访问名；任何页面不得出现 `Submit & Approve` / `Approve answer` 之类的合并动作；提示文案 `Answering does not approve the agent.`（Inbox）或等价含义必须在 `QuestionCard` 中可见。
- 为什么：`[41]` 的内部设计（Inbox 目前显示该提示 `InboxPage.tsx:85`）；`[43]`（回答不改变节点状态/round/通过方式）；`UX §6.3 A9`。
- 怎么算合规：`QuestionCard` 与 `ApprovalCard` 是两个组件；`QuestionCard` 里没有 `Approve`；单测断言回答不调用 approve 接口。
- 反例：问题卡底部放 `Approve`；回答后自动把 agent 标记 `passed`。
- 依据：`InboxPage.tsx:83-94`、`AgentPage.tsx:532-553`；[41][43] 内部材料；[15] 官方明示。

**UI-R-86 · Inbox 四类条目都能就地完成主操作**

- 规则：按 §7.6 表：`review_due` 就地 `Approve`/`Reject`；`agent_question` 就地 `Submit answer`；`draft_ready` 就地 `Review draft` 或明确 `Open agent`；`agent_failed` 就地 `Retry`（可带 note）。四类都不得只有整行 `<Link>`。
- 为什么：`现状 UI-3`（Inbox 里只有问题类可办，其余只能跳 Agent 页）；[15][21][25] 官方明示。
- 怎么算合规：在 Inbox 页面直接点击四类条目的主操作都能完成，无需先跳转；`Open agent` 作为次链接始终存在。
- 反例：整行 `<Link>` 到 `/projects/:id/agents/:id`（现状 `InboxPage.tsx:158-185`）。
- 依据：现状 UI-3；`InboxPage.tsx:150-185`；[25] 官方明示（Inbox 是人的主入口）。

**UI-R-87 · Inbox 条目字段契约**

- 规则：每条 Inbox 条目显示：① `kind` pill ② 等待原因一行（§7.6）③ `agentTitle` ④ `projectName`（组头显示即可）⑤ `RoundBadge` `R{n}` ⑥ 唯一主操作 + `Open agent` 次链接 ⑦ 相对时间。条目在窄屏不出现横向滚动、主操作热区 ≥44。
- 为什么：`现状 UI-3`（Inbox item 无等待原因）；`InboxItem` 字段见 `project.ts:101-114`。
- 怎么算合规：四类条目结构一致；截图可见上述 7 项；`InboxPage` 不再有裸 `<div className="muted small">Round {item.round}</div>`（改 `RoundBadge`）。
- 反例：只有类型 pill 与 Agent 名，没有原因/时间/动作。
- 依据：现状 UI-3；`InboxPage.tsx:68-81, 158-182`；`packages/contracts/src/project.ts:101-114`。

**UI-R-88 · Inbox 等待原因先按 `kind` 映射；字段缺口标「待确认」**

- 规则：当前 `InboxItem` 无 `failure_reason` / `waiting_reason`，按 §7.6 的 `kind → 一句原因` 映射渲染；若未来服务端补充字段，再展示精确原因（不得前端推测 `failure_reason`）；未知 `kind` 显示 `Waiting on: owner` + 原文。
- 为什么：`现状 UI-3`；边界纪律（无法确认写待确认）；`packages/contracts/src/project.ts:101-114` 已核实无该字段。
- 怎么算合规：四类条目都出现 `Waiting on: owner — …`；没有根据状态猜测的失败原因；PR 说明里写明「字段缺口，待服务端确认」。
- 反例：在 Inbox 里编造 `missing_inputs`；把 `agent_failed` 的原因写成 `Agent failed due to timeout`（无依据）。
- 依据：现状 UI-3；`packages/contracts/src/project.ts:101-114`；`InboxPage.tsx:10-15`。

**UI-R-89 · `Retry` 只有单一显式入口，带 note 与可见后果说明**

- 规则：全站只有一个 `Retry` 产品动作（`Retry` / `Retry from this agent…`）；可带 `note`；后果说明必须**在入口旁可见**（不是只在确认弹窗里的说明）：沿用现状文案 `Retry resets this agent and every reachable downstream agent, including passed review gates, then re-executes them in dependency order.`；确认层保留 note 输入。
- 为什么：`现状 UI-3`（Inbox 无重试）；`[44]` 单一 manual retry；`UX §6.3 A15`；`AgentPage.tsx:673-676` 已有文案。
- 怎么算合规：所有失败/可重试对象只有一个主 `Retry`；点击后只触发一次 retry 请求；卡片上可见后果说明；有 note 输入。
- 反例：同时给 `Retry`、`Rerun`、`Reopen`；Retry 直接执行无确认；`Retry` 变图标按钮。
- 依据：现状 UI-3；`AgentPage.tsx:671-688, 1102-1145`；[44] 内部材料。

**UI-R-90 · Retry 旁边必须写失败原因**

- 规则：任何 `Retry` 入口同一卡/同一行必须显示 `Failed: <failure_reason label>`（来自 §3.2）；`failure_reason` 为空时显示 `Failed`；不得只给按钮不给原因。
- 为什么：`UX §6.1 P20 代价条款`（失败原因必须写在动作旁边）；`现状 UI-2`（列表层无原因）。
- 怎么算合规：项目页失败 Agent 行、Inbox `agent_failed` 行、AgentPage 失败卡都在 Retry 旁显示原因。
- 反例：Inbox 只写 `Agent failed` + `Open agent`。
- 依据：[44]；`AgentPage.tsx:329-335`（现状详情有原因，列表没有）。

**UI-R-91 · `paused` 必须可见且能就地恢复**

- 规则：`status=paused`（或 `project.paused_at`）时：`AgentPage` 显示 `Paused` 状态条（带 `paused.at` / `phase` / `interrupted_attempt` 的说明）+ `Resume project` 主操作；`AgentStateRow` 显示 `Paused — waiting on: owner`；`ProjectsPage`/`ProjectPage` 现有 Resume 保留。
- 为什么：`现状 UI-12`（`statusBanner()` 无 `paused` 分支，无恢复入口）；`AgentState.paused` 字段已有（`packages/contracts/src/agent.ts:84-100`）。
- 怎么算合规：从 Inbox 或会话进入 paused agent，可见解释与 `Resume project`；点击后项目恢复，agent 继续；`statusBanner` 增加 `paused` 分支并单测覆盖。
- 反例：paused 的 Agent 页显示空白状态条，只能回项目页 Resume。
- 依据：现状 UI-12；`AgentPage.tsx:290-350`；`ProjectPage.tsx:380-389`；`packages/contracts/src/agent.ts`。

**UI-R-92 · 不可逆 / 高影响动作确认层**

- 规则：删除类、`Stop agent`、`Retry`（重置下游）、`Reset layout` 使用确认层（`Modal` 或 `OverflowMenu` 的 `confirm`）；确认层含：对象名、后果说明、`Cancel`（左，初始焦点 `data-panel-autofocus`）、危险确认按钮（右，`Delete permanently` 等明确文案）；确认按钮 pending 时禁用；`Escape` 关闭；无「一步删除」。
- 为什么：`现状 UI-5`（危险动作常显）；`[37]` 官方明示；现有 `ProjectPage` 删除 Modal 是范式（`ProjectPage.tsx:452-479`）。
- 怎么算合规：所有危险动作都有确认层且含对象名 + 后果；初始焦点在 Cancel；删除按钮在 pending 时禁用。
- 反例：点卡片 `Delete` 立即删除；确认层没有对象名；确认按钮不是 danger。
- 依据：现状 UI-5；`ProjectPage.tsx:452-479`；审计 §3.4（7 种删除确认）。

**UI-R-93 · `Submit` 的就地依赖说明**

- 规则：`owner_submit` 的 `Submit` 禁用时必须有可见原因与下一步：保留 `Prepare the workspace files in Files, then use Submit when ready.`（`AgentPage.tsx:346-348`）与 `Submit passes the agent when required inputs are ready.`（`657`）；禁用按钮配 `title` 与 `aria-describedby` 指向说明；`Files` 入口在旁可点。
- 为什么：`AgentPage.tsx:655-670` 现有实现只靠 `muted small` 一段；需要可被发现。
- 怎么算合规：`Submit` 禁用时原因文本在按钮旁；`Files` 链接可点；可访问名 `Submit` 不变。
- 反例：按钮灰掉没有任何解释。
- 依据：现状 `AgentPage.tsx:346-348, 655-670`。

**UI-R-94 · 每个 mutation 都有 pending / error / success 三态反馈**

- 规则：`useMutation` 使用处必须渲染：pending（按钮禁用 + 文案 / `aria-busy`，不得重复提交）、error（`ErrorBanner` 带 `Try again` 或 `Dismiss`，保留用户输入）、success（可见变化：状态/列表更新，或 `banner success`；不得静默成功）。
- 为什么：`现状 UI-10`（成功反馈不一致，有的静默刷新；错误永久滞留）；`hooks.ts` 已有 `isPending`/`error` 可复用。
- 怎么算合规：逐页列出 mutation → 三态实现；点击成功有可见变化；失败可重试/可关闭。
- 反例：提交后只清空表单，列表无变化也无提示；错误只 `console.error`。
- 依据：现状 UI-10；`hooks.ts`；`ContextPage.tsx:162`、`WorkflowEditorPage.tsx:510`（成功 banner 先例）。

**UI-R-95 · 通知降噪：只收「需决策」与「失败可重试」**

- 规则：Inbox 只保留 `review_due` / `agent_question` / `draft_ready` / `agent_failed`（现有 4 类，`project.ts:93-99`）；不得把 `running`、`passed`、普通事件灌进 Inbox；同一 agent/round 同一事件不重复生成；`WaitingCount` 与 Inbox 条目严格一致。
- 为什么：`[13]` 官方明示（通知事件只有 needs_input/completed）；`[14]` 官方明示（push 只在长任务完成或需决策）；`[38]` 官方明示（徽标只给关键信息）；`UX §6.3 A10`。
- 怎么算合规：现有 4 类不变；新增通知类型必须改 contracts + 本文档；0 条时计数隐藏（e2e `layout.spec.ts:545-584`）。
- 反例：完成事件也进 Inbox；同一问题重复两条。
- 依据：`packages/contracts/src/project.ts:93-99`；[13][14][38] 官方明示。

**UI-R-96 · 就近展开（peek/sheet），不强制跳路由**

- 规则：在 Inbox/项目页点击条目的非按钮区域 → 行内展开或 `sheet`（≤1/2 屏）显示摘要、等待原因与主操作；不强制跳转；`Open agent` / `Open project` 仍作为文字链接提供深读出口；关闭后保持列表滚动位置与筛选状态。
- 为什么：`[13]` 官方明示（`Space` peek，可直接回复，不离开 agent view）；`UX §6.2 D`（就地 peek）；`现状 UI-3`（只能跳）。
- 怎么算合规：Inbox 点击条目展开 sheet；键盘 Enter 可打开；sheet 内完成动作后返回列表（不重置滚动）。
- 反例：点条目直接 `navigate`；关闭 sheet 后列表回到顶部。
- 依据：[13] 官方明示；`UX §6.2 D`；`InboxPage.tsx:150-185`。

**UI-R-97 · 跨页链接与跳转命名一致**

- 规则：统一命名：`Open agent`、`Open project`（去掉 `→` 与 `Open project →` 混用）、`Back to conversations`、`Back`（顶栏图标）；`Files`、`Inbox` 作为图标链接时 `aria-label` 仍为 `Files` / `Inbox`；同一动作不在两个页面用两种动词（如 `Open` vs `View`）。
- 为什么：`现状 UI-15` 类命名不一致；`InboxPage.tsx:106-108` 是 `Open agent →`，`145-147` 是 `Open project →`，`ConversationPanel.tsx:104-106` 是 `Back to conversations`。
- 怎么算合规：全站 `grep -rn 'Open .*→'` 为 0 或统一；`Open agent` / `Open project` 命名一致；`aria-label` 与可见文字一致（无箭头）。
- 反例：同一目标一处 `Open agent` 一处 `Open agent →` 一处 `View agent`。
- 依据：现状 `InboxPage.tsx:106-108, 145-147`、`ConversationPanel.tsx:104-106`；`e2e/workflow.spec.ts:35`（`Files` 名）。

---

## 8. 可发现性与学习成本

### 8.1 快捷键现状与展示

| 快捷键 | 行为 | 现状实现 | 是否已在界面展示 |
|---|---|---|---|
| `Ctrl/Cmd + K` | 聚焦会话搜索（窄屏会打开左抽屉） | `shell/useShellShortcuts.ts:35-45`；`AppShell.tsx:130-146` | **否**（`现状 UI-18`） |
| `Ctrl/Cmd + B` | 切换左栏折叠 / 窄屏左抽屉 | 同上 | 否 |
| `Ctrl/Cmd + \` | 切换右侧栏 / 窄屏右抽屉 | 同上 | 否 |
| `Ctrl/Cmd + Enter` | 会话 composer 发送 | `ConversationPanel.tsx:179-184` | 是，但**触屏也显示**（`ConversationPanel.tsx:187`，见 `UI-R-57`） |

目标：快捷键清单在 `MoreMenu` 面板里可发现（`details` / `kbd` 列表），不新增 `<a href>`（`more-menu.test.tsx` 对 `href` 顺序有精确断言 `apps/web/test/more-menu.test.tsx:25-37`）。新增快捷键（如 `N` 新建、`Esc` 关闭）需同时更新 `apps/web/test/shell-shortcuts.test.ts` 与 `docs`。

### 8.2 空状态与示例

- `EmptyState` 的三件套（`UI-R-74`）必须在文案里告诉用户「下一步」：动作按钮或指向具体页面的链接。
- 会话空态（`/conversations`，`ConversationPanel.tsx:67-85` 现状）已有一个 `New conversation` CTA；规范要求再加 **2–3 条示例提示**（点击把文本填进 composer，复用现有 `onPrefillComposer`，`ConversationPanel.tsx:60-64`），文案为对 Brook 能力的真实描述（Skill/Agent/Workflow/Blueprint/项目/文件），不承诺不存在的功能。
- 外部参照：[29] 官方明示（Notion 按当前页给出可执行动作列表）；[22] 官方明示（Plan Mode 边问边澄清）——只借鉴「空态给示例」，不照抄其产品名词。

### 8.3 规则（UI-R-98 … UI-R-106）

**UI-R-98 · 快捷键清单必须在界面可发现**

- 规则：`MoreMenu` 底部（`Reset layout` 附近，用 `<details>` + `<kbd>` 或一个 `button` 打开帮助区）列出 `Ctrl/Cmd+K`、`Ctrl/Cmd+B`、`Ctrl/Cmd+\` 与 `Ctrl/Cmd+Enter`；不得新增 `<a href>` 以免破坏 `more-menu.test.tsx` 的 href 顺序断言。快捷键提示不得依赖 `title` 才能看到。
- 为什么：`现状 UI-18`（快捷键无 UI 提示）；`apps/web/test/more-menu.test.tsx:25-37` 锁 10 个 href；`apps/web/test/shell-shortcuts.test.ts:29-96` 锁快捷键行为。
- 怎么算合规：打开 `More` 面板能看到快捷键清单；不新增额外 `href`；`Reset layout` 仍可用。
- 反例：只在 README 里写快捷键；把快捷键做成新的导航链接。
- 依据：现状 `useShellShortcuts.ts:35-45`、`MoreMenu.tsx:113-117`；`apps/web/test/more-menu.test.tsx`；`apps/web/test/shell-shortcuts.test.ts`。

**UI-R-99 · 快捷键不得拦截可编辑输入与修饰键**

- 规则：保留 `resolveShellShortcut` 的现有约束：`Alt`、无 `Meta/Ctrl`、`defaultPrevented`、可编辑目标（`INPUT`/`TEXTAREA`/`SELECT`/`contenteditable`）一律返回 `null`；新增快捷键同样遵守；不得用 `keydown` 拦截浏览器保留组合。
- 为什么：`apps/web/test/shell-shortcuts.test.ts:29-96` 已锁定；防止输入时误触。
- 怎么算合规：现有测试全过；新增快捷键补测试。
- 反例：在输入框里按 `B` 折叠侧栏。
- 依据：`shell/useShellShortcuts.ts:19-45`；`apps/web/test/shell-shortcuts.test.ts`。

**UI-R-100 · 快捷键提示只在桌面指针设备显示**

- 规则：`⌘/Ctrl + Enter` 之类的快捷键提示使用 `@media (hover: hover) and (pointer: fine)`（或 `hidden` on coarse pointer），触屏不显示；移动端提供可见的 `Send`/`Stop` 按钮即可，不依赖快捷键。
- 为什么：`现状 UI-1`（`ConversationPanel.tsx:187` 在触屏占一行）；触屏没有物理键盘的常态。
- 怎么算合规：390px 下无快捷键提示文本；桌面仍显示。
- 反例：触屏显示 `⌘/Ctrl + Enter to send`。
- 依据：现状 UI-1；`ConversationPanel.tsx:187`；`styles.css:2802`。

**UI-R-101 · 空状态三件套：标题 + 解释 + 一个可执行动作/示例**

- 规则：页面/卡片空态必须用 `EmptyState`（`UI-R-74`）：`h2` 标题 + ≤2 句解释 + 恰好 1 个主 `action`（按钮或链接）；可选 1 个次链接；会话空态额外给 2–3 条示例提示（`UI-R-102`）。不使用裸 `<p class="muted small">`。
- 为什么：`现状 UI-10`；`ConversationList.tsx:176-179`、`ConversationTabPanel.tsx:49-53`、`AgentPage.tsx:850-852` 等裸文本；[29] 官方明示（可执行动作列表）。
- 怎么算合规：`grep -rn '<EmptyState'` 覆盖所有页面级空态；每个空态有 `action` 或 `title` 后跟说明；无裸 `<p class="muted small">No …`。
- 反例：`No skills` 只有一行文字，无创建入口（`SkillsPage.tsx:117-118` 现在有 `EmptyState title="No skills"` 但无 `action`）。
- 依据：现状 UI-10；`components.tsx:111-127`；[29] 官方明示。

**UI-R-102 · 会话空态给示例提示（点击即填入 composer）**

- 规则：无会话/无消息时的 `ConversationPanel` 空态提供 2–3 条示例文本（中文或英文与 UI 一致：当前 UI 英文），点击把文本填入 composer（复用 `onPrefillComposer`，`ConversationPanel.tsx:60-64`）并把焦点移到 `textarea`；示例不得直接触发网络请求。
- 为什么：`UX §6.1 Q5` 与 [29] 官方明示（按当前位置给可执行动作）；降低「空白输入框不知写什么」的学习成本。
- 怎么算合规：空态显示 2–3 条示例；点击后 composer 有文本且 `textarea` 聚焦；无自动发送。
- 反例：空态只有「Start a conversation」空输入框。
- 依据：现状 `ConversationPanel.tsx:67-85`；[29] 官方明示；[22] 官方明示。

**UI-R-103 · tooltip 的触发与内容契约**

- 规则：桌面图标按钮的 tooltip 用原生 `title`（`title` 必须存在，且与 `aria-label` 语义一致）；`title` 不超过 ~80 字符（动作 + 可选快捷键）；**不得把唯一必要信息放在 `title`**（状态、等待原因、元信息必须可见或可聚焦展开，见 `UI-R-54`、`UI-R-25`）；触屏无 hover：信息要么常显，要么通过可点击触发器展开；`title` 不能替代 `aria-label`（读屏名仍走 `aria-label`）。
- 为什么：`现状 UI-7`（关键元信息只在 `title`）；`[35]` 官方明示（web hover 要 tooltip）；[36] 官方明示（无障碍名）；触屏没有 hover。
- 怎么算合规：每个图标按钮有 `aria-label` + `title`（`UI-R-31`）；凡「只有 `title` 才能看到的信息」列为缺陷（grep `title=` 人工审查）；`title` 超 80 字符的改可见文本/详情。
- 反例：把 runtime/model/created 全塞进 `conversationDetail` 的 `title` 而不显示。
- 依据：现状 UI-7；[35][36] 官方明示。

**UI-R-104 · 首次出现的新图标动作要能被认出**

- 规则：对无法一眼辨认的图标（如 `Attach`、`Upload`、`Download`、`Filter`、`Sort`），在**首次出现**的页面以「图标 + 文字」出现（或页面 CTA 保留文字）；行内 icon-only 必须带 `title` + `aria-label`；若 `UI-R-105` 测试不通过，必须补文字或换符号。
- 为什么：[37] 官方明示（符号优先但 `edit` 这类用文字）；`UX §6.2 A` 的可识别度取舍。
- 怎么算合规：新增图标在 PR 里附 `title`/`aria-label` 与首次出现页面截图；不通过测试时不得 icon-only。
- 反例：把 `Attach` 做成无文字的图标且从没在任何地方出现文字名。
- 依据：[37] 官方明示；`UX §6.2 A`；建议（待验证）。

**UI-R-105 · 5 秒图标识别测试（建议，待验证）**

- 规则：每个新图标在 8 名测试者中做 5 秒识别测试；正确率 <70% 的图标必须带文字或换符号；测试记录与图标名登记在 `icons.tsx` 注释或 PR 描述。
- 为什么：`artifacts/ux-analysis.md` §6.4 Q2（成本低、信息量大）；**建议（待验证）**：本轮未执行测试，不得把测试结果写成既成事实。
- 怎么算合规：PR 附测试记录；未测的标记「待验证」。
- 反例：凭直觉宣称某个图标「大家都认识」。
- 依据：建议（待验证）；`artifacts/ux-analysis.md` §6.4 Q2。

**UI-R-106 · 帮助 / 文档入口（待确认）**

- 规则：在 `More` 面板 footer 增加 `Keyboard shortcuts` 展开区（`UI-R-98`）；是否增加外部文档/帮助链接，**待确认**（当前仓库无公开文档 URL，不得编造）；若加，必须用 `button` 打开说明或使用经确认的 URL，并同步 `more-menu.test.tsx` 的 href 断言。
- 为什么：`现状 UI-18`（无快捷键提示）；外链存在测试与事实风险。
- 怎么算合规：确定性部分（快捷键区）先做；外链部分在 PR 描述里标「待确认」。
- 反例：编造一个 `https://docs.brook.local/...` 链接。
- 依据：现状 UI-18；`MoreMenu.tsx:113-117`；`apps/web/test/more-menu.test.tsx`。

---

## 9. 无障碍与可用性底线

### 9.1 最低标准（不可突破）

| 项目 | 底线 | 依据 |
|---|---|---|
| 正文对比度 | ≥ 4.5:1（14px 及以下）；大字（≥18.66px 粗体或 ≥24px）≥ 3:1；图标/控件边界 ≥ 3:1 | 本规范取值；[36] 官方明示（图标 3:1） |
| 焦点可见 | 所有可交互元素有 `:focus-visible` 焦点环（2px `--primary`，offset 2px） | 现状缺口（`styles.css` 仅 2 处 `:focus-visible`）；[36] 官方明示（Tab 焦点） |
| 焦点管理 | 模态/抽屉/sheet/菜单：初始焦点、Tab 陷阱（模态时）、Escape 关闭、关闭回焦 | `shell/focus.ts:23-93` 已有；`Modal` 缺（`现状 UI-8`） |
| 触摸目标 | 触屏 ≥ 44×44（`--tap-min`）；桌面 ≥ 28×28 | 本规范取值；[36] 官方明示（48dp 下限） |
| 键盘可达 | 所有动作可 Tab 到达并 Enter/Space 激活；无键盘陷阱；无正 `tabindex` | [36] 官方明示 |
| 读屏名称 | 图标按钮 `aria-label`（动作型）；状态徽标 `role="img"` + 名称；装饰 svg `aria-hidden` | [36] 官方明示；[39] 现状模式 |
| 动态播报 | 运行/加载 `role="status"` + `aria-live="polite"`；错误 `role="alert"`；不逐行 live | [13] 官方明示（状态变化）；现状 `ConversationMessages.tsx:97` |
| 动效 | `prefers-reduced-motion` 下停用/降级所有非必要动画；状态仍可判读 | [13] 官方明示；现状 `styles.css:2995` |
| 缩放 | 允许双指缩放（viewport 不禁用）；输入框字号 ≥16px 防 iOS 自动缩放 | 现状 `styles.css:2445-2449` |
| 语义 | 每页恰好一个 `h1`（可见或 `.sr-only`）；标题层级不跳级；landmark（`main`/`nav`/`aside`） | 现状 `App.tsx` 有 main；页面 h1 结构分散 |
| 语言 | `index.html` 的 `lang="en"` 与 English-first UI 一致；中文化**待确认**（`docs/PRD-*` 为中文、UI 为英文） | `apps/web/index.html:2`；PRD 语言约定 |

### 9.2 规则（UI-R-107 … UI-R-118）

**UI-R-107 · 对比度基线**

- 规则：正文/小字文本 ≥ 4.5:1；大字 ≥ 3:1；图标与 UI 控件边界 ≥ 3:1；禁用态可低于但必须仍可辨认（`opacity ≥ .4`）。所有颜色组合使用 `:root` 中的成对 token（如 `--text` on `--surface`、`--muted` on `--surface`），不得临时拼色。
- 为什么：`现状 UI-17`（`--muted` 对 `--bg` 4.40；删除 `×` 合成 2.12）；[36] 官方明示（图标 ≥3:1）。
- 怎么算合规：逐页用对比度工具核对：`.subtitle`、`.muted.small`、`.meta`、图标、按钮文字、徽标；低于阈值的组合列为缺陷。
- 反例：把 `.subtitle` 放在 `--bg` 上继续用 `--muted`。
- 依据：现状 UI-17；[36] 官方明示；本规范取值。

**UI-R-108 · 修复 `--muted` 与删除图标的两处对比缺陷**

- 规则：① `--muted` 当前 `#64748b` 对 `--bg` 为 4.40:1（`现状 UI-17`）→ **建议（待验证）** 改为 `#5b6b82`（按 sRGB 计算：对 `--bg` 5.02、对 `--surface-2` 5.19、对白 5.43）或把 `.subtitle` 移到 `--surface` 上；② 删除 `×` 的 `opacity: .55`（`styles.css:2933-2937`，合成约 2.12:1）**必须删除**；删除入口改走溢出菜单（`UI-R-42`），若保留任何删除图标，默认对比度 ≥3:1 且不得只靠 `:hover` 提亮。
- 为什么：`现状 UI-9`、`UI-17`；低视力/触屏用户受影响。
- 怎么算合规：`grep -n 'opacity: 0.55' apps/web/src/styles.css` 为 0；修改后重算 `--muted` 对 `--bg` / `--surface-2` / `--surface` 均 ≥4.5；删除入口不再常显。
- 反例：只改 `:hover` 透明度；把 `--muted` 改得过深导致视觉过重未验证（标待验证）。
- 依据：现状 UI-9、UI-17；`styles.css:8, 606-612, 2933-2942`；sRGB 相对亮度计算（本规范复核）。

**UI-R-109 · 统一 `:focus-visible` 焦点环**

- 规则：所有可交互元素（`button`、`a[href]`、`input`、`select`、`textarea`、`summary`、`[tabindex]`、`.icon-button`、`.link-button`、`.file-row`）在键盘聚焦时显示 `outline: var(--focus-ring)`（`2px solid var(--primary)`）+ `outline-offset: 2px`；不得 `outline: none` 而无替代；鼠标点击不显示（`:focus-visible` 行为）；`input/select/textarea` 可保留现有聚焦样式并叠加同一焦点环。
- 为什么：现状 `styles.css` 只有 2 处 `:focus-visible`（且是 hover 增强：`2940, 3158`）与 input focus（`1059-1063`）；按钮/链接依赖浏览器默认，视觉不一致（`现状 UI-9`）。
- 怎么算合规：Tab 遍历每页，焦点环清晰可见（≥3:1 对比背景）；`grep -c ':focus-visible' styles.css` 显著增加且覆盖上述选择器。
- 反例：`*:focus { outline: none; }`。
- 依据：现状 UI-9；[36] 官方明示（聚焦可见）；`styles.css:1059-1063, 2940, 3158`。

**UI-R-110 · 焦点管理：`Modal` 必须接入 `usePanelFocus`（或等价）**

- 规则：`Modal` 打开时焦点进入弹窗（优先 `[data-panel-autofocus]`，否则首个可聚焦元素）；模态时 Tab 在弹窗内循环；`Escape` 关闭；关闭后焦点回到触发元素（若触发元素仍在 DOM，否则回 `body` 前一个合理位置）；`aria-modal="true"` 与 `aria-labelledby` 齐备；`ShellDrawer` / `MoreMenu` 现有行为保持。
- 为什么：`现状 UI-8`（20 个 Modal 全无焦点管理）；`shell/focus.ts` 已实现可复用（`ShellDrawer.tsx:28`、`MoreMenu.tsx:28`）。
- 怎么算合规：新增 e2e/单测覆盖（打开 Modal → 焦点在弹窗内 → Tab 不逃逸 → Esc 关闭 → 焦点回按钮）；`components.tsx:174-208` 接入 `usePanelFocus`；删除类 Modal 初始焦点在 `Cancel`。
- 反例：弹窗打开后焦点留在背景 `<button>`；Esc 后焦点落 `body`。
- 依据：现状 UI-8；`components.tsx:165-208`；`shell/focus.ts:23-93`。

**UI-R-111 · 键盘可达：全动作无键盘孤岛**

- 规则：所有可点元素都可用键盘到达并激活（`Tab`/`Shift+Tab`、`Enter`、`Space`、方向键用于菜单/列表、`Escape` 关闭覆盖层）；不在正常 DOM 中放 `tabindex > 0`；模态外的区域在模态打开时不可 Tab（Trap 已覆盖）；自定义可点 `div` 必须 `role="button"`/`tabIndex=0` 或改成语义元素（优先改成语义元素）。
- 为什么：[36] 官方明示（Tab 焦点、Space/Enter 激活）；现状 `ConversationList` 行外动作 `×` 非语义按钮？实际是 button；但 `file-row`/`agent-chip` 是 `button`（已语义）；`MoreMenu` 过滤等可键盘。
- 怎么算合规：逐页 Tab 走查：无不可达动作、无焦点陷阱（除模态）；`grep -rn 'tabIndex' apps/web/src` 只有合理用途（`-1` 用于容器）。
- 反例：用 `div onClick` 当按钮且无 `role`；菜单项不在 Tab 顺序但方向键也不可达。
- 依据：[36] 官方明示；现状 `ShellDrawer`/`MoreMenu` 键盘行为（`e2e/layout.spec.ts:149-175`）。

**UI-R-112 · ARIA 状态属性基线**

- 规则：触发器带 `aria-expanded`；被控元素带 `aria-controls` 且必须始终存在于 DOM（用 `hidden` 而非条件卸载，沿用 `ShellDrawer.tsx:15-17` 注释与 `MoreMenu` 的做法）；菜单触发器 `aria-haspopup="menu"`，More 面板 `aria-haspopup="dialog"`；当前页导航 `aria-current="page"`（`ConversationList.tsx:81` 已有）；图标按钮 `aria-label`；仅图标状态徽标 `role="img"` + `aria-label`；`aria-modal="true"` 只用于模态；loading 按钮 `aria-busy="true"`；开关类用 `aria-pressed`。
- 为什么：现状 `aria-expanded`/`aria-controls` 10/10 只在 shell；`aria-haspopup` 只有 3 处全为 More（`现状 UI-5`）；`aria-current` 只有会话列表 1 处。
- 怎么算合规：逐个触发器核对 5 个属性；`aria-controls` 指向的 id 在 DOM 中存在；无 aria 误用（`aria-modal` 在非模态）。
- 反例：`aria-controls` 指向条件渲染后被卸载的节点。
- 依据：现状 `现状 UI-5`、`NarrowToolbar.tsx`、`ShellDrawer.tsx`；[36] 官方明示。

**UI-R-113 · 动态区域播报：`role=status` / `role=alert`**

- 规则：运行/加载状态容器 `role="status"` + `aria-live="polite"`（页级一处，不全站逐行）；错误横幅 `role="alert"`；成功提示用 polite；不把整个列表设为 `aria-live`；`aria-atomic` 按需；`ConversationMessages.tsx:64, 97` 的现有做法保留并沿用至 `RunningIndicator`。
- 为什么：`现状` `ConversationMessages.tsx` 有 `aria-live` 与 `role=status` 先例；新增运行指示若逐行播报会噪音。
- 怎么算合规：每个运行/加载/错误组件有正确 role；列表容器无 `aria-live`；读屏可听到「Loading」「Failed」。
- 反例：`<div aria-live="polite">{items.map(...)}</div>`。
- 依据：`ConversationMessages.tsx:64, 92-97`；[36] 官方明示（语义）。

**UI-R-114 · 触摸目标 ≥44×44（含 `.link-button`、清除按钮、面包屑）**

- 规则：在 `≤760` 或 `(pointer: coarse)` 下，所有可交互元素热区 ≥ `--tap-min`（44×44）：`.button`、`.icon-button`、`.link-button`、`.shell-search-clear`、`.sidebar-expand`、`.file-row`、`.agent-chip`、面包屑按钮、菜单项、tab/option；相邻热区间距 ≥ `--space-2`（8px）。内联正文中的普通超链接可例外（不承担关键操作）；承担动作的文字必须满足。优先用 `min-height/min-width` + padding 或伪元素扩展；不得用 `scale()`。
- 为什么：`现状 UI-9`（`.link-button` 无 min-height；`.shell-search-clear` padding 2px 6px；`.sidebar-expand` 6px 8px；900px 查询只覆盖 4 类元素，36px 图标按钮仍低于 44）。
- 怎么算合规：390px 与 coarse pointer 下逐个测量；现有 `@media (max-width: 900px)` 块改为 `@media (max-width: 760px), (pointer: coarse)` 并覆盖所有可交互元素；`Dismiss` / `Try again` / 面包屑均达标。
- 反例：`padding: 2px 6px` 的清除按钮；36px 图标按钮；只有 `:hover` 才变大的热区。
- 依据：现状 UI-9；`styles.css:248-260, 877-890, 2451-2469, 3095-3097`；[36] 官方明示（48dp）。

**UI-R-115 · 信息与操作不得依赖 hover**

- 规则：任何状态信息、元信息、操作都不得只在 `:hover` 下出现或被读到；`:hover` 样式必须有 `:focus-visible` 等价；`title` 只能作补充（`UI-R-103`）；触屏常显入口（图标按钮/溢出菜单）必须存在；桌面允许 hover 提亮但默认状态也必须可读（对比度 ≥3:1）。
- 为什么：`现状 UI-5`（删除 `×` 常显 0.55 且 `:hover` 才恢复）；`现状 UI-7`（元信息只在 title）；`UX §6.3 A6`。
- 怎么算合规：关闭鼠标/触屏下所有操作与信息仍在；`grep -n ':hover' styles.css` 的每个选择器都有对应 `:focus-visible` 或默认可见；无 `display:none` + hover 显示的操作。
- 反例：只在行 hover 时显示 `Edit`/`Delete`；把状态说明放 `title`。
- 依据：现状 UI-5、UI-7；`styles.css:2933-2942`；`UX §6.3 A6`。

**UI-R-116 · 输入字号 ≥16px 防缩放；不禁用缩放**

- 规则：保留 `@media (max-width: 900px)` 的 `input, select, textarea { font-size: 16px }`（`styles.css:2445-2449`）；`index.html` viewport 不得加 `maximum-scale=1` / `user-scalable=no`；新增表单控件同样遵守。
- 为什么：iOS Safari 对 <16px 输入框会自动放大页面（常见约束）；现状已设，规范锁定。
- 怎么算合规：`grep -rn 'font-size: 16px' styles.css` 仍在 900 媒体块；`index.html` 无 `user-scalable=no`。
- 反例：为了密度把输入框字号改 13px。
- 依据：现状 `styles.css:2445-2449`、`apps/web/index.html:5`。

**UI-R-117 · `prefers-reduced-motion` 覆盖所有动效**

- 规则：所有 `animation` / `transition`（spinner、脉冲、骨架屏、drawer/sheet 过渡、hover transition）在 `@media (prefers-reduced-motion: reduce)` 下关闭或缩减到不可见（`0.01ms` 或 `animation: none`）；状态与操作不依赖动效；新动效必须在该块内登记。
- 为什么：现状只有 1 个块（`styles.css:2995-3002`）且只覆盖列表运行图标；`UI-R-19` 已要求状态静态可判读。
- 怎么算合规：`grep -n 'animation:' styles.css` 每一处都有 reduced-motion 对应；模拟设置后无旋转/闪烁。
- 反例：骨架屏持续 shimmer；spinner 仍转。
- 依据：现状 `styles.css:2995-3002`；[13] 官方明示（状态可静态判读）；`UI-R-19`。

**UI-R-118 · 语义结构、语言与 landmark**

- 规则：每个页面必须有可访问的页面名：有 `h1` 的页面恰好一个（不得多个，不得跳级 `h1 → h2 → h3`）；**允许例外**——会话页在有 `conversationId` 时按 `UI-R-53` 不渲染 `Conversations` h1（`e2e/layout.spec.ts:492-498` 已约定 720px 无 `Conversations` h1），该页以可见标题（宽屏 `.conversation-head h2`、窄屏 `NarrowToolbar` 标题文本）+ `<main>` 的 landmark 承担页面名，不额外塞 `h1`。`<main>`（`AppShell` 已有 `shell-middle` 作 main，`AppShell.tsx:205`）、`<nav aria-label>`、`<aside aria-label>`（现有多处）保留；`<html lang="en">` 与 English-first UI 一致（`docs/PRD-*` 的产品语言约定）；**中文化待确认**（需求方中文、UI 英文现状），不得擅自改 `lang`。
- 为什么：`现状 UI-15`（导航与 h1 不一致本身就是语义/命名问题）；`apps/web/src/shell/AppShell.tsx:205`（`<main>`）；`apps/web/index.html:2`（`lang="en"`）；`UI-R-53`（会话页标题唯一归属）。
- 怎么算合规：逐页检查：有 h1 的页面恰好 1 个；会话页无 `Conversations` h1 且可见标题唯一；landmark 存在；`lang` 与文案语言一致；若要做中文界面，先出需求决策（`待确认`）。
- 反例：同一页两个 h1；`<div>` 冒充标题；在会话页额外塞一个 `<h1 className="sr-only">Conversations</h1>` 导致 720px 断言失败；把 `lang` 改成 `zh-CN` 但界面仍是英文。
- 依据：现状 `AppShell.tsx:205`、`index.html:2`、`ConversationPanel.tsx:126`；`docs/PRD-Agent-User-Questions-v0.5.md`（English-first 约定）；`e2e/layout.spec.ts:492-498`。

---

## 10. 逐页应用清单

> 路径相对仓库根目录。规则编号对应正文；「主要改造点」只写决策性改动，不逐条重述规则。
> 改造顺序建议：**Wave 0** 令牌 + `icons.tsx` + 共享组件（`IconButton`/`OverflowMenu`/`handoff`/`AgentStateRow`）→ **Wave 1** 外壳（`NarrowToolbar`/`ShellRail`/`AppShell`/`MoreMenu`）→ **Wave 2** 会话 + 项目/Agent/Inbox/Files → **Wave 3** 库页与编辑器 → **Wave 4** Settings/Context 与死样式清理。

### 10.1 外壳与共享层

| 文件 | 主要职责（现状） | 必须落地规则 | 主要改造点 |
|---|---|---|---|
| `apps/web/src/App.tsx` | 18 条内容路由 + 重定向（`App.tsx:31-61`） | `UI-R-1`、`UI-R-55`、`UI-R-118` | 路由标题与导航同源（`pageTitles` 或 `PageHeader` 注册）；其余路由不变 |
| `apps/web/src/main.tsx` | 挂载 + `QueryClient`（`retry: 1`，`main.tsx:12`） | `UI-R-8`、`UI-R-94` | 保持 `retry: 1`；错误由 `ErrorBanner` + `Try again` 承接 |
| `apps/web/src/components.tsx` | `PageHeader`、`ErrorBanner`、`InfoBanner`、`Loading`、`EmptyState`、`Field`、`Modal`、`AgentStatusBadge`、`ProjectStatusBadge`、`PassMethodLabel`（`components.tsx:53-219`） | `UI-R-31`、`UI-R-51`、`UI-R-52`、`UI-R-68`、`UI-R-69`、`UI-R-72`、`UI-R-73`、`UI-R-74`、`UI-R-75`、`UI-R-82`、`UI-R-110` | `PageHeader` 窄屏合并/`h1` 视觉隐藏；`Modal` 接入 `usePanelFocus` + `aria-labelledby` + 关闭按钮 `title`；`Loading` 加 spinner；`ErrorBanner` 加 `onRetry`；新增 `IconButton`/`IconLink`/`StatusIcon`/`CountBadge`；`EmptyState` 保持 |
| `apps/web/src/styles.css` | 全站样式（3,425 行）+ `:root` 22 个令牌 + 11 个 `@media` | `UI-R-33`、`UI-R-49`、`UI-R-51`、`UI-R-53`、`UI-R-58`、`UI-R-59`、`UI-R-60`、`UI-R-65`、`UI-R-66`、`UI-R-107`、`UI-R-108`、`UI-R-109`、`UI-R-114`、`UI-R-115`、`UI-R-116`、`UI-R-117` | 新增 `:root` 令牌（§5.4.2）；替换字面量；删 `page-actions > .button { flex: 1 1 auto }`；`.conversation-head` 只隐藏 `h2`；删 `opacity: .55`；补 `:focus-visible`；触屏热区覆盖所有可点元素；`prefers-reduced-motion` 扩覆盖；安全区；`z-index` 令牌化；删死样式 |
| `apps/web/src/hooks.ts` | 全部 query/mutation + `useMediaQuery`（`hooks.ts:459` 行） | `UI-R-8`、`UI-R-94` | 保持 query 状态暴露；为 `ErrorBanner` 提供 `refetch` |
| `apps/web/src/api.ts` | `fetch` 封装（58 行） | — | 保持不变 |
| `apps/web/src/types.ts` | `ProjectSummary` 等类型（`types.ts` 已有 `agents`/`runningAgents`/`failedAgents`） | `UI-R-10`、`UI-R-13`（数据来源） | 无破坏性改动；若 Inbox 需要 `failureReason` 走服务端变更（待确认） |
| `apps/web/src/markdown-content.tsx` | 助手 Markdown（表格包装） | `UI-R-62`、`UI-R-66` | 保持 `.markdown-table-wrap` 内部横向滚动 |
| `apps/web/src/project-links.ts` / `remark-project-links.ts` / `conversation-messages.tsx` | 链接化与消息文本 | `UI-R-66` | 保持；长链接 `overflow-wrap: anywhere` |
| `apps/web/src/agent-labels.ts` / `conversation-runtimes.ts` | runtime 名称映射 | — | 保持 |
| `apps/web/src/icons.tsx`（新建） | 全部图标组件 | `UI-R-32`、`UI-R-34`、`UI-R-44`、`UI-R-45`、`UI-R-105` | 按 §4.3 建全部 `XxxIcon`；迁移现有 5 个 SVG |
| `apps/web/src/OverflowMenu.tsx`（新建） | 行内/页头溢出菜单 | `UI-R-37`、`UI-R-38`、`UI-R-71`、`UI-R-112` | 新建组件（复用 `shell/focus.ts`） |
| `apps/web/src/handoff.tsx`（新建） | `QuestionCard`、`ApprovalCard`、`RetryPanel` | `UI-R-67`、`UI-R-77`、`UI-R-78`、`UI-R-83`…`UI-R-90` | 新建共享交接组件 |
| `apps/web/src/AgentStateRow.tsx`（新建） | `AgentStateRow` + `deriveUnblockedBy` / `deriveBlockedBy` / `deriveDownstreamCount` | `UI-R-9`、`UI-R-12`、`UI-R-20`、`UI-R-21`、`UI-R-23`、`UI-R-24`、`UI-R-79` | 新建行组件 + 纯函数；补单测 |
| `apps/web/src/shell/pageTitles.ts`（新建，可选） | 路由 → 页面标题映射 | `UI-R-55` | 或改为 `PageHeader` 向 shell 注册标题 |
| `apps/web/index.html` | viewport meta（`index.html:5`） | `UI-R-64`、`UI-R-116` | 加 `viewport-fit=cover`；不加 `user-scalable=no` |

### 10.2 Shell（`apps/web/src/shell/`）

| 文件 | 主要职责（现状） | 必须落地规则 | 主要改造点 |
|---|---|---|---|
| `apps/web/src/shell/AppShell.tsx` | 三栏骨架；断点→rail/工具栏/抽屉；overlay；Esc；新建/删除错误 | `UI-R-2`、`UI-R-26`、`UI-R-28`、`UI-R-50`、`UI-R-55`、`UI-R-58`、`UI-R-81` | 向 `NarrowToolbar` 传 `pageTitle` 与 `onNew`；非会话路由标题；保留 overlay/Esc/焦点 |
| `apps/web/src/shell/ShellRail.tsx` | 左会话栏 column/drawer；折叠 rail；搜索；More | `UI-R-31`、`UI-R-35`、`UI-R-36`、`UI-R-42`、`UI-R-47`、`UI-R-69` | `⋯ More` 文字按钮 → `IconButton`（`MoreDotsIcon`，`aria-label="More"`，badge 保留）；`+` → `PlusIcon`；`›`/`‹` → `Chevron*Icon`；`◈` 品牌保留但设 `aria-hidden` |
| `apps/web/src/shell/NarrowToolbar.tsx` | 窄屏 sticky 顶栏（3 图标 + 居中标题） | `UI-R-26`、`UI-R-31`、`UI-R-32`、`UI-R-33`、`UI-R-34`、`UI-R-54`、`UI-R-55`、`UI-R-58`、`UI-R-81`、`UI-R-119`、`UI-R-121` | 新增 `New conversation` 触发器（`PlusIcon`）与 `pageTitle`；图标 20px；安全区 padding；保持 3 个既有 `aria-label` 与 title 拼接；**同步** `narrow-toolbar.test.tsx` |
| `apps/web/src/shell/ShellDrawer.tsx` | 窄屏左右覆盖抽屉（已用 `usePanelFocus`） | `UI-R-72`、`UI-R-110` | 基本保持；确保 scrim 可访问名保留 |
| `apps/web/src/shell/MoreMenu.tsx` | More 面板：三组 10 项 + Filter + Reset layout | `UI-R-38`、`UI-R-98`、`UI-R-106`、`UI-R-112`、`UI-R-121` | footer 增快捷键 `details`/`kbd`（**不加 `<a href>`**）；可给导航项加图标（不改 href 顺序/分组）；保留 `role=dialog`/窄屏 `aria-modal`；面板最大高度加高到一次展示全部 10 项 + 工作区切换（`e2e/layout.spec.ts` 新增无内部滚动断言） |
| `apps/web/src/shell/moreNav.ts` | 10 个目的地 / 3 组 | `UI-R-55`、`UI-R-98` | 保持 3 组 10 项与顺序；label 作为唯一短名 |
| `apps/web/src/shell/toolbarIcons.tsx` | 3 个 16×16 图标 | `UI-R-44`、`UI-R-45` | 定义移入 `icons.tsx`，本文件 re-export（过渡），最终删除 |
| `apps/web/src/shell/focus.ts` | `usePanelFocus` / `useOutsidePointerClose` | `UI-R-110`、`UI-R-111` | 保持；供 `Modal`/`OverflowMenu` 复用 |
| `apps/web/src/shell/useLayoutPreferences.ts` | 断点 `760`/`1179` 唯一 JS 来源 | `UI-R-49`、`UI-R-50`、`UI-R-61` | 保持；如需密度偏好，新增 `data-density` 与持久化键（同步 `layout-storage.test.ts`） |
| `apps/web/src/shell/layoutStorage.ts` | localStorage 键与 0/1 | —（若新增键：`UI-R-61`） | 保持现有两个键与测试 |
| `apps/web/src/shell/useShellShortcuts.ts` | Ctrl/Cmd+K/B/\ | `UI-R-98`、`UI-R-99` | 保持行为；快捷键清单在界面展示（`UI-R-98`） |
| `apps/web/src/shell/ConversationSearch.tsx` | 会话搜索输入 + `×` 清除 | `UI-R-46`、`UI-R-69`、`UI-R-114` | 清除按钮改 `IconButton`（`CloseIcon`，`aria-label="Clear search"`，`title`）；44 热区 |
| `apps/web/src/shell/outletContext.ts` | `startNewConversation` / `creatingNew` | `UI-R-55` | 可选：增加 `pageTitle` / `setPageTitle` |

### 10.3 会话（`apps/web/src/pages/conversations/`）

| 文件 | 主要职责（现状） | 必须落地规则 | 主要改造点 |
|---|---|---|---|
| `apps/web/src/pages/conversations/ConversationsPage.tsx` | 会话页壳：`PageHeader` + `ConversationPanel` | `UI-R-53`、`UI-R-55`、`UI-R-56`、`UI-R-118` | 选中会话时移除 `PageHeader "Conversations"`（任何断点）；空态由 `EmptyState` 承担；同步 e2e（§10.7） |
| `apps/web/src/pages/conversations/ConversationPanel.tsx` | 会话标题/元信息、消息、推荐卡、composer | `UI-R-4`、`UI-R-31`、`UI-R-53`、`UI-R-54`、`UI-R-57`、`UI-R-58`、`UI-R-68`、`UI-R-69`、`UI-R-74`、`UI-R-100`、`UI-R-102` | `.conversation-head` 窄屏保留 `.meta` 行；`Send`/`Stop` 改 icon（`aria-label` 保持 `Send`/`Stop`）；触屏隐藏 `⌘/Ctrl + Enter` 提示；空态加示例；`Files`/`Loading` 走新组件 |
| `apps/web/src/pages/conversations/ConversationMessages.tsx` | 消息列表、自动滚底、`Assistant is working…` | `UI-R-76`、`UI-R-113` | 使用 `RunningIndicator`；保留 `aria-live="polite"` 与 `role=status` |
| `apps/web/src/pages/conversations/ConversationList.tsx` | 会话列表：新建、分组、运行徽标、删除确认 | `UI-R-2`、`UI-R-10`、`UI-R-24`、`UI-R-25`、`UI-R-31`、`UI-R-35`、`UI-R-42`、`UI-R-47`、`UI-R-69`、`UI-R-74`、`UI-R-114`、`UI-R-119`、`UI-R-121` | `New conversation` 图标化（保留可访问名）；新增可见运行摘要行；删除进 `OverflowMenu`（不再用 `×` 常显）；空态改 `EmptyState`；`Loading` 升级 |
| `apps/web/src/pages/conversations/ConversationSidebar.tsx` | 右侧栏容器（折叠/展开/覆盖关闭） | `UI-R-36`、`UI-R-69`、`UI-R-114` | 展开与收起统一 `.icon-button` + Chevron + `title`；关闭按钮补 `title`；热区 44 |
| `apps/web/src/pages/conversations/ConversationTabPanel.tsx` | 右侧栏：关联项目列表 | `UI-R-13`、`UI-R-73`、`UI-R-74`、`UI-R-101` | `ProjectStatusBadge` + `N waiting` / `M failed`；空态 `EmptyState`；保留加载/错误 |
| `apps/web/src/pages/conversations/ConversationRunningIcons.tsx` | 2 个 11px 运行态 SVG | `UI-R-15`、`UI-R-44`、`UI-R-45` | 迁入 `icons.tsx` 作 `StatusIcon` 一部分；保留 `role=img` 徽标结构（测试锁） |
| `apps/web/src/pages/conversations/RecommendationCard.tsx` | 推荐候选卡（Use / Dismiss / New workflow） | `UI-R-47`、`UI-R-68`、`UI-R-102` | 压到 1 primary + 1 次操作 + 1 文字链接（或溢出）；不改变行为 |
| `apps/web/src/pages/conversations/conversationProjects.ts` | 关联项目行、running 计算、徽标文案 | `UI-R-10`、`UI-R-13` | 扩展返回可见摘要（项目名 + 计数）；纯函数测试补 |
| `apps/web/src/pages/conversations/conversationSearch.ts` | 搜索过滤、按天分组 | — | 保持（测试锁） |
| `apps/web/src/pages/conversations/componentMeta.ts` | `targetKindLabel` | — | 保持 |

### 10.4 项目 / Agent / Inbox / Files

| 文件 | 主要职责（现状） | 必须落地规则 | 主要改造点 |
|---|---|---|---|
| `apps/web/src/pages/ProjectsPage.tsx` | 项目列表卡片：新建、暂停/恢复、Open/Files | `UI-R-6`、`UI-R-40`、`UI-R-47`、`UI-R-56`、`UI-R-68`、`UI-R-73`、`UI-R-91`、`UI-R-94` | 卡片：`Open project` 主操作 + `Pause/Resume` 图标按钮 + `Files` 图标链接 + `⋯` 溢出；每卡显示 ≤3 个 Agent 状态 chip（`ProjectSummary.agents`）；`New project` 主 CTA 保留文字；`Round` 等徽标统一 |
| `apps/web/src/pages/ProjectPage.tsx` | 项目详情：页头动作、状态卡、Workflow 画布、Agents、Activity、删除确认 | `UI-R-6`、`UI-R-7`、`UI-R-11`、`UI-R-12`、`UI-R-20`、`UI-R-22`、`UI-R-23`、`UI-R-24`、`UI-R-27`、`UI-R-40`、`UI-R-41`、`UI-R-42`、`UI-R-56`、`UI-R-63`、`UI-R-68`、`UI-R-73`、`UI-R-78`、`UI-R-89`、`UI-R-90`、`UI-R-91`、`UI-R-92`、`UI-R-94`、`UI-R-96`、`UI-R-114` | 页头：1 主操作（`Start/Resume` 文字）+ `Files`/`Inbox` 图标链接 + `⋯`（`Delete project` 入菜单）；Agents 列表改 `AgentStateRow`（四段式 + `↑N`/`↓N` + `ApprovalCard`/`RetryPanel` 就地）；统计卡修 `Running / Failed` 标签含 `paused` 的错位（`UI-16`）→ 拆成 `Running / Paused / Failed` 或改标签；Activity 加 `View all`（20 条上限）；删除 Modal 接入焦点管理 |
| `apps/web/src/pages/AgentPage.tsx` | Agent 执行页：状态条、Owner actions、提问、统计、自动化、IO、评论、State/Coordinator/Review、Retry 弹窗 | `UI-R-5`、`UI-R-9`、`UI-R-12`、`UI-R-20`、`UI-R-21`、`UI-R-24`、`UI-R-27`、`UI-R-31`、`UI-R-40`、`UI-R-68`、`UI-R-77`、`UI-R-78`、`UI-R-84`、`UI-R-85`、`UI-R-89`、`UI-R-90`、`UI-R-91`、`UI-R-92`、`UI-R-93`、`UI-R-94`、`UI-R-97`、`UI-R-114`、`UI-R-120` | `statusBanner()` 增 `paused` 分支 + `Resume project`；`QuestionCard`/`ApprovalCard` 替换内联块（保留文案）；`Files` 改 `IconLink`；Retry 后果说明常显；`ErrorBanner` 传 `onDismiss`/`onRetry`；**保持** `agent-detail-layout`/`340px`/卡片归属（`agent-page.test.tsx` 源码断言） |
| `apps/web/src/pages/InboxPage.tsx` | Inbox 按项目分组；仅问题类可内嵌回答 | `UI-R-16`、`UI-R-28`、`UI-R-68`、`UI-R-77`、`UI-R-78`、`UI-R-84`、`UI-R-85`、`UI-R-86`、`UI-R-87`、`UI-R-88`、`UI-R-89`、`UI-R-90`、`UI-R-92`、`UI-R-94`、`UI-R-96`、`UI-R-97`、`UI-R-101`、`UI-R-112` | 四类条目就地可完成（`ApprovalCard`/`QuestionCard`/`RetryPanel`）；每条目：kind pill + 等待原因 + `RoundBadge` + 唯一主操作 + `Open agent`；标题区加 `N waiting`；排序按 `UI-R-16`；空态 `EmptyState` |
| `apps/web/src/pages/FilesPage.tsx` | 文件树 + 面包屑 + 上传/新建 + 编辑器 + 保存 | `UI-R-31`、`UI-R-40`、`UI-R-46`、`UI-R-62`、`UI-R-63`、`UI-R-66`、`UI-R-68`、`UI-R-69`、`UI-R-74`、`UI-R-75`、`UI-R-94`、`UI-R-97`、`UI-R-114` | 面包屑 `.link-button` 补 44 热区（或改图标按钮）；`Downloads` 下载改 icon link；目录 `▸` → Chevron；空态 `EmptyState`；错误加 `Try again`；文件树在窄屏内部滚动 |

### 10.5 库页 / 编辑器 / 系统页

| 文件 | 主要职责（现状） | 必须落地规则 | 主要改造点 |
|---|---|---|---|
| `apps/web/src/pages/AgentsPage.tsx` | Agent Library 列表（新建/编辑/复制/删除） | `UI-R-40`、`UI-R-41`、`UI-R-42`、`UI-R-47`、`UI-R-55`、`UI-R-68`、`UI-R-74`、`UI-R-101`、`UI-R-114`、`UI-R-121` | h1 `Agent Library` → `Agents`；卡片：`Edit agent`（文字链接）为主操作 + `⋯`（`Duplicate`/`Delete`）；`New agent` 主 CTA 保留；空态加 CTA |
| `apps/web/src/pages/WorkflowsPage.tsx` | Workflow Library 列表 | 同上 + `UI-R-55` | h1 → `Workflows`；卡片动作同上；**同步** `e2e/workflow.spec.ts:158`（`Duplicate` 改为开菜单后点击） |
| `apps/web/src/pages/BlueprintsPage.tsx` | Blueprints 列表 | 同 `AgentsPage` 行 | 卡片动作同上；`New blueprint` 保留 |
| `apps/web/src/pages/SkillsPage.tsx` | Skill Library（弹窗编辑） | 同 `AgentsPage` 行 + `UI-R-55` | h1 → `Skills`；卡片动作同上；编辑弹窗接焦点管理 |
| `apps/web/src/pages/McpPage.tsx` | MCP servers（弹窗编辑/探测） | 同 `AgentsPage` 行 + `UI-R-55` | h1 → `MCP`（同步 `e2e/layout.spec.ts:100`，见 §10.7）；卡片动作同上 |
| `apps/web/src/pages/WorkersPage.tsx` | Worker presets + registered workers | `UI-R-40`、`UI-R-42`、`UI-R-47`、`UI-R-52`、`UI-R-55`、`UI-R-68`、`UI-R-74`、`UI-R-101` | 两句长 subtitle 拆为 1 句 + `InfoBanner`/帮助；卡片动作 `Edit` + `⋯`（`Remove` 确认） |
| `apps/web/src/pages/BlueprintEditorPage.tsx` | Blueprint 编辑器（Definition、ReactFlow、Segments/Connections、选中 Agent） | `UI-R-40`、`UI-R-42`、`UI-R-47`、`UI-R-68`、`UI-R-74`、`UI-R-114`、`UI-R-121` | 页头：`Save blueprint` primary + 次要（Auto layout 等）进溢出或保留 1 个；画布窄屏纵向；`button small` 收敛为图标/菜单；空态/错误组件统一 |
| `apps/web/src/pages/WorkflowEditorPage.tsx` | Workflow 编辑器（配置表单、Validation、画布、Agents 侧栏、Add agent 弹窗） | `UI-R-40`、`UI-R-42`、`UI-R-47`、`UI-R-68`、`UI-R-74`、`UI-R-114`、`UI-R-121` | 页头 `Save workflow` primary + `Add agent` / Auto layout 按 `UI-R-47` 收敛；`flow-mobile-actions` 与画布保持；modal 焦点 |
| `apps/web/src/pages/AgentEditorPage.tsx` | Agent 编辑页（复用 `agent-files-editor`、`worker-editor`） | `UI-R-40`、`UI-R-55`、`UI-R-68`、`UI-R-94`、`UI-R-114` | 页头 `Save agent` primary；表单控件热区；错误/成功反馈统一 |
| `apps/web/src/pages/ContextPage.tsx` | 实例 prompt、可访问路径、应用数据目录 | `UI-R-42`、`UI-R-47`、`UI-R-68`、`UI-R-94`、`UI-R-114` | 每表单组 1 个 primary；删除路径 → `⋯`/确认；`Save` 成功 banner 统一（现有 `banner success` 作为范式） |
| `apps/web/src/pages/SettingsPage.tsx` | Provider 凭据、Assistant 默认值、AI 并发、环境变量、系统信息（4 组 Save） | `UI-R-47`、`UI-R-52`、`UI-R-68`、`UI-R-94`、`UI-R-114` | 每组 ≤1 primary（不同表单组允许各自 primary，但组内唯一）；长说明移 `InfoBanner`；保存反馈统一；触屏热区 |
| `apps/web/src/agent-files-editor.tsx` | Agent 输入/输出/字符串参数编辑（3 个 `icon-button` 移除） | `UI-R-33`、`UI-R-35`、`UI-R-43`、`UI-R-69`、`UI-R-114` | 3 个 `icon-button` 补 `title`（现状 `agent-files-editor.tsx:143,180,240` 无 `title`）；`×` → `TrashIcon`/`CloseIcon`；44 热区 |
| `apps/web/src/worker-editor.tsx` | Agent 自动化/worker/runtime/model/超时编辑 | `UI-R-68`、`UI-R-114` | 表单控件热区/令牌化；无文案改名 |
| `apps/web/src/mcp-binding-editor.tsx` | MCP 绑定与工具探测 | `UI-R-47`、`UI-R-68`、`UI-R-114` | `.link-button`（`mcp-binding-editor.tsx:141`）补 44 热区；`button small` 保持表单内 |

### 10.6 新增文件与合并顺序（最小改动路径）

| 顺序 | 文件 | 说明 |
|---|---|---|
| 1 | `apps/web/src/icons.tsx` | 先建图标模块与 `XxxIcon`；`shell/toolbarIcons.tsx` 与 `pages/conversations/ConversationRunningIcons.tsx` 改为 re-export；不删旧文件 |
| 2 | `apps/web/src/components.tsx` | 新增 `IconButton`/`IconLink`/`StatusIcon`/`CountBadge`；升级 `Loading`/`ErrorBanner`/`Modal`；`PageHeader` 窄屏逻辑 |
| 3 | `apps/web/src/OverflowMenu.tsx` | 菜单组件 + 键盘/焦点（复用 `shell/focus.ts`） |
| 4 | `apps/web/src/AgentStateRow.tsx` | 行组件 + `deriveUnblockedBy` 等纯函数；先做单测 |
| 5 | `apps/web/src/handoff.tsx` | `QuestionCard`/`ApprovalCard`/`RetryPanel` |
| 6 | `apps/web/src/styles.css` | 令牌、字面量替换、焦点、热区、reduced-motion、safe-area、删死样式 |
| 7 | 页面改造 | 按 §10.1–§10.5 的 Wave 顺序 |

### 10.7 测试契约同步（UI-R-119 … UI-R-122）

| 测试文件 | 现状锁住的约定 | 影响的规则 | 必须的同步动作 |
|---|---|---|---|
| `apps/web/test/narrow-toolbar.test.tsx` | 3 个 `aria-label`（`Conversation list`/`Sidebar`/`More`）且按钮无文字；**恰好 3 个 `<svg`**；`.shell-toolbar-title` 的 `title` 与文本；无会话时标题槽为空；`InboxCount` 嵌在 More 的 `aria-describedby` 与 `.shell-toolbar-count`；`showRight=false` 无 `Sidebar` | `UI-R-26`、`UI-R-54`、`UI-R-55`、`UI-R-81` | 新增 `New conversation` 触发后，`<svg` 断言从 3 → 4；新增 `pageTitle`（非会话路由）断言；保留 title 拼接与 `showRight` 断言 |
| `apps/web/test/more-menu.test.tsx` | 无 `Recent`；三组 `Workspace`/`Library`/`System`；**10 个 href 严格顺序** | `UI-R-55`、`UI-R-98`、`UI-R-106` | 不改 href 顺序/数量；快捷键帮助用 `details`/`button`（不得新增 `<a href>`）；若导航 label 改动需同步（本规范保持导航短名不变） |
| `apps/web/test/layout-storage.test.ts` | 两个 localStorage 键名与 `0`/`1` 格式；无 `more.recent` | `UI-R-61` | 若新增密度偏好持久化键，同步本测试；否则不动 |
| `apps/web/test/shell-shortcuts.test.ts` | Ctrl/Cmd+K/B/\ 行为；Alt/无修饰/可编辑目标返回 null | `UI-R-98`、`UI-R-99` | 保持行为；新增快捷键必须补用例 |
| `apps/web/test/agent-page.test.tsx` | 读 `styles.css` 源：无 `.agent-layout`、必须匹配 `.agent-detail-layout { … grid-template-columns: minmax(0, 1fr) 340px`；`Owner actions`/`Automation`/`Inputs & outputs`/`Comments` 在 main，`State`/`Review record` 在 side；4 个 stat 卡；`Approve` 按钮文案与禁用提示；`Retry from this agent…` 文案 | `UI-R-51`、`UI-R-72`、`UI-R-77`、`UI-R-78`、`UI-R-91`、`UI-R-120` | 样式改造时保持 `.agent-detail-layout` 与该 `grid-template-columns` 文本（或同步改测试正则）；新增 `paused` 状态条用例；`QuestionCard`/`ApprovalCard` 抽出后保持上述文案与结构断言 |
| `apps/web/test/conversation-list-running-projects.test.tsx` | 运行徽标必须 icon-only（1 SVG + 计数），`aria-label` 精确为 `2 related projects are running: A, B` 且 `title` 同文案；两类 running 不同 class；分组/非分组都有；错误静默 | `UI-R-10`、`UI-R-15`、`UI-R-119` | 保持徽标 icon-only 与精确文案；**新增**与徽标分开的可见摘要行测试（新断言，不改徽标） |
| `apps/web/test/conversation-projects.test.ts` / `conversation-search.test.ts` | 纯函数行为（排序/过滤/分组/徽标计算） | `UI-R-10` | 若 `conversationProjects.ts` 增摘要字段，补纯函数测试 |
| `apps/web/test/markdown-content.test.tsx` / `project-links.test.ts` | Markdown/表格/链接化 | `UI-R-62` | 保持 |
| `e2e/layout.spec.ts` | 三栏顺序；More 10 href/三组/aria-current/Esc 回焦/过滤/无 Recent/Reset layout；右侧栏仅会话路由/折叠持久化；720 抽屉互斥；390 工具栏 sticky/抽屉；720 More sheet 回焦；**720 工具栏 3 个空文本触发器各 1 svg、居中标题、无会话标题 heading、无 `Conversations` h1、消息区距工具栏 ≤32px**；搜索不请求；Inbox badge 行为；快捷键；Reset layout；长会话 composer；New conversation 失败 Dismiss；**`layout.spec.ts:59` 断言 1440 会话页 `Conversations` h1 count 1；`:100` 断言 `/mcp` 的 h1 `MCP servers`** | `UI-R-2`、`UI-R-26`、`UI-R-28`、`UI-R-53`、`UI-R-55`、`UI-R-58`、`UI-R-81`、`UI-R-98`、`UI-R-119`、`UI-R-121` | 保持既有断言语义；新增 `New conversation` 触发器不改变 720 的三按钮断言（`layout.spec.ts:470` 循环只用 3 个名字）；**必改**：`:59`（1440 会话页 `Conversations` h1 由 count 1 → 0，或改为断言 `.conversation-head h2`）；`:100`（`MCP servers` h1 → `MCP`，`UI-R-55`）；`:495`（720 下 `Conversations` h1 count 0）保持通过；`Dismiss` 名称保持 |
| `e2e/conversations.spec.ts` | 创建/重定向/推荐/Markdown/右侧栏 Projects/运行徽标精确 aria/打开会话落到最新消息/**390px 隐藏页头 h1 且 `.conversation-head h2` 可见并 clamp**/**1440px 页头可见 + `Conversations` h1 可见 + `.conversation-head h2` 可见**/390 与 720 composer 不被顶出、`Send` 可点 | `UI-R-53`、`UI-R-54`、`UI-R-57`、`UI-R-119`、`UI-R-121` | **必改**：390 用例改为断言 `.shell-toolbar-title` 显示会话标题 + `.conversation-head h2` 隐藏 + `.meta` 可见；1440 用例改为断言无 `Conversations` h1、`.conversation-head h2` 可见；`Send`/`Stop` 名称与 composer 用例保持 |
| `e2e/agent-page-layout.spec.ts` | 主/侧栏宽度关系（main ≥ side×1.5 且 >600px）；4 stat 卡；`Owner actions` 在 not_run 隐藏；900/720 单列无横向滚动 | `UI-R-51`、`UI-R-78`、`UI-R-91` | 保持布局断言；新增 `paused` 状态条与 `Resume project` 用例 |
| `e2e/workflow.spec.ts` | 用文字定位：`New project`、`Create project`、`Start project`、`Files`、`New text file`、`Create file`、`Submit`、`Approve`、`Retry from this agent…`、`Retry`、`Cancel`、`Duplicate`、`Duplicate workflow`、`Save workflow`、`Add agent`、`Done`；`Workflow Library` h1；`Edit agent` link | `UI-R-41`、`UI-R-55`、`UI-R-78`、`UI-R-89`、`UI-R-97`、`UI-R-119`、`UI-R-121` | **必改**：`Workflow Library` h1 → `Workflows`；`Duplicate` 卡片动作改为「打开 `⋯` 菜单 → 点 `Duplicate`」；`Files` 保持可访问名（icon link 仍 `getByRole('link', { name: 'Files' })`）；其余文字按钮（红线动作）保持原名 |

### 10.8 规则

**UI-R-119 · 可访问名即 e2e 契约：图标化必须保留或同步更新**

- 规则：图标化改造前，先 `grep` 现有测试里 `getByRole` / `getByLabel` 使用的名称（`New conversation`、`Send`、`Stop`、`Files`、`Dismiss`、`Reset layout`、`More`、`Conversation list`、`Sidebar`、`Start project`、`Approve`、`Reject`、`Retry from this agent…`、`Submit`、`Duplicate`、`Edit agent` 等）；改造后必须保留同名可访问名，或同步更新测试并在 PR 说明理由。不得只改 `aria-label` 让测试红。
- 为什么：审计 §6.3（绝大多数 e2e 用 `getByRole('button', { name })` 定位；图标化必须保留可访问名）；`e2e/layout.spec.ts:222,717`、`e2e/conversations.spec.ts:98,515`、`e2e/workflow.spec.ts:32,35,54,158` 等。
- 怎么算合规：`pnpm` 测试全绿；PR 列出「保留的名字」与「更新的测试」；没有因为图标化丢失可访问名。
- 反例：把 `Send` 改成 `aria-label="arrow up"`；把 `New conversation` 图标无名称。
- 依据：审计 §6.3；`apps/web/test/narrow-toolbar.test.tsx`、`e2e/*.spec.ts`。

**UI-R-120 · 同步 `styles.css` 源码级断言**

- 规则：`apps/web/test/agent-page.test.tsx:155-166` 直接读 `styles.css` 文本，要求 `.agent-detail-layout { … grid-template-columns: minmax(0, 1fr) 340px }` 且不得出现 `.agent-layout`。改造样式时必须保持该选择器/声明文本，或同一 PR 更新该断言。任何对 `styles.css` 的重构都要先跑这条单测。
- 为什么：审计 §6.1（CSS 源码级断言）；`apps/web/test/agent-page.test.tsx:158-166`。
- 怎么算合规：改动样式后该测试通过（或同步更新并说明）；无 `.agent-layout`。
- 反例：把 grid 改成 CSS 变量/新类名而不更新测试 → 单测红。
- 依据：审计 §6.1；`apps/web/test/agent-page.test.tsx`。

**UI-R-121 · 外壳测试同步清单（改动前置条件）**

- 规则：涉及 `NarrowToolbar`、`ShellRail`、`MoreMenu`、`ConversationsPage` 标题、`ConversationList` 运行徽标、`layoutStorage`、`useShellShortcuts`、`AgentPage` 布局的改造，必须同步对应测试（§10.7 表）；一个 PR 里「改行为」与「改断言」同进同出。
- 为什么：审计 §6.2/§6.3（外壳与工具栏的等价约束分布在 4 个文件；`e2e/layout.spec.ts` 28 条用例，`e2e/conversations.spec.ts` 676 行）。
- 怎么算合规：PR 的测试变更与 §10.7 列出的文件一一对应；没有新增 Skip/注释掉断言。
- 反例：删掉一条 e2e 断言来「通过」；把 `aria-label` 改成另一个名字但不改测试。
- 依据：审计 §6；§10.7 表。

**UI-R-122 · 死样式与新增 class 核对**

- 规则：`styles.css` 中未被任何 TSX 引用的类（如 `component-*`、`context-agent-*`、`agent-sidebar`、`agent-session*` 等 30+ 个，审计 §4.8/UI-18）在改造完成后删除；新增 class 必须随 TSX 引用一起提交；`grep` 判断时排除动态拼接（`status-${...}`、`flow-${...}`、`agent-message-${...}`、`kind-${...}`）。
- 为什么：`现状 UI-18`（未引用样式增加改造误判）；`现状 UI-13`（同一语义多写法）。
- 怎么算合规：`grep -rl '<class>' apps/web/src --include='*.tsx'` 对每个删除清单为 0；新增 class 的 TSX 引用存在；单测/e2e 全绿。
- 反例：删掉仍被动态 class 使用的 `.status-*`；新增 `.foo-bar` 无引用。
- 依据：现状 UI-13、UI-18；审计 §4.8；`styles.css:2240-2320, 2808-2877, 3241-3377`。

---

## 11. 反模式清单与验收清单

### 11.1 反模式清单（审查时可直接对照）

| # | 反模式 | 为什么不成立 | 出处（现状 / 外部） | 规则 |
|---|---|---|---|---|
| AP-1 | 窄屏下用整行文字按钮承载高频动作 | 吃掉首屏且不可扫视；苹果/M3 都给了图标 + 无障碍名的等价做法 | `现状 UI-1`；[37][36] 官方明示 | `UI-R-29`、`UI-R-47`、`UI-R-58` |
| AP-2 | 同一屏出现 3 个以上同级文字按钮 | 主次不分、噪声、误触 | `现状 UI-1`、`UI-5`；`AgentsPage.tsx:146-176` | `UI-R-41`、`UI-R-47`、`UI-R-70` |
| AP-3 | 把「列表 / 更多 / 关闭 / 返回」写成文字按钮 | 业主原话痛点；标准符号已足够 | `现状 UI-1`、`UI-4`；[37] 官方明示 | `UI-R-29`、`UI-R-48` |
| AP-4 | 只在 hover 才出现的动作或信息 | 触屏没有 hover | `现状 UI-5`；[17][33]；`UX §6.3 A6` | `UI-R-39`、`UI-R-115` |
| AP-5 | `×` 同时表示删除、关闭、清除 | 语义冲突 | `现状 UI-4`（`ConversationList.tsx:149`、`components.tsx:199`） | `UI-R-35` |
| AP-6 | 只用颜色表达状态 | 色盲/灰度/截图不可判读 | [13] 官方明示；`UX §6.3 A2` | `UI-R-17`、`UI-R-107` |
| AP-7 | 把「第几轮 / phase / 等谁」全部塞进列表行 | 一行放不下 → 扫描失败 | [13] 官方明示；`UX §6.3 A11` | `UI-R-24`、`UI-R-25` |
| AP-8 | 审批/重试只存在于另一个页面 | 主对象上看不出「它在等你」 | `现状 UI-3`；[15] 官方明示 | `UI-R-86`、`UI-R-96` |
| AP-9 | 在对话里说「继续」就视为已批准 | 审批点必须唯一绑定等待者 | [15] 官方明示 | `UI-R-83` |
| AP-10 | 把「回答」与「批准」合成一个按钮 | 两件事、两种后果 | `现状`（`InboxPage.tsx:85`）；`UX §6.3 A9` | `UI-R-85` |
| AP-11 | 默认开启紧凑密度来「省空间」 | 会把命中区压到下限之下 | [36] 官方明示；`UX §6.3 A5` | `UI-R-61` |
| AP-12 | 在窄屏加底部 tab bar 承载 10 个目的地 | 溢出退化成 More 更难触达；`moreNav.ts` 有 10 项 | [38] 官方明示；`moreNav.ts:18-45` | `UI-R-50` |
| AP-13 | 徽标滥用（0 也显示；接口失败显示数字/错误） | 徽标只给关键信息；现有 e2e 约定 | [38] 官方明示；`e2e/layout.spec.ts:545-584` | `UI-R-28`、`UI-R-95` |
| AP-14 | 重试有多个入口（Retry / Rerun / Reopen / 再生成） | v0.9 已收敛为单一 manual retry | [44] 内部材料；`UX §6.3 A15` | `UI-R-89`、`UI-R-30` |
| AP-15 | 图标按钮缺 `aria-label` 或 `title` | 读屏与桌面 tooltip 都缺 | `现状 UI-4`（5/14 无 title） | `UI-R-31` |
| AP-16 | 图标按钮 36px、`.link-button` 无热区 | 触屏点不中 | `现状 UI-9` | `UI-R-33`、`UI-R-114` |
| AP-17 | 错误横幅无重试、不可关闭、自动消失 | 用户只能刷新整页 | `现状 UI-10` | `UI-R-75` |
| AP-18 | `Modal` 无焦点陷阱/初始焦点/回焦 | 键盘用户打开弹窗焦点仍在背景 | `现状 UI-8` | `UI-R-72`、`UI-R-110` |
| AP-19 | 关键元信息只放 `title`（元信息 / 状态 / 原因） | 触屏无 hover、键盘不可聚焦 | `现状 UI-7` | `UI-R-25`、`UI-R-54`、`UI-R-103` |
| AP-20 | 新增硬编码 hex / font-size / z-index | 令牌失效、改一处漏一处 | `现状 UI-13` | `UI-R-59`、`UI-R-60`、`UI-R-65` |
| AP-21 | 用 `aria-label` 描述图标形状（`three dots`） | 无障碍名要写动作不写形状 | [36] 官方明示 | `UI-R-31` |
| AP-22 | 在 `<a>` / `<Link>` 内嵌 `<button>`（行内溢出菜单塞进整行链接） | 非法嵌套交互元素、键盘顺序坏掉 | `ProjectPage.tsx:580-609` 现状结构 | `UI-R-79` |
| AP-23 | 空状态只用一行 `muted small` 文本 | 没有下一步、不统一 | `现状 UI-10`（`ConversationList.tsx:176-179` 等） | `UI-R-74`、`UI-R-101` |
| AP-24 | 用 `transform: scale()` 压缩 UI 或禁用页面缩放 | 命中区变小、可访问性破坏 | `现状 UI-9`、`UI-R-116` | `UI-R-61`、`UI-R-116` |
| AP-25 | 一次改前端让旧测试红着过夜 | 可访问名与几何是事实契约 | 审计 §6 | `UI-R-119`、`UI-R-121` |

### 11.2 验收清单（人工审查逐条打勾）

#### A. 结构与导航

- [ ] 六个生命周期阶段各有一等入口；宽屏 1 次点击、窄屏 ≤2 次可达（`UI-R-1`）
- [ ] 窄屏顶栏有 `New conversation`，1 次点击可创建并进入会话（`UI-R-2`）
- [ ] 窄屏顶栏标题显示当前页/会话标题；非会话路由不为空（`UI-R-26`、`UI-R-55`）
- [ ] 导航标签与页面 `h1`、工具栏标题同词表（`Agents`/`Workflows`/`Skills`/`MCP`）（`UI-R-55`）
- [ ] 会话页标题只出现一次：宽屏 `.conversation-head h2`、窄屏工具栏 `NarrowToolbar` 居中槽（`UI-R-53`）
- [ ] 无 `Conversations` 重复 h1；会话页 720px `heading` 断言仍为 0（`UI-R-53`、`UI-R-118`）
- [ ] 窄屏无 tab bar / 底部导航（`UI-R-50`）
- [ ] `Inbox` 计数四处一致，0 或接口失败不显示（`UI-R-28`）

#### B. 图标与动作

- [ ] `NarrowToolbar` 内无 `.button` 文字按钮（`grep` 为 0）（`UI-R-58`）
- [ ] 不用文字按钮表示 列表 / 更多 / 关闭 / 返回（`UI-R-29`、`UI-R-48`）
- [ ] 每个 `.icon-button` / `.icon-button` 链接同时有 `aria-label` 与 `title`；`aria-label` 写动作（`UI-R-31`）
- [ ] 图标全部来自 `apps/web/src/icons.tsx`；`<svg` 不再出现在页面（`UI-R-44`）
- [ ] 图标尺寸 14/16/20 三档；描边 1.6；`currentColor`（`UI-R-32`、`UI-R-45`）
- [ ] 触屏热区 ≥44×44；桌面图标 ≥28×28（含 `.link-button`、清除、面包屑、折叠）（`UI-R-33`、`UI-R-114`）
- [ ] `×` 只表示关闭；删除只用 `TrashIcon` 并有确认（`UI-R-35`、`UI-R-42`）
- [ ] 折叠/展开统一 `.icon-button` + chevron，有 `aria-expanded`/`aria-controls`（`UI-R-36`）
- [ ] 库卡片 ≤1 主操作 + `⋯` 溢出；菜单项 = 图标 + 文字；危险项置末（`UI-R-41`、`UI-R-37`）
- [ ] 溢出菜单键盘：方向键/Home/End/Esc 回焦/点击外部关闭（`UI-R-38`）
- [ ] 页头 ≤1 主操作 + 溢出；`Delete project` 在溢出菜单（`UI-R-40`）
- [ ] 红线 8 类动作仍是文字（`Approve`/`Reject`/`Retry`/`Delete`/`Edit`/`Submit` 等）（`UI-R-30`）
- [ ] 无法一眼辨认的新图标在首次出现页面带文字，或已通过 5 秒识别测试（`UI-R-104`、`UI-R-105`）
- [ ] 同一屏恰好 1 个 `.button.primary`（同表单组）；行内文字动作 ≤2（`UI-R-47`）
- [ ] 图标按钮五态（hover / focus-visible / disabled / loading）齐全（`UI-R-43`）

#### C. 多 Agent 可视性

- [ ] Agent 行四段式：谁（名称 + `R{n}`）/ 在干什么 / 卡在哪 / 谁能解（`UI-R-9`）
- [ ] 会话列表有可见运行摘要，不只 `title`/`aria-label`（`UI-R-10`）
- [ ] 项目页 Agents 列表有等待/失败原因 + `unblockedBy`（`UI-R-11`）
- [ ] 上下游计数 `↑N`/`↓N` 可展开、可键盘（`UI-R-12`、`UI-R-23`）
- [ ] 右侧栏项目行使用 `ProjectStatusBadge` + `N waiting` / `M failed`（`UI-R-13`）
- [ ] 状态展示来自共享 `StatusIcon`/`StatusBadge`，无页面自写（`UI-R-15`）
- [ ] 三通道可判读（灰度/色盲模拟 10 展示态两两可区分）（`UI-R-17`）
- [ ] 列表 `R{n}` 徽标 + `aria-label="Round n"`；详情仍有 `Round n` 文本（`UI-R-18`）
- [ ] 列表项四槽固定；文案变化不导致图标/徽标位移（`UI-R-24`、`UI-R-27`）
- [ ] 阻塞三要素（原因 + 谁能解 + 下一步）在列表层可见（`UI-R-20`、`UI-R-22`）
- [ ] 状态分组顺序「需要你」优先（`UI-R-16`）
- [ ] 无 `skipped` 假状态；`not_run` 不被标为 Skipped（`UI-R-14`）

#### D. 人机交接

- [ ] `review_due` / `agent_question` / `draft_ready` / `agent_failed` 四类 Inbox 条目都可就地完成主操作（`UI-R-86`）
- [ ] `QuestionCard` 与 `ApprovalCard` 在 Inbox 与 AgentPage 是同一组件（`UI-R-77`、`UI-R-78`）
- [ ] 回答 ≠ 批准：两个按钮、两张卡、提示文案在（`UI-R-85`）
- [ ] 审批带 `ifMatch: state.revision`；无「全局继续/批准」（`UI-R-83`）
- [ ] 审批卡三件套：原因 + 唯一主操作 + 后果/范围（`UI-R-84`）
- [ ] `Retry` 唯一入口、带 note、后果说明在入口旁可见、失败原因在旁（`UI-R-89`、`UI-R-90`）
- [ ] `paused` 在 AgentPage 有解释 + `Resume project`（`UI-R-91`）
- [ ] 不可逆动作确认层：对象名 + 后果 + Cancel 初始焦点 + danger 确认（`UI-R-92`）
- [ ] Inbox 每条有等待原因句（`Waiting on: owner — …`）与 `RoundBadge`（`UI-R-87`、`UI-R-88`）
- [ ] 所有 mutation 有 pending / error / success 反馈；错误可 `Try again` 或 `Dismiss`（`UI-R-94`、`UI-R-75`）
- [ ] Inbox 条目可就地展开（不强制跳路由）；`Open agent` 仍可深读（`UI-R-96`）

#### E. 布局、密度与响应式

- [ ] 只有 760 / 1179 布局断点 + 受控 900 用途；720/1100 已退役（`UI-R-49`）
- [ ] 窄屏页头不铺满按钮；`page-actions > .button` flex 规则已删（`UI-R-51`）
- [ ] 副标题 ≤1 句/90 字符；长说明移出首屏（`UI-R-52`）
- [ ] 窄屏会话元信息可见或可聚焦展开（非仅 `title`）（`UI-R-54`）
- [ ] 390×844 首屏三问可答（标题、内容、唯一主操作/ composer）（`UI-R-56`）
- [ ] composer 常驻；触屏无 `⌘/Ctrl + Enter` 提示（`UI-R-57`）
- [ ] `:root` 有全部新令牌；页面无硬编码 hex/font-size/radius/z-index（`UI-R-59`、`UI-R-60`、`UI-R-65`）
- [ ] 默认舒适密度；compact 仅宽屏 opt-in（`UI-R-61`）
- [ ] 表格 `.responsive-table` / `.table-scroll`；无页面级横向滚动（`UI-R-62`、`UI-R-66`）
- [ ] Activity 等列表有上限 + `View all`（`UI-R-63`）
- [ ] `viewport-fit=cover` + safe-area 变量在用（`UI-R-64`）

#### F. 组件与无障碍

- [ ] 共享组件无第二份实现（`UI-R-67`）
- [ ] 卡片契约：无嵌套 card、每卡 ≤1 primary、`card-head` 有 `h2`（`UI-R-80`）
- [ ] `Button`/`IconButton`/`IconLink`/`ButtonGroup`/`OverflowMenu`/`StatusBadge`/`EmptyState`/`ErrorBanner`/`Loading`/`Modal` 按 §6.3 契约实现（`UI-R-68`…`UI-R-82`）
- [ ] `Modal` 接入 `usePanelFocus`、`aria-labelledby`、关闭回焦（`UI-R-72`、`UI-R-110`）
- [ ] 对比度：正文 ≥4.5:1；图标 ≥3:1；`--muted` 修复；删除 `×` 不再 opacity .55（`UI-R-107`、`UI-R-108`）
- [ ] 全部可交互元素有 `:focus-visible` 焦点环（`UI-R-109`）
- [ ] 键盘可完成全部动作；无正 tabindex；Esc 关弹层（`UI-R-111`）
- [ ] ARIA：`aria-expanded`/`aria-controls`/`aria-haspopup`/`aria-current`/`aria-busy`/`aria-modal` 用对（`UI-R-112`）
- [ ] `role=status`/`aria-live` 不逐行；错误 `role=alert`（`UI-R-113`）
- [ ] 触屏命中区 44×44 全部覆盖（`UI-R-114`）
- [ ] 无 hover-only 信息/操作（`UI-R-115`）
- [ ] 输入字号 ≥16px；viewport 不禁缩放（`UI-R-116`）
- [ ] reduced-motion 覆盖所有动画/过渡（`UI-R-117`）
- [ ] 语义：h1/landmark/`lang`；中文化未擅自改（`UI-R-118`）

#### G. 测试与纪律

- [ ] 图标化未丢失 e2e 可访问名，或已同步更新测试（`UI-R-119`）
- [ ] `agent-page.test.tsx` 的 `styles.css` 源码断言仍通过或已同步（`UI-R-120`）
- [ ] 外壳相关测试（§10.7 表）已同步：`narrow-toolbar`、`more-menu`、`layout.spec`、`conversations.spec`、`workflow.spec`（`UI-R-121`）
- [ ] 死样式已清理；新增 class 有 TSX 引用（`UI-R-122`）
- [ ] 未引入新 UI 框架/图标库；样式只在 `styles.css`（`0.6` 纪律 3）
- [ ] PR 描述列出落地的 `UI-R-x` 编号与触碰的测试文件（`0.6` 纪律 4）

### 11.3 静态验收命令（grep / 期望）

> 均在 `apps/web/src` 下执行（除特别注明）。基线数字来自 `artifacts/current-ui-audit.md` §3.1 / §4.8。

| 目标 | 命令 | 期望 |
|---|---|---|
| 图标只在图标模块 | `grep -rn '<svg' . --include='*.tsx' \| grep -v '^./icons.tsx'` | 空（`UI-R-44`） |
| 无文字「列表/更多/关闭/返回」 | `grep -rnE --include='*.tsx' '>(List\|More\|Close\|Back)<' .` | 空（`UI-R-48`） |
| 窄屏顶栏无文字按钮 | `grep -n 'className="button' shell/NarrowToolbar.tsx` | 空（`UI-R-58`） |
| 删掉 `⋯ More` 文本按钮 | `grep -rn --include='*.tsx' 'shell-more-button' .` | 空（`UI-R-35`） |
| 行内删除 `×` 常显修复 | `grep -n 'opacity: 0.55' styles.css` | 空（`UI-R-108`） |
| 页头按钮铺满取消 | `grep -n 'page-actions > .button' styles.css` | 空（`UI-R-51`） |
| `z-index` 只走令牌 | `grep -n 'z-index' styles.css` | 只有 `:root` 定义与 `var(--z-*)`（`UI-R-65`） |
| hex 只在 `:root` | `grep -oE '#[0-9a-fA-F]{3,8}' styles.css` 按行核对 | `:root` 之外白名单为空（`UI-R-60`） |
| 安全区已加 | `grep -c 'safe-area' styles.css`；`grep -n 'viewport-fit=cover' ../index.html` | `> 0`；命中 1（`UI-R-64`） |
| 溢出菜单普遍存在 | `grep -rn --include='*.tsx' 'aria-haspopup' . \| wc -l` | 明显大于基线 3（每个 `OverflowMenu` 至少 1）（`UI-R-37`） |
| 窄屏标记 | `grep -n 'touch-action\|pointer: coarse' styles.css` | 新规则存在（`UI-R-33`、`UI-R-114`） |
| 死样式 | 对每个待删 class：`grep -rl '<class>' . --include='*.tsx' \| wc -l` | 0 才可删（`UI-R-122`） |
| 图标按钮 `aria-label`+`title`（人工/脚本） | 逐个 `.icon-button` 开标签核对 | 100% 同时存在（`UI-R-31`） |
| 401/404 重试入口（人工） | 逐页触发 query 失败 | 每个 `ErrorBanner` 有 `Try again` 或 `Dismiss`（`UI-R-75`） |

> **不把总量当 KPI**：`<button>`、`.button` 的绝对数量不必机械下降（新增溢出菜单项会增加按钮数）。合格指标是：窄屏顶栏文字按钮 = 0；每屏 primary ≤1（同表单组）；库卡片可见动作 ≤2；每页有溢出菜单；每个 `.icon-button` 有 `aria-label` + `title`；触屏热区 ≥44。

### 11.4 逐 UI-x 验收对照

| 问题 | 验收动作（可执行） |
|---|---|
| UI-1 | 390×844 逐页截图：首屏见内容与主操作；`NarrowToolbar` 无 `.button`；页头 ≤1 行动作；库卡片 ≤2 可见动作 |
| UI-2 | 项目页 Agents 列表、Inbox、会话右侧栏截图：可见四段式、原因、`unblockedBy`、`↓N`；`ConversationList` 可见摘要 |
| UI-3 | Inbox 对 `review_due`/`agent_failed` 就地 `Approve`/`Retry` 成功；`ProjectPage` 的 `awaiting_review` 行内可审批 |
| UI-4 | 图标模块 grep；`×` 仅关闭；More 单一样式；所有 `.icon-button` 有 `title` |
| UI-5 | 页头/卡片只有 1 主操作 + `⋯`；默认视图无 `Delete`；删除走确认层；源码无 `opacity: .55` |
| UI-6 | 1440 会话页只有一个可见标题；无 `Conversations` h1 |
| UI-7 | 390 会话页可读到 runtime/model/created（可见或可聚焦触发）；不存在「只有 title 才有」的信息 |
| UI-8 | 打开任一 `Modal`：焦点在弹窗内、Tab 不逃逸、Esc 关闭后回焦触发按钮 |
| UI-9 | 触屏下逐元素测热区 ≥44；`Dismiss`/清除/面包屑/折叠均达标；删除图标对比度 ≥3:1 |
| UI-10 | 断网/500 时每个 query 有 `ErrorBanner` + `Try again`；`Loading` 有 spinner；空态统一 `EmptyState` |
| UI-11 | 窄屏 1 步新建会话；窄屏 `Inbox` 从 `More` 面板 1 步（`More` 已在顶栏）；非会话路由顶栏有标题 |
| UI-12 | 进入 paused Agent：显示 Paused 原因 + `Resume project` 可点成功 |
| UI-13 | `grep` 表（§11.3）；`:root` 新增令牌齐备 |
| UI-14 | 更新 `e2e/conversations.spec.ts:572-627`；`layout.spec.ts:458-499` 仍通过 |
| UI-15 | `moreNav` label == 页面 h1（单测） |
| UI-16 | `ProjectPage` 统计卡不再写「Running / Failed」却含 paused；标签与值一致 |
| UI-17 | 重算对比度：`--muted` on `--bg` ≥4.5；删除图标 ≥3 |
| UI-18 | Modal 关闭有 `title`；快捷键在 More 面板可见；死样式清除 |

---

## 12. 参考来源

### 12.1 外部来源（本文实际引用）

> 证据等级只使用 `artifacts/sources.md` 的口径：**官方明示**（官方页面/文档写下的规则与功能）与**界面观察**（官方页面截图的 alt 文本或演示样机）；**本轮没有第三方观察**（`artifacts/sources.md` 文末「未获取 / 不可达清单」）。日期与发布方照录来源清单，未编造。

| 编号 | 标题 / 发布方 / 日期 | 类型 | 证据等级 | 本文主要使用处 |
|---|---|---|---|---|
| [1] | Introducing ChatGPT agent / OpenAI / 2025-07-17 | 官方公告 | 官方明示 | §0.3（P6/P7/P9/P11）；§2.1 |
| [2] | Introducing Codex / OpenAI / 2025-05-16 | 官方公告 | 官方明示 | §2.1（长任务、云端沙箱） |
| [3] | Codex 产品页 / OpenAI / 抓取 2026-12-31 | 官方产品页 | 官方明示 | §0.3（P11）；§3.1（并行） |
| [4] | Workspace agents for business / OpenAI / 2026 | 官方产品页 | 官方明示 | §0.3（P7 审批门） |
| [6] | Introducing canvas / OpenAI / 2024-10-03 | 官方公告（历史） | 官方明示 | §0.3（P13） |
| [9] | Claude Code on the web / Anthropic / 2025-10-20（2026-09-23 更新） | 官方公告 | 官方明示 | §0.3（P11） |
| [13] | Claude Code Docs — agent view / Anthropic / 抓取 2026-12-31 | 官方文档 | 官方明示 | §3（四层信息、状态字典、分组；§3.2 全表） |
| [14] | Claude Code Docs — on mobile / Anthropic / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P1/P9/P11）；§7.6（通知） |
| [15] | Claude Code Docs — Projects / Anthropic / 抓取 2026-12-31 | 官方文档 | 官方明示 | §1（UI-P-4/6）；§3.1/§3.4；§7.2/§7.6 |
| [16] | Claude Code Docs — permission modes / Anthropic / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P7/P8/P20）；§4.2；§7.4 |
| [17] | Claude Code Docs — Desktop application / Anthropic / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P5/P13）；§4.5（hover-reveal 反例） |
| [19] | Claude Code Docs — artifacts / Anthropic / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P13） |
| [21] | Cursor Changelog / Cursor / 抓取 2026-12-31 | 官方 changelog | 官方明示 | §0.3（P7/P9/P16）；§1（UI-P-6）；§7.1 |
| [22] | Introducing Agent HQ / GitHub Blog / 2025-10-28 | 官方公告 | 官方明示 | §0.3（P8/P10/P19）；§8.2 |
| [23] | GitHub Copilot 产品页 / GitHub / 抓取 2026-12-31 | 官方产品页 | 界面观察（截图 alt） | §0.3（P11）；§8.2（示例提示） |
| [24] | Linear for Agents / Linear / 2026 | 官方产品页 | 官方明示 + 界面观察（演示样机） | §0.3（P14）；§8.2 |
| [25] | Linear Docs — Inbox / Linear / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P3/P4）；§7.6 |
| [26] | Linear Docs — Linear Agent / Linear / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P10）；§8.1 |
| [27] | Linear Docs — cloud coding agent / Linear / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P5/P13） |
| [28] | Linear Mobile / Linear / 抓取 2026-12-31 | 官方产品页 | 官方明示 | §0.3（P9）；§7.6（通知降噪） |
| [29] | Get started with Notion Agent / Notion / 抓取 2026-12-31 | 官方帮助中心 | 官方明示 | §0.3（P14）；§8.2/§8.3 |
| [31] | n8n Docs — Understand executions / n8n / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P20）；§5.5；§11.1 |
| [32] | Manus Docs — Parallel Tasks / Manus / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P7/P19/P20）；§7.1 |
| [33] | Manus Docs — Branch / Manus / 抓取 2026-12-31 | 官方文档 | 官方明示 | §0.3（P1/P5）；§4.5；§11.1 |
| [35] | Material 3 — Icon buttons: Overview / Google / 2025-05 更新 | 平台设计规范 | 官方明示 | §4.1/§4.3/§8.3（tooltip） |
| [36] | Material 3 — Icon buttons: Accessibility / Google / 抓取 2026-12-31 | 平台设计规范 | 官方明示 | §1（UI-P-7）；§4（aria-label、48dp、3:1、密度）；§9 |
| [37] | Apple HIG — Toolbars / Apple / 抓取 2026-12-31 | 平台设计规范 | 官方明示 | §1；§4.1/§4.2/§4.3（Back/Close、edit、主操作、溢出预先定义） |
| [38] | Apple HIG — Tab bars / Apple / 抓取 2026-12-31 | 平台设计规范 | 官方明示 | §0.3（P9）；§5.1（禁止 tab bar）；§7.6 |

### 12.2 项目现状依据（内部材料，不计入外部做法）

| 编号 / 路径 | 用途 |
|---|---|
| `artifacts/current-ui-audit.md`（UI-1…UI-18，基线 `main@31019b0`） | 所有「现状」陈述与证据路径 |
| [39] `apps/web/src/shell/NarrowToolbar.tsx` + `toolbarIcons.tsx` + `pages/conversations/ConversationRunningIcons.tsx` | 窄屏工具栏现状与图标计数 |
| [41] `apps/web/src/App.tsx` | 路由表与页面布局 |
| [42] `apps/web/src/styles.css` + `shell/useLayoutPreferences.ts` + 静态清点 | 断点、令牌、按钮计数、`:root` 现状 |
| [43] `docs/PRD-Agent-User-Questions-v0.5.md` | 提问 / 回答模型、phase、超时与 Stop agent |
| [44] `docs/PRD-Coordinator-Retry-v0.9.md` | 单一 manual retry、coordinator |
| [45] `README.md`（v0.11） | long-horizon 项目目标 |
| `packages/contracts/src/agent.ts` | `AgentStatus` / `AgentPhase` / `WaitingReason` / `FailureReason` / `AgentState` |
| `packages/contracts/src/project.ts` | `ProjectStatus` / `InboxItemKind` / `InboxItem` / `ProjectMeta` |
| `packages/contracts/src/workflow.ts` | `ProjectWorkflow.edges`（上下游派生依据） |
| `apps/web/src/types.ts` | `ProjectSummary.agents / runningAgents / failedAgents` |
| `apps/web/src/shell/moreNav.ts`、`MoreMenu.tsx`、`ShellDrawer.tsx`、`focus.ts`、`useShellShortcuts.ts`、`ConversationSearch.tsx`、`layoutStorage.ts` | 外壳现状与规则落点 |
| `apps/web/src/components.tsx`、`pages/**/*.tsx`、`styles.css` | 逐页清单一览（§10） |
| 测试：`apps/web/test/narrow-toolbar.test.tsx`、`more-menu.test.tsx`、`layout-storage.test.ts`、`shell-shortcuts.test.ts`、`agent-page.test.tsx`、`conversation-list-running-projects.test.tsx`、`conversation-projects.test.ts`、`conversation-search.test.ts`、`markdown-content.test.tsx`、`project-links.test.ts`；`e2e/layout.spec.ts`、`conversations.spec.ts`、`agent-page-layout.spec.ts`、`workflow.spec.ts` | 测试契约（§10.7） |

### 12.3 证据缺口与未核实项（不得当成事实）

- 外部：Cursor 官方文档不可达（重定向到 `docs.grok.com` 超时）；`developers.openai.com` / `platform.openai.com` 403；`docs.github.com` 超时；`docs.devin.ai` 超时（Devin 未纳入样本）；`w3.org` 403（WCAG 2.5.8 的 24px 下限未核实，本规范只引用 Material 3 的 48dp 与自定 44px）；应用商店截图不可得；**没有第三方观察**（搜索引擎不可用）。
- 现状：审计为静态只读，未在浏览器实测、未运行测试、未取得设计稿/Figma、未在真机核实软键盘/安全区、未做读屏实测、对比度由 sRGB 公式计算；UI-14 的冲突是静态推断（未取得失败输出）。
- 本规范内标 `建议（待验证）` 的假设：`R{n}` 徽标、`↓N` 上下游计数、`unblockedBy` 派生函数、44px 与 2 行 clamp、桌面 pointer 判定、5 秒图标识别测试、`--muted: #5b6b82` 的视觉观感、`safe-area` 真机效果、软键盘避让、密度偏好持久化。

### 12.4 待确认清单（需要需求方 / 上游决定）

1. `InboxItem` 是否需要服务端补充 `failure_reason` / `waiting_reason`（当前无字段，`project.ts:101-114`）——影响 Inbox 精确原因展示。
2. 项目页是否需要「返回来源会话」入口——当前 `ProjectMeta` 无反向字段；若需要，需 API 支持。
3. 中文界面 / i18n：当前 UI 全英文（`index.html lang="en"`），需求方为中文；是否本地化**待确认**，本规范不擅自改 `lang`、不新增中文文案键。
4. 帮助 / 文档外链的真实 URL（`UI-R-106`）；未确认前只做快捷键面板，不编造链接。
5. `unblockedBy` 的 `quota` 分支：当前无 quota 字段，保留位不展示。
6. `project → source conversation`、`project.agents` 列表的 `waiting` 计数是否由服务端提供，或继续由前端从 `agents` / `workflow.edges` 派生（本规范按前端派生写，建议后端补聚合字段以降低计算成本——**建议（待验证）**）。
7. 各页面 `e2e` 断言更新（§10.7）由谁改、何时改：建议与对应页面改动同一个 PR。
8. 死样式是否全部删除（`UI-R-122`）或保留一个版本兼容（如外部脚本仍在用未登记类）。

---

## 附录 A · 从现状到目标的速查卡（打印版）

| 场景 | 现在（基线） | 目标（本规范） |
|---|---|---|
| 窄屏顶栏 | 3 个图标 + 居中标题（**无新建**） | 4 个图标（含 `New conversation`）+ 居中标题（会话/页面） |
| 页头动作 | `ProjectPage` 4 个文字按钮；`AgentsPage` 每卡 3 个 | ≤1 主操作 + 图标链接 + `⋯` 溢出菜单 |
| 图标 | 5 个 SVG + 字符（`×` `‹` `›` `⋯`） | `icons.tsx` 统一图标 + 语义唯一 |
| 状态 | `status · Round N · phase` 文本 | 形状 + 颜色 + 文本 + `unblockedBy` + `⟂` 原因 |
| Inbox | 仅问题就地回答，其余跳转 | 4 类都可就地完成 |
| 重试 | 只在 `AgentPage` | 同组件在 Inbox / ProjectPage 复用，原因在旁 |
| 暂停 | 只有项目页有 Resume | AgentPage 有 Paused 状态条 + Resume |
| 测试 | 未跑（审计只读） | 设计变更与断言同 PR（§10.7） |

> 本规范没有修改任何代码或上游产物；所有外部引用编号均可在 `artifacts/sources.md` 核对；文中标注「本规范取值」「建议（待验证）」「待确认」的内容不得在后续文档中写成既成事实。
