/** Shared persistence semantics and SQLite plugin activation. @module */
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { meta, oneTurnLog, runPersistenceContract } from '../../session-persistence/tests/contract.ts'
import { persistenceFixture } from './fixtures/persistence.ts'
import type { SqliteSessionPersistence } from '../src/persistence.ts'
import { headSegment, routeOf, storedEvents } from './fixtures/store.ts'

runPersistenceContract('sqlite', async () => {
  const fixture = await persistenceFixture()
  const backend = await fixture.mount('sqlite')
  return {
    persistence: backend.persistence,
    dispose: () => backend.context.fiber.dispose(),
    reopen: async () => {
      const reopened = await fixture.mount('sqlite')
      return { persistence: reopened.persistence, dispose: () => reopened.context.fiber.dispose() }
    },
  }
})

describe('SQLite persistence plugin', () => {
  it('registers the service before creating the database and initializes on first create', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    expect(persistence).toBeDefined()
    expect(await persistence.list()).toEqual([])
    expect(await readdir(fixture.root)).toEqual([])
    const writer = await persistence.create(meta('first-create'))
    await writer.flush()
    await writer.close()
    expect(await readdir(join(fixture.root, '.segments'))).toContain('sessions.sqlite')
  })

  it('stores one complete logical event stream in an independent root segment', async () => {
    const fixture = await persistenceFixture()
    const { persistence, context } = await fixture.mount('sqlite')
    const header = meta('root-segment', '/workspace')
    const events = oneTurnLog()
    const writer = await persistence.create(header)
    await writer.append(events)
    await writer.close()
    await context.fiber.dispose()
    const db = new DatabaseSync(join(fixture.root, '.segments', 'sessions.sqlite'))
    try {
      const stored = db.prepare('SELECT header FROM sessions WHERE session_id = ?').get(header.id)
      expect(JSON.parse(String(stored?.header))).toEqual({ ...header, delegationDepth: 0 })
      const head = headSegment(db, header.id)
      expect(db.prepare('SELECT parent_id, base_seq FROM segments WHERE segment_id = ?').get(head)).toEqual({ parent_id: null, base_seq: 0 })
      expect(storedEvents(db, head)).toEqual(events)
    } finally {
      db.close()
    }
  })

  it('keeps the default JSONL provider independent of SQLite storage', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('jsonl')
    const writer = await persistence.create(meta('default-jsonl', '/workspace'))
    await writer.append(oneTurnLog())
    await writer.close()
    expect(await readdir(fixture.root)).not.toContain('.segments')
  })

  it('drains live Session events before provider disposal', async () => {
    const fixture = await persistenceFixture()
    const { persistence, context } = await fixture.mount('sqlite')
    const session = context.sessions.create(meta('shutdown-drain').id)
    await persistence.create(session.header)
    const events = [
      session.append('turn/start', { turn: 1 }),
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
    ]
    await context.fiber.dispose()
    const reopened = await fixture.mount('sqlite')
    const reader = await reopened.persistence.open(session.id, 'read')
    expect((await reader.read()).events).toEqual(events)
    await reader.close()
  })
})

/** A closing turn that follows a fork marker, keeping the child log contiguous and valid. */
function secondTurn(startSeq: number, turn = 2): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(startSeq), time: 9, data: { turn } },
    { type: 'turn/end', seq: SessionSeq(startSeq + 1), time: 10, data: { turn, reason: { kind: 'completed' } } },
  ]
}

describe('permanent delete', () => {
  it('removes a fork child without touching the prefix Segment its parent still shares', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    const parent = await persistence.create(meta('shared-parent', '/work'))
    const events = oneTurnLog()
    await parent.append(events)
    await parent.close()
    const cut = events.length - 2
    const marker: SessionEvent<'session/end-seed'> = { type: 'session/end-seed', seq: SessionSeq(cut), time: 0, data: { inherited: true } }
    const child = await persistence.create({ ...meta('shared-child', '/work'), isSeeded: true }, {
      inheritedEventCount: SessionLogOffset(cut),
      parentSource: {
        sessionId: parent.id,
        endSeq: SessionLogOffset(cut),
        events: [...events.slice(0, cut), marker, ...events.slice(cut + 1)],
      },
    })
    await child.close()

    await persistence.delete(child.id)

    expect(await persistence.stat(child.id)).toBeUndefined()
    const reader = await persistence.open(parent.id, 'read')
    try {
      expect((await reader.read()).events).toEqual(events)
    } finally {
      await reader.close()
    }
  })

  it('removes the parent Session while the child keeps the prefix it shares', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    const parent = await persistence.create(meta('fork-parent', '/work'))
    const events = oneTurnLog()
    await parent.append(events)
    await parent.close()
    // A fork stores its own complete copy; the guard is that removing either one leaves the other whole.
    const cut = events.length
    const marker: SessionEvent<'session/end-seed'> = { type: 'session/end-seed', seq: SessionSeq(cut), time: 0, data: { inherited: true } }
    const childEvents = [...events, marker, ...secondTurn(cut + 1)]
    const child = await persistence.create({ ...meta('fork-child', '/work'), isSeeded: true }, {
      inheritedEventCount: SessionLogOffset(cut),
      parentSource: { sessionId: parent.id, endSeq: SessionLogOffset(cut), events: childEvents },
    })
    await child.close()

    await persistence.delete(parent.id)

    expect(await persistence.stat(parent.id)).toBeUndefined()
    const reader = await persistence.open(child.id, 'read')
    try {
      expect((await reader.read()).events).toEqual(childEvents)
    } finally {
      await reader.close()
    }
  })

  it('reclaims legacy JSONL tombstones at startup through its legacy reader', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    // A tombstone beside a real project directory is what a crashed JSONL delete leaves.
    const project = join(fixture.root, '--work--')
    await mkdir(project, { recursive: true })
    const tombstone = join(project, '.gone.deleting-0123456789ab')
    await mkdir(tombstone)

    await (persistence as SqliteSessionPersistence).sweepDeleted()

    expect(await readdir(project)).toEqual([])
  })

  it('deletes a Session that exists only as a legacy JSONL artifact, and ignores an unknown id', async () => {
    const fixture = await persistenceFixture()
    const legacy = await fixture.mount('jsonl')
    const m = meta('legacy-only', '/work')
    const writer = await legacy.persistence.create(m)
    await writer.append(oneTurnLog())
    await writer.close()
    await legacy.context.fiber.dispose()
    const { persistence } = await fixture.mount('sqlite')

    await persistence.delete(m.id)

    expect(await persistence.stat(m.id)).toBeUndefined()
    // An unknown id stays a no-op later in the same run.
    await expect(persistence.delete(m.id)).resolves.toBeUndefined()
  })

  it('reports an unknown Session whose database row was removed outside the provider', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    const writer = await persistence.create(meta('stale-record', '/work'))
    await writer.append(oneTurnLog())
    await writer.close()
    expect(await routeOf(fixture.root, writer.id)).toBe('sqlite')
    // A row removed outside the provider leaves the record behind, and the
    // Session is then unknown rather than silently forgotten.
    const db = new DatabaseSync(join(fixture.root, '.segments', 'sessions.sqlite'))
    try {
      db.prepare('DELETE FROM sessions WHERE session_id = ?').run(writer.id)
    } finally {
      db.close()
    }

    // The provider reports the record as unknown; the store's own removal is a
    // no-op for a Session whose row is gone, which is what a concurrent
    // remover leaves behind.
    await expect(persistence.delete(writer.id)).rejects.toMatchObject({ name: 'SessionPersistenceNotFoundError' })
    await expect((persistence as SqliteSessionPersistence)['sqlite'].remove(writer.id)).resolves.toBeUndefined()
  })

  it('removes nothing from a store whose database was never created', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')

    // No database exists yet, so there is no row to remove and nothing to create.
    await expect((persistence as SqliteSessionPersistence)['sqlite'].remove('never-created' as SessionId))
      .resolves.toBeUndefined()
    expect((await readdir(fixture.root)).filter(name => name.endsWith('.sqlite'))).toEqual([])
  })

  it('drops cached handles for the Session it removes', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    const writer = await persistence.create(meta('segmented', '/work'))
    await writer.append(oneTurnLog())
    await writer.close()
    // A read handle open at delete time describes rows the delete removes.
    const reader = await persistence.open(writer.id, 'read')

    await persistence.delete(writer.id)

    expect(await persistence.stat(writer.id)).toBeUndefined()
    // The open handle is dropped with the rows, so it can no longer read them.
    await expect(reader.read()).rejects.toMatchObject({ name: 'SessionPersistenceNotFoundError' })
  })

  it('leaves the append-only guards in place after a delete', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    const writer = await persistence.create(meta('guarded', '/work'))
    await writer.append(oneTurnLog())
    await writer.close()
    await persistence.delete(writer.id)

    // The fixture's own store mounts the database under the storage root.
    const db = new DatabaseSync(join(fixture.root, '.segments', 'sessions.sqlite'))
    try {
      const guards = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('events_no_delete', 'paths_no_delete') ORDER BY name").all()
        .map(row => (row as { name: string }).name)
      expect(guards).toEqual(['events_no_delete', 'paths_no_delete'])
    } finally {
      db.close()
    }
  })
})
