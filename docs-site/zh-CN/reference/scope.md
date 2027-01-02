---
title: 适用范围与边界
source: docs/README-FULL.md#scope
---

# 适用范围与边界

这是 v0.11 的单 owner 产品：没有登录/账号、没有参与者/角色/评审人、没有多用户权限、没有实时协作、
没有产物版本/diff/回滚、没有 Run 层、没有 Office/PDF 生成，也没有提醒、升级或通知动作回传；外部
通知默认关闭，配置通道（如 QQ 邮箱）后发送单向提醒并带深链回到 Brook。MCP 支持 stdio 与 Streamable
HTTP 工具，凭证通过预置环境变量提供；交互式 OAuth、resource/prompt 模板与持久 MCP 连接池不在范围
内。Agent 会话没有持久的 turn/工具审计、没有强制审批 UI、没有会话重命名/删除。Agent/Workflow 库与
Blueprint 属于本地应用数据目录。worker 执行只在可信私网内支持，且 worker 没有鉴权；coordinator 的
UI 不得暴露到不可信网络。Blueprint 没有历史，也不支持嵌套：项目保留自己的已解析快照，复制 blueprint
是保留旧组合的方式。多人协作仍是未来能力，只在服务经验沉淀与执行闭环时进入路线图；project/agent id
与 Agent Runtime SPI 已为它预留。超长任务目标与缺失原语记录在准则 04；本 Scope 描述 v0.11 今天实际
实现的内容。
