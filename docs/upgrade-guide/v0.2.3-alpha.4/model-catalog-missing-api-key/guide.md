---
kind: upgrade-guide
description: "The models.catalog() failure list now reports a configured route with no stored API key as well as a lookup that threw."
---

# `models.catalog()` reports a missing API key as a route failure

English | [中文](guide.zh.md)

## Change

`models.catalog()` returns `ModelCatalogFailure` entries whose shape now distinguishes two causes:

- A lookup that threw keeps its `message`, and `reason` is absent.
- A configured route whose `apiKeyEnv` reference has no stored credential now reports `reason: 'missing-api-key'` with no `message`. Previously such a route produced no group and no failure, so a selector showed an empty catalog with no cause.

`ModelCatalogFailure` is now a union rather than an interface with a required `message`. Code that reads `failure.message` unconditionally no longer type-checks, and code that switched on the presence of a group must now also handle a keyless route in `failures`.

This affects extensions and clients that read `failures` from the `models` Remote, including custom model selectors.

## Migration

1. In every consumer of `models.catalog().failures`, branch on `failure.reason` before reading `failure.message`:

   ```ts
   for (const failure of catalog.failures) {
     if (failure.reason === 'missing-api-key') showKeyPrompt(failure.name)
     else showRetry(failure.message)
   }
   ```

2. Do not treat a `missing-api-key` failure as retryable. Storing the key restores the route; reloading the catalog cannot.
3. Run your typecheck. A consumer that still assumes `message` is always present fails with a missing-property error at the member access.
