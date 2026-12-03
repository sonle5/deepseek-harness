---
kind: upgrade-guide
description: "登录尝试现在会在 SignInAttemptView.bizCode 中重新发布被拒绝响应的 Platform 业务码。"
---

# 登录尝试视图重新发布 Platform 业务码

[English](guide.md) | 中文

## 变更

被拒绝的 Platform 业务响应此前会折叠为 `errorCode: 'protocol'` 并丢弃数值 `biz_code`。`account/getState`、`account/startSignIn` 和 `account/watch` 返回的账号状态现在还会在该情况下携带 `SignInAttemptView.bizCode`；后端 `biz_msg` 文本仍只保留在 Host。其他错误码和所有成功的登录尝试都不带 `bizCode`。

校验或穷尽处理 `SignInAttemptView` 的代码仍接受所有既有状态；该字段是可选的。

## 迁移

1. 在账号 API 或 `@deepseek-ai/dsh-deepseek-account` 的客户端中，按可选的 `bizCode` 处理 `errorCode: 'protocol'`；HTTP 或响应校验失败时不要要求该字段存在。
2. 在产品已定义对应文案的位置显示该代码；没有产品文案的代码继续使用通用失败文案。
3. 确认对返回非零 `biz_code` 的平台调用 `account/startSignIn` 时，尝试视图会发布该数字，且不包含后端消息。
