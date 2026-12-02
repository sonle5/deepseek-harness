---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-approval-decided-grant

[English](2026-12-01-approval-decided-grant.md) | 中文

## 概述

为 approval/decided 审计事件新增可选的授权键，用于对话范围的审批授权。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-approval-decided-grant
baseline: false
changes:
  - root: "event:approval/decided"
    previous: "2026-09-11-initial"
    after: "604505cf999e7d517a6ef779bd418ff66f8109d25fa2f9842a010a3839a927b5"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：字段缺失表示该决定只授权其自身请求，这也是旧日志唯一可能的含义。approvalState 投影把授权键合并进 grants 列表；其 stateVersion 升为 2，因此旧检查点会从日志重建而不会被复用。忽略该字段的读取方仍看到相同的 allowed-once 结果，只是丢失会话授权，之后相同的请求会再次询问，即向询问方向失败。

<a id="verification"></a>
## 验证

pnpm vitest run packages/interaction/user-approval：approval.spec.ts 与 projection.spec.ts 通过，覆盖授权记录、服务替换后的回放以及 never 策略优先。

<a id="dev-note"></a>
## 开发备注

无。
