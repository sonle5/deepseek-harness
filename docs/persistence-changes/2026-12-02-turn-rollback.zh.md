---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-turn-rollback

[English](2026-12-02-turn-rollback.md) | 中文

## 概述

新增 turn/rollback 事件，记录一次编辑或重试替换了最新的 Turn。被替换的 Turn 保留在日志中。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-turn-rollback
baseline: false
changes:
  - root: "event:turn/rollback"
    previous: null
    after: "ae5fceccd03fe8defab1c4c02061c2856657696c197fefb781c8509db2f1037d"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

写入方将 turn/rollback 标记为 `ignorable`，因此不认识该类型的旧读取方仍能打开 Session，并显示包括被替换 Turn 在内的全部 Turn；早于该读取方的模型读到同样的历史。新读取方只撤下 `shadowedSeqs` 列出的会话节点，即该 Turn 自己的提示、assistant 消息和 Tool 结果；system 与 context 节点仍对模型可见。事件自带 `shadowedTokenCount`，token 折叠无需重新计价；它也从不位于某个 Turn 内部，因此边界保持闭合。现有事件的负载均未改变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/core/session-store/tests/turn-rollback.spec.ts：重放校验、surface 折叠、ignorable 标记，以及非相邻或空 shadowed 范围的拒绝。packages/api/session-controller/tests/replace-turn.host.spec.ts：编辑与重试的事件对及投影重放。packages/llm/token-meter/tests 与 packages/session/session-turn-outline/tests/projection.spec.ts：读取该事件的各个折叠。packages/sdk/server/tests/resume.spec.ts：带有该事件的持久化日志可以恢复，且只有替换后的 Turn 进入模型。

<a id="dev-note"></a>
## 开发备注

无。
