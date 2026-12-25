---
description: "New Session run location and worktree option that starts a Session in a Git worktree, with the worktree branch header and removal, creation card, settings, and the Host Remote that serves them."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-worktree

English | [中文](README.zh.md)

## Summary

This optional package starts a new Session in its own Git worktree: the New Session run-location picker offers **Local** or **New worktree**, and the branch option chooses its base and name. A card above the composer follows creation or restoration, while the Session header names the worktree branch with its directory menu and **Remove worktree** confirmation. Worktree settings sit on the Plugins page, archive notices report cleanup, and Session rows show the branch mark and hover lines. The Host `worktreeUi` Remote streams each Session's state from the [worktree service](../worktree/README.md), which owns requests, creation, restoration, and removal.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Enable the [forge bundle](../forge-bundle/README.md) on the Plugins page; it mounts this package as the `worktree-ui` row beside its [worktree service](../worktree/README.md) row, `worktree`. Another composition mounts both packages: this package starts only while `ctx.worktrees` is available, and it has no configuration of its own.

Text follows the application language: Chinese, English, Japanese, Spanish, French, German, Russian, or Portuguese.

- **Worktree option** — on the New Session screen, the run location at the start of the row with the workspace and mode pickers is a menu of **Local** and **New worktree** in a Git checkout, and the current branch sits at the right end of the row; outside a Git checkout the run location stays a static label and the branch is hidden. The branch shown is read again each time the window regains focus or the page shows again, so a branch switched in a terminal appears on return. Choosing **New worktree** requests a worktree from the branch shown at once, without another read of the checkout, so a message sent right after the choice waits for that worktree; choosing **Local** withdraws the request. The branch is read-only until New worktree is chosen, when it becomes the base branch selector. The selector's searchable menu lists, most recently committed first, the current branch, then each remote's default branch, then local branches, then one group per remote headed by its name and its repository: the path of its fetch address, which reads `owner/name` for a code host, or the local path Git configures; a remote whose address has no path shows only its name; typing filters the rows at once and lists the branches whose names contain the text after a short pause, and Enter chooses the first row. A remote branch is fetched, only that branch and without tags, when the worktree is created. The menu's last row, Name the new branch, opens a dialog whose field checks Git's branch-name rules while the name is typed and, for a request without a chosen name, starts with the worktree row's `namePrefix` unless the user's last choice in this browser left it out: the dialog's Start with `<prefix>` checkbox adds or removes the prefix, and each click and each requested name is saved in browser storage; Save asks the Host, which also refuses a name the checkout already uses as a branch, and keeps the dialog open with the reason. With a chosen name, the selector shows the name before the base, and the dialog offers to use a generated name again. If permissions block an existing request, its selected base stays visible without a selector and Local still withdraws the request. Hovering, focusing, or tapping the read-only branch or base shows its full description. New worktree is disabled, with the reason in the menu, in a read-only Session and when the checkout or its Git directory lies outside the Session's writable root, as for a project that is itself a linked worktree. Sending the first message hands it to the Session at once, and it waits there while the chosen branch, or else `dsh-<first 8 hexadecimal digits of the Session id>-<4 random hexadecimal digits>`, is created from the base under the repository's `.agents/worktrees/` and its checkout becomes the Session's working directory; the message's turn starts once the worktree exists.
- **Creation card** — while the worktree is created, a card above the composer shows the new branch and its steps: fetching a remote base branch, creating the branch, and checking out files; More details adds the branch and base. Cancel stops the attempt. After a stopped or failed attempt the message keeps waiting, and the card shows the reason of a failure: Retry tries again, on the chosen name or a new generated one, and Continue without a worktree withdraws the request so the message goes on in the current checkout. A failed fetch also offers Use the last fetched version, which starts from the remote branch as last fetched. When the chosen branch or its directory already exists, Rename opens the naming dialog, whose Retry saves the new name and tries again.
- **Removed worktree** — when the worktree the Session works in has been removed outside the Session, a card above the composer says so, and a message sent meanwhile waits without starting its turn until the worktree is restored or left; the card then says that the message goes on afterwards. A worktree put back outside the Session needs neither: the next check, such as when the window regains focus, removes the card and sends the waiting message. Restore worktree, also offered as Restore in the checkout row of the [forge panel](../client-ui-forge/README.md#use-this-package), checks the branch out again at the same directory, or creates the branch again at the commit it started from when the branch is gone too; while it runs, the card follows its two steps, preparing the worktree and checking out files, and the checkout row's Restore turns into a spinner. Continue in the project moves the Session to the source checkout. Meanwhile the checkout row shows a warning glyph.
- **Worktree branch and removal** — while a Session works in the worktree the panel created for it, the Session header names its branch; hovering shows the worktree path. The header's menu button and a right click on the branch open the directory menu, whose Show in Finder (Show in folder elsewhere) and Copy folder path rows the open-in-app plugin supplies, and Remove worktree…, which also ends the checkout row's menu. Remove worktree asks for confirmation, says the branch and its commits are kept, and moves the Session to the project directory before deleting the worktree's directory. A worktree with uncommitted changes or untracked files, including a `.worktreeinclude` file edited since it was copied in, is kept, and the dialog warns that removing it anyway discards them and offers Discard changes and remove.
- **Archive cleanup** — archiving a Session lets the [worktree service](../worktree/README.md) reclaim the clean, unreferenced worktree it created, whether through the New Session option or the model's `enter_worktree` tool, while retaining the branch and its commits. A scheduled cleanup uses the archive notice “Archived; the worktree will be cleaned up”; one that ends retained returns to the ordinary notice, and one that fails replaces it with a warning while the Session stays archived. Undo cancels deletion before admission or waits for an admitted deletion; a removed checkout uses the existing Restore worktree flow. The bundle's worktree row on the Plugins page offers Keep worktrees when archiving: once saved, archiving keeps every worktree and shows the ordinary archive notice; the switch is read at each archive, so it does not affect a cleanup already scheduled. Archive all sessions on a Workspace keeps its count notice; a cleanup that fails, at once or after it was scheduled, shows the warning for that Session.
- **Session list** — after a Session row's time, a branch glyph and the worktree's branch name show while the Session works in the worktree it started in, clipped so the row title keeps its room; the row's hover card names the worktree's branch and what it started from: its base branch, or the abbreviated commit when its request named no branch, as from a detached HEAD. The mark and lines read the Session's stored summary, so they show for a Session that is not open and go away once the Session leaves the worktree.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is the `worktreeUi` Typert Remote, mounted while the `worktrees`, `workingDirectory`, and `agents` services are available. It keeps no worktree state of its own; each method forwards to `ctx.worktrees`:

| Method | Behavior |
|---|---|
| `follow(session, signal)` | Streams the Session's `WorktreeUiState`: its directory, the checkout a new worktree would start from, why that checkout cannot host one (`not-git`, `read-only`, or `outside-writable-root`), and what `ctx.worktrees.sessionState` reports. |
| `worktreeBases(session, query, signal)` | Lists the base branches as `ctx.worktrees.baseBranches` answers them; the service names each remote's repository, and no remote URL reaches the browser. |
| `revisit(session, signal)` | Inspects a followed Session's checkout again and returns the state it finds, which followers receive too; null while no reader follows the Session. |
| `requestWorktree(session, from, name, signal)` | Records or replaces the request through `ctx.worktrees.request`. |
| `cancelWorktree(session, signal)` | Withdraws the request, which lets a waiting message go on in the current checkout. |
| `stopCreation(session, signal)` | Stops the creation a message waits for; the message keeps waiting. |
| `retryWorktree(session, fetch, signal)` | Makes another attempt for a waiting message, without the fetch when `fetch` is false. |
| `restoreWorktree(session, signal)` | Checks a removed worktree out again through `ctx.worktrees.restoreMissing`. |
| `continueInProject(session, signal)` | Moves the Session to the source checkout through `ctx.worktrees.continueInProject`. |
| `removeWorktree(session, force, signal)` | Moves the Session from its created worktree to the source checkout and deletes the checkout's directory through `ctx.worktrees.remove`, keeping the branch and its commits; runs as Agent maintenance, so a Session with other work refuses, and without `force` a checkout with uncommitted changes or untracked files is kept. |
| `worktreeCleanup(sessionId, revision)` | Reads or awaits the archive cleanup of the Session's checkout. |

One watch serves all followers of a Session and ends with the last, keeping its last state for the next watch while the Session stays in the same directory. It inspects after each `workspace-root/change`, `tool/result`, and `sandbox/mode` event of the Session and on each `revisit`, which the option calls when the window regains focus or the page shows again: `ctx.worktrees.checkMissing` at every inspection and, while the request can still change, `ctx.worktrees.inspectSource`; it publishes the state again on each `worktree/session-changed`. An `agent/inbox/inserted` listener calls `ctx.worktrees.holdTurn` for each entering message, so a message waits for its worktree only while this Remote is mounted; stopping the Remote ends those holds and the messages go on.

Failures of the service reach the browser as the Remote error codes `worktreeUi/session-started`, `worktreeUi/invalid-branch` for an empty base, `worktreeUi/invalid-name`, `worktreeUi/branch-exists`, `worktreeUi/not-a-checkout`, `worktreeUi/no-worktree`, `worktreeUi/session-busy`, `worktreeUi/not-waiting`, `worktreeUi/restore-failed`, `worktreeUi/worktree-dirty`, and `worktreeUi/remove-failed`.

The browser entry mounts the Remote, then the UI. One stream per Session feeds the run-location picker, the option, the header label, and the card; it opens with the first subscriber, after a `worktreeUi` Session reference has opened the Session's history, closes with the last, and opens again after a transport reset. The run-location picker is the `conversation.hero.runLocation` entry, the branch option the `worktree-ui.option` entry of `conversation.hero.options`, the header label the `worktree-ui.header` entry of `conversation.session.header.actions` at order -5, the card the `worktree-ui.progress` entry of `conversation.input.dock` at order 5, the removal dialog the `worktree-ui.remove` entry of `shell.overlay`, and the toast the `worktree-ui.toast` entry of `shell.overlay`. The Session row mark is the `worktree-ui.row` entry of `sidebar.session.row.trailing` at order 5, and the hover section the `worktree-ui.row` entry of `sidebar.session.row.hover` at order 15 ahead of the change request lines the [forge panel](../client-ui-forge/README.md) registers there; both read `projectionValues.sessionWorktree` of the Session list and open no stream. The directory context menu registers `worktree-ui.remove-worktree` at order 200 for the path of the Session's created worktree. The card shows a running creation, with Cancel calling `stopCreation` while a message waits for it, or the failed or stopped attempt a message waits after, with Retry calling `retryWorktree` and Continue without a worktree calling `cancelWorktree`. The settings form is the `plugins.row.config` entry of the forge bundle's `worktree` row and edits that row's `retainOnArchive`. The naming dialog keeps the choice of its prefix checkbox in `localStorage` under `dsh.forge.worktreeNamePrefixed`.

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | `worktreeUi` Remote and its error codes |
| [`src/watch.ts`](src/watch.ts) | State and inspections of one followed Session |
| [`src/types.ts`](src/types.ts) | Browser-safe state types and Remote error codes |
| [`src/client/mount.ts`](src/client/mount.ts) | Slot entries, state streams, archive notices, and the settings form |
| [`src/client/source.ts`](src/client/source.ts) | State stream of one Session |
| [`src/client/WorktreeToggle.tsx`](src/client/WorktreeToggle.tsx) | New Session branch option and its base menu |
| [`src/client/RunLocationPicker.tsx`](src/client/RunLocationPicker.tsx) | New Session run-location menu: Local or New worktree |
| [`src/client/WorktreeHeader.tsx`](src/client/WorktreeHeader.tsx) | Worktree branch in the Session header and its directory menu trigger |
| [`src/client/RemoveWorktreeConfirmation.tsx`](src/client/RemoveWorktreeConfirmation.tsx) | Remove worktree confirmation dialog |
| [`src/client/base-list.tsx`](src/client/base-list.tsx) | Search state and status rows of the base menu |
| [`src/client/WorktreeNameDialog.tsx`](src/client/WorktreeNameDialog.tsx) | Naming dialog of a worktree branch |
| [`src/client/branch-name.ts`](src/client/branch-name.ts) | Branch-name rules the dialog checks while a name is typed |
| [`src/client/worktree-prefix-store.ts`](src/client/worktree-prefix-store.ts) | Remembered choice of the naming dialog's prefix checkbox |
| [`src/client/WorktreeProgress.tsx`](src/client/WorktreeProgress.tsx) | Worktree creation and removed-worktree card |
| [`src/client/SessionListWorktree.tsx`](src/client/SessionListWorktree.tsx) | Session row worktree mark and hover card section |
| [`src/client/WorktreeSettings.tsx`](src/client/WorktreeSettings.tsx) | Worktree row settings on the Plugins page |
| [`src/client/worktree-settings-form.ts`](src/client/worktree-settings-form.ts) | Staged values of those settings |
| [`src/client/notices.ts`](src/client/notices.ts) | Notices of worktree actions |
| [`src/client/WorktreeToast.tsx`](src/client/WorktreeToast.tsx) | Toast that shows a notice |
| [`src/client/locales.ts`](src/client/locales.ts) | Dictionaries of the eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Worktree subsystem](../../../docs/subsystems/worktrees.md) — Session worktree types and the service reference.
- [Worktree service](../worktree/README.md) — how a worktree is requested, created, and restored.
- [Forge panel](../client-ui-forge/README.md) — the checkout row's Restore, and the change request lines after the worktree lines in a Session row's hover card.
- [Conversation slots](../../client/ui-conversation/README.md) — the New Session row and the dock above the composer.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [worktree service](../worktree/README.md#model-experience) and the working-directory service: the notice about a Session's new worktree joins the first request's messages, and Continue in the project queues the same kind of notice for the next request.

#### KV Cache effect

None for a new worktree, as its notice belongs to the first request of the Session, before any cached prefix exists. A notice after Continue in the project is appended after the cached prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Retained checkouts** — the worktree service creates a requested worktree only before a Session's first step and never removes branches; a failed or cancelled attempt can leave its branch or checkout behind, and removing a created worktree deletes only its directory. Generated branch names come from the Session id and random digits, not from the Session title, which does not exist yet; a name chosen in the naming dialog replaces them.
- **Removing a worktree** — removal moves the Session to the project directory and deletes the created worktree's checkout while keeping its branch and commits; other Sessions that work in that checkout are not consulted, and a locked or otherwise failing checkout reports Git's reason. A `.worktreeinclude` file edited after it was copied in counts as a local change, so the checkout is kept until the removal is forced or the file is restored. The Remove worktree menu entry appears only for the path of the Session's created worktree.
- **Messages during a turn** — a message that enters while the Agent runs a turn or other maintenance gets no hold: a requested worktree is then created at the first step, where a failure ends the turn without the message, and a removed worktree is not checked, so the working-directory service moves the Session back to the project directory.
- **Waiting messages** — while a message waits, the Agent stays idle in maintenance and the composer offers no stop; the card's actions, the Agent's cancellation, or the Remote's stop release it, and callers that wait for the Agent to become idle wait as well.
- **Restoring** — restoring recreates the checkout from the branch, or from the commit the branch started from when the branch is gone; changes that were never committed are lost with the removed directory. The [worktree service](../worktree/README.md#use-this-package) validates the recorded target and removes only its missing, unlocked registration. An existing or incomplete directory stays blocked; preserve its files and remove the directory before retrying, or continue in the source project.
- **Linked-worktree projects** — the option is unavailable when the project is itself a linked worktree, unless the sandbox policy grants its Git directory: under workspace-write that directory lies outside the writable root, so neither the new branch nor later commits could be written. On macOS and Linux the worktree service's [linked-worktree grant](../sandbox-policy-git/README.md) registers it for each Session, which makes the option available there. A grant registered while the option shows takes effect at the next inspection. Windows processes ignore such grants, so there the option is offered and creation fails. Commits inside a created worktree need the grant too, as the [worktree service](../worktree/README.md#known-limitations-and-deferred-work) describes.
- **Unopened Sessions in the list** — the Session list reads the worktree of a Session that is not loaded from its cached summary: the hover card of a Session without a cached summary names no worktree until the Session is opened.
- **Lost stream** — when the state stream of a Session ends while the option or the card shows, both disappear until the connection is established again or a surface subscribes anew; there is no manual retry.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
