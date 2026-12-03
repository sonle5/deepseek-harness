---
kind: upgrade-guide
description: "Sign-in attempts now republish the Platform business code of a rejected response in SignInAttemptView.bizCode."
---

# Sign-in attempt view republishes the Platform business code

English | [中文](guide.zh.md)

## Change

A rejected Platform business response used to collapse to `errorCode: 'protocol'` and drop the numeric `biz_code`. Account state returned by `account/getState`, `account/startSignIn`, and `account/watch` now also carries `SignInAttemptView.bizCode` for that case; backend `biz_msg` text stays Host-only. Other error codes and every successful attempt leave `bizCode` absent.

Code that validates or exhaustively handles `SignInAttemptView` still accepts every existing state; the field is optional.

## Migration

1. Read `errorCode: 'protocol'` with an optional `bizCode` in clients of the account API or `@deepseek-ai/dsh-deepseek-account`; do not require the field for HTTP or response-validation failures.
2. Show the code where the product defines copy for it, and keep the generic failure copy for codes without product copy.
3. Confirm `account/startSignIn` against a platform that rejects with a non-zero `biz_code` publishes that number in the attempt view and no backend message.
