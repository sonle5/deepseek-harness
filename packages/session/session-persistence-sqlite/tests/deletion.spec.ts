/** Deletion reservation behavior of the SQLite backend. @module */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SessionId, SessionSeq, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import * as plugin from '../src/index.ts'

const header = (id: string): SessionHeader => ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, cwd: '/work', isSeeded: false })
const EVENTS: SessionEvent[] = [{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }]

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-delete-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  async function mount(): Promise<SessionPersistence> {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(plugin, { root, compression: 'none' })
    return ctx.sessionPersistence
  }
  async function stored(persistence: SessionPersistence, id: string): Promise<void> {
    const handle = await persistence.create(header(id))
    await handle.append(EVENTS)
    await handle.close()
  }
  return { mount, stored }
}

describe('SQLite session deletion reservations', () => {
  it('reports deletion support and removes a reserved Session from stat, list and open', async () => {
    const { mount, stored } = await fixture()
    const persistence = await mount()
    await stored(persistence, 'kept')
    await stored(persistence, 'removed')
    expect(persistence.capabilities()).toEqual({ delete: true })
    const reservation = await persistence.reserveDeletion(SessionId('removed'))
    await reservation.delete()
    expect(await persistence.stat(SessionId('removed'))).toBeUndefined()
    expect((await persistence.list()).map(snapshot => snapshot.header.id)).toEqual(['kept'])
    await expect(persistence.open(SessionId('removed'), 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
    const reader = await persistence.open(SessionId('kept'), 'read')
    expect((await reader.read()).events).toEqual(EVENTS)
    await reader.close()
  })

  it('releases a reservation and rejects reuse after release or delete', async () => {
    const { mount, stored } = await fixture()
    const persistence = await mount()
    await stored(persistence, 'kept')
    const released = await persistence.reserveDeletion(SessionId('kept'))
    await released.release()
    await released.release()
    expect(await persistence.stat(SessionId('kept'))).toBeDefined()
    await expect(released.delete()).rejects.toThrow('the deletion reservation is already released')
    const reservation = await persistence.reserveDeletion(SessionId('kept'))
    await reservation.delete()
    await expect(reservation.delete()).rejects.toThrow('the deletion reservation is already deleted')
    expect(await persistence.stat(SessionId('kept'))).toBeUndefined()
  })

  it('refuses creation and write opens while reserved and admits them after release', async () => {
    const { mount, stored } = await fixture()
    const persistence = await mount()
    await stored(persistence, 'reserved')
    const reservation = await persistence.reserveDeletion(SessionId('reserved'))
    await expect(persistence.create(header('reserved'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await expect(persistence.open(SessionId('reserved'), 'write')).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    const reader = await persistence.open(SessionId('reserved'), 'read')
    expect((await reader.read()).events).toEqual(EVENTS)
    await reader.close()
    await reservation.release()
    const writer = await persistence.open(SessionId('reserved'), 'write')
    await writer.close()
  })

  it('releases the in-process reservation when another provider holds the write lease', async () => {
    const { mount, stored } = await fixture()
    const first = await mount()
    const second = await mount()
    await stored(second, 'locked')
    const writer = await second.open(SessionId('locked'), 'write')
    await expect(first.reserveDeletion(SessionId('locked'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await writer.close()
    await (await first.reserveDeletion(SessionId('locked'))).delete()
    expect(await first.stat(SessionId('locked'))).toBeUndefined()
  })
})
