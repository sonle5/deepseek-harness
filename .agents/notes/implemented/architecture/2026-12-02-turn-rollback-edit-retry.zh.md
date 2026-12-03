# Agent Note：以 Turn 回滚实现编辑上一条提示与重试上一条回复

Status: implemented

[English](2026-12-02-turn-rollback-edit-retry.md) | 中文

## Problem

Chat 视图提供 Branch：把到某一点为止的历史复制成一个新 Session，却没有办法原样重跑最新提示，或编辑后再跑。两者都需要 Session 做同一件事：不再把最新 Turn 展示给模型，并在它的位置运行新的提示，同时让先前那个 Turn 留在日志里。

日志里没有任何东西能表达这一点。surface 的 `replace` 用一个 surface 节点换另一个，既无法在保留该 Turn 的 system 与 context 节点的同时撤下多个对话节点，其替换语义也属于 compaction 生命周期。改写日志或截断尾部会破坏仅追加约定、fork 与恢复，以及每一个已持有该 Session 的读取方。

## Decision

编辑或重试会追加 `turn/rollback`，然后通过普通的首次输入路径接纳替换提示：

```ts ignore-check
'turn/rollback': {
  turn: number
  reason: 'edit' | 'retry'
  shadowedRange: { start: SessionSeq; end: SessionSeq }
  shadowedSeqs: SessionSeq[]
  shadowedTokenCount: number
}
```

| 规则 | 行为 |
|---|---|
| 撤回范围 | surface 折叠恰好移除 `shadowedSeqs`：该 Turn 的人类提示与空重试提示、assistant 消息和 tool 结果，按 surface 顺序。system、developer 与注入的 context 节点保留，因此 system section、tool history 与 runtime context 的折叠保持其已发布状态 |
| 校验 | 范围必须是该 Turn 自己的 `turn/start` 与 `turn/end`，其后不得有当前节点；节点列表必须恰好等于该 Turn 当前的对话节点且非空；Turn 内不得有 surface 替换。校验在折叠中执行，因此恢复、fork 与重放会得到相同结论 |
| 读取方兼容 | 写入方总是设置 `ignorable: true`。不认识该类型的旧读取方仍能打开 Session 并显示全部 Turn（包括被撤回的那个）；当前读取方会撤回它。现有事件负载均未改变，因此格式版本不变 |
| token 折叠 | 事件自带 `shadowedTokenCount`，即被撤回节点的固定启发式价格，因此有界折叠（context pressure、context breakdown、measurement 重放）直接减去它，而无需为状态未保留的范围重新计价。turn outline 丢弃被撤回 Turn 的条目，`latestTurn` 在替换 Turn 结束前返回 null |
| 放置 | controller 在同一段 `runMaintenance` 内追加回滚与 followup，因此没有其他追加可以插入。正在运行时、任一 inbox 目标有待处理输入时、Turn 与预期不符时，或最新 Turn 不是单提示的已关闭 Turn 时，它会拒绝请求且不改变队列 |
| 替换提示 | 替换提示是普通的 `user/message`，来源为 `user`，携带请求的 `rpcId`，内容是编辑后的文本加原提示的非文本附件。按请求去重、最后更新时间与对话记录都沿用既有路径 |
| Chat | Location 索引标记被撤回的 Turn，其中每个 Chat 节点以原有 key 隐藏渲染，因此流程、导航与按 Turn 的数据源保持一致，无需撤回已发布的节点。Edit 出现在最新 Turn 的首条提示上，Retry 出现在其尾部，两者都受 `latestTurn`、访问结果与运行状态约束 |

## 曾考虑的替代方案

**快照该 Turn，让模型忽略它。** 这会复制每个节点，并留下两种读取历史的方式。就地撤回节点复用了 surface 既有的同一性与替换代数。

**对该 Turn 的对话范围做 surface `replace`。** 它无法覆盖 system 与 context 节点交错的范围，并且会插入一个对话记录随后必须隐藏的合成节点。

**只在客户端实现。** 仅在 Chat 中隐藏该 Turn 不会改变模型所见，重试仍会带着旧提示。

**改写或截断日志。** 这会破坏仅追加存储、持久化检查点与所有已打开的读取方；编辑之前创建的 fork 必须保留被撤回的 Turn。

**连同该 Turn 的 system 与 context 节点一起撤回。** 它们的折叠以增量方式发布新增与退场，在其背后丢弃节点会留下没有任何后续事件来退场的已发布状态。

## 后果

经过编辑或重试的 Session 因读取方而异：本次变更之前的读取方会显示两个 Turn，当前读取方只显示替换后的那个。这是保持格式版本不变的代价；对应版本的升级指南会说明这一点。

回滚只撤下最新 Turn，且从不撤下已含替换或含第二条人类提示的 Turn。重试更早的 Turn 仍然通过分支完成。

token 记账保留被撤回 Turn 的 provider 用量（它描述的是实际发出过的请求），而 context 折叠丢弃其启发式价格，因此编辑之后两者按设计不同。

Chat 让被撤回的行保持已发布但隐藏，因此在一个提交序列中曾可见的节点不会从 store 消失；渲染器与按 Turn 的数据源在编辑前后看到稳定的 key 集合。
