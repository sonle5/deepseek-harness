import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { transportSource } from '../src/transport-source.ts'

/** The page-side socket the installer creates. */
interface BridgedSocket {
  readonly readyState: number
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { readonly data: unknown }) => void) | null
  send(data: string): void
  close(): void
  receive(event: { readonly type: string; readonly data?: string }): void
  addEventListener(type: string, listener: (event: unknown) => void, options?: { readonly once?: boolean }): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}

/** The hooks the page installed. */
interface InstalledHooks {
  readonly streamBaseUrl: string
  createWebSocket(url: string): BridgedSocket
}

/** Run a transport script against a stand-in page global. */
function install(source: string): { globals: Record<string, unknown>; posts: unknown[] } {
  const posts: unknown[] = []
  const globals: Record<string, unknown> = {
    ReactNativeWebView: { postMessage: (message: string) => { posts.push(JSON.parse(message)) } },
  }
  runInNewContext(source, globals)
  return { globals, posts }
}

/** The hooks the page installed. */
function hooks(globals: Record<string, unknown>): InstalledHooks {
  const value = globals.__DSH_TRANSPORT__
  if (typeof value !== 'object' || value === null) throw new Error('transport hooks were not installed')
  return value as InstalledHooks
}

describe('transportSource', () => {
  it('sets the Client stream base to the document base', () => {
    expect(hooks(install(transportSource('https://localhost:18472/')).globals).streamBaseUrl).toBe('https://localhost:18472/')
  })

  it('rejects a base without a trailing slash', () => {
    expect(() => transportSource('https://localhost:18472')).toThrow(/trailing slash/)
  })

  it('rejects a non-http scheme', () => {
    expect(() => transportSource('file:///tmp/')).toThrow(/http\(s\)/)
  })

  it('relays a socket through the native bridge and applies its events', () => {
    const { globals, posts } = install(transportSource('https://localhost:18472/'))
    const socket = hooks(globals).createWebSocket('wss://localhost:18472/remote.mux')
    expect(posts).toEqual([{ type: 'dsh:socket:open', url: 'wss://localhost:18472/remote.mux' }])
    socket.send('early')
    expect(posts).toHaveLength(1)
    const received: unknown[] = []
    socket.onopen = () => { received.push('open') }
    socket.onmessage = (event) => { received.push(event.data) }
    socket.receive({ type: 'open' })
    expect(socket.readyState).toBe(1)
    expect(posts).toHaveLength(2)
    socket.receive({ type: 'message', data: '{"ok":true}' })
    expect(received).toEqual(['open', '{"ok":true}'])
    socket.close()
    expect(posts.at(-1)).toEqual({ type: 'dsh:socket:close', url: 'wss://localhost:18472/remote.mux' })
    expect(socket.readyState).toBe(3)
  })

  it('delivers events to listeners and honours once', () => {
    const { globals } = install(transportSource('https://localhost:18472/'))
    const socket = hooks(globals).createWebSocket('wss://localhost:18472/remote.mux')
    const names: unknown[] = []
    const permanent = (event: unknown): void => { names.push(['permanent', event]) }
    const once = (event: unknown): void => { names.push(['once', event]) }
    socket.addEventListener('open', permanent)
    socket.addEventListener('open', once, { once: true })
    socket.receive({ type: 'open' })
    socket.removeEventListener('open', permanent)
    socket.receive({ type: 'open' })
    expect(names).toEqual([
      ['permanent', {}],
      ['once', {}],
    ])
  })

  it('passes a message payload to listeners', () => {
    const { globals } = install(transportSource('https://localhost:18472/'))
    const socket = hooks(globals).createWebSocket('wss://localhost:18472/remote.mux')
    const payloads: unknown[] = []
    socket.addEventListener('message', (event) => { payloads.push(event) })
    socket.receive({ type: 'message', data: 'frame' })
    expect(payloads).toEqual([{ data: 'frame' }])
  })
})
