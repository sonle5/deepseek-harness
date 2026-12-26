/** Superharness | Composer switcher: the application document's view of the native Composer surface. */

import { ipcMain, type Input } from 'electron'
import {
  COMPOSER_SWITCHER_IPC, type ComposerNavigateRequest, type ComposerNavigationState, type ComposerProduct,
  type ComposerSwitcherState,
} from './composer-ipc.ts'
import type { ComposerSurfaceStatus } from './composer-surface.ts'
import { ComposerIncompatibleError } from './composer-sidecar.ts'
import type { ComposerBounds, DesktopComposerView } from './composer-view.ts'
import { platformBounds } from './platform-view.ts'

/** Oldest macOS (Darwin major 23 = 14 Sonoma) whose WebContents can host the Composer renderer. */
export const COMPOSER_MINIMUM_DARWIN_MAJOR = 23

/** The Composer surface as the switcher needs it. */
export type ComposerSwitcherSurface = {
  /** The native view; the switcher attaches it to the product window. */
  readonly view: Pick<DesktopComposerView, 'show' | 'hide' | 'visible' | 'owner'>
  readonly status: ComposerSurfaceStatus
  /** Facts from the sidecar's ready message; undefined while none serves. */
  readonly ready: { readonly version: string; readonly ownership: string } | undefined
  /** Navigation Composer published, mirrored into the switcher state. */
  readonly navigation?: ComposerNavigationState | undefined
  /** Ask Composer to show one of its views. */
  navigate?(request: ComposerNavigateRequest): void
  /** Start the sidecar when idle; never throws into IPC (failures surface through status). */
  start(): Promise<unknown>
  retry(): Promise<unknown>
  /** The current failure's crash report, once written; undefined when none was persisted. */
  readonly reportPath?: string | undefined
  /** The current failure is permanent, so `retry` would fail the same way. */
  readonly permanent?: boolean | undefined
  /** Show the current failure's report in the system file manager. */
  revealReport?(): Promise<void>
}

/** What the switcher sends to the application document. */
export type ComposerSwitcherSender = { send(channel: string, ...args: readonly unknown[]): void }

/** A product window the switcher may attach the Composer view to. */
export interface ComposerSwitcherOwner {
  isDestroyed(): boolean
  readonly webContents: ComposerSwitcherSender & { readonly mainFrame: { readonly url: string }; getZoomFactor(): number }
  readonly contentView: { addChildView(view: unknown): void; removeChildView(view: unknown): void }
}

/**
 * The only two members of an IPC event the switcher reads.
 *
 * `sender` is an opaque token compared by identity against the owner's
 * `webContents`, so it needs no further structure.
 */
export interface ComposerSwitcherEvent {
  readonly sender: unknown
  readonly senderFrame: { readonly url: string } | null
}

export interface ComposerSwitcherOptions {
  /** This build embeds a usable Composer; combined with the OS floor for `available`. */
  readonly configured: boolean
  /** `os.release()`; consulted only on macOS. */
  readonly osRelease: string
  /** `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Current product window; undefined while none exists. */
  readonly window: () => ComposerSwitcherOwner | undefined
  /** Composer surface; undefined when the build embeds none. */
  readonly surface: () => ComposerSwitcherSurface | undefined
  /** Shell-owned input blocking (mandatory update or overlay) for the owner. */
  readonly blocked: (owner: ComposerSwitcherOwner) => boolean
  /** Move shell overlays above views attached after them. */
  readonly raiseOverlays?: (owner: ComposerSwitcherOwner) => void
}

/**
 * Whether a native view should cover the Composer column right now.
 *
 * The view paints above the document, so attaching it when Composer has no
 * usable document hides whatever the application document is saying instead.
 * Two states have one: `starting`, where the view is loading Composer's own
 * document against the sidecar coming up, and `ready`, where that document is
 * live. `restarting` is a dead document over a restarting sidecar, and `failed`
 * has no sidecar at all — in both the application document draws the
 * placeholder and its Retry action. A standalone Composer that owns routing
 * (`ownership: 'external'`) has a live document too, but the user must see the
 * notice explaining that this surface is read-only, so the column stays theirs.
 * @param surface - Composer surface, or undefined when the build embeds none.
 * @returns true when the view may be attached.
 */
export function composerViewAttachable(surface: ComposerSwitcherSurface | undefined): boolean {
  if (surface === undefined) return false
  const { state } = surface.status
  if (state !== 'starting' && state !== 'ready') return false
  // A standalone Composer owns routing; this sidecar is read-only behind it.
  return surface.ready?.ownership !== 'external'
}

/**
 * Whether the running OS can host the Composer surface. macOS before 14 lacks APIs the renderer relies on.
 * @param release - `os.release()`.
 * @param platform - `process.platform`.
 */
export function composerOsCompatible(release: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'darwin') return true
  const major = Number.parseInt(release.split('.')[0] ?? '', 10)
  return Number.isFinite(major) && major >= COMPOSER_MINIMUM_DARWIN_MAJOR
}

/** Map the surface status and ready facts onto the document contract. */
export function composerSwitcherState(surface: ComposerSwitcherSurface | undefined, available: boolean,
  visible: boolean): ComposerSwitcherState {
  const status = surface?.status ?? { state: 'idle' as const }
  const ready = surface?.ready
  const ownership = ready?.ownership === 'owner' || ready?.ownership === 'isolated' || ready?.ownership === 'external'
    ? ready.ownership : undefined
  const base: ComposerSwitcherState = {
    available,
    status: status.state,
    ...(ownership === undefined ? {} : { ownership }),
    ...(ready === undefined ? {} : { version: ready.version }),
    visible,
    ...(surface?.navigation === undefined ? {} : { navigation: surface.navigation }),
  }
  if (status.state === 'restarting') {
    const reportPath = surface?.reportPath
    return { ...base, attempt: status.attempt, error: status.error.message,
      ...(reportPath === undefined ? {} : { reportPath }) }
  }
  if (status.state === 'failed') {
    const reportPath = status.reportPath
    return {
      ...base, error: status.error.message,
      // A permanent failure fails the same way on every attempt, so the document withholds Retry.
      ...(status.error instanceof ComposerIncompatibleError || surface?.permanent === true ? { incompatible: true } : {}),
      ...(status.codexRestartRequired === true ? { codexRestartRequired: true } : {}),
      ...(reportPath === undefined ? {} : { reportPath }),
    }
  }
  return base
}

/**
 * Wire the switcher IPC, the accelerators reaching the Composer view, and state pushes.
 * @param options - window, surface, blocking and overlay access.
 * @returns teardown and the operations main.ts calls on lifecycle changes.
 */
export function installComposerSwitcher(options: ComposerSwitcherOptions): {
  /** This build and OS can host Composer; menu entries and accelerators exist only then. */
  readonly available: boolean
  /**
   * Start the embedded sidecar at launch instead of on the first Composer view, so its proxy binds the
   * clients' configured port before any traffic arrives. Ownership is decided once at startup and never
   * retried, so a sidecar started later cannot take over from a standalone Composer that already quit.
   * A no-op without an available surface; failures surface through the switcher state.
   */
  start(): void
  /** Push the current state to the application document. */
  publish(): void
  /** Re-attach after the window was recreated, or hide while an overlay blocks input. */
  sync(): void
  /** Ask the application document to switch product. */
  select(product: ComposerProduct | 'toggle'): void
  /** Menu accelerator forwarding for the Composer view's webContents. */
  forwardInput(event: Electron.Event, input: Input): void
  dispose(): void
} {
  const platform = options.platform ?? process.platform
  // The renderer owns the layout and the active product; remembering both lets a recreated window
  // reattach the view without a round trip.
  let lastBounds: ComposerBounds | undefined
  let requested = false
  const available = options.configured && composerOsCompatible(options.osRelease, platform)
  const assertOwner = (event: ComposerSwitcherEvent): ComposerSwitcherOwner => {
    const owner = options.window()
    if (owner === undefined || owner.isDestroyed() || event.sender !== owner.webContents
      || event.senderFrame === null || event.senderFrame !== owner.webContents.mainFrame
      || !event.senderFrame.url.startsWith('dsh-app://app/')) throw /* plain-error: Only the owner's top frame at dsh-app://app/ may issue switcher IPC; other senders get a rejected invoke. */ new Error('Rejected Composer switcher command')
    return owner
  }
  const current = (): ComposerSwitcherState => composerSwitcherState(options.surface(), available,
    options.surface()?.view.visible === true)
  const publish = (): void => {
    const owner = options.window()
    if (owner === undefined || owner.isDestroyed()) return
    owner.webContents.send(COMPOSER_SWITCHER_IPC.changed, current())
  }
  const validBounds = (value: unknown, owner: ComposerSwitcherOwner | undefined): ComposerBounds => {
    try {
      return platformBounds(value, owner?.webContents.getZoomFactor())
    } catch {
      throw /* plain-error: Bounds from the application document are untrusted; malformed values reject the invoke with this message. */ new Error('Invalid Composer bounds')
    }
  }
  const show = (bounds: unknown): void => {
    const owner = options.window()
    const surface = options.surface()
    if (owner === undefined || owner.isDestroyed() || surface === undefined) return
    if (!available) throw /* plain-error: A build or OS without Composer rejects the document's show invoke with this message. */ new Error('Composer is not available')
    const area = validBounds(bounds, owner)
    lastBounds = area
    // Blocking overlays own the surface; the renderer retries once they release.
    if (options.blocked(owner)) { publish(); return }
    requested = true
    // Failed surfaces wait for `retry`, so a show never silently re-enters a restart loop.
    if (surface.status.state === 'idle') void surface.start().catch(() => { /* status carries it */ })
    // Only a ready surface this process serves has a document behind it. Anything
    // else — starting, restarting, failed, or a standalone Composer that owns
    // routing — leaves the column to the application document, which is drawing
    // the placeholder, the Retry action or the ownership notice there.
    if (composerViewAttachable(surface)) surface.view.show(owner, area)
    else if (surface.view.visible) surface.view.hide()
    options.raiseOverlays?.(owner)
    publish()
  }
  const setBounds = (bounds: unknown): void => {
    const owner = options.window()
    const surface = options.surface()
    const area = validBounds(bounds, owner)
    lastBounds = area
    if (owner === undefined || surface === undefined || !surface.view.visible) return
    // The status may have changed since the last sync; never keep a view over a
    // column the application document has taken back.
    if (!composerViewAttachable(surface)) { surface.view.hide(); publish(); return }
    surface.view.show(owner, area)
    options.raiseOverlays?.(owner)
  }
  const hide = (): void => {
    requested = false
    options.surface()?.view.hide()
    publish()
  }
  const retry = async (): Promise<void> => {
    const surface = options.surface()
    if (surface === undefined) return
    await surface.retry().catch(() => { /* state carries the failure */ })
    // A retry that succeeds attaches at the last rectangle the renderer asked for.
    const owner = options.window()
    if (requested && lastBounds !== undefined && owner !== undefined && !owner.isDestroyed()
      && composerViewAttachable(surface) && !options.blocked(owner)) surface.view.show(owner, lastBounds)
    publish()
  }
  const revealReport = async (): Promise<void> => {
    const surface = options.surface()
    if (surface?.reportPath === undefined || surface.revealReport === undefined) throw /* plain-error: The renderer's reveal invoke rejects while no report exists; Electron transports only the message. */ new Error('No Composer crash report')
    await surface.revealReport()
  }
  const select = (product: ComposerProduct | 'toggle'): void => {
    const owner = options.window()
    if (!available || owner === undefined || owner.isDestroyed()) return
    owner.webContents.send(COMPOSER_SWITCHER_IPC.select, product)
  }
  // Composer's own views, reachable from the host's sidebar. The request is
  // validated here rather than trusted from the application document: it is a
  // different renderer, and malformed input must not reach the Composer view.
  const navigate = (request: unknown): void => {
    if (typeof request !== 'object' || request === null) throw /* plain-error: Navigation from the application document is validated here; malformed input rejects the invoke by message. */ new Error('Invalid Composer navigation request')
    const { view, app } = request as { view?: unknown; app?: unknown }
    if (typeof view !== 'string' || view === '') throw /* plain-error: Composer views are named strings; a non-string or empty view rejects the invoke by message. */ new Error('Invalid Composer navigation request')
    if (app !== undefined && app !== 'codex' && app !== 'vscode' && app !== 'claude') {
      throw /* plain-error: A navigation product tab outside the three Composer apps rejects the invoke by message. */ new Error('Invalid Composer navigation request')
    }
    options.surface()?.navigate?.(
      app === undefined ? { view } : { view, app },
    )
  }
  ipcMain.handle(COMPOSER_SWITCHER_IPC.state, (event) => { assertOwner(event); return current() })
  ipcMain.handle(COMPOSER_SWITCHER_IPC.show, (event, bounds: unknown) => { assertOwner(event); show(bounds) })
  ipcMain.handle(COMPOSER_SWITCHER_IPC.bounds, (event, bounds: unknown) => { assertOwner(event); setBounds(bounds) })
  ipcMain.handle(COMPOSER_SWITCHER_IPC.hide, (event) => { assertOwner(event); hide() })
  ipcMain.handle(COMPOSER_SWITCHER_IPC.retry, (event) => { assertOwner(event); return retry() })
  ipcMain.handle(COMPOSER_SWITCHER_IPC.navigate, (event, request: unknown) => { assertOwner(event); navigate(request) })
  ipcMain.handle(COMPOSER_SWITCHER_IPC.revealReport, (event) => { assertOwner(event); return revealReport() })
  return {
    available,
    start() {
      const surface = options.surface()
      // Only an idle surface starts: a failed one waits for `retry`, exactly as `show` decides, so launch
      // never re-enters a restart loop the user has not asked to resume.
      if (!available || surface === undefined || surface.status.state !== 'idle') return
      void surface.start().catch(() => { /* status carries the failure to the client */ })
    },
    publish,
    sync() {
      const owner = options.window()
      const surface = options.surface()
      if (owner === undefined || owner.isDestroyed()) return
      if (surface === undefined) { publish(); return }
      // A blocking overlay suspends the view without forgetting the client's selection,
      // and a surface that stopped serving must release the column even though the
      // application document still has Composer selected — that document is what
      // draws the restarting or failed placeholder, and it is underneath the view.
      if (requested && lastBounds !== undefined && !options.blocked(owner) && composerViewAttachable(surface)) {
        if (!surface.view.visible || surface.view.owner !== owner) surface.view.show(owner, lastBounds)
      } else if (surface.view.visible) surface.view.hide()
      options.raiseOverlays?.(owner)
      publish()
    },
    select,
    forwardInput(event, input) {
      if (!available) return
      const modifiers = (['control', 'alt', 'shift', 'meta'] as const).filter(key => input[key])
      if (input.type !== 'keyDown' || modifiers.length !== 1 || (modifiers[0] !== 'meta' && modifiers[0] !== 'control')) return
      if (input.code !== 'Digit1' && input.code !== 'Digit2') return
      // Only the platform's own switcher modifier, matching the menu accelerators.
      if (platform === 'darwin' ? modifiers[0] !== 'meta' : modifiers[0] !== 'control') return
      event.preventDefault()
      select(input.code === 'Digit1' ? 'superharness' : 'composer')
    },
    dispose() {
      for (const channel of [COMPOSER_SWITCHER_IPC.state, COMPOSER_SWITCHER_IPC.show,
        COMPOSER_SWITCHER_IPC.bounds, COMPOSER_SWITCHER_IPC.hide, COMPOSER_SWITCHER_IPC.retry,
        COMPOSER_SWITCHER_IPC.navigate, COMPOSER_SWITCHER_IPC.revealReport]) {
        ipcMain.removeHandler(channel)
      }
    },
  }
}

export { COMPOSER_SWITCHER_IPC }
export type { ComposerSwitcherState }
