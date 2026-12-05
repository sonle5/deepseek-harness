/**
 * Session Controller `deleteSession`: the live Agent and its Session go away,
 * the Workspace registries drop the Session, the stored log is removed, and
 * the removal is announced so clients drop the row. The composed case boots
 * the real Session store, Agent registry, Workspace registry and JSONL
 * persistence over one temporary directory.
 */

import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import type { SessionId } from '@deepseek-ai/dsh-session'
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
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  const order: string[] = []
  const forgetSession = vi.fn(async (sessionId: SessionId) => { order.push(`forget:${sessionId}`) })
  ctx.provide('workspaceRegistry', { forgetSession } as never)
  if (options.persistence !== false) {
    ctx.provide('sessionPersistence', {
      delete: vi.fn(async (sessionId: SessionId) => {
        order.push(`delete:${sessionId}`)
        if (options.failure !== undefined) throw options.failure
      }),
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
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const session = ctx.sessions.create(SESSION, { meta: { cwd: '/source' } })
    await ctx.agents.register({ id: session.id, session, status: 'idle', ctx } as never)
    ctx.provide('workspaceRegistry', { forgetSession: vi.fn(async () => {}) } as never)
    ctx.provide('sessionPersistence', { delete: vi.fn(async () => {}) } as never)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })

    // A startup-registered agent keeps its own teardown, so eviction reports false and the delete must refuse.
    expect(await remote.deleteSession({ sessionId: SESSION })).toMatchObject({
      ok: false,
      error: { code: 'session/delete-unavailable', details: { sessionId: SESSION, reason: 'running' } },
    })
    await ctx.fiber.dispose()
  })
})

describe('sessions.deleteSession over the real Session, Agent and Workspace registries', () => {
  it('evicts the live agent, deletes the stored log, and clears the Workspace entries', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-delete-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'logs'), compression: 'none' })
    // The Workspace registry persists through the storage stack.
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: join(root, 'storage') })
    await ctx.plugin(StorageDomain, { backend: 'json', routes: {} })
    await ctx.plugin(WorkspaceRegistry)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentLoop, { agents: [] })
    // The registry path every consumer uses, so the stored Session exists and owns a write handle.
    await ctx.agents.create({ sessionId: SESSION, meta: { cwd: root } })
    expect(ctx.agents.get(SESSION)).toBeDefined()
    expect(await ctx.sessionPersistence.stat(SESSION)).toBeDefined()
    const workspace = await ctx.workspaceRegistry.create(root)
    await workspace.attachSession(SESSION)
    await ctx.workspaceRegistry.pinSession(SESSION)
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: root })

    expect(await remote.deleteSession({ sessionId: SESSION })).toEqual({ ok: true, value: { sessionId: SESSION } })

    expect(ctx.agents.get(SESSION)).toBeUndefined()
    expect(ctx.sessions.get(SESSION)).toBeUndefined()
    expect(await ctx.sessionPersistence.stat(SESSION)).toBeUndefined()
    expect(ctx.workspaceRegistry.pinnedSessionIds).not.toContain(SESSION)
    expect(ctx.workspaceRegistry.list().flatMap(entity => [...entity.sessionIds])).not.toContain(SESSION)
  }, 60_000)
})
