/** Desktop thread links open known Sessions after the lists load and copy the main-view Session's link. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ShortcutCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { DesktopThreadLinks } from '../src/types.ts'
import { desktopThreadLinks, openThreadLinks, registerCopyThreadLinkCommand } from '../src/client/thread-links.ts'
import { en, zh } from '../src/client/locales.ts'

const sid = (value: string) => value as SessionId
const row = (id: string, rest: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id), title: id, displayTitle: id, cwd: '/workspace', blank: false, running: false, updatedAt: 0, retainedBy: {}, ...rest,
})

function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const sessions = createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'pending', projectionsBySession: {} })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [], pinnedSessionIds: [], archivedSessionIds: [], state: 'idle', phase: 'pending', error: null,
  })
  let deliver: ((sessionId: string) => void) | undefined
  const stop = vi.fn()
  const links: DesktopThreadLinks = {
    copy: vi.fn(async () => true),
    subscribe: vi.fn((listener: (sessionId: string) => void) => { deliver = listener; return stop }),
  }
  const open = vi.fn<(id: SessionId) => void>()
  const notify = vi.fn()
  const fiber = ctx.plugin({ apply: (plugin: Context) => {
    openThreadLinks(plugin, links, { list: sessions }, { list: workspaces }, open, notify)
  } })
  return { fiber, sessions, workspaces, deliver: (id: string) => { deliver!(id) }, stop, open, notify }
}

it('reads the bridge only from a Desktop document', () => {
  const threadLinks = { copy: vi.fn(), subscribe: vi.fn() }
  expect(desktopThreadLinks({ dshDesktop: { protocolVersion: 1, threadLinks } })).toBe(threadLinks)
  expect(desktopThreadLinks({ dshDesktop: { protocolVersion: 1 } })).toBeUndefined()
  expect(desktopThreadLinks({})).toBeUndefined()
  expect(desktopThreadLinks()).toBeUndefined()
})

it('opens the latest link once both lists are ready and stops with the plugin', async () => {
  const b = bench()
  await b.fiber.await()
  b.deliver('session-old')
  b.deliver('session-a')
  b.sessions.set({ ids: [sid('session-a')], byId: { [sid('session-a')]: row('session-a') }, phase: 'ready', projectionsBySession: {} })
  expect(b.open).not.toHaveBeenCalled()
  b.workspaces.set({ ...b.workspaces.getSnapshot(), phase: 'ready' })
  expect(b.open).toHaveBeenCalledExactlyOnceWith('session-a')
  b.sessions.set({ ...b.sessions.getSnapshot() })
  expect(b.open).toHaveBeenCalledOnce()
  b.deliver('session-a')
  expect(b.open).toHaveBeenCalledTimes(2)
  expect(b.notify).not.toHaveBeenCalled()
  await b.fiber.dispose()
  expect(b.stop).toHaveBeenCalledOnce()
})

it('shows a notice instead of navigating for an unknown or archived Session', async () => {
  const b = bench()
  await b.fiber.await()
  b.sessions.set({ ids: [sid('session-a')], byId: { [sid('session-a')]: row('session-a') }, phase: 'ready', projectionsBySession: {} })
  b.workspaces.set({ ...b.workspaces.getSnapshot(), archivedSessionIds: [sid('session-a')], phase: 'ready' })
  b.deliver('session-missing')
  b.deliver('session-a')
  expect(b.notify.mock.calls).toEqual([[{ kind: 'threadLinkNotFound' }], [{ kind: 'archivedNotOpenable' }]])
  expect(b.open).not.toHaveBeenCalled()
})

it('copies the main-view Session link and blocks without a selected non-blank Session', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const commands = new Map<string, ShortcutCommand>()
  const dispose = vi.fn()
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => { commands.set(command.id, command); return dispose } } as never)
  const locale = new LocaleRuntime(ctx)
  locale.register('workspace', { en, zh })
  locale.setLocale('en')
  ctx.provide('locale', locale)
  const list = createSnapshotStore<SessionListState>({
    ids: [sid('a')], byId: { [sid('a')]: row('a', { retainedBy: { mainView: 1 } }) }, phase: 'ready', projectionsBySession: {},
  })
  const copy = vi.fn(async (_id: SessionId) => {})
  const fiber = ctx.plugin({ apply: (plugin: Context) => { registerCopyThreadLinkCommand(plugin, { list }, copy) } })
  await fiber.await()
  const command = commands.get('session.copyLink')!
  const context = { region: 'page', modal: null, target: null } as const
  expect(command.label()).toBe('Copy link to current session')
  expect(command.defaults).toEqual({})
  const resolved = command.resolve(context)
  expect(resolved.status).toBe('handled')
  if (resolved.status === 'handled') resolved.run()
  expect(copy).toHaveBeenCalledExactlyOnceWith('a')
  list.set({ ...list.getSnapshot(), byId: { [sid('a')]: row('a', { retainedBy: { mainView: 1 }, blank: true }) } })
  expect(command.resolve(context)).toEqual({ status: 'blocked', reason: en['shortcut.noSession'] })
  list.set({ ...list.getSnapshot(), byId: { [sid('a')]: row('a') } })
  expect(command.resolve(context)).toEqual({ status: 'blocked', reason: en['shortcut.noSession'] })
  await fiber.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})
