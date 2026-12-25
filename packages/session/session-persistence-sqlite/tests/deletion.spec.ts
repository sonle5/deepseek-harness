/** Deletion reservation behavior of the SQLite backend. @module */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SessionId, SessionSeq, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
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
})
