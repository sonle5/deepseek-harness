---
kind: upgrade-guide
description: "桌面端在用户开启前不再上传 Session Log 或产品使用数据，产品遥测导出器必须显式指定采集端地址。"
---

# 桌面端使用数据与 Session Log 上传需要用户同意

[English](guide.md) | 中文

## 变更

| 对象 | 之前 | 之后 |
|:--|:--|:--|
| 桌面端 `session-log-deepseek.enabled` | `true` | 用户开启**在使用官方模型 API 时上传 Session Log**前为 `false` |
| `product-analytics.enabled` | `true`，无设置开关 | 用户开启**设置 → 通用 → 共享使用数据**前为 `false` |
| `@deepseek-ai/dsh-host-product-telemetry-otel` 的 `endpoint` | 默认指向 DeepSeek 生产采集端 | 必填，无默认值 |
| 桌面端 `desktop-product-telemetry` 行 | 每次桌面端启动都装配 | 仅在设置 `DSH_PRODUCT_ANALYTICS_OTLP_URL` 时装配 |
| 桌面端 `session-telemetry-otel` 行 | 将反馈触发的 Session Log 前缀发送到 DeepSeek 生产采集端 | 仅在设置 `DSH_TELEMETRY_OTLP_URL` 时装配 |

从未改动这些开关的桌面端用户，升级后不再发送 Session Log 和使用事件；除非构建指定了采集端，桌面端反馈也不再上传 Session Log 前缀。已保存在 profile `cordis.patch.yml` 中的值继续生效。Web、TUI、headless 和 SDK profile 仍默认上传 Session Log。

装配产品遥测导出器但未提供 `endpoint` 的组合，现在会在激活时校验失败。

## 迁移

1. 希望继续共享的桌面端用户开启**设置 → 通用 → 共享使用数据**和**在使用官方模型 API 时上传 Session Log**。重新打开设置后确认两个开关仍为开启。
2. 采集使用数据的桌面端发布构建，将 `DSH_PRODUCT_ANALYTICS_OTLP_URL` 设为采集端的完整 HTTP(S) 日志地址。确认运行中的桌面端 Host 已启用 `desktop-product-telemetry` 条目。采集反馈 Session Log 的构建还需设置 `DSH_TELEMETRY_OTLP_URL`，并确认已启用 `session-telemetry-otel` 条目。
3. 装配 `@deepseek-ai/dsh-host-product-telemetry-otel` 的自定义组合添加带采集端地址的 `config.endpoint`，或移除该行。确认条目激活时没有 schema 错误。
