# Agent Note: Editing the last prompt and retrying the last reply with a turn rollback

Status: implemented

English | [中文](2026-12-02-turn-rollback-edit-retry.zh.md)

## Problem

The Chat view offered Branch, which copies the history up to a point into a new Session, but no way to rerun the latest prompt as it was or after an edit. Both actions need the same thing from the Session: stop showing the latest Turn to the model and run a new prompt in its place, while keeping the earlier Turn in the log.

Nothing in the log could express that. A surface `replace` swaps one surface node for another, so it cannot withdraw several conversation nodes while keeping their Turn's system and context nodes, and compaction's replacement is a different lifecycle. Rewriting the log, or deleting its tail, would break the append-only contract, fork and resume, and every reader that already holds the Session.

## Decision

An edit or retry appends `turn/rollback`, then admits the replacement prompt through the ordinary first-input path:

```ts ignore-check
'turn/rollback': {
  turn: number
  reason: 'edit' | 'retry'
  shadowedRange: { start: SessionSeq; end: SessionSeq }
  shadowedSeqs: SessionSeq[]
  shadowedTokenCount: number
}
```

| Rule | Behavior |
|---|---|
| Withdrawal scope | The surface fold drops exactly `shadowedSeqs`: the Turn's human and empty-retry prompts, assistant messages, and tool results, in surface order. System, developer, and injected context nodes stay, so the system-section, tool-history, and runtime-context folds keep their published state |
| Validation | The range must be that Turn's own `turn/start` and `turn/end`, no current node may follow it, the node list must equal the Turn's current conversation nodes and be non-empty, and no node inside the Turn may be a surface replacement. Validation runs in the fold, so a restore, fork, or replay reaches the same conclusion |
| Reader compatibility | The writer always sets `ignorable: true`. An older reader that does not know the type keeps the Session and shows every Turn, the withdrawn one included; a current reader withdraws it. No existing event changes its payload, so the format version stays |
| Token folds | The event states `shadowedTokenCount`, the fixed-heuristic price of the withdrawn nodes, so the bounded folds (context pressure, context breakdown, measurement replay) subtract it instead of re-pricing a range their state does not retain. The turn outline drops the withdrawn Turn's entry, and `latestTurn` returns null until the replacement Turn closes |
| Placement | The controller appends the rollback and the followup inside one `runMaintenance` section, so no other append interleaves. It refuses a running Session, pending inbox work in either destination, a different than expected Turn, or a latest Turn that is not a single-prompt closed Turn, without changing the queue |
| Replacement prompt | The replacement is an ordinary `user/message` with source `user` and the request's `rpcId`, carrying the edited text plus the prompt's non-text attachments. Dedupe by request identity, the last-updated time, and the transcript all follow the existing paths |
| Chat | The Location index marks the withdrawn Turn, and every Chat node in it renders hidden under its existing key, so the flow, navigation, and per-Turn sources stay consistent without withdrawing a published node. Edit appears on the latest Turn's opening prompt and Retry in its tail, each gated by `latestTurn`, the access answer, and the running state |

## Alternatives considered

**A snapshot of the Turn that the Model keeps ignoring.** It would duplicate every node and leave two ways to read history. Withdrawing nodes in place reuses the surface's existing identity and replacement generations.

**A surface `replace` over the Turn's conversation range.** It cannot cover a range that interleaves system and context nodes, and it would insert a synthetic node the transcript then has to hide.

**Client-side only.** Hiding the Turn in Chat would not change what the model sees, so a retry would keep the old prompt in context.

**Rewriting or truncating the log.** It would break append-only storage, persistence checkpoints, and every open reader; a fork taken before the edit must keep the withdrawn Turn.

**Withdrawing the Turn's system and context nodes too.** Their folds publish additions and retirements incrementally, and dropping nodes behind their back leaves published state that no later event retires.

## Consequences

A Session that has been edited or retried reads differently depending on the reader: a reader from before this change shows both Turns and a current reader shows only the replacement. That is the deliberate cost of keeping the format version; the upgrade guide for the release names it.

The rollback withdraws one Turn, the latest, and never a Turn that already holds a replacement or a second human prompt. Retrying an earlier Turn still means branching.

Token accounting keeps the withdrawn Turn's provider usage, which describes requests that ran, while the context folds drop its heuristic price, so the two figures diverge after an edit by design.

Chat keeps the withdrawn rows published but hidden, so a node that was visible in the same commit sequence never disappears from the store; renderers and per-Turn data sources see a stable key set across the edit.
