# Agent Note: Reviewing the versions an edit or retry replaced

Status: implemented

English | [中文](2026-12-03-turn-version-review.zh.md)

## Problem

[Editing the last prompt and retrying the last reply](2026-12-02-turn-rollback-edit-retry.md) withdraws a Turn in place: the Session log keeps it, but the Conversation index marks it `withdrawn` and the Chat flow hides every Node in it. A reader therefore lost the earlier prompt and reply, although nothing was deleted and no new Session was created.

Showing an earlier version must not change what the model sees, nor what the Session list, the "Last updated" time, or the SDK history report. The current Turn stays current for all of them.

## Decision

Versions are read from the append-only log and switched in the browser.

| Rule | Behavior |
|---|---|
| Reading versions | The Conversation binding folds the loaded window into `ConversationTurnVersion[]` for the latest Turn's topic: for every Turn a `turn/rollback` withdrew, its opening Prompt message, its `turn/start`…`turn/end` range, the first rollback that withdrew it, and that rollback's `edit` or `retry` reason. Reading the reloaded log again yields the same versions from the same Turn numbers |
| Switcher placement | Chat shows `< n/N >` on the Prompt the retry repeated and on the Prompt that replaced the last version. An edit started new text, so the Prompt it replaced keeps no switcher. The switcher is hidden while a Turn runs, marks the current version as the last position, and its arrows are native buttons with labels and `aria-disabled` ends |
| Selection | Choosing an earlier version stores it on the Conversation binding for the browser process. `buildViewNode` receives it as `ConversationNodeViewContext.selectedTurn`, `chatNode` hides every Turn except that version, and the existing `isVisibleChatNode` predicate carries the result to grouping, navigation, search, and the snapshot builder. The choice is view state: it is never written to the log, and a relaunch opens every Turn on its current version |
| New input | The next message continues from the current Turn: the model history, the Session list, and the SDK always show the current version, so no separate switch-back rule is needed |

## Alternatives considered

**Write the selected version into the log.** It would let a prompt continue from the shown version, but it changes what the model sees without the reader asking, and it makes the sidebar and SDK history disagree about which version is current.

**Keep the withdrawn Turns visible in full.** The reader would scroll past every replaced reply, and the two Turns of one edit would read as two separate exchanges.

**A projection for the selection.** The selection is per browser process and dies with it; persisting it in the Session would make it part of the record.

## Consequences

An earlier version shows the messages that remain in the loaded window. Selecting one hides every other Turn of its topic in the browser; the log keeps them, and the next prompt the model receives continues from the current Turn.

The switcher compares versions by adjacent Turn numbers, so a reload that loads the current Turn before its rollback shows no switcher until the rollback loads with the older page.
