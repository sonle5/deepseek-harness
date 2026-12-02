---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-approval-decided-grant

English | [中文](2026-12-01-approval-decided-grant.zh.md)

## Summary

Adds an optional grant key to the approval/decided audit event for conversation-scoped approval grants.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing records remain valid: absence means the decision granted nothing beyond its own request, which is the only meaning older logs can have. The approvalState projection folds the key into its grants list; its stateVersion moves to 2, so older checkpoints rebuild from the log instead of being reused. A reader that ignores the field still sees the same allowed-once outcome; it only loses the Session grant, so later identical requests ask again, which fails toward asking.

<a id="verification"></a>
## Verification

pnpm vitest run packages/interaction/user-approval: approval.spec.ts and projection.spec.ts pass, including grant recording, replay after service replacement, and never-policy precedence.

<a id="dev-note"></a>
## Dev Note

None.
