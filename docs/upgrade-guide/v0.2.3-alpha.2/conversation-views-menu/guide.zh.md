---
kind: upgrade-guide
description: "“更多会话视图”菜单只列出收起的 View，且只在有 View 收起时出现；其中的插件操作和会话埋点区域已移除。"
---

# “更多会话视图”只列出收起的 View

[English](guide.md) | 中文

## 变更

Web 与 Desktop 会话 View 标签之后的**更多会话视图**按钮，过去只要 `conversation.session.header.views.actions` 有注册项就会出现，其菜单末尾总是带有**浏览更多插件**和**创建你的插件**。现在该按钮还要求至少一个 View 位于头部之外，随产品提供的 [`dsh-client-ui-entry-customization`](../../../../packages/client/ui-entry-customization/README.zh.md) 注册项只列出收起的 View。插件浏览保留在插件页以及左侧栏、右侧栏的“更多”菜单中。

因此：

- 往 `conversation.session.header.views.actions` 注册菜单行的 Client 插件或运行时扩展，只在有 View 收起时显示。
- [`dsh-client-product-analytics`](../../../../packages/client/product-analytics/README.zh.md) 把 `EntryAnalyticsRegion` 收窄为 `'sidebar' | 'rightbar'`；`more_menu_item_click` 不再以 `region=conversation` 上报。
- `entryCustomization` 文案命名空间不再有 `createPrompt.conversation` 键。

Session 数据与配置键不变。

## 迁移

1. 把必须始终可达的操作从 `conversation.session.header.views.actions` 移到 `conversation.session.header.utilities` 或其他不依赖收起 View 的 slot。
2. 在构造或按 `EntryAnalyticsRegion` 分支的代码中移除 `'conversation'`，并停止读取 `createPrompt.conversation`；只在读取历史埋点记录时继续接受 `conversation`。
3. 运行 `pnpm run typecheck`，然后在 Web 中以 Chat 与 Trajectory 都能放下的宽度打开一个 Session，确认不出现**更多会话视图**按钮。
