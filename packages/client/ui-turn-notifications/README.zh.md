---
description: "Desktop 中任务完成、出错和等待审批的系统通知，以及审批角标。"
kind: package-reference
---

# @deepseek-ai/dsh-client-ui-turn-notifications

[English](README.md) | 中文

## 概述

在 Desktop 中，窗口未聚焦时，任务完成、出错或开始等待审批会显示系统通知。点击通知会把窗口提到前台并打开对应 Session。应用图标显示正在等待审批的 Session 数量，在 macOS 上即 Dock 角标。设置 → 通用中有控制这两项的开关，默认开启。Web 客户端两者都不显示。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

Web profile 加载该插件；只有页面运行在提供协议版本 1 的 `dshDesktop.turnAttention` 的 Desktop 中时，插件才会注册内容。Host 部分声明一个 volatile Config 字段 `enabled`（默认 `true`），不进入自动设置页；通用设置中 order 18 的行通过 `configForms` 编辑它。关闭后不再发送通知并清除角标。

触发来自 `ctx.uiSession.sessionStatus`。Host 阅读记录基线到达后，`completion.turn` 增长即为一次完成；以错误结束的按失败通知。基线中已有的完成，包括重连期间结束的完成，不会通知。审批请求按每个待处理请求键通知一次，包括页面加载时已在等待的请求。问题、计划审阅等其他待处理交互既不通知也不计入角标。通知正文为 Session 标题；未命名的 Session 使用本地化的通用句子。

Desktop 外壳负责原生部分：仅在主窗口未聚焦时显示通知，每个 Session 最多保留一条，标题使用外壳在八种语言中的本地化文案；点击时先恢复、显示并聚焦窗口，再把 Session 发给页面，由页面通过 `ctx.uiWorkspace.openSession` 打开。系统拒绝通知时，外壳报告屏蔽状态；开关开启时，该行显示提示和打开系统通知设置的按钮，直到再次显示通知。见 [Desktop](../../../apps/desktop/README.zh.md)。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

`src/client/triggers.ts` 中的 `TurnAttentionTracker` 比较前后两张状态表。它按 Session 记录最高完成轮次和当前审批键，只返回基线之后的变化。`approvalCount` 统计当前有效待处理交互为审批的 Session。插件只在数量变化时更新角标，并在卸载时清除。桥接类型位于 `src/types.ts` 和 `./types` 导出，供 Desktop 外壳导入。

</details>

<a id="model-experience"></a>
## 模型体验

无，此插件只显示 Desktop 通知，不增加模型可见的消息或工具。

#### KV Cache 影响

无；此插件不构造也不发送模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 触发需要应用页面处于打开状态：隐藏的 Desktop 窗口会保持页面运行，但已退出的应用不会显示任何通知。页面重连期间结束的任务成为新基线的一部分，不会通知。
- 屏蔽提示依赖系统报告通知失败。应用的“允许通知”开关关闭或专注模式生效时，macOS 会抑制通知且不报告失败，因此不会出现该提示；请查看“系统设置 → 通知”中的应用设置和“系统设置 → 专注”。Linux 没有该设置页，只记录日志。
- 角标依赖操作系统支持。macOS 显示 Dock 角标；Linux 只在读取 Unity 角标的启动器中显示；Windows 不显示数量。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文</summary>

无。

</details>
