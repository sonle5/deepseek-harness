/**
 * The browser plugin shows one tag and one notice entry for the page, and a section and activation prompt for each bundle
 * that owns an account, withdrawing them with the account or the plugin.
 */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteStream, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  ConnectorAccountActivationEntry, ConnectorAccountBadgeEntry, ConnectorAccountSectionEntry, ConnectorAccountToastEntry,
} from '../src/client/components.tsx'
import { NS } from '../src/client/locales.ts'
import { apply, inject } from '../src/client/index.ts'
import type { ConnectorAccountFace, ConnectorBundleAccountFace } from '../src/client/types.ts'
import type { ConnectorAccountEntry, ConnectorAccountsView, ConnectorOperationId } from '../src/types.ts'

const FIXTURE = '@acme/fixture'
const OTHER = '@acme/other'
const OP = 'op-1' as ConnectorOperationId

function isFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & ConnectorAccountFace {
  assert(typeof value.resolveText === 'function' && typeof value.follow === 'function' && typeof value.openPage === 'function')
  assert(typeof value.start === 'function' && typeof value.cancel === 'function')
  assert(typeof value.hooks === 'object' && value.hooks !== null)
}

/** Read the face a slot entry injects. */
function faceOf(item: { readonly inject?: (() => Record<string, unknown>) | undefined }): ConnectorAccountFace {
  assert(item.inject !== undefined)
  const face = item.inject()
  isFace(face)
  return face
}

function bundleFaceOf(item: { readonly inject?: (() => Record<string, unknown>) | undefined }): ConnectorBundleAccountFace {
  const face = faceOf(item)
  assert('account' in face && typeof face.account === 'string')
  return face as ConnectorBundleAccountFace
}

function entry(key: string, packageName: string | null = key, extra: Partial<ConnectorAccountEntry> = {}): ConnectorAccountEntry {
  return {
    ...extra,
    key, ...packageName === null ? {} : { packageName },
    copy: { title: 'Fixture account', hint: 'Shared.', activation: { title: 'Connect', body: 'On.', connect: 'Connect' } },
    display: { phase: 'disconnected', status: 'Not connected', buttons: [], notes: [] },
  }
}

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const queue: ConnectorAccountsView[] = []
  let wake: (() => void) | undefined, failure: Error | undefined
  // Openers the page's streams have called; a reconnect opens another stream and calls the opener again.
  let opens = 0
  const opened = () => opens
  const stopped = vi.fn()
  const tick = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  const fail = (error: Error) => { failure = error; wake?.() }
  // The Remote's stream method is the opener the page's stream calls; the stream feeds it the accepted view.
  const watch = vi.fn((signal: AbortSignal, resetting: () => void) => ({
    [Symbol.asyncIterator]: () => open(signal, resetting),
  }))

  /**
   * One generation of the page's stream: it yields the published views, then throws the failure the test set, or stops
   * when its signal aborts as a Dispose does.
   * @param signal - the generation lifetime.
   * @param resetting - clear the failure the generation threw, so later readers do not repeat it.
   * @returns the generation's iterator.
   */
  function open(signal: AbortSignal, resetting: () => void): AsyncGenerator<ConnectorAccountsView> {
    return (async function * generation() {
      for (;;) {
        resetting()
        if (failure !== undefined) throw failure
        const next = queue.shift()
        if (next !== undefined) { yield next; continue }
        await new Promise<void>((resolve) => {
          const done = (): void => { stopped(signal); resolve() }
          signal.addEventListener('abort', done, { once: true })
          wake = () => { signal.removeEventListener('abort', done); resolve() }
        })
        if (signal.aborted) return
      }
    })()
  }
  // The node lane has no window; the page opens tabs through it, so the test provides one.
  const page = globalThis as { window?: { open: (url: string, target: string, features: string) => unknown } }
  const windowOpen = vi.fn()
  page.window = { open: windowOpen }
  onTestFinished(() => { delete page.window })
  const start = vi.fn(async (_key: string, _operation: string): Promise<RemoteResult<ConnectorOperationId>> => ({ ok: true, value: OP }))
  const cancel = vi.fn(async (_key: string, _id: ConnectorOperationId): Promise<RemoteResult<void>> => ({ ok: true, value: undefined }))
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    $stream(options: RemoteStreamOptions<ConnectorAccountsView>) {
      const stream = new RemoteStream({ generation: { getSnapshot: () => undefined, subscribe: () => () => {} } } as never, options)
      return stream
    }
  }
  new Remote()
  ctx.provide('remote.connectorAccounts', {
    watch: (signal: AbortSignal) => {
      opens++
      const generation = failure
      const resetting = () => { if (failure === generation) failure = undefined }
      return watch(signal, resetting)
    },
    start,
    cancel,
  } as never)
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'plugins.bundle.activation': { kind: 'keyed', scope: 'root' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
    'plugins.detail.badge': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  const bundles = (slot: 'plugins.bundle.config' | 'plugins.bundle.activation') =>
    ctx.slots.entries(slot).map(item => [item.options.key, bundleFaceOf(item).account])
  const publish = async (...entries: ConnectorAccountEntry[]): Promise<void> => {
    queue.push({ accounts: entries })
    wake?.()
    // A stream yields a queued view on the microtask after its opener resumes.
    await vi.waitFor(() => { expect(queue).toEqual([]); return tick() })
  }
  return {
    ctx, locale, start, cancel, watch, stopped, fail, opened, publish, bundles, windowOpen,
    /** Follow the page's stream to the generation a reconnect opens, which delivers the next published view. */
    async reconnect(face: Pick<ConnectorAccountFace, 'reconnect'>): Promise<void> {
      const before = opens
      face.reconnect()
      await vi.waitFor(() => { expect(opens).toBe(before + 1) })
    },
    mount: () => ctx.plugin({ inject: [...inject], apply }),
  }
}

it('shows one tag and one notice entry for the page and each bundle\'s section and prompt under the shared dictionary', async () => {
  const b = await bench()
  await b.mount()
  expect(b.locale.bind(NS)('action.cancel')).toBe('Cancel')
  expect(b.ctx.slots.entries('plugins.detail.badge').map(item => [item.options.id, item.component])).toEqual([
    ['connector-account.badge', ConnectorAccountBadgeEntry],
  ])
  expect(b.ctx.slots.entries('shell.overlay').map(item => [item.options.id, item.component])).toEqual([
    ['connector-account.notice', ConnectorAccountToastEntry],
  ])
  expect(b.bundles('plugins.bundle.config')).toEqual([])

  // An account no bundle owns gets no bundle surfaces.
  await b.publish(entry(FIXTURE), entry(OTHER), entry('mcp:custom', null))
  expect(b.bundles('plugins.bundle.config')).toEqual([[FIXTURE, FIXTURE], [OTHER, OTHER]])
  expect(b.bundles('plugins.bundle.activation')).toEqual([[FIXTURE, FIXTURE], [OTHER, OTHER]])
  const [section] = b.ctx.slots.entries('plugins.bundle.config')
  assert(section !== undefined)
  expect(section).toMatchObject({ locale: NS, component: ConnectorAccountSectionEntry })
  expect(b.ctx.slots.entries('plugins.bundle.activation')[0]).toMatchObject({ locale: NS, component: ConnectorAccountActivationEntry })
  const face = bundleFaceOf(section)
  const [badge] = b.ctx.slots.entries('plugins.detail.badge')
  assert(badge !== undefined)
  const [toast] = b.ctx.slots.entries('shell.overlay')
  assert(toast !== undefined)
  expect(faceOf(badge).hooks.connectorAccounts).toBe(face.hooks.connectorAccounts)
  expect(faceOf(toast).hooks.connectorAccounts).toBe(face.hooks.connectorAccounts)
  expect([...face.hooks.connectorAccounts.getSnapshot().accounts.keys()]).toEqual([FIXTURE, OTHER, 'mcp:custom'])
  expect(face.resolveText({ en: 'Connected', zh: '已连接' })).toBe('Connected')
  expect(await face.start(FIXTURE, 'connect')).toEqual({ ok: true, value: OP })
  expect(b.start).toHaveBeenCalledWith(FIXTURE, 'connect')
  expect(await face.cancel(FIXTURE, OP)).toEqual({ ok: true, value: undefined })
  expect(b.cancel).toHaveBeenCalledWith(FIXTURE, OP)
  // A refusal reaches the buttons as the Remote's result.
  const refused: RemoteResult<ConnectorOperationId> = { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
  b.start.mockResolvedValueOnce(refused)
  expect(await face.start(FIXTURE, 'connect')).toBe(refused)
  face.follow(FIXTURE, OP)
  face.failed()
  expect(face.hooks.connectorAccounts.getSnapshot().notice).toEqual({ seq: 1, kind: 'action-failed' })
  face.dismissNotice()
  expect(face.hooks.connectorAccounts.getSnapshot().notice).toBeUndefined()

  // A dropped account withdraws its bundle's surfaces, and a bundle whose account changed key shows the new one.
  await b.publish(entry(OTHER))
  expect(b.bundles('plugins.bundle.config')).toEqual([[OTHER, OTHER]])
  await b.publish(entry('mcp:other', OTHER))
  expect(b.bundles('plugins.bundle.config')).toEqual([[OTHER, 'mcp:other']])
  expect(b.bundles('plugins.bundle.activation')).toEqual([[OTHER, 'mcp:other']])
})

it('withdraws every surface, the dictionaries, and the stream when the plugin unloads', async () => {
  const b = await bench()
  const fiber = b.mount()
  await fiber
  await b.publish(entry(FIXTURE), entry(OTHER))
  expect(b.bundles('plugins.bundle.config')).toHaveLength(2)
  await fiber.dispose()
  for (const slot of ['plugins.bundle.config', 'plugins.bundle.activation', 'plugins.detail.badge', 'shell.overlay'] as const) {
    expect(b.ctx.slots.entries(slot)).toEqual([])
  }
  expect(b.locale.bind(NS)('action.cancel')).toBe('action.cancel')
  // Disposal stops the stream the surfaces read from, so its generation aborts.
  expect(b.opened()).toBe(1)
  await vi.waitFor(() => { expect(b.stopped).toHaveBeenCalledOnce() })
})

it('opens the account stream again from the face after it failed, so the sections leave the outage', async () => {
  const b = await bench()
  await b.mount()
  await b.publish(entry(FIXTURE))
  const [section] = b.ctx.slots.entries('plugins.bundle.config')
  assert(section !== undefined)
  const face = bundleFaceOf(section)
  // The stream fails for good; the page reports the outage until the face reconnects it.
  vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  b.fail(new Error('Host restarted'))
  await vi.waitFor(() => { expect(face.hooks.connectorAccounts.getSnapshot().linked).toBe(false) })
  await b.reconnect(face)
  expect(b.watch).toHaveBeenCalledTimes(2)
  await b.publish(entry(OTHER))
  expect(face.hooks.connectorAccounts.getSnapshot().linked).toBe(true)
  expect([...face.hooks.connectorAccounts.getSnapshot().accounts.keys()]).toEqual([OTHER])
})

it('reopens the authorization page only for the operation the face followed in this browser', async () => {
  const b = await bench()
  await b.mount()
  // Start from a view of another account, so the page and the fixture then publish distinct views of the account.
  await b.publish(entry(OTHER))
  const waiting = entry(FIXTURE, FIXTURE, { operation: { id: OP, authorizationUrl: 'https://example.com/authorize' } })
  await b.publish(waiting)
  await b.publish(waiting)
  const [section] = b.ctx.slots.entries('plugins.bundle.config')
  assert(section !== undefined)
  const face = bundleFaceOf(section)
  // The Host reports the operation to every browser; only one that started it follows it, and opens its page again.
  face.openPage(FIXTURE)
  expect(b.windowOpen).not.toHaveBeenCalled()
  face.follow(FIXTURE, OP)
  face.openPage(FIXTURE)
  // Following opens the page once, as the start answer does; Reconnect exposes the same page again.
  expect(b.windowOpen.mock.calls.filter(([url]) => url === 'https://example.com/authorize')).toHaveLength(2)
  expect(b.windowOpen.mock.calls.at(-1)).toEqual(['https://example.com/authorize', '_blank', 'noopener,noreferrer'])
})
