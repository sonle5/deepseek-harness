# Agent Note: 对话范围的审批授权

Status: implemented

[English](2026-12-01-conversation-scoped-approval-grants.md) | 中文

## Problem

[审批 seam](../../archived/feature/2026-07-06-approval-seam.md) 只授权发起询问的那一个请求。Web 用户在只读会话中允许写入工作区后，每次相同的提权都会再次询问；而 Codex 提供在对话剩余时间内生效的回答。客户端卡片已经支持第三个操作，但 seam 没有能超出单次调用的回答。

## Decision

seam 新增一个应答者决定 `allowed-session`，并在 `ApprovalRequest` 上新增可选的 `grantKey`。授权键由请求方拥有：它指明后续请求必须重复的具体操作，才能复用该授权。不带授权键的请求只能允许一次，因此对它返回 `allowed-session` 会按 `allowed-once` 报告，且不授予任何内容。

调用方收到的 `ApprovalOutcome` 保持不变。服务把 `allowed-session` 映射为 `allowed-once`，因此任何请求方的 switch 或线路协议都不会新增取值。`approval/decided` 用可选的 `grant` 字段记录授权键：既记录在用户作答的请求上，也记录在之后由该授权放行的每个请求上。`approvalState` 投影保存已授权的键，因此恢复的会话仍保留授权。`never` 策略最先检查，仍会拒绝已授权的键；中止仍会取消请求。

请求方按最窄范围选择授权键：

- 沙箱提权使用 `sandbox-escalation:<tool>:<effective mode>-><requested mode>:<digest>`，由 bash、pwsh、文件系统工具和 PTC 程序提供。摘要是调用参数去掉 `justification` 和 `description` 后的 SHA-256，因此授权只覆盖在相同两种模式之间的同一命令、文件操作或程序。如果只按工具和模式生成授权键，用户对一条命令的一次回答会放行该工具之后在更宽模式下的所有命令，包括 `danger-full-access`，而卡片并未展示这一点。插件安装不提供授权，因为其改动会持久保存在会话之外。
- `tools/pre-execute` 的 `ask` 使用工具名和完整参数的 SHA-256 摘要，因此授权只覆盖完全相同的调用。

Web 卡片仅对带授权键的请求显示 **本对话中允许**。Enter 仍为单次允许。ACP 桥接层和 SDK 服务器仍只提供单次选项。

## Alternatives considered

- **把 `allowed-session` 加入 `ApprovalOutcome`。** 每个请求方、SDK 线路协议和 Python 模型都会多出一个取值，而它对它们的含义与 `allowed-once` 相同。
- **由应答者选择范围。** UI 无法判断哪些参数让两个请求成为同一操作；只有请求方能判断。
- **在本次改动中提供持久的“始终允许”。** 这需要会话之外的授权存储、在设置中列出并撤销授权的页面，以及哪些操作可以保存的规则。Issue 将其限定在策略层能够持久化的情况，而策略层目前还不能。

## Consequences

- 会话授权在会话结束前无法撤销，只能把会话切换为 `never`。
- 派生或委托的子会话不继承授权，除非其日志回放父会话的 `approval/decided` 事件。
- 持久授权仍属延期工作；届时会复用请求方拥有的授权键。
