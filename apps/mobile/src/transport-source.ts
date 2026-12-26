/**
 * The transport hooks the page runs before its client bundle.
 *
 * `@deepseek-ai/dsh-client-connection` reads `globalThis.__DSH_TRANSPORT__`
 * (`ClientTransportHooks`) to select the physical carrier. The page's built-in
 * HTTP and WebSocket carrier stays, resolved against the document base; this
 * script supplies the one member the page cannot serve alone: the Remote
 * stream socket, which the shell relays so the credential never enters the
 * page.
 *
 * The script is one closure because it runs inside the WebView, outside the
 * React Native bundle, and cannot reference anything this module declares.
 */

/** Page global carrying the transport hooks. */
export const TRANSPORT_GLOBAL = '__DSH_TRANSPORT__'

/**
 * The script that installs the transport hooks.
 * @param documentBase - Deployment prefix ending in `/`; every route resolves beneath it.
 * @returns JavaScript for the page's document start.
 * @throws When the base is not an absolute http(s) URL ending in `/` without a query or fragment.
 */
export function transportSource(documentBase: string): string {
  const base = new URL(documentBase)
  if ((base.protocol !== 'http:' && base.protocol !== 'https:') || !documentBase.endsWith('/') || base.search !== '' || base.hash !== '') {
    throw /* plain-error: the page document base is a build input; the launch screen reports the invalid value */ new Error(`apps/mobile: document base must be http(s) with a trailing slash, got ${documentBase}`)
  }
  return `(${install.toString()})(${JSON.stringify(base.href)});`
}

/** The page-side installer; serialized with `toString`, so it captures nothing from this module. */
function install(documentBase: string): void {
  const [open = 'dsh:socket:open', send = 'dsh:socket:send', closeName = 'dsh:socket:close'] = 'dsh:socket:open|dsh:socket:send|dsh:socket:close'.split('|')
  const [CONNECTING, OPEN, CLOSED] = [0, 1, 3]
  const transport = ((globalThis as { __DSH_TRANSPORT__?: Record<string, unknown> }).__DSH_TRANSPORT__ ??= {})
  transport.streamBaseUrl = documentBase
  transport.createWebSocket ??= (url: string) => new Socket(url, open, send, closeName)

  /** A WebSocket whose frames cross the WebView bridge to the shell's relay. */
  class Socket {
    readyState = CONNECTING
    onopen: ((event: unknown) => void) | null = null
    onmessage: ((event: { readonly data: unknown }) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    onclose: ((event: { readonly code?: number }) => void) | null = null
    private readonly queue: string[] = []
    private readonly listeners: Record<string, Set<(event: unknown) => void>> = {
      open: new Set(),
      message: new Set(),
      error: new Set(),
      close: new Set(),
    }
    private readonly onceListeners = new WeakSet<(event: unknown) => void>()

    constructor(private readonly url: string, openType: string, private readonly sendType: string, private readonly closeType: string) {
      this.post({ type: openType, url })
    }

    send(data: string): void {
      if (this.readyState === OPEN) this.post({ type: this.sendType, url: this.url, data })
      else if (this.readyState === CONNECTING) this.queue.push(data)
    }

    close(): void {
      if (this.readyState === CLOSED) return
      this.post({ type: this.closeType, url: this.url })
      this.readyState = CLOSED
    }

    /**
     * Add one listener, as `@deepseek-ai/dsh-client-connection`'s
     * `ConnectionWebSocket` requires; the gateway stream client uses it for
     * every open, message and close it has to observe.
     * @param type - Event name.
     * @param listener - Callback for that event.
     * @param options - `once` removes the listener after its first delivery.
     */
    addEventListener(type: string, listener: (event: unknown) => void, options?: { readonly once?: boolean }): void {
      this.listeners[type]?.add(listener)
      if (options?.once === true) this.onceListeners.add(listener)
    }

    /**
     * Remove one listener registered with {@link addEventListener}.
     * @param type - Event name.
     * @param listener - Previously registered callback.
     */
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      this.listeners[type]?.delete(listener)
    }

    receive(event: { readonly type: string; readonly data?: string; readonly code?: number }): void {
      if (event.type === 'open') {
        this.readyState = OPEN
        this.onopen?.({})
        for (const data of this.queue.splice(0)) this.post({ type: this.sendType, url: this.url, data })
      } else if (event.type === 'message') {
        this.onmessage?.({ data: event.data })
      } else if (event.type === 'error') {
        this.onerror?.({})
      } else if (event.type === 'close') {
        this.readyState = CLOSED
        this.onclose?.({ ...event.code === undefined ? {} : { code: event.code } })
      }
      let detail: unknown
      if (event.type === 'message') detail = { data: event.data }
      else if (event.type === 'close' && event.code !== undefined) detail = { code: event.code }
      else detail = {}
      for (const listener of [...this.listeners[event.type] ?? []]) {
        listener(detail)
        if (this.onceListeners.delete(listener)) this.listeners[event.type]?.delete(listener)
      }
    }

    private post(message: Record<string, unknown>): void {
      const bridge = (globalThis as { ReactNativeWebView?: { postMessage(message: string): void } }).ReactNativeWebView
      bridge?.postMessage(JSON.stringify(message))
    }
  }
}
