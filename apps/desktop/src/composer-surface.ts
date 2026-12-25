/** Wires the Composer sidecar, its view and the preload IPC into the application lifetime. */

import { ipcMain, type BaseWindow, type IpcMainInvokeEvent } from 'electron'
import {
  ComposerIncompatibleError, ComposerSidecar, ComposerSpawnError, type ComposerInvokeResult, type ComposerReady,
  type ComposerSidecarOptions,
} from './composer-sidecar.ts'
import { COMPOSER_IPC, type ComposerFailureOrigin, type ComposerNavigateRequest, type ComposerNavigationState } from './composer-ipc.ts'
import { ComposerEventForwarder, type ComposerEventForwarderOptions } from './composer-events.ts'
import { ComposerShell, isComposerShellCommand, type ComposerShellOptions } from './composer-shell.ts'
import type { ComposerReleaseTarget } from './composer-quit.ts'
import {
  DesktopComposerView, composerBridgeError, composerInvokeRequest, isComposerSender, type ComposerResources,
  type ComposerViewMessages, type ComposerViewOwner,
} from './composer-view.ts'

/** Delays before each restart of a sidecar that failed after ready; one entry per attempt. */
export const COMPOSER_RESTART_DELAYS_MS: readonly number[] = [1_000, 5_000, 15_000]
/** A sidecar that stayed up this long earns a fresh restart budget. */
export const COMPOSER_HEALTHY_MS = 60_000
/**
 * Crash-loop copy for a surface built without the shell's dictionaries, which
 * only tests and embedders without a UI do. The application always supplies
 * `viewMessages`, so users see their own language.
 */
const CRASH_LOOP_FALLBACK: ComposerViewMessages = {
  title: 'Nexus Composer stopped',
  detail: 'The Composer view crashed repeatedly. Switch away and back to reload it.',
}

/** Surface state the shell renders in place of, or around, the Composer view. */
export type ComposerSurfaceStatus =
  | { readonly state: 'idle' | 'starting' | 'ready' }
  | { readonly state: 'restarting'; readonly attempt: number; readonly error: Error }
  /**
   * Restarts are exhausted; client routing was restored (or the restore failed, in
   * `restoreError`). `reportPath` appears once the failure's report was written.
   */
  | {
    readonly state: 'failed'
    readonly error: Error
    readonly restoreError?: Error
    readonly codexRestartRequired?: boolean
    readonly reportPath?: string
  }

type Sidecar = Pick<ComposerSidecar, 'start' | 'invoke' | 'stop' | 'restore' | 'release' | 'codexDecision' | 'eventsEndpoint'>

/** Whether a failure leaves spawning a fresh sidecar any chance of succeeding. */
export type ComposerFailureKind = 'retryable' | 'permanent'

/**
 * Classify a sidecar failure for the surface's Retry action.
 *
 * A process the OS could not start or execute (missing binary, a permissions
 * error on the bundle) and a bridge protocol mismatch fail identically on every
 * attempt, so retrying only repeats the failure. Anything else — a port taken, a
 * helper that exited, a handshake timeout — may succeed on a fresh sidecar.
 * `spawn` failures arrive wrapped in {@link ComposerSpawnError}.
 * @param error - the failure the sidecar supervisor recorded.
 * @returns `permanent` when a retry cannot change the outcome.
 */
export function composerFailureKind(error: Error): ComposerFailureKind {
  return error instanceof ComposerSpawnError || error instanceof ComposerIncompatibleError ? 'permanent' : 'retryable'
}

export interface ComposerSurfaceOptions {
  readonly resources: ComposerResources
  /** Bundled `preload-composer.js`. */
  readonly preload: string
  /** Persist `error` and resolve with its report path, or undefined when nothing was written. */
  readonly writeReport?: (error: Error) => Promise<string | undefined>
  /** Show an existing report in the system file manager; reject when it is gone. */
  readonly revealReport?: (path: string) => Promise<void>
  /** Isolated storage root for development; omitted, the sidecar uses Composer's shared profile (`~/.nexus-composer`). */
  readonly home?: string
  /** Process environment for the sidecar, for example the login-shell environment Hosts use. */
  readonly environment?: () => Promise<NodeJS.ProcessEnv>
  /** Whether the user allowed product usage telemetry; the sidecar sends none otherwise. */
  readonly telemetryConsent?: boolean
  /** Composer-scoped failure: never a reason to stop Superharness. Sidecar failures it reports may still recover. */
  readonly onError: (error: Error, origin: ComposerFailureOrigin) => void
  /** Status changes for the switcher and the Composer surface. */
  readonly onStatus?: (status: ComposerSurfaceStatus) => void
  /** Localized crash-loop copy; the view falls back to English when a host supplies none. */
  readonly viewMessages?: () => ComposerViewMessages
  /** Bridge origin changed (undefined while no sidecar serves); browser guests must not reach it. */
  readonly onBridgeUrl?: (url: string | undefined) => void
  /** Tests replace the sidecar and the clock. */
  readonly createSidecar?: (options: ComposerSidecarOptions) => Sidecar
  readonly delay?: (ms: number) => Promise<void>
  readonly now?: () => number
  /** Tests skip Electron IPC and the native view. */
  readonly ipc?: boolean
  /** Parent window for the shell-owned Composer dialogs. */
  readonly window?: () => BaseWindow | undefined
  /** Tests replace the native dialog, opener, clipboard and timers of shell-owned commands. */
  readonly shell?: Partial<Pick<ComposerShellOptions, 'dialog' | 'shell' | 'clipboard' | 'mkdir' | 'defer'>>
  /** Tests replace the event socket. */
  readonly events?: Partial<Pick<ComposerEventForwarderOptions, 'createSocket' | 'schedule'>>
  /** Latest navigation Composer published; undefined until it first reports. */
  readonly onNavigation?: (state: ComposerNavigationState | undefined) => void
}


/** Composer inside Superharness: one supervised sidecar, one view. */
export class DesktopComposerSurface {
  readonly view: DesktopComposerView
  #sidecar: Sidecar | undefined
  #starting: Promise<ComposerReady> | undefined
  #status: ComposerSurfaceStatus = { state: 'idle' }
  #ready: ComposerReady | undefined
  #attempt = 0
  #readyAt: number | undefined
  #closed = false
  #recovery: Promise<void> | undefined
  readonly #shell: ComposerShell
  readonly #events: ComposerEventForwarder
  #navigation: ComposerNavigationState | undefined
  #reportPath: string | undefined

  constructor(private readonly options: ComposerSurfaceOptions) {
    this.view = new DesktopComposerView(options.preload, options.resources.dist, ({ title, message }) => {
      options.onError(/* plain-error: The view's fatal payload is reported to the shell's crash reporter as one message. */ new Error(`${title}: ${message}`), 'view')
    }, () => options.viewMessages?.() ?? CRASH_LOOP_FALLBACK)
    this.#shell = new ComposerShell({
      ...options.shell,
      window: options.window ?? (() => undefined),
      bridge: (command, args) => this.callSidecar(command, args),
      restart: () => this.restart(),
      onError: (error) => { options.onError(error, 'shell') },
      onNavigation: (state) => {
        this.#navigation = state
        this.options.onNavigation?.(state)
      },
    })
    this.#events = new ComposerEventForwarder({
      ...options.events,
      target: () => this.view.contents,
      onError: (error) => { options.onError(error, 'events') },
    })
    if (options.ipc === false) return
    ipcMain.handle(COMPOSER_IPC.invoke, (event, command: unknown, args: unknown) => this.invoke(event, command, args))
    ipcMain.handle(COMPOSER_IPC.fatal, (event, error: unknown) => {
      if (isComposerSender(event, this.view.contents)) this.view.reportFatal(error)
    })
  }

  get status(): ComposerSurfaceStatus { return this.#status }

  /** Window the Composer view is attached to, while it is shown. */
  get owner(): ComposerViewOwner | undefined { return this.view.owner }

  /** Facts the serving sidecar reported at ready (ownership follows later changes); undefined while none serves. */
  get ready(): ComposerReady | undefined { return this.#status.state === 'ready' ? this.#ready : undefined }

  /**
   * The navigation Composer last published, for the host sidebar.
   *
   * Cleared when the surface is reloaded or stops serving: the view that
   * published it is gone, so its rows would address views nothing can show.
   */
  get navigation(): ComposerNavigationState | undefined { return this.#navigation }

  /** The current failure's crash report, once its write finished; undefined otherwise. */
  get reportPath(): string | undefined { return this.#reportPath }

  /** Whether the current failure is permanent, so `retry` would repeat it. */
  get permanent(): boolean { return this.#status.state === 'failed' && composerFailureKind(this.#status.error) === 'permanent' }

  /** Show the current failure's report in the system file manager. */
  async revealReport(): Promise<void> {
    const path = this.#reportPath
    if (path === undefined) throw /* plain-error: The renderer's reveal invoke rejects while no report was written; Electron transports only the message. */ new Error('nexus composer has no crash report to show')
    await this.options.revealReport?.(path)
  }

  /**
   * Ask Composer to show one of its views.
   *
   * Fire-and-forget: the renderer answers by republishing its state, which is
   * the one authority on which view is current, so a lost request costs no
   * inconsistency.
   * @param request - view to show, and the product tab to select first.
   */
  navigate(request: ComposerNavigateRequest): void {
    const contents = this.view.contents
    if (contents === undefined || contents.isDestroyed()) return
    try {
      contents.send(COMPOSER_IPC.event, { event: 'composer-navigate', payload: request })
    } catch (_viewGone) { /* The view closed between the check and the send. */ }
  }

  /** The serving sidecar's release requests, for quit and update; undefined while none serves. */
  releaseTarget(): ComposerReleaseTarget | undefined {
    return this.#status.state === 'ready' && !this.#closed ? this.#sidecar : undefined
  }

  /** Start the sidecar once; failures are reported, not thrown into application startup. */
  start(): Promise<ComposerReady> {
    if (this.#closed) return Promise.reject(/* plain-error: A closed surface cannot start; the caller gets this rejection and the surface never spawns. */ new Error('nexus composer surface is closed'))
    if (this.#status.state === 'failed') return Promise.reject(this.#status.error)
    return this.#starting ??= this.spawn()
  }

  /** Try again after a give-up, for example from the Composer surface's retry action. */
  retry(): Promise<ComposerReady> {
    if (this.#status.state !== 'failed') return this.start()
    this.#attempt = 0
    this.#starting = undefined
    this.#reportPath = undefined
    this.setStatus({ state: 'idle' })
    return this.start()
  }

  /**
   * Composer's `restart_app`: replace the sidecar (never Superharness) with a fresh restart budget, then
   * reload the view so the renderer initialises against the new sidecar, as a relaunched Tauri app would.
   * A sidecar that is starting or recovering is already being replaced; the restart joins it.
   */
  restart(): Promise<ComposerReady> {
    if (this.#closed) return Promise.reject(/* plain-error: A closed surface cannot restart; the caller gets this rejection and no sidecar spawns. */ new Error('nexus composer surface is closed'))
    if (this.#status.state === 'failed') return this.retry().then(ready => this.reloadView(ready))
    const previous = this.#sidecar
    if (this.#status.state !== 'ready' || this.#recovery !== undefined || previous === undefined) return this.start()
    this.#sidecar = undefined
    this.#readyAt = undefined
    this.#ready = undefined
    this.#attempt = 0
    this.#events.disconnect()
    this.options.onBridgeUrl?.(undefined)
    this.setStatus({ state: 'starting' })
    // The next sidecar needs the owner lock the previous one holds, so it spawns only after the exit.
    const starting = (async () => {
      await previous.stop().catch(() => { /* The process is already gone or was killed. */ })
      return this.spawn()
    })()
    this.#starting = starting
    return starting.then(ready => this.reloadView(ready))
  }

  private reloadView(ready: ComposerReady): ComposerReady {
    const contents = this.view.contents
    if (!this.#closed && contents !== undefined && !contents.isDestroyed()) contents.reload()
    // The reloaded document has not published yet; keep the host from offering
    // rows that address a renderer state which no longer exists.
    this.clearNavigation()
    return ready
  }

  private clearNavigation(): void {
    if (this.#navigation === undefined) return
    this.#navigation = undefined
    this.options.onNavigation?.(undefined)
  }

  private async spawn(): Promise<ComposerReady> {
    this.setStatus(this.#attempt === 0 ? { state: 'starting' } : this.#status)
    const sidecar = await this.createSidecar()
    this.#sidecar = sidecar
    try {
      const ready = await sidecar.start()
      if (this.#closed) throw /* plain-error: The surface closed while the sidecar was starting, so the start promise rejects and the surface stops. */ new Error('nexus composer surface is closed')
      this.#readyAt = this.now()
      this.#ready = ready
      this.#events.connect(sidecar.eventsEndpoint())
      this.options.onBridgeUrl?.(ready.url)
      this.setStatus({ state: 'ready' })
      return ready
    } catch (error) {
      const failure = asError(error)
      if (!this.#closed && this.#sidecar === sidecar) {
        this.options.onError(failure, 'sidecar')
        this.recover(sidecar, failure)
      }
      throw failure
    }
  }

  private async createSidecar(): Promise<Sidecar> {
    const environment = { ...await this.options.environment?.() ?? process.env }
    if (this.options.telemetryConsent === true) environment.NEXUS_COMPOSER_TELEMETRY_CONSENT = 'granted'
    else delete environment.NEXUS_COMPOSER_TELEMETRY_CONSENT
    let instance: Sidecar | undefined = undefined
    const options: ComposerSidecarOptions = {
      binary: this.options.resources.binary,
      ...(this.options.home === undefined ? {} : { home: this.options.home }),
      environment,
      onFailure: (error) => {
        if (this.#closed || instance === undefined || this.#sidecar !== instance) return
        this.options.onError(error, 'sidecar')
        this.recover(instance, error)
      },
      onOwnership: (ownership, _reason, externalOwner) => {
        if (this.#closed || instance === undefined || this.#sidecar !== instance || this.#ready === undefined) return
        // A frame without `externalOwner` replaces the previous one so a stale owner never lingers.
        const { externalOwner: _previous, ...rest } = this.#ready
        this.#ready = externalOwner === undefined ? { ...rest, ownership } : { ...rest, ownership, externalOwner }
        if (this.#status.state === 'ready') this.setStatus(this.#status)
      },
    }
    instance = (this.options.createSidecar ?? (value => new ComposerSidecar(value)))(options)
    return instance
  }

  /** Restart with backoff; after the budget, restore client routing and stop trying. */
  private recover(failed: Sidecar, error: Error): void {
    if (this.#recovery !== undefined || this.#closed) return
    this.#events.disconnect()
    this.options.onBridgeUrl?.(undefined)
    if (this.#readyAt !== undefined && this.now() - this.#readyAt >= COMPOSER_HEALTHY_MS) this.#attempt = 0
    this.#readyAt = undefined
    this.#ready = undefined
    this.#recovery = (async () => {
      await failed.stop().catch(() => { /* The process is already gone or will be killed. */ })
      // Another bridge protocol fails the same way on every attempt; only an update helps.
      const delay = error instanceof ComposerIncompatibleError ? undefined : COMPOSER_RESTART_DELAYS_MS[this.#attempt]
      if (delay === undefined) { await this.giveUp(error); return }
      this.#attempt += 1
      this.setStatus({ state: 'restarting', attempt: this.#attempt, error })
      await (this.options.delay ?? sleep)(delay)
      if (this.#closed) return
      this.#starting = undefined
    })().finally(() => { this.#recovery = undefined })
    void this.#recovery.then(() => {
      if (!this.#closed && this.#status.state === 'restarting') void this.start().catch(() => { /* Reported by spawn. */ })
    })
  }

  private async giveUp(error: Error): Promise<void> {
    this.#sidecar = undefined
    this.#starting = undefined
    let restoreError: Error | undefined
    let codexRestartRequired: boolean | undefined
    try {
      const restored = await (await this.createSidecar()).restore()
      codexRestartRequired = restored.codexRestartRequired
    } catch (failure) {
      restoreError = asError(failure)
      this.options.onError(restoreError, 'restore')
    }
    if (this.#closed) return
    this.setStatus({
      state: 'failed', error,
      ...(restoreError === undefined ? {} : { restoreError }),
      ...(codexRestartRequired === undefined ? {} : { codexRestartRequired }),
    })
    // The report names the failure the surface is showing, so it is published
    // only once the write lands; a write that fails leaves the screen without it.
    const path = await this.options.writeReport?.(error).catch((writeError: unknown) => {
      console.error('nexus composer: crash report failed', writeError)
      return undefined
    })
    // The status a report describes is published before the write; the path is
    // added by a second push, so a renderer never shows a report that is absent.
    if (path === undefined || this.#status.state !== 'failed' || this.#status.error !== error) return
    this.#reportPath = path
    this.setStatus({ ...this.#status, reportPath: path })
  }

  private setStatus(status: ComposerSurfaceStatus): void {
    this.#status = status
    this.options.onStatus?.(status)
  }

  private now(): number { return (this.options.now ?? Date.now)() }

  /**
   * Bridge one validated command for the Composer renderer.
   * @returns the renderer envelope.
   */
  async call(command: string, args: Record<string, unknown>): Promise<ComposerInvokeResult> {
    if (isComposerShellCommand(command)) return this.#shell.call(command, args)
    return this.callSidecar(command, args)
  }

  private async callSidecar(command: string, args: Record<string, unknown>): Promise<ComposerInvokeResult> {
    try {
      await this.start()
      const sidecar = this.#sidecar
      if (sidecar === undefined) return composerBridgeError('app_not_ready', true)
      return await sidecar.invoke(command, args)
    } catch (_bridgeUnavailable) {
      return composerBridgeError('app_not_ready', this.#status.state !== 'failed')
    }
  }

  private invoke(event: IpcMainInvokeEvent, command: unknown, args: unknown) {
    if (!isComposerSender(event, this.view.contents)) throw /* plain-error: Electron serializes this rejection to the renderer; unauthorized frames get no Composer command result. */ new Error('Rejected Composer command')
    const request = composerInvokeRequest(command, args)
    if (request === undefined) return composerBridgeError('invalid_arguments')
    return this.call(request.command, request.args)
  }

  /** Remove the view and stop the sidecar. */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    // The surface that published these rows is going away; nothing can show them now.
    this.#navigation = undefined
    this.options.onNavigation?.(undefined)
    if (this.options.ipc !== false) {
      ipcMain.removeHandler(COMPOSER_IPC.invoke)
      ipcMain.removeHandler(COMPOSER_IPC.fatal)
      this.view.close()
    }
    this.#ready = undefined
    this.#events.disconnect()
    this.options.onBridgeUrl?.(undefined)
    await this.#recovery
    await this.#sidecar?.stop()
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : /* plain-error: Status and crash reports need an Error, not a code. */ new Error(String(error))
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
