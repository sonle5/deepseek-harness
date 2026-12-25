/**
 * Session Controller `moveToWorkspace`: refusal before any write, the
 * registry move and working-directory change inside one Agent maintenance
 * task, and failure mapping. Refusal and failure cases use structural
 * doubles for the Workspace registry and working-directory service; the
 * composed case boots both for real.
 */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { MemorySessionDataService, createLiveSession, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { WorkingDirectoryError } from '@deepseek-ai/dsh-working-directory'
import { WorkspaceActiveSessionError, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { createSessionTestRemote } from './test-remote.ts'

const SESSION = 'session-move' as SessionId
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const TARGET = WorkspaceId('00000000-0000-4000-8000-000000000001')

interface Fixture {
  readonly status?: 'idle' | 'running'
  readonly targetStatus?: 'ok' | 'missing-dir'
  readonly busy?: boolean
  readonly move?: () => Promise<void>
  readonly undo?: () => Promise<void>
  readonly set?: (path: string) => Promise<string>
  readonly workingDirectory?: boolean
}

async function fixture(options: Fixture = {}) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  const order: string[] = []
  const moveSession = vi.fn(async (sessionId: SessionId, workspaceId: WorkspaceId) => {
    order.push(`move:${sessionId}:${workspaceId}`)
    await options.move?.()
  })
  const undoMoveSession = vi.fn(async (sessionId: SessionId) => {
    order.push(`undo:${sessionId}`)
    await options.undo?.()
  })
  const workspace = { id: TARGET, defaultEnvironmentId: 'target-env' }
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === TARGET ? workspace : undefined,
    environments: {
      mainDirectory: () => '/target',
      unavailable: (resources: readonly unknown[]) => Promise.resolve(options.targetStatus === 'missing-dir' ? resources : []),
    },
    moveSession,
    undoMoveSession,
  } as never)
  const set = vi.fn(async (agent: Agent, path: string, signal: AbortSignal) => {
    expect(signal).toBeInstanceOf(AbortSignal)
    order.push(`set:${agent.id}:${path}`)
    return await (options.set ?? (value => Promise.resolve(value)))(path)
  })
  if (options.workingDirectory !== false) ctx.provide('workingDirectory', { set } as never)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const session = await createLiveSession(ctx, { id: SESSION, meta: { cwd: '/source' } })
  const runMaintenance = vi.fn(<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    if (options.busy === true) throw new Error('agent already has active work')
    order.push('maintenance')
    return task(new AbortController().signal)
  })
  await registerTestAgent(ctx, { id: session.id, session, status: options.status ?? 'idle', ctx, runMaintenance } as never)
  const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  return { remote, moveSession, undoMoveSession, set, runMaintenance, order, warn }
}

describe('sessions.moveToWorkspace', () => {
  it('moves the Session in the registry, then sets its directory, inside one maintenance task', async () => {
    const f = await fixture()
    const moved = await f.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })
    expect(moved).toEqual({ ok: true, value: { workspaceId: TARGET, cwd: '/target' } })
    expect(f.order).toEqual(['maintenance', `move:${SESSION}:${TARGET}`, `set:${SESSION}:/target`])
  })

  it('refuses an unknown Workspace before touching the Session', async () => {
    const f = await fixture()
    const other = WorkspaceId('00000000-0000-4000-8000-0000000000ff')
    const moved = await f.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: other })
    expect(moved).toMatchObject({ ok: false, error: { code: 'workspace/not-found', details: { workspaceId: other } } })
    expect(f.order).toEqual([])
  })

  it('refuses a running Session, and one whose Agent is busy with maintenance, without writing', async () => {
    const running = await fixture({ status: 'running' })
    expect(await running.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'session/move-unavailable', details: { sessionId: SESSION, reason: 'running' } },
    })
    expect(running.runMaintenance).not.toHaveBeenCalled()

    const busy = await fixture({ busy: true })
    expect(await busy.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'session/move-unavailable', details: { reason: 'running' } },
    })
    expect(busy.order).toEqual([])
  })

  it('refuses a Workspace whose directory is missing before the registry move', async () => {
    const f = await fixture({ targetStatus: 'missing-dir' })
    expect(await f.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'session/move-unavailable', details: { reason: 'missing-directory' } },
    })
    expect(f.order).toEqual([])
  })

  it('maps registry activity and directory disappearance to their refusal reasons', async () => {
    const active = await fixture({ move: () => Promise.reject(new WorkspaceActiveSessionError(SESSION, [{ kind: 'turn' }], 'move')) })
    expect(await active.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'session/move-unavailable', details: { reason: 'running' } },
    })
    expect(active.set).not.toHaveBeenCalled()
    expect(active.undoMoveSession).not.toHaveBeenCalled()

    const vanished = await fixture({
      set: () => Promise.reject(new WorkingDirectoryError('gone', 'WORKING_DIRECTORY_NOT_FOUND')),
    })
    expect(await vanished.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'session/move-unavailable', details: { reason: 'missing-directory' } },
    })
    // The directory change runs after the registry move, so a refusal returns that grouping.
    expect(vanished.order).toEqual(['maintenance', `move:${SESSION}:${TARGET}`, `set:${SESSION}:/target`, `undo:${SESSION}`])
    expect(vanished.warn).not.toHaveBeenCalled()
  })

  it('reports the directory failure and logs a regrouping that could not be undone', async () => {
    const stuck = await fixture({
      set: () => Promise.reject(new WorkingDirectoryError('gone', 'WORKING_DIRECTORY_NOT_FOUND')),
      undo: () => Promise.reject(new Error('registry closed')),
    })
    expect(await stuck.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'session/move-unavailable', details: { reason: 'missing-directory' } },
    })
    expect(stuck.warn).toHaveBeenCalledWith(expect.stringContaining(`session "${SESSION}" stayed grouped`) as string)
  })

  it('reports other failures, and a missing working-directory service, as internal errors', async () => {
    const unavailable = await fixture({
      set: () => Promise.reject(new WorkingDirectoryError('disposed', 'WORKING_DIRECTORY_UNAVAILABLE')),
    })
    expect(await unavailable.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'gateway/internal', message: expect.stringContaining('disposed') as string },
    })

    const storage = await fixture({ move: () => Promise.reject(new Error('disk full')) })
    expect(await storage.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'gateway/internal', message: expect.stringContaining('disk full') as string },
    })

    const absent = await fixture({ workingDirectory: false })
    expect(await absent.remote.moveToWorkspace({ sessionId: SESSION, workspaceId: TARGET })).toMatchObject({
      ok: false, error: { code: 'gateway/internal' },
    })
    expect(absent.order).toEqual([])
  })
})

describe('sessions.setDirectory', () => {
  it('sets the Session directory inside one maintenance task and reports the committed path', async () => {
    const f = await fixture()
    expect(await f.remote.setDirectory({ sessionId: SESSION, path: '/chosen' })).toEqual({ ok: true, value: { cwd: '/chosen' } })
    expect(f.order).toEqual(['maintenance', `set:${SESSION}:/chosen`])
  })

  it('refuses a running Session, and one whose Agent is busy with maintenance, without writing', async () => {
    const running = await fixture({ status: 'running' })
    expect(await running.remote.setDirectory({ sessionId: SESSION, path: '/chosen' })).toMatchObject({
      ok: false, error: { code: 'session/directory-unavailable', details: { sessionId: SESSION, reason: 'running' } },
    })
    expect(running.runMaintenance).not.toHaveBeenCalled()

    const busy = await fixture({ busy: true })
    expect(await busy.remote.setDirectory({ sessionId: SESSION, path: '/chosen' })).toMatchObject({
      ok: false, error: { code: 'session/directory-unavailable', details: { reason: 'running' } },
    })
    expect(busy.set).not.toHaveBeenCalled()
  })

  it.each(['WORKING_DIRECTORY_NOT_FOUND', 'WORKING_DIRECTORY_INVALID'] as const)(
    'maps %s to the missing-directory refusal',
    async (code) => {
      const f = await fixture({ set: () => Promise.reject(new WorkingDirectoryError('no such folder', code)) })
      expect(await f.remote.setDirectory({ sessionId: SESSION, path: '/chosen' })).toMatchObject({
        ok: false, error: { code: 'session/directory-unavailable', details: { reason: 'missing-directory' } },
      })
    },
  )

  it('reports other failures, and a missing working-directory service, as internal errors', async () => {
    const unavailable = await fixture({
      set: () => Promise.reject(new WorkingDirectoryError('disposed', 'WORKING_DIRECTORY_UNAVAILABLE')),
    })
    expect(await unavailable.remote.setDirectory({ sessionId: SESSION, path: '/chosen' })).toMatchObject({
      ok: false, error: { code: 'gateway/internal', message: expect.stringContaining('disposed') as string },
    })

    const absent = await fixture({ workingDirectory: false })
    expect(await absent.remote.setDirectory({ sessionId: SESSION, path: '/chosen' })).toMatchObject({
      ok: false, error: { code: 'gateway/internal' },
    })
    expect(absent.order).toEqual([])
  })
})

describe('sessions.moveToWorkspace over the real registry and working-directory service', () => {
  it('regroups the Session, logs the directory change, and persists the move', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-move-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'source')
    const target = join(root, 'target')
    await mkdir(source)
    await mkdir(target)
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectoryService, { defaultDirectory: root })
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'logs'), compression: 'none' })
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: join(root, 'storage') })
    await ctx.plugin(StorageDomain, { backend: 'json', routes: {} })
    await ctx.plugin(WorkspaceRegistry)

    const session = await createLiveSession(ctx, { id: SESSION, meta: { cwd: source } })
    await registerTestAgent(ctx, {
      id: session.id, session, status: 'idle', ctx,
      runMaintenance: <T>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal),
    } as never)
    const home = await ctx.workspaceRegistry.create(source)
    await home.attachSession(SESSION)
    const destination = await ctx.workspaceRegistry.create(target)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: root })

    const moved = await remote.moveToWorkspace({ sessionId: SESSION, workspaceId: destination.id })
    expect(moved).toEqual({ ok: true, value: { workspaceId: destination.id, cwd: target } })
    expect(home.sessionIds).toEqual([])
    expect(destination.sessionIds).toEqual([SESSION])
    expect(ctx.workingDirectory.get(session)).toBe(target)
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data))
      .toEqual([expect.objectContaining({ cwd: target })])
    expect(ctx.workspaceRegistry.relocatedPath(SESSION)).toBe(target)
  })
})
