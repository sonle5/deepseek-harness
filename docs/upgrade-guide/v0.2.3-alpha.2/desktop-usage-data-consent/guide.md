---
kind: upgrade-guide
description: "Desktop no longer uploads Session Logs or product usage data until the user turns them on, and the product telemetry exporter requires an explicit collector endpoint."
---

# Desktop usage data and Session Log upload require consent

English | [中文](guide.zh.md)

## Change

| Surface | Before | After |
|:--|:--|:--|
| Desktop `session-log-deepseek.enabled` | `true` | `false` until the user turns on **Upload Session Log when using the official model API** |
| `product-analytics.enabled` | `true`, no Settings control | `false` until the user turns on **Settings → General → Share usage data** |
| `@deepseek-ai/dsh-host-product-telemetry-otel` `endpoint` | Defaults to the DeepSeek production collector | Required; no default |
| Desktop `desktop-product-telemetry` row | Mounted on every Desktop launch | Mounted only when `DSH_PRODUCT_ANALYTICS_OTLP_URL` is set |
| Desktop `session-telemetry-otel` row | Sends feedback Session-log prefixes to the DeepSeek production collector | Mounted only when `DSH_TELEMETRY_OTLP_URL` is set |

Desktop users who never changed these switches stop sending Session Logs and usage events after upgrading, and Desktop feedback no longer uploads Session-log prefixes unless the build names a collector. A value already saved in the profile `cordis.patch.yml` keeps its effect. Web, TUI, headless, and SDK profiles keep Session Log upload on by default.

Compositions that mount the product telemetry exporter without `endpoint` now fail validation at activation.

## Migration

1. Desktop users who want to keep sharing turn on **Settings → General → Share usage data** and **Upload Session Log when using the official model API**. Confirm both switches stay on after Settings reopens.
2. Desktop release builds that collect usage data set `DSH_PRODUCT_ANALYTICS_OTLP_URL` to the collector's full HTTP(S) logs URL. Confirm the `desktop-product-telemetry` entry is enabled in the running Desktop Host. Builds that collect feedback Session logs also set `DSH_TELEMETRY_OTLP_URL`; confirm the `session-telemetry-otel` entry is enabled.
3. Custom compositions that mount `@deepseek-ai/dsh-host-product-telemetry-otel` add `config.endpoint` with the collector URL, or remove the row. Confirm the entry activates without a schema error.
