# Agent Note: Permanent thread delete across both Session persistence backends

Status: proposed

English | [中文](2026-12-03-permanent-thread-delete.zh.md)

## Problem

Archive is the only way to retire a thread. The archive set is a durable registry record, and the Session log stays on disk untouched, so an archived thread is always recoverable and still occupies storage. Users have no way to remove a thread for good, and the sidebar menu, the Archived-only menu and the multi-selection from [#160](https://github.com/sonle5/deployments/deepseek-harness/issues/160) offer no such action.

Deleting is not a client-only change. A thread's durable state lives in more than one place: the Session log written by `SessionPersistence`, the archive and pin sets in the workspace registry, and derived read models such as the SQLite Session query index. A delete that misses one of them reappears after a relaunch, or leaves a row that opens into a missing log.

## Proposal

Add one destructive operation, `deleteSession`, to the Session capability seam, and one orchestration path from the Web client to it.

### Storage: both backends

`SessionPersistence` gains an abstract `delete(id, options?)`:

- **Preconditions.** The Session must exist and no handle may hold write ownership. A backend refuses with the existing owned-session error rather than forcing a live writer out; the delete path stops and closes the Session first (see below). Deleting an unknown id resolves without an error, so a repeated request from a second surface is a no-op.
- **Postconditions.** After `delete` resolves, `stat`, `list`, `open` and resume observe no such Session, and its bytes no longer occupy the storage root. A crash mid-delete leaves either the complete Session or no Session, never a partial one that the next read would misparse.

**JSONL.** A Session is a directory (`sessionDir`) of immutable generation files. Delete removes the whole directory: the current generation, any retired generations, and the write-lease file. Directory removal is first made atomic by renaming the directory to a tombstone name inside the same project directory and then removing it recursively, so a crash leaves either the original directory or a tombstone that listing skips and a startup sweep removes.

**SQLite.** A Session is a `traces` row plus the `segments`, `frames` and `segment_ancestors` rows reachable from it. Delete runs in one `IMMEDIATE` transaction: resolve the trace's segment chain, refuse while another live trace still references a shared ancestor segment (fork prefixes may be shared), then delete the trace row and the frames, ancestry and segment rows that become unreferenced. The existing `frames_no_delete` and `ancestors_no_delete` triggers currently make the store append-only; the delete runs inside a dedicated `deleteSession` path that drops and restores those triggers within the same transaction, so no other writer can append to frames that are being removed.

The SQLite store keeps `SCHEMA_VERSION` at 1: no table changes, only a new operation over existing tables. An import of a legacy JSONL Session that is deleted later removes the imported rows the same way.

### API: Session controller to client

`SessionCommands` (and its `@Remote('deleteSession')` method) gains `deleteSession(request)`:

1. Resolve the Session through the client controller and ask the workspace registry to stop its activity when it has any, reusing the existing `workspace/session-activity` providers that archive already consults. A running thread is stopped, and the confirmation dialog says so before the request (`Delete chat? It is running; its current turn will stop.`).
2. Drop the Session from the archive and pin sets in the same durable registry write that removes it from view.
3. Detach it from every Workspace and clear any per-Session client state (open view, drafts for that Session, read-model cache entries).
4. Call `sessionPersistence.delete`.
5. Remove the Session's derived read-model rows through a `session/deleted` registry event, so the SQLite query index does not serve a thread whose log is gone.

Steps 2 to 5 run in that order and a failure after step 2 is reported as "deleted from the app, but the stored log could not be removed" rather than silently leaving a half state. The response carries the deleted id so each surface drops the row at its commit point.

### Stopping an open or running thread

Before deleting, the controller checks for running work with the same providers as archive. An open Session view receives `session/deleted` and closes to the empty state instead of reading a missing log. The persistence write ownership is released by closing the Session's handle first; a handle that cannot be closed within the turn refuses the delete with a retryable error instead of force-deleting under a writer.

### Client

`ui-workspace` adds a `workspace.delete-session` context menu entry after Archive in the thread menu, the Archived-only menu and a multi-selection, labelled `Delete chat` (`Delete 3 chats`). The row selection model from #160 already resolves the batch, so delete reuses `selectionTargets`. One confirmation dialog covers a batch: it names the single thread, or counts the batch and lists each title, states that the deletion cannot be undone, and, when any selected thread is running, says those turns will stop. The action is a destructive-styled primary button; cancel is the default focus. Success shows one notice (`Chat deleted` / `3 chats deleted`), which has no undo.

The project menu is unchanged: permanent delete of a whole project's threads stays out of scope.

## Alternatives considered

**Soft delete: move the log to a trash directory and sweep later.** Rejected because it keeps the thread recoverable from disk, which contradicts "cannot be undone", and adds a retention policy the issue never asked for.

**Delete in the client by calling persistence directly per backend.** Rejected because both backends expose different storage types, and the read models and archive set would drift out of sync. The operation belongs at the Session capability seam.

**Reuse archive and hide archived rows from the file system.** Rejected because it leaves the bytes and the query index in place; the acceptance criterion is removal from disk and no return after relaunch.

**Delete the SQLite file and rebuild it.** Rejected because the store holds every thread, not one, and rebuilding discards unrelated history.

**Keep `frames_no_delete` and mark rows tombstoned.** Rejected because it grows the append-only tables forever for a feature whose point is reclaiming space.

## Acceptance criteria

- The thread menu and the Archived-only menu offer `Delete chat`; with several rows selected, Archive and Delete act on the whole selection and one confirmation covers the batch.
- The confirmation names the thread (or counts and lists the batch), states that the deletion cannot be undone, and says when running turns will be stopped.
- After confirming, the thread is gone from every view (sidebar, search, Recent, archived filter), from the archive and pin sets, and from the storage root; a relaunch does not bring it back.
- Both backends delete: JSONL removes the Session directory, SQLite removes its rows and keeps fork-shared segments that other traces still use.
- A thread with running work is stopped first; deleting an open thread closes its view.
- A second delete of the same id is a no-op.

## Risks

- **Irreversible data loss.** A mistaken delete cannot be undone. Mitigation is the explicit confirmation, the destructive button styling, and no keyboard shortcut bound to delete.
- **Fork-shared segments.** A forked Session may share prefix segments; a naive row delete corrupts the parent or sibling. The SQLite path therefore refuses while any other trace references a segment, and tests cover forked histories.
- **Append-only triggers.** Dropping and restoring them inside one transaction must not widen the window for another writer; the transaction is `IMMEDIATE`, so the write lock is held throughout.
- **Concurrent surfaces.** Two windows deleting the same thread both succeed as no-ops after the first; the response carries the id so both drop the row.
- **Agent Note status.** This note starts in `proposed/` and moves to `implemented/` in the same PR once the code lands.
