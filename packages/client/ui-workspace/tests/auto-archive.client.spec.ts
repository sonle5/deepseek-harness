import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { startAutoArchive } from '../src/client/auto-archive.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY
const sid = (id: string): SessionId => brandString<SessionId>(id)

function row(id: string, idleDays: number, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return { id: sid(id), displayTitle: id, running: false, blank: false, updatedAt: NOW - idleDays * DAY, retainedBy: {}, ...overrides }
}

function listOf(rows: readonly SessionSummary[], phase: SessionListState['phase'] = 'ready'): SessionListState {
  return { ids: rows.map(r => r.id), byId: Object.fromEntries(rows.map(r => [r.id, r])), phase, projectionsBySession: {} }
}

function registry(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return { items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null, ...overrides }
}

function bench(rows: readonly SessionSummary[], days: number | undefined, options: {
  registry?: WorkspaceSnapshot
  allowed?: (id: SessionId) => boolean
  archive?: (id: SessionId) => Promise<void>
} = {}) {
  const sessions = createSnapshotStore(listOf(rows))
  const workspaces = createSnapshotStore(options.registry ?? registry())
  const daysStore = createSnapshotStore<number | undefined>(days)
  const archive = vi.fn(options.archive ?? (async (id: SessionId) => {
    const current = workspaces.getSnapshot()
    workspaces.set({ ...current, archivedSessionIds: [...current.archivedSessionIds, id] })
  }))
  const stop = startAutoArchive({ sessions, workspaces, days: daysStore, allowed: options.allowed ?? (() => true), archive })
  return { sessions, workspaces, days: daysStore, archive, stop }
}

describe('automatic archive of inactive Sessions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('archives nothing while the setting is off or unsent', () => {
    for (const days of [0, undefined]) {
      const { archive, stop } = bench([row('old', 400)], days)
      vi.advanceTimersByTime(365 * DAY)
      expect(archive).not.toHaveBeenCalled()
      stop()
    }
  })

  it('archives only idle top-level Sessions that are not pinned, archived, blank, running, or held open', async () => {
    const rows = [
      row('idle', 31),
      row('recent', 3),
      row('pinned', 40),
      row('archived', 40),
      row('child', 40, { parentId: sid('idle') }),
      row('subagent', 40, { origin: 'subagent' }),
      row('blank', 40, { blank: true }),
      row('running', 40, { running: true }),
      row('open', 40, { retainedBy: { controllerOperation: 1 } }),
      row('denied', 40),
    ]
    const { archive, stop } = bench(rows, 30, {
      registry: registry({ pinnedSessionIds: [sid('pinned')], archivedSessionIds: [sid('archived')] }),
      allowed: id => id !== sid('denied'),
    })
    await vi.waitFor(() => { expect(archive).toHaveBeenCalledTimes(1) })
    expect(archive).toHaveBeenCalledWith(sid('idle'))
    stop()
  })

  it('waits for both lists to arrive', () => {
    const { sessions, workspaces, archive, stop } = bench([row('idle', 40)], 30, { registry: registry({ phase: 'pending' }) })
    expect(archive).not.toHaveBeenCalled()
    sessions.set(listOf([row('idle', 40)], 'pending'))
    workspaces.set(registry())
    expect(archive).not.toHaveBeenCalled()
    sessions.set(listOf([row('idle', 40)]))
    expect(archive).toHaveBeenCalledWith(sid('idle'))
    stop()
  })

  it('archives a Session when it reaches the inactivity limit and when the limit shortens', () => {
    const { days, archive, stop } = bench([row('soon', 29), row('later', 10)], 30)
    expect(archive).not.toHaveBeenCalled()
    vi.advanceTimersByTime(DAY)
    expect(archive).toHaveBeenCalledWith(sid('soon'))
    days.set(7)
    expect(archive).toHaveBeenLastCalledWith(sid('later'))
    stop()
  })

  it('caps a far timer at the largest timeout and re-arms on expiry', () => {
    const { archive, stop } = bench([row('idle', 0)], 60)
    vi.advanceTimersByTime(2 ** 31 - 1)
    expect(archive).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60 * DAY)
    expect(archive).toHaveBeenCalledWith(sid('idle'))
    stop()
  })

  it('does not repeat an in-flight archive, and retries a rejected Session only after new activity', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let reject: (error: Error) => void = () => {}
    const { sessions, archive, stop } = bench([row('idle', 40)], 30, {
      archive: () => new Promise((_resolve, rejectArchive) => { reject = rejectArchive }),
    })
    sessions.set(listOf([row('idle', 40)]))
    expect(archive).toHaveBeenCalledTimes(1)
    reject(new Error('active'))
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('automatic session archive rejected:', expect.any(Error)) })
    sessions.set(listOf([row('idle', 40)]))
    expect(archive).toHaveBeenCalledTimes(1)
    sessions.set(listOf([row('idle', 35)]))
    expect(archive).toHaveBeenCalledTimes(2)
    stop()
  })

  it('stops observing and cancels its timer when disposed', () => {
    const { sessions, archive, stop } = bench([row('soon', 29)], 30)
    stop()
    vi.advanceTimersByTime(2 * DAY)
    sessions.set(listOf([row('soon', 40)]))
    expect(archive).not.toHaveBeenCalled()
  })
})
