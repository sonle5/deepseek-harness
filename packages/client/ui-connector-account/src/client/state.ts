/**
 * The page's one subscription to the registered accounts, and what only this browser knows about them: the operations
 * it started, whose authorization pages open here, and the notice to show.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteStream } from '@deepseek-ai/dsh-api-gateway/client'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConnectorAccountEntry, ConnectorAccountsView, ConnectorOperationId } from '../types.ts'
import type { ConnectorAccountNotice, ConnectorAccountsState } from './types.ts'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** An operation's authorization page, when the page may open in a new tab. */
export interface AuthorizationPage {
  readonly url: string
  /** Whether the page is HTTPS, rather than HTTP on a loopback address. */
  readonly secure: boolean
}

/**
 * Read an operation's authorization page. HTTPS pages, and HTTP pages on a loopback address such as a local authorization
 * server, may open in a new tab.
 * @param url - the page the Host reported.
 * @returns the page, or undefined for a missing or invalid URL, which opens nothing.
 */
export function authorizationPage(url: string | undefined): AuthorizationPage | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (parsed.protocol === 'https:') return { url, secure: true }
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return { url, secure: false }
  return undefined
}

/**
 * Open an authorization page in a new tab.
 * @param page - the page `authorizationPage` read.
 */
export function openAuthorizationPage(page: AuthorizationPage): void {
  window.open(page.url, '_blank', 'noopener,noreferrer')
}

/** One Host subscription per browser, shared by every account surface on the page. */
export class BrowserAccounts {
  /** The accounts, stream state, and notice every surface on the page reads. */
  readonly state: SnapshotStore<ConnectorAccountsState> = createSnapshotStore<ConnectorAccountsState>({
    accounts: new Map(), linked: true, openPages: new Set(), notice: undefined,
  })

  /**
   * The operation each account's latest start in this browser returned, with the pages already opened for it. It lasts
   * until the stream delivers its result or the account leaves.
   */
  private readonly followed = new Map<string, { readonly id: ConnectorOperationId; readonly opened: Set<string> }>()
  private seq = 0
  private disposed = false
  private stream: RemoteStream<ConnectorAccountsView> | undefined
  private observing: Promise<void> | undefined

  /**
   * @param ctx - the browser context carrying the Remote client.
   * @param remote - the `connectorAccounts` Remote.
   */
  constructor(private readonly ctx: Context, private readonly remote: Pick<ClientRemote['connectorAccounts'], 'watch'>) {
    this.open()
  }

  /**
   * Stop the current stream and open a new one, after a lost carrier or a failure. The page keeps its last accounts until
   * the new stream delivers.
   */
  reconnect(): void {
    if (this.disposed) return
    this.stop()
    this.open()
  }

  /**
   * Follow an operation this browser started, replacing the account's previous one.
   * @param key - the account key.
   * @param id - the operation the Host started.
   */
  follow(key: string, id: ConnectorOperationId): void {
    if (this.disposed) return
    this.followed.set(key, { id, opened: new Set() })
    this.patch({ openPages: this.openablePages() })
    // The stream may have delivered the operation before the start call answered.
    const entry = this.state.getSnapshot().accounts.get(key)
    if (entry !== undefined) this.track(entry)
  }

  /**
   * Open the authorization page of this browser's followed operation, which may still run on the Host while the stream
   * is down, again in a new tab.
   * @param key - the account key.
   */
  openPage(key: string): void {
    if (this.disposed) return
    const operation = this.operationOf(key)
    const page = authorizationPage(operation?.authorizationUrl)
    if (page !== undefined) openAuthorizationPage(page)
  }

  /**
   * The operation this browser follows for the account.
   * @param key - the account key.
   * @returns the operation in progress, while this browser follows it; otherwise undefined.
   */
  private operationOf(key: string): ConnectorAccountEntry['operation'] {
    return this.operationIn(this.state.getSnapshot().accounts, key)
  }

  /** The operation this browser follows for the account, read from one account map. */
  private operationIn(
    accounts: ReadonlyMap<string, ConnectorAccountEntry>,
    key: string,
  ): ConnectorAccountEntry['operation'] {
    const followed = this.followed.get(key)
    const operation = accounts.get(key)?.operation
    return operation?.id === followed?.id ? operation : undefined
  }

  /** The accounts whose followed operation currently has an authorization page this browser may open. */
  private openablePages(accounts = this.state.getSnapshot().accounts): ReadonlySet<string> {
    const keys = new Set<string>()
    for (const key of this.followed.keys()) {
      const operation = this.operationIn(accounts, key)
      if (operation !== undefined && authorizationPage(operation.authorizationUrl) !== undefined) keys.add(key)
    }
    return keys
  }

  /** Report that a Remote call this browser made did not finish; the Host keeps the diagnostic. */
  failed(): void {
    this.notify('action-failed', {})
  }

  /** Clear the notice once it has been shown. */
  dismissNotice(): void {
    this.patch({ notice: undefined })
  }

  /**
   * Stop observing the Host; afterwards the page opens no page and reports nothing more. Host-owned operations keep
   * running.
   * @returns after the stream closes.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.stop()
    await this.observing
  }

  private open(): void {
    const stream = this.ctx.remote.$stream<ConnectorAccountsView>({
      name: 'Connector accounts', open: signal => this.remote.watch(signal),
      ended: () => new Error('Connector accounts stream ended'),
      // The Remote retries a lost carrier; the sections report it until a view or Reconnect arrives.
      carrierFailed: () => { this.patch({ linked: false }) },
    })
    this.stream = stream
    this.observing = this.observe(stream)
    // A stream this page replaced stops failing quietly; the one that replaced it reports if it stops.
    void this.observing.then(() => {
      if (stream !== this.stream || this.disposed) return
      this.notify('stream-failed', {})
    })
  }

  /** Stop the current stream; the observer of an old stream ignores what it delivers afterwards. */
  private stop(): void {
    const current = this.stream
    this.stream = undefined
    void current?.dispose()
  }

  /**
   * Follow one stream until it stops, showing each view it delivers.
   * @param stream - the logical stream this page opened.
   */
  private async observe(stream: RemoteStream<ConnectorAccountsView>): Promise<void> {
    try {
      for await (const item of stream) {
        // A stream this page replaced or disposed delivers nothing more.
        if (this.disposed || stream !== this.stream) return
        this.show(item.value.accounts)
        item.accept()
      }
    } catch (error) {
      // A terminal failure, such as a Host without the registry, leaves the buttons disabled until the page reconnects.
      if (this.disposed || stream !== this.stream) return
      this.patch({ linked: false })
      this.ctx.logger.warn('connector accounts stream failed; reconnect from the Plugins page: %s', error)
    }
  }

  private show(entries: readonly ConnectorAccountEntry[]): void {
    const accounts = new Map(entries.map(entry => [entry.key, entry]))
    for (const key of [...this.followed.keys()]) if (!accounts.has(key)) this.followed.delete(key)
    this.patch({ accounts, linked: true, openPages: this.openablePages(accounts) })
    for (const entry of entries) this.track(entry)
  }

  /** Open each new page of the account's followed operation once, and report its success once its result arrives. */
  private track(entry: ConnectorAccountEntry): void {
    const followed = this.followed.get(entry.key)
    if (followed === undefined) return
    const page = entry.operation?.id === followed.id ? authorizationPage(entry.operation.authorizationUrl) : undefined
    if (page !== undefined && !followed.opened.has(page.url)) {
      followed.opened.add(page.url)
      openAuthorizationPage(page)
    }
    const result = entry.result
    if (result?.id !== followed.id) return
    this.followed.delete(entry.key)
    this.patch({ openPages: this.openablePages() })
    if (result.notice !== undefined) this.notify('succeeded', { text: result.notice })
  }

  /**
   * Report the latest outcome through the page's notice surface.
   * @param kind - which outcome it reports.
   * @param notice - the outcome's own fields, such as the success text the registrant wrote.
   */
  private notify<K extends ConnectorAccountNotice['kind']>(
    kind: K,
    notice: Omit<Extract<ConnectorAccountNotice, { kind: K }>, 'seq' | 'kind'>,
  ): void {
    if (this.disposed) return
    this.seq += 1
    this.patch({ notice: { ...notice, kind, seq: this.seq } as ConnectorAccountNotice })
  }

  private patch(change: Partial<ConnectorAccountsState>): void {
    this.state.set({ ...this.state.getSnapshot(), ...change })
  }
}
