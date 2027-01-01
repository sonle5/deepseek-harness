---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-turn-rollback

English | [中文](2026-12-02-turn-rollback.zh.md)

## Summary

Adds the turn/rollback event, which records that an edit or retry replaced the latest Turn. The withdrawn Turn stays in the log.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-turn-rollback
baseline: false
changes:
  - root: "event:turn/rollback"
    previous: null
    after: "ae5fceccd03fe8defab1c4c02061c2856657696c197fefb781c8509db2f1037d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The writer marks turn/rollback `ignorable`, so an older reader that does not know the type keeps the Session and shows every Turn, the withdrawn one included, and models that predate the reader read the same history. New readers withdraw only the conversation nodes the event's `shadowedSeqs` name, which are its own Turn's prompt, assistant messages, and Tool results; system and context nodes stay model-visible. The event carries its own `shadowedTokenCount`, so token folds need no re-pricing, and it never appears inside a Turn, so boundaries stay closed. No existing event changes its payload.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/core/session-store/tests/turn-rollback.spec.ts: replay validation, the surface fold, the ignorable marker, and refusals for a non-adjacent or empty shadowed range. packages/api/session-controller/tests/replace-turn.host.spec.ts: the edit and retry event pair and projection replay. packages/llm/token-meter/tests and packages/session/session-turn-outline/tests/projection.spec.ts: every fold that reads the event. packages/sdk/server/tests/resume.spec.ts: a persisted log with the event resumes and the replacement Turn alone reaches the model.

<a id="dev-note"></a>
## Dev Note

None.
