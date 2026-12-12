---
kind: upgrade-guide
description: "models.catalog() 的失败列表现在同时报告查询抛错的路由和已配置但未存储 API 密钥的路由。"
---

# `models.catalog()` 将缺失 API 密钥报告为路由失败

[English](guide.md) | 中文

## 变更

`models.catalog()` 返回的 `ModelCatalogFailure` 条目现在区分两种原因：

- 查询抛错的路由保留其 `message`，`reason` 缺省。
- 已配置但其 `apiKeyEnv` 引用没有已存储凭据的路由现在报告 `reason: 'missing-api-key'`，且不带 `message`。此前这类路由既不产生分组也不产生失败，因此选择器只显示空目录而无从得知原因。

`ModelCatalogFailure` 现已是由多个成员组成的联合类型，而不再是带必需 `message` 的接口。无条件读取 `failure.message` 的代码将不再通过类型检查，而仅凭是否存在分组来判定的代码现在还必须处理 `failures` 中无密钥的路由。

这会影响读取 `models` Remote 的 `failures` 的扩展与客户端，包括自定义模型选择器。

## 迁移

1. 在每一处读取 `models.catalog().failures` 的消费者中，先根据 `failure.reason` 分支，再读取 `failure.message`：

   ```ts
   for (const failure of catalog.failures) {
     if (failure.reason === 'missing-api-key') showKeyPrompt(failure.name)
     else showRetry(failure.message)
   }
   ```

2. 不要把 `missing-api-key` 失败当作可重试失败。存储密钥即可恢复该路由，重新加载目录无法做到。
3. 运行类型检查。仍假定 `message` 必然存在的消费者会在访问该成员处报缺少属性的错误。
