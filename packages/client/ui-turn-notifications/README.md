---
description: "Desktop system notifications for finished, failed and approval-waiting turns, and the approval badge."
kind: package-reference
---

# @deepseek-ai/dsh-client-ui-turn-notifications

English | [中文](README.zh.md)

## Summary

On Desktop, a task that finishes, fails or starts waiting for approval while the window is not focused shows a system notification. Clicking it brings the window forward and opens that Session. The application icon shows how many Sessions are waiting on approval, which on macOS is the Dock badge. Settings → General has a switch for both, on by default. The Web client shows neither.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The Web profile loads the plugin; it registers nothing unless the page runs in Desktop with `dshDesktop.turnAttention` at protocol version 1. The Host half declares one volatile Config field, `enabled` (default `true`), kept out of automatic settings pages; the General row at order 18 edits it through `configForms`. Turning it off stops notifications and clears the badge.

Triggers come from `ctx.uiSession.sessionStatus`. A completion is a Host reading record whose `completion.turn` grows after the Host reading baseline arrives; an error end notifies as a failure. Completions present at that baseline, including those that ended during a reconnection, do not notify. An approval request notifies once per pending request key, including one already waiting when the page loads. Other pending interactions, such as questions and plan reviews, neither notify nor count toward the badge. The notification body is the Session title, or a localized generic sentence for an untitled Session.

The Desktop shell owns the native side: it shows a notification only while the main window is not focused, keeps at most one per Session, uses shell-localized titles in the eight shipped languages, and on click restores, shows and focuses the window before sending the Session to the page, which opens it with `ctx.uiWorkspace.openSession`. When the system refuses a notification, the shell reports a blocked state; while the switch is on, the row then shows a hint and a button that opens the system notification settings, until a notification is shown again. See [Desktop](../../../apps/desktop/README.md).

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

`TurnAttentionTracker` in `src/client/triggers.ts` compares successive status tables. It records the highest completed turn and the current approval key per Session, and returns only changes after its baseline. `approvalCount` counts Sessions whose effective pending interaction is an approval. The plugin sends a badge update only when the count changes, and clears it when the plugin unloads. Bridge types live in `src/types.ts` and the `./types` export, which the Desktop shell imports.

</details>

<a id="model-experience"></a>
## Model Experience

None, as this plugin shows Desktop notifications without adding model-visible messages or tools.

#### KV Cache effect

None; this plugin neither constructs nor sends model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Triggers need an open application page: a hidden Desktop window keeps its page running, but a quit application shows nothing. Turns that end while the page reconnects become part of the new baseline and do not notify.
- The blocked hint needs a notification the system reports as failed. macOS suppresses a notification without a failure report when the per-app Allow notifications switch is off or a focus mode is active, so the hint never appears for it; check System Settings → Notifications for the application and System Settings → Focus. Linux has no settings page, so it only logs the failure.
- The badge needs operating-system support. macOS shows the Dock badge; Linux shows it only in launchers that read the Unity badge; Windows shows no count.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
