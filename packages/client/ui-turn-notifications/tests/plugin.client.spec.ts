/** The plugin drives the Desktop bridge from Session status, honours the switch, opens clicked Sessions and cleans up. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { apply as hostApply, Config } from '../src/index.ts'
import type { DesktopTurnAttention, TurnNotificationsConfig } from '../src/types.ts'
import type { NotificationSettings, SettingsRowInjected } from '../src/client/SettingsRow.tsx'

const a = brandString<SessionId>('a')
const idle: SessionStatus = { running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false }
const waiting = { key: 'k', kind: 'approval', sessionId: a } as SessionPendingInteraction
type Carrier = typeof globalThis & { dshDesktop?: { protocolVersion: number; turnAttention?: DesktopTurnAttention } | undefined }

afterEach(() => { delete (globalThis as Carrier).dshDesktop })

function bridge(initiallyBlocked = false) {
  let opened: ((sessionId: SessionId) => void) | undefined
  let blockedListener: ((blocked: boolean) => void) | undefined
  const api = {
    notify: vi.fn(() => Promise.resolve(true)),
    setBadge: vi.fn(() => Promise.resolve()),
    onOpen: vi.fn((listener: (sessionId: SessionId) => void) => { opened = listener; return () => { opened = undefined } }),
    blocked: vi.fn(() => Promise.resolve(initiallyBlocked)),
    onBlockedChange: vi.fn((listener: (blocked: boolean) => void) => {
      blockedListener = listener
      return () => { blockedListener = undefined }
    }),
    openSettings: vi.fn(() => Promise.resolve(true)),
  } satisfies DesktopTurnAttention
  return {
    api, click: (sessionId: SessionId) => { opened?.(sessionId) }, listening: () => opened !== undefined,
    setBlocked: (blocked: boolean) => { blockedListener?.(blocked) }, blockedListening: () => blockedListener !== undefined,
  }
}

async function mount(enabled: boolean | undefined = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: { 'settings.general.item': { kind: 'list', scope: 'root' } } }, (_props: { renderSlot?: unknown }) => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const status = createSnapshotStore<SessionStatusSnapshot>(new Map())
  const readingReady = createSnapshotStore(false)
  ctx.provide('uiSession', { sessionStatus: Object.assign(status, { readingReady }) } as never)
  ctx.provide('uiSession.sessionStatus', Object.assign(status, { readingReady }) as never)
  const list = createSnapshotStore({ byId: { a: { title: ' Refactor parser ' } } })
  ctx.provide('sessions', { list } as never)
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', { openSession } as never)
  const form = stubConfigForm<NotificationSettings>()
  ctx.provide('configForms', {
    get: vi.fn(() => form.scope),
    whileServed: (namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void) => register(new Set(namespaces)),
  } as never)
  const config = syncedConfig<TurnNotificationsConfig>(enabled === undefined ? {} : { enabled })
  const fiber = await ctx.plugin({ inject, apply }, config).await()
  return { ctx, fiber, status, readingReady, openSession, form }
}

it('notifies new completions, failures and approvals with the Session title and tracks the approval badge', async () => {
  const native = bridge()
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: native.api }
  const f = await mount()
  f.status.set(new Map([[a, { ...idle, completion: { turn: 1, failed: false } }]]))
  f.readingReady.set(true)
  expect(native.api.notify).not.toHaveBeenCalled()
  f.status.set(new Map([[a, { ...idle, completion: { turn: 2, failed: true } }]]))
  f.status.set(new Map([[a, { ...idle, completion: { turn: 2, failed: true },
    pendingInteraction: waiting }]]))
  expect(native.api.notify.mock.calls).toEqual([
    [{ kind: 'failed', sessionId: a, title: 'Refactor parser' }],
    [{ kind: 'approval', sessionId: a, title: 'Refactor parser' }],
  ])
  expect(native.api.setBadge.mock.calls).toEqual([[1]])
  native.click(a)
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(a)
  await f.fiber.dispose()
  expect(native.api.setBadge.mock.calls).toEqual([[1], [0]])
  expect(native.listening()).toBe(false)
  expect(f.ctx.slots.entries('settings.general.item')).toHaveLength(0)
})

it('stays silent and keeps the badge clear while the switch is off', async () => {
  const native = bridge()
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: native.api }
  const f = await mount(false)
  f.readingReady.set(true)
  f.status.set(new Map([[a, { ...idle, pendingInteraction: waiting }]]))
  expect(native.api.notify).not.toHaveBeenCalled()
  expect(native.api.setBadge).not.toHaveBeenCalled()
})

it('reports bridge failures without stopping', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const native = bridge()
  native.api.notify.mockRejectedValueOnce(new Error('ipc'))
  native.api.setBadge.mockRejectedValueOnce(new Error('ipc'))
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: native.api }
  const f = await mount(undefined)
  f.status.set(new Map([[brandString<SessionId>('untitled'), { ...idle, pendingInteraction: waiting }]]))
  await vi.waitFor(() => { expect(error).toHaveBeenCalledTimes(2) })
  expect(native.api.notify).toHaveBeenCalledWith({ kind: 'approval', sessionId: 'untitled', title: '' })
  error.mockRestore()
})

it('registers the General switch, which writes the Host field', async () => {
  const native = bridge()
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: native.api }
  const f = await mount()
  const entry = f.ctx.slots.entries('settings.general.item')[0]!
  expect(entry.options).toMatchObject({ id: 'turn-notifications', order: 18 })
  const resolve = entry.inject as (() => SettingsRowInjected) & NonNullable<typeof entry.inject>
  const injected = resolve()
  await injected.setEnabled(false)
  expect(f.form.set).toHaveBeenCalledWith('enabled', false)
  injected.openSystemSettings()
  expect(native.api.openSettings).toHaveBeenCalledOnce()
})

it('mirrors the blocked state, letting a change that arrives before the initial read win', async () => {
  const native = bridge(true)
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: native.api }
  const f = await mount()
  const entry = f.ctx.slots.entries('settings.general.item')[0]!
  const blocked = (entry.inject as (() => SettingsRowInjected) & NonNullable<typeof entry.inject>)().hooks.notificationsBlocked
  await vi.waitFor(() => { expect(blocked.getSnapshot()).toBe(true) })
  native.setBlocked(false)
  expect(blocked.getSnapshot()).toBe(false)
  await f.fiber.dispose()
  expect(native.blockedListening()).toBe(false)

  let resolveRead!: (value: boolean) => void
  const late = bridge()
  late.api.blocked.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveRead = resolve }))
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: late.api }
  const g = await mount()
  const lateEntry = g.ctx.slots.entries('settings.general.item')[0]!
  const lateBlocked = (lateEntry.inject as (() => SettingsRowInjected) & NonNullable<typeof lateEntry.inject>)().hooks.notificationsBlocked
  late.setBlocked(true)
  resolveRead(false)
  await Promise.resolve()
  await Promise.resolve()
  expect(lateBlocked.getSnapshot()).toBe(true)
})

it('logs a failed blocked-state read or settings request', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const native = bridge()
  native.api.blocked.mockRejectedValueOnce(new Error('ipc'))
  native.api.openSettings.mockRejectedValueOnce(new Error('ipc'))
  ;(globalThis as Carrier).dshDesktop = { protocolVersion: 1, turnAttention: native.api }
  const f = await mount()
  const entry = f.ctx.slots.entries('settings.general.item')[0]!
  ;(entry.inject as (() => SettingsRowInjected) & NonNullable<typeof entry.inject>)().openSystemSettings()
  await vi.waitFor(() => { expect(error).toHaveBeenCalledTimes(2) })
  error.mockRestore()
})

it('registers nothing outside Desktop or with another bridge version', async () => {
  for (const carrier of [undefined, { protocolVersion: 2, turnAttention: bridge().api }]) {
    ;(globalThis as Carrier).dshDesktop = carrier
    const f = await mount()
    expect(f.ctx.slots.entries('settings.general.item')).toHaveLength(0)
  }
})

it('declares a default-on Host preference kept out of automatic settings pages', async () => {
  expect(Config({}).enabled.get()).toBe(true)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const release = vi.fn()
  const configure = vi.fn(() => release)
  ctx.provide('settings', { configure } as never)
  const fiber = await ctx.plugin({ Config, apply: hostApply })
  await ctx.fiber.await()
  expect(configure).toHaveBeenCalledWith({ auto: false }, fiber)
  await fiber.dispose()
  expect(release).toHaveBeenCalledOnce()
})
