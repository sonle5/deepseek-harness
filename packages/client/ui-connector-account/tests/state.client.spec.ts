// @vitest-environment jsdom
/** The browser follows every registered account through one Host stream and keeps only what this browser started. */
import { Context } from '@deepseek-ai/cordis'
import { RemoteStreamCarrierError, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { authorizationPage, BrowserAccounts, openAuthorizationPage } from '../src/client/state.ts'
import type { ConnectorAccountEntry, ConnectorAccountsView, ConnectorOperationId } from '../src/types.ts'

const OP = 'op-1' as ConnectorOperationId
const NEXT = 'op-2' as ConnectorOperationId
const FIXTURE = '@acme/fixture'
const OTHER = 'mcp:other'
const COPY = { title: 'Fixture account', hint: 'Shared.', activation: { title: 'Connect', body: 'On.', connect: 'Connect' } }

function entry(key: string, extra: Partial<ConnectorAccountEntry> = {}): ConnectorAccountEntry {
  return { key, copy: COPY, display: { phase: 'disconnected', status: 'Not connected', buttons: [], notes: [] }, ...extra }
}

const waiting = (url?: string, id = OP): Partial<ConnectorAccountEntry> =>
  ({ operation: { id, ...url === undefined ? {} : { authorizationUrl: url } } })

function fixture() {
  // The queue and failure belong to the test, which publishes to and fails the stream that is current; each opened
  // stream has its own stop flag, set by its Dispose.
  const queue: ConnectorAccountsView[] = []
  let wake: (() => void) | undefined, failure: Error | undefined, accepted = 0
  let options!: RemoteStreamOptions<ConnectorAccountsView>
  const remote = { watch: vi.fn() }
  const streams: Array<{ stop: boolean; readonly dispose: () => Promise<void> }> = []
  const ctx = new Context()
  ctx.provide('remote', {
    $stream: (value: typeof options) => {
      options = value
      failure = undefined
      const stream = { stop: false } as (typeof streams)[number]
      Object.assign(stream, {
        dispose: vi.fn(async () => { stream.stop = true; wake?.() }),
        // RemoteStream reads and calls next(); reading the iterator before the first item lets it call next() first.
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            for (;;) {
              if (failure !== undefined) throw failure
              // A queued item still arrives after close, as an item the stream yielded just before disposal does.
              const next = queue.shift()
              if (next !== undefined) return { done: false, value: { value: next, accept: () => { accepted++ } } }
              if (stream.stop) return { done: true, value: undefined }
              await new Promise<void>((resolve) => { wake = resolve })
            }
          },
        }),
      })
      streams.push(stream)
      return stream
    },
  })
  const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null)
  const browser = new BrowserAccounts(ctx, remote)
  onTestFinished(async () => { await browser.dispose(); windowOpen.mockRestore(); await ctx.fiber.dispose() })
  return {
    ctx, browser, remote, open: windowOpen, streams, options: () => options,
    state: () => browser.state.getSnapshot(),
    deliver(view: ConnectorAccountsView) { queue.push(view); wake?.() },
    async publish(...entries: ConnectorAccountEntry[]) {
      const target = accepted + 1
      this.deliver({ accounts: entries })
      await vi.waitFor(() => { expect(accepted).toBe(target) })
    },
    fail(error: Error) { failure = error; wake?.() },
  }
}

it('mirrors the Host accounts by key and reports carrier loss until the next item', async () => {
  const b = fixture()
  expect(b.state()).toEqual({ accounts: new Map(), linked: true, openPages: new Set(), notice: undefined })
  const open = b.options().open(new AbortController().signal)
  expect(b.remote.watch).toHaveBeenCalledOnce()
  expect(open).toBe(b.remote.watch.mock.results[0]?.value)
  await b.publish(entry(FIXTURE), entry(OTHER))
  expect([...b.state().accounts.keys()]).toEqual([FIXTURE, OTHER])
  b.options().carrierFailed?.(new RemoteStreamCarrierError('offline'))
  expect(b.state().linked).toBe(false)
  await b.publish(entry(FIXTURE))
  expect(b.state().linked).toBe(true)
  expect([...b.state().accounts.keys()]).toEqual([FIXTURE])
  expect(b.options().ended(true).message).toBe('Connector accounts stream ended')
})

it('opens each new authorization page of an operation this browser started once, and no other account\'s', async () => {
  const b = fixture()
  b.browser.follow(FIXTURE, OP)
  await b.publish(entry(FIXTURE, waiting('https://example.com/a')), entry(OTHER, waiting('https://example.com/other')))
  expect(b.open.mock.calls).toEqual([['https://example.com/a', '_blank', 'noopener,noreferrer']])
  expect([...b.state().openPages]).toEqual([FIXTURE])
  await b.publish(entry(FIXTURE, waiting('https://example.com/a')))
  await b.publish(entry(FIXTURE, waiting('http://127.0.0.1:8123/authorize')))
  // Another browser's operation on the same account opens nothing here.
  await b.publish(entry(FIXTURE, waiting('https://example.com/b', NEXT)))
  expect(b.open.mock.calls.map(([url]) => url)).toEqual(['https://example.com/a', 'http://127.0.0.1:8123/authorize'])
  expect([...b.state().openPages]).toEqual([])
})

it('opens the page at once when the stream delivered the operation before the start call answered', async () => {
  const b = fixture()
  await b.publish(entry(FIXTURE, waiting('https://example.com/a')))
  expect(b.open).not.toHaveBeenCalled()
  b.browser.follow(FIXTURE, OP)
  expect(b.open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  expect([...b.state().openPages]).toEqual([FIXTURE])
})

it('offers no page until the followed operation has an authorization page', async () => {
  const b = fixture()
  b.browser.follow(FIXTURE, OP)
  expect([...b.state().openPages]).toEqual([])
  await b.publish(entry(FIXTURE))
  expect([...b.state().openPages]).toEqual([])
  await b.publish(entry(FIXTURE, waiting('javascript:alert(1)')))
  expect([...b.state().openPages]).toEqual([])
})

it('reports the success of an operation this browser started once, and stops following it', async () => {
  const b = fixture()
  b.browser.follow(FIXTURE, OP)
  await b.publish(entry(FIXTURE, { result: { id: NEXT, notice: 'Other browser connected' } }))
  expect(b.state().notice).toBeUndefined()
  await b.publish(entry(FIXTURE, { result: { id: OP, notice: 'Fixture connected' } }))
  expect(b.state().notice).toEqual({ seq: 1, kind: 'succeeded', text: 'Fixture connected' })
  expect([...b.state().openPages]).toEqual([])
  b.browser.dismissNotice()
  await b.publish(entry(FIXTURE, { result: { id: OP, notice: 'Fixture connected' } }))
  expect(b.state().notice).toBeUndefined()

  // A result without the registrant's text, or a cancelled or failed one, reports nothing.
  b.browser.follow(FIXTURE, NEXT)
  await b.publish(entry(FIXTURE, { result: { id: NEXT } }))
  expect(b.state().notice).toBeUndefined()
})

it('forgets the operation of an account the Host withdrew', async () => {
  const b = fixture()
  b.browser.follow(FIXTURE, OP)
  await b.publish(entry(OTHER))
  expect([...b.state().openPages]).toEqual([])
  await b.publish(entry(FIXTURE, waiting('https://example.com/a')))
  expect(b.open).not.toHaveBeenCalled()
})

it('reports a call that did not finish with a fresh notice each time', () => {
  const b = fixture()
  b.browser.failed()
  b.browser.failed()
  expect(b.state().notice).toEqual({ seq: 2, kind: 'action-failed' })
})

it('marks the page unlinked and logs a terminal stream failure, keeping the last accounts', async () => {
  const b = fixture()
  const warn = vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  await b.publish(entry(FIXTURE))
  b.fail(new Error('Host without the registry'))
  await vi.waitFor(() => { expect(b.state().linked).toBe(false) })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('connector accounts stream failed'), expect.any(Error))
  expect(b.streams).toHaveLength(1)
  expect([...b.state().accounts.keys()]).toEqual([FIXTURE])
  // The failure is also reported through the page's notice surface, outside the section.
  await vi.waitFor(() => { expect(b.state().notice).toEqual({ seq: 1, kind: 'stream-failed' }) })
})

it('reports no notice for a stream the page stopped on purpose', async () => {
  const b = fixture()
  vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  await b.publish(entry(FIXTURE))
  b.browser.reconnect()
  await vi.waitFor(() => { expect(b.streams).toHaveLength(2) })
  await b.publish(entry(OTHER))
  // The first stream stopped only to be replaced, and disposal stops the second.
  expect(b.state().notice).toBeUndefined()
  await b.browser.dispose()
  expect(b.state().notice).toBeUndefined()
})

it('opens a new stream on reconnect and clears the outage once it delivers', async () => {
  const b = fixture()
  vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  await b.publish(entry(FIXTURE))
  b.fail(new Error('Host restarted'))
  await vi.waitFor(() => { expect(b.state().linked).toBe(false) })
  b.browser.reconnect()
  await vi.waitFor(() => { expect(b.streams).toHaveLength(2) })
  // The last accounts stay while the outage is shown, and the new stream replaces them once it delivers.
  expect([...b.state().accounts.keys()]).toEqual([FIXTURE])
  expect(b.state().linked).toBe(false)
  await b.publish(entry(OTHER))
  expect(b.state().linked).toBe(true)
  expect([...b.state().accounts.keys()]).toEqual([OTHER])
})

it('restarts the stream that is retrying a lost carrier', async () => {
  const b = fixture()
  await b.publish(entry(FIXTURE))
  // The Remote retries the carrier; the page reports the outage until a view or Reconnect arrives.
  b.options().carrierFailed?.(new RemoteStreamCarrierError('offline'))
  expect(b.state().linked).toBe(false)
  b.browser.reconnect()
  await vi.waitFor(() => { expect(b.streams).toHaveLength(2) })
  // The stream that was retrying stopped, so its items no longer reach the page.
  expect(b.streams[0]?.dispose).toHaveBeenCalledOnce()
  expect(b.streams[0]?.stop).toBe(true)
  await b.publish(entry(OTHER))
  expect(b.state().linked).toBe(true)
  expect([...b.state().accounts.keys()]).toEqual([OTHER])
})

it('opens another stream for each reconnect', async () => {
  const b = fixture()
  vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  b.fail(new Error('Host restarted'))
  await vi.waitFor(() => { expect(b.state().linked).toBe(false) })
  b.browser.reconnect()
  b.browser.reconnect()
  await vi.waitFor(() => { expect(b.streams).toHaveLength(3) })
})

it('opens no stream for a reconnect asked for after disposal, and stops the one it opened before', async () => {
  const b = fixture()
  vi.spyOn(b.ctx.logger, 'warn').mockImplementation(() => {})
  b.fail(new Error('Host restarted'))
  await vi.waitFor(() => { expect(b.state().linked).toBe(false) })
  await b.browser.dispose()
  b.browser.reconnect()
  expect(b.streams).toHaveLength(1)
  expect(b.streams[0]?.dispose).toHaveBeenCalledOnce()
})

it('opens the authorization page again only for the operation this browser follows', async () => {
  const b = fixture()
  await b.publish(entry(FIXTURE, waiting('https://example.com/a', NEXT)), entry(OTHER, waiting('https://example.com/other')))
  // The operation the Host reports is another browser's until this one follows it.
  b.browser.openPage(FIXTURE)
  b.browser.openPage('mcp:unlisted')
  expect(b.open).not.toHaveBeenCalled()
  b.browser.follow(FIXTURE, NEXT)
  // Following opens the page at once, as the start answer does.
  expect(b.open).toHaveBeenCalledOnce()
  expect([...b.state().openPages]).toEqual([FIXTURE])
  b.browser.openPage(FIXTURE)
  expect(b.open.mock.calls).toEqual([
    ['https://example.com/a', '_blank', 'noopener,noreferrer'], ['https://example.com/a', '_blank', 'noopener,noreferrer'],
  ])
  // An account without a page opens nothing, and neither does one this browser stopped following once its result came.
  b.browser.openPage(OTHER)
  await b.publish(entry(FIXTURE, { result: { id: NEXT } }))
  b.browser.openPage(FIXTURE)
  expect([...b.state().openPages]).toEqual([])
  expect(b.open).toHaveBeenCalledTimes(2)
})

it('opens no page on openPage after disposal', async () => {
  const b = fixture()
  await b.publish(entry(FIXTURE, waiting('https://example.com/a')))
  b.browser.follow(FIXTURE, OP)
  b.open.mockClear()
  await b.browser.dispose()
  b.browser.openPage(FIXTURE)
  expect(b.open).not.toHaveBeenCalled()
})

it('opens nothing and reports nothing after disposal', async () => {
  const b = fixture()
  await b.browser.dispose()
  b.browser.follow(FIXTURE, OP)
  b.browser.failed()
  expect(b.state().notice).toBeUndefined()
})

it('shows nothing for a stream that fails while the page disposes it', async () => {
  const b = fixture()
  const disposing = b.browser.dispose()
  b.fail(new Error('carrier lost'))
  await disposing
  expect(b.state().linked).toBe(true)
})

it('ignores an item the stream yielded just before disposal', async () => {
  const b = fixture()
  const disposing = b.browser.dispose()
  b.deliver({ accounts: [entry(FIXTURE)] })
  await disposing
  expect(b.state().accounts.size).toBe(0)
})

it('opens only HTTPS pages and HTTP pages on loopback addresses', () => {
  const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null)
  onTestFinished(() => { windowOpen.mockRestore() })
  for (const url of [undefined, 'not a url', 'http://example.com/a', 'javascript:alert(1)']) expect(authorizationPage(url)).toBeUndefined()
  for (const url of ['https://example.com/a', 'http://localhost:1/a', 'http://[::1]:1/a', 'http://127.0.0.1:1/a']) {
    openAuthorizationPage(authorizationPage(url)!)
  }
  expect(windowOpen.mock.calls.map(([url]) => url)).toEqual([
    'https://example.com/a', 'http://localhost:1/a', 'http://[::1]:1/a', 'http://127.0.0.1:1/a',
  ])
  expect(authorizationPage('http://127.0.0.1:1/a')).toEqual({ url: 'http://127.0.0.1:1/a', secure: false })
  expect(authorizationPage('https://example.com/a')).toEqual({ url: 'https://example.com/a', secure: true })
})
