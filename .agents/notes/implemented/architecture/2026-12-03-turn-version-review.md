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
| Reading versions | The Conversation binding folds the loaded window into `ConversationTurnVersions` for the latest Turn's topic: the topic's first and latest Turns and, for every Turn a `turn/rollback` withdrew, that Turn and its rollback reason. Reading the reloaded log again yields the same versions from the same Turn numbers |
| Switcher placement | Chat shows `< n/N >` on the Prompt of the version it shows: the current version's own Prompt, or the chosen version's Prompt while an earlier one is shown. A retry repeats its Prompt, so that Prompt carries one at the same position; an edit started new text, so the Prompt it replaced keeps none. The switcher is hidden while a Turn runs, marks the current version as the last position, and its arrows are native buttons with labels and `aria-disabled` ends |
| Selection | Choosing an earlier version replaces only its own topic: `buildViewNode` receives the topic and the chosen Turn as `ConversationNodeViewContext.turnVersions`, `chatNode` shows the chosen version instead of that topic's current one, and the existing `isVisibleChatNode` predicate carries the result to grouping, navigation, search, and the snapshot builder. Earlier topics keep their current Turns. The choice is view state kept in browser storage per Session (`dsh.conversation.turn-version.v1`), so it survives a renderer reload and a relaunch; it is never written to the log, and the log, Session list, "Last updated" time, and SDK history always report the current version |
| New input | The next message continues from the current Turn: the model history, the Session list, and the SDK always show the current version, so no separate switch-back rule is needed |

## Alternatives considered

**Write the selected version into the log.** It would let a prompt continue from the shown version, but it changes what the model sees without the reader asking, and it makes the sidebar and SDK history disagree about which version is current.

**Keep the withdrawn Turns visible in full.** The reader would scroll past every replaced reply, and the two Turns of one edit would read as two separate exchanges.

**A projection for the selection.** A projection writes the choice into the Session record, so the list, the SDK history, and every other reader would have to agree on which version is current. Browser storage keeps the choice to the reader who made it.

## Consequences

An earlier version shows the messages that remain in the loaded window. Selecting one hides every other Turn of its topic in the browser; the log keeps them, and the next prompt the model receives continues from the current Turn.

A stored choice is checked against the topic the loaded log names before it is used, and an entry that names no Turn of that topic is dropped, so a choice left over from an older log never hides a Turn.
