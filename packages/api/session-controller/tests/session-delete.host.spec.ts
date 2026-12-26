/**
 * Session Controller `deleteSession`: the live Agent and its Session go away,
 * the Workspace registries drop the Session, the stored log is removed, the
 * projection-cache record goes with it, and the removal is announced so
 * clients drop the row. The composed case boots the real Session store, Agent
 * registry, Workspace registry, projection cache and JSONL persistence over
 * one temporary directory.
 */

import { readFileSync } from 'node:fs'
import { access, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { MemorySessionDataService, createLiveSession, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionProjectionCache, { projectionCacheDomainSpec } from '@deepseek-ai/dsh-session-projection-cache'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { createSessionTestRemote } from './test-remote.ts'

const SESSION = 'session-delete' as SessionId
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

interface Fixture {
  /** Delete failures the fake persistence raises. */
  readonly failure?: Error
  /** Omit the persistence service entirely. */
  readonly persistence?: boolean
}

async function fixture(options: Fixture = {}) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  const order: string[] = []
  const forgetSession = vi.fn(async (sessionId: SessionId) => { order.push(`forget:${sessionId}`) })
  ctx.provide('workspaceRegistry', { forgetSession } as never)
  if (options.persistence !== false) {
    ctx.provide('sessionPersistence', {
      reserveDeletion: vi.fn(async (sessionId: SessionId) => ({
        delete: async () => {
          order.push(`delete:${sessionId}`)
          if (options.failure !== undefined) throw options.failure
        },
        release: async () => {},
        [Symbol.asyncDispose]: async () => {},
      })),
    } as never)
  }
  // Eviction is the registry's teardown capability; this fixture stands in for
  // it and reports the Session gone afterwards.
  const evict = vi.fn(async (sessionId: SessionId) => {
    order.push(`evict:${sessionId}`)
    return true
  })
  vi.spyOn(ctx.agents, 'evict').mockImplementation(evict)
  vi.spyOn(ctx.agents, 'get').mockReturnValue(undefined)
  const deleted = vi.fn()
  ctx.on('api-session/deleted', deleted)
  const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  return { ctx, remote, order, forgetSession, deleted, evict }
}

describe('deleteSession projection-cache removal', () => {
  it('removes the record after the stored log, and only when the cache is mounted', () => {
    // The composed cases above drive real deletes; the cache is an optional
    // peer, so this case pins the order the required ones cannot vary.
    const source = readFileSync(fileURLToPath(new URL('../src/commands.ts', import.meta.url)), 'utf8')
    const body = source.slice(source.indexOf('async deleteSession('), source.indexOf('async fork('))
    const log = body.indexOf('await persisted.reserveDeletion(sessionId)')
    const record = body.indexOf("this.ctx.get('sessionProjectionCache')?.deletedSession(sessionId)")
    expect(log).toBeGreaterThan(-1)
    expect(record).toBeGreaterThan(log)
  })
})

describe('sessions.deleteSession', () => {
  it('drops the Workspace entry, deletes the stored log, and announces the removal', async () => {
    const f = await fixture()
    expect(await f.remote.deleteSession({ sessionId: SESSION })).toEqual({ ok: true, value: { sessionId: SESSION } })
    expect(f.order).toEqual([`evict:${SESSION}`, `forget:${SESSION}`, `delete:${SESSION}`])
    expect(f.deleted).toHaveBeenCalledWith(SESSION)
  })

  it('reports a storage failure without announcing the removal', async () => {
    const f = await fixture({ failure: new Error('disk full') })
    expect(await f.remote.deleteSession({ sessionId: SESSION })).toMatchObject({
      ok: false, error: { code: 'session/delete-unavailable', details: { sessionId: SESSION, reason: 'storage' } },
    })
    expect(f.deleted).not.toHaveBeenCalled()
  })

  it('reports a missing persistence service as an internal error without touching the registry', async () => {
    const f = await fixture({ persistence: false })
    expect(await f.remote.deleteSession({ sessionId: SESSION })).toMatchObject({
      ok: false, error: { code: 'gateway/internal', message: expect.stringContaining('persistence') as string },
    })
    expect(f.forgetSession).not.toHaveBeenCalled()
  })
})

describe('sessions.deleteSession live-agent refusal', () => {
  it('refuses with the running reason while an Agent the registry does not own is still live', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = await createLiveSession(ctx, { id: SESSION, meta: { cwd: '/source' } })
    await registerTestAgent(ctx, { id: session.id, session, status: 'idle', ctx } as never)
    ctx.provide('workspaceRegistry', { forgetSession: vi.fn(async () => {}) } as never)
    ctx.provide('sessionPersistence', {
      reserveDeletion: vi.fn(async () => ({
        delete: vi.fn(async () => {}),
        release: vi.fn(async () => {}),
        [Symbol.asyncDispose]: vi.fn(async () => {}),
      })),
    } as never)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    // A startup-registered agent keeps its own teardown, so eviction reports false and the delete must refuse.
    expect(await remote.deleteSession({ sessionId: SESSION })).toMatchObject({
      ok: false,
      error: { code: 'session/delete-unavailable', details: { sessionId: SESSION, reason: 'running' } },
    })
    await ctx.fiber.dispose()
  })
})

/** One Host process over `root`: the real registries, projection cache, and JSONL persistence. */
async function boot(root: string): Promise<Context> {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'logs'), compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  // The Workspace registry and the projection cache persist through the storage stack.
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json', routes: {} })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 100, writeIntervalMs: 60_000 })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentLoop, { agents: [] })
  return ctx
}

/** The projection-cache record document for one Session id. */
const cacheRecordPath = (root: string, id: SessionId): string =>
  join(root, 'storage', projectionCacheDomainSpec.name, 'sessions', `${id}.json`)

/** The live Agent's Session; the assertions below need it for checkpoints and headers. */
const requireSession = (ctx: Context, id: SessionId): Session => {
  const session = ctx.agents.get(id)?.session
  if (session === undefined) throw new Error(`session "${id}" is not live`)
  return session
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

describe('sessions.deleteSession over the real Session, Agent and Workspace registries', () => {
  it('evicts the live agent, deletes the stored log, and clears the Workspace entries', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-delete-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const ctx = await boot(root)
    // The registry path every consumer uses, so the stored Session exists and owns a write handle.
    await ctx.agents.create({ sessionId: SESSION, meta: { cwd: root } })
    expect(ctx.agents.get(SESSION)).toBeDefined()
    expect(await ctx.sessionPersistence.stat(SESSION)).toBeDefined()
    const workspace = await ctx.workspaceRegistry.create(root)
    await workspace.attachSession(SESSION)
    await ctx.workspaceRegistry.pinSession(SESSION)
    await ctx.sessionProjectionCache.write(requireSession(ctx, SESSION))
    expect(await exists(cacheRecordPath(root, SESSION))).toBe(true)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: root })

    expect(await remote.deleteSession({ sessionId: SESSION })).toEqual({ ok: true, value: { sessionId: SESSION } })

    expect(ctx.agents.get(SESSION)).toBeUndefined()
    expect(ctx.sessions.get(SESSION)).toBeUndefined()
    expect(await ctx.sessionPersistence.stat(SESSION)).toBeUndefined()
    expect(ctx.workspaceRegistry.pinnedSessionIds).not.toContain(SESSION)
    expect(ctx.workspaceRegistry.list().flatMap(entity => [...entity.sessionIds])).not.toContain(SESSION)
    // Without a record, no copy of the conversation outlives the log.
    expect(await exists(cacheRecordPath(root, SESSION))).toBe(false)
  }, 60_000)

  it('keeps a live Session\'s cache record across a restart', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-delete-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const first = await boot(root)
    await first.agents.create({ sessionId: SESSION, meta: { cwd: root } })
    await first.sessionProjectionCache.write(requireSession(first, SESSION))
    expect(await exists(cacheRecordPath(root, SESSION))).toBe(true)
    await first.fiber.dispose()

    // The next startup keeps every record a stored log backs.
    await boot(root)

    expect(await exists(cacheRecordPath(root, SESSION))).toBe(true)
  }, 60_000)
})
