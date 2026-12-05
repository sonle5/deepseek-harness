# Agent Note: Permanent thread delete across both Session persistence backends

Status: implemented

English | [中文](2026-12-03-permanent-thread-delete.zh.md)

## Problem

Archive is the only way to retire a thread. The archive set is a durable registry record, and the Session log stays on disk untouched, so an archived thread is always recoverable and still occupies storage. Users have no way to remove a thread for good, and the sidebar menu, the Archived-only menu and the multi-selection from [#160](https://github.com/sonle5/deployments/deepseek-harness/issues/160) offer no such action.

Deleting is not a client-only change. A thread's durable state lives in more than one place: the Session log written by `SessionPersistence`, the archive and pin sets in the workspace registry, the SQLite provider's routing records, and derived read models such as the search index. A delete that misses one of them reappears after a relaunch, or leaves a row that opens into a missing log.

## Decision

One destructive operation at the Session capability seam, plus one orchestration path from the Web client to it.

### Storage: both backends

`SessionPersistence.delete(id)` is abstract, so every backend states the same preconditions and postconditions: a session is gone from `stat`, `list` and `open` afterwards, and an unknown id resolves without an error, which makes a repeated request from a second surface a no-op.

- **JSONL** refuses while a write handle owns the id (`SessionAlreadyOwnedError`). Otherwise the whole Session directory — every generation and the write lease — is renamed to a `.deleting-<hex>` tombstone beside it and removed. The lease is held across the rename and removal, so no other process can open the Session in that window. Listing skips tombstones, and the provider sweeps them on startup, so a crash between the rename and the removal reclaims the bytes on the next run.
- **SQLite** refuses while a write handle owns the id. With a routing record present, the provider removes the record first and then the rows, so a crash leaves a complete Session its legacy reader still shows rather than a record without a row. The row deletion is one `IMMEDIATE` transaction: the append-only guards are dropped, the Session row goes, then each Segment of its history — with its events, cold archive locator and path rows — goes once no other Session reaches it, and the guards are restored at the end. A prefix an earlier fork still shares stays. The schema version is unchanged. A Session that exists only as a legacy JSONL artifact is removed through the JSONL backend's `deleteJsonl`.

### API: Session controller

`SessionCommands.deleteSession` evicts a live Agent through `AgentRegistry.evict`, which runs the creator's own teardown — stop the loop, drain its closing events, unregister the agent and its Session, unwind the scope. A Session the eviction cannot reach is refused rather than deleted underneath a live writer. The command then drops the Workspace archive, pin and membership entries through `WorkspaceRegistry.forgetSession`, removes the stored log last, and emits `api-session/deleted`. The Session controller relays that event to `api-session/removed`, so the client list drops the row through the path it already had. The endpoint is classified `owner-only` for viewers.

### Client

`Delete chat` sits in the footer band after `Archive` in the row menu, the Archived-only menu and a multi-selection (`Delete N chats`). One dialog covers the batch: it names the chat or counts and lists it, states that the deletion cannot be undone, and warns that running turns stop. The navigation service closes the main view first when it shows a Session being deleted, so no view outlives its record. Success raises one notice with no undo; copy is in all eight locales.

## Alternatives considered

**Soft delete: move the log to a trash directory and sweep later.** Rejected because it keeps the thread recoverable from disk, which contradicts "cannot be undone", and adds a retention policy the issue never asked for.

**Delete in the client by calling persistence directly per backend.** Rejected because both backends expose different storage types, and the read models and archive set would drift out of sync. The operation belongs at the Session capability seam.

**Reuse archive and hide archived rows from the file system.** Rejected because it leaves the bytes and the query index in place; the acceptance criterion is removal from disk and no return after relaunch.

**Delete the SQLite file and rebuild it.** Rejected because the store holds every thread, not one, and rebuilding discards unrelated history.

**Keep the append-only guards and mark rows tombstoned.** Rejected because it grows the recorded tables forever for a feature whose point is reclaiming space. Dropping the guards inside one `IMMEDIATE` transaction keeps the append-only promise for every other writer.

**Deleting a shared fork prefix on either side.** Rejected: a Segment another Session still reaches is not this Session's to remove, so it stays until the last reader goes. A Session always reads its own history, whichever side of a fork was deleted.

## Consequences

- A mistaken delete cannot be undone. The dialog, its destructive button and the absence of any keyboard shortcut bound to delete are the only protections.
- The SQLite store now has a delete path alongside its append-only writes; the guards are dropped and restored inside one transaction, so other writers never observe an unguarded state.
- A crash mid-delete either leaves the whole Session or reclaims it on the next startup; no partial Session is ever readable.
- Deleting a Session whose prefix other threads forked keeps those Segment rows until the last fork goes.
- The project menu keeps its existing behavior; permanent delete of a whole project's threads stays out of scope.
