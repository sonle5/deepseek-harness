/** Lifecycle of the windowless Nexus Composer sidecar and its loopback command bridge. */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'

/** Control and bridge contract version this shell speaks (`src-tauri/src/sidecar/mod.rs`). */
export const COMPOSER_BRIDGE_PROTOCOL = 1

/** The sidecar speaks another bridge protocol: retrying cannot help until Superharness or Composer updates. */
export class ComposerIncompatibleError extends /* plain-error: Restart policy and switcher classify it by instanceof. */ Error {
  override readonly name = 'ComposerIncompatibleError'
}

/**
 * The OS could not start the sidecar program: a missing binary, or a program it
 * may not execute. Spawning it again fails the same way.
 */
export class ComposerSpawnError extends /* plain-error: The surface withholds Retry for it by instanceof, not by a code. */ Error {
  override readonly name = 'ComposerSpawnError'
}

const MAX_DIAGNOSTIC_CHARS = 64 * 1024
const MAX_FRAME_CHARS = 64 * 1024
const COMMAND_NAME = /^[a-z][a-z0-9_]*$/
/** Release restores client profiles and may wait on SQLite; give it more than the 3 s OS budget. */
const REQUEST_TIMEOUT_MS = 30_000

/** Startup status the sidecar reports when setup stopped early, for example a database newer than supported. */
export type ComposerInitStatus = Readonly<Record<string, unknown>> | null

/**
 * Another Composer that owns routing (`externalOwner` in the control frames).
 * `detectedBy` is `lock` when it holds the owner lock and `proxy` when a release that predates the
 * lock still serves the client configs; `version` is present only when the lock holder wrote one.
 */
export interface ComposerExternalOwner {
  readonly detectedBy: 'lock' | 'proxy'
  /** Absent when the lock holder wrote only a pid (a release that predates the version line). */
  readonly version?: string | undefined
}

export interface ComposerReady {
  readonly url: string
  readonly version: string
  readonly schemaVersion: number
  readonly initStatus: ComposerInitStatus
  readonly ownership: string
  /** Present while `ownership` is `external`; absent once this process owns routing again. */
  readonly externalOwner?: ComposerExternalOwner | undefined
}

/** Result envelope handed to the Composer renderer (`src/lib/transport/host.ts` in Composer). */
export type ComposerInvokeResult =
  | { readonly ok: unknown }
  | { readonly err: unknown }
  | { readonly bridgeError: { readonly code: string; readonly retryable: boolean } }

/** Outcome of a quit release step; `awaitingCodexDecision` asks the user whether to restart Codex Desktop first. */
export type ComposerRelease =
  | { readonly status: 'released' | 'awaitingCodexDecision' | 'cancelled' }
  | { readonly status: 'failed'; readonly error: string }

const requestId = z.number().int().nonnegative().optional()

/** Additive in bridge protocol 1: only an external owner carries it. Unknown fields are ignored. */
const externalOwnerSchema = z.object({
  detectedBy: z.enum(['lock', 'proxy']),
  version: z.string().optional(),
})

const frameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('starting'), version: z.string() }),
  z.object({
    type: z.literal('ready'),
    url: z.string(),
    version: z.string(),
    bridgeProtocol: z.number(),
    schemaVersion: z.number(),
    initStatus: z.record(z.string(), z.unknown()).nullable(),
    ownership: z.string(),
    externalOwner: externalOwnerSchema.optional(),
  }),
  z.object({
    type: z.literal('ownership'), ownership: z.string(), reason: z.string(),
    externalOwner: externalOwnerSchema.optional(),
  }),
  z.object({ type: z.literal('exiting'), reason: z.string() }),
  z.object({ type: z.literal('quit-inspection'), id: requestId, routedClients: z.array(z.string()) }),
  z.object({ type: z.literal('released'), id: requestId }),
  z.object({ type: z.literal('awaiting-codex-decision'), id: requestId }),
  z.object({ type: z.literal('release-cancelled'), id: requestId }),
  z.object({ type: z.literal('release-failed'), id: requestId, error: z.string() }),
  z.object({ type: z.literal('error'), id: requestId, code: z.string() }).loose(),
  z.object({
    type: z.literal('restored'), ownership: z.string(), codexRestartRequired: z.boolean(),
    initStatus: z.record(z.string(), z.unknown()).nullable().optional(),
  }),
  z.object({ type: z.literal('restore-failed'), error: z.string() }),
])

export type ComposerFrame = z.infer<typeof frameSchema>

/**
 * Decode one stdout line. Stdout belongs to the control channel alone, so anything else is a protocol violation.
 * @param line - One newline-delimited stdout line.
 * @returns the frame, or undefined for an invalid line.
 */
export function parseComposerFrame(line: string): ComposerFrame | undefined {
  if (line.length > MAX_FRAME_CHARS) return undefined
  let value: unknown
  try { value = JSON.parse(line) } catch (_invalidJson) { return undefined }
  const parsed = frameSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/**
 * Accept only a bare loopback origin, mirroring the Host URL rule in `host-process.ts`.
 * @param value - URL announced by the sidecar.
 */
export function isOwnedComposerUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== ''
      && url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === ''
  } catch (_invalidUrl) {
    return false
  }
}

/** Result of `--restore-and-exit`: every client route this profile owned was released. */
export interface ComposerRestored {
  readonly ownership: string
  /** Codex Desktop kept running against the released route and needs a restart. */
  readonly codexRestartRequired: boolean
}

/**
 * The child-process surface the supervisor actually uses.
 *
 * Declared structurally rather than as `ChildProcessWithoutNullStreams`: the
 * supervisor reads exactly these members, so a fake models them and the real
 * `spawn` result still satisfies the type. Nothing here narrows what the
 * supervisor may call — only what it may assume exists.
 */
export interface ComposerChildProcess {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  /** `true` when the signal was delivered. */
  kill(signal?: NodeJS.Signals | number): boolean
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  /** Both events the supervisor listens for: a spawn failure, and the close that reports the exit. */
  once(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

/** Process facts the supervisor needs; tests replace the spawn. */
export interface ComposerSidecarOptions {
  /** Composer executable. */
  readonly binary: string
  /** Isolated storage root passed as `NEXUS_COMPOSER_HOME`; omitted, Composer uses its shared profile. */
  readonly home?: string
  readonly environment?: NodeJS.ProcessEnv
  /** Failure after a successful start; the shell scopes it to the Composer surface. */
  readonly onFailure?: (error: Error) => void
  /** Ownership changed after ready, for example another Composer took over routing and the bridge became read-only. */
  readonly onOwnership?: (ownership: string, reason: string, externalOwner?: ComposerExternalOwner) => void
  readonly spawn?: (binary: string, args: readonly string[], env: NodeJS.ProcessEnv) => ComposerChildProcess
  readonly fetch?: typeof fetch
  readonly startupTimeoutMs?: number
}

function defaultSpawn(binary: string, args: readonly string[], env: NodeJS.ProcessEnv): ComposerChildProcess {
  return spawn(binary, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
}

/** One sidecar process: handshake, bridge calls and teardown. */
export class ComposerSidecar {
  readonly #secret = randomBytes(32).toString('base64url')
  #child: ComposerChildProcess | undefined
  #ready: ComposerReady | undefined
  #readyPromise: Promise<ComposerReady> | undefined
  #exited: Promise<void> | undefined
  #stderr = ''
  #stopping = false
  #failed = false
  #nextRequest = 0
  #restoring = false
  #restored: ((frame: ComposerRestored) => void) | undefined
  readonly #pending = new Map<number, { resolve: (frame: ComposerFrame) => void; reject: (error: Error) => void }>()

  constructor(private readonly options: ComposerSidecarOptions) {}

  /** Ready facts once the handshake completed. */
  get ready(): ComposerReady | undefined { return this.#ready }

  /** Bounded stderr tail for diagnostics; never contains the secret, which travels on stdin only. */
  get diagnostics(): string { return this.#stderr }

  /**
   * Event stream of the serving sidecar, for the main-process forwarder only.
   * @returns the `ws:` URL and its authorization header, or undefined while not serving.
   */
  eventsEndpoint(): { readonly url: string; readonly authorization: string } | undefined {
    const ready = this.#ready
    if (ready === undefined || this.#failed || this.#stopping) return undefined
    const url = new URL('/v1/events', ready.url)
    url.protocol = 'ws:'
    return { url: url.href, authorization: `Bearer ${this.#secret}` }
  }

  /**
   * Spawn once and complete the control handshake.
   * @returns ready facts announced by the sidecar.
   */
  start(): Promise<ComposerReady> {
    return this.#readyPromise ??= new Promise<ComposerReady>((resolve, reject) => {
      const env = { ...this.options.environment ?? process.env }
      // An inherited override must not redirect the shared profile a packaged build uses.
      if (this.options.home === undefined) delete env.NEXUS_COMPOSER_HOME
      else env.NEXUS_COMPOSER_HOME = this.options.home
      const child = (this.options.spawn ?? defaultSpawn)(this.options.binary, this.#restoring ? ['--sidecar', '--restore-and-exit'] : ['--sidecar'], env)
      this.#child = child
      let authenticated = false
      const timer = setTimeout(() => { fail(/* plain-error: A handshake timeout rejects the start promise that the supervisor reports by message. */ new Error('nexus composer sidecar did not become ready')) }, this.options.startupTimeoutMs ?? 60_000)
      const fail = (error: Error): void => {
        clearTimeout(timer)
        const settledBefore = this.#ready !== undefined
        reject(error)
        for (const pending of this.#pending.values()) pending.reject(error)
        this.#pending.clear()
        if (!this.#failed && !this.#stopping) {
          this.#failed = true
          child.kill('SIGTERM')
          if (settledBefore) this.options.onFailure?.(error)
        }
      }
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => { this.#stderr = (this.#stderr + chunk).slice(-MAX_DIAGNOSTIC_CHARS) })
      child.stdin.on('error', () => { /* Exit is reported through 'close'. */ })
      child.once('error', (error) => { fail(new ComposerSpawnError(error.message, { cause: error })) })
      this.#exited = new Promise<void>((exited) => {
        child.once('close', (code) => {
          const suffix = this.#stderr.trim() === '' ? '' : `: ${this.#stderr.trim().slice(-2_000)}`
          fail(/* plain-error: An unexpected exit rejects the start promise; the supervisor reports its message and stderr tail. */ new Error(`nexus composer sidecar exited with ${String(code)}${suffix}`))
          exited()
        })
      })
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', (line) => {
        const frame = parseComposerFrame(line)
        if (frame === undefined) { fail(/* plain-error: Unexpected stdout is a protocol violation that rejects the start promise by message. */ new Error('nexus composer sidecar wrote an invalid control frame')); return }
        if (frame.type === 'starting') {
          if (authenticated) { fail(/* plain-error: A second handshake is a protocol violation that rejects the start promise by message. */ new Error('nexus composer sidecar restarted its handshake')); return }
          authenticated = true
          child.stdin.write(`${JSON.stringify({ type: 'auth', secret: this.#secret })}\n`)
        } else if (frame.type === 'ready') {
          if (!authenticated || this.#ready !== undefined) { fail(/* plain-error: A ready frame before authentication or after ready is a protocol violation. */ new Error('nexus composer sidecar sent an unexpected ready frame')); return }
          if (frame.bridgeProtocol !== COMPOSER_BRIDGE_PROTOCOL) {
            fail(new ComposerIncompatibleError(`nexus composer sidecar speaks bridge protocol ${String(frame.bridgeProtocol)}, expected ${String(COMPOSER_BRIDGE_PROTOCOL)}`))
            return
          }
          if (!isOwnedComposerUrl(frame.url.endsWith('/') ? frame.url : `${frame.url}/`)) {
            fail(/* plain-error: The bridge secret may only reach a loopback origin, so a non-loopback URL is rejected by message. */ new Error('nexus composer sidecar announced a non-loopback bridge'))
            return
          }
          clearTimeout(timer)
          this.#ready = {
            url: frame.url.replace(/\/$/, ''), version: frame.version, schemaVersion: frame.schemaVersion,
            initStatus: frame.initStatus, ownership: frame.ownership,
            ...(frame.externalOwner === undefined ? {} : { externalOwner: frame.externalOwner }),
          }
          resolve(this.#ready)
        } else if (frame.type === 'ownership') {
          if (this.#ready === undefined) { fail(/* plain-error: An ownership frame before ready is a protocol violation that rejects the start promise. */ new Error('nexus composer sidecar changed ownership before ready')); return }
          this.#ready = {
            ...this.#ready, ownership: frame.ownership,
            // A frame without the object replaces the previous one so a stale owner never lingers.
            externalOwner: frame.externalOwner,
          }
          this.options.onOwnership?.(frame.ownership, frame.reason, frame.externalOwner)
        } else if (frame.type === 'restored' || frame.type === 'restore-failed') {
          if (!this.#restoring || !authenticated) { fail(/* plain-error: A restore result without an authenticated restore run is a protocol violation. */ new Error('nexus composer sidecar sent an unexpected restore result')); return }
          clearTimeout(timer)
          if (frame.type === 'restore-failed') { fail(/* plain-error: The restore failure lands in the surface's restoreError and crash report; no code is routed on. */ new Error(`nexus composer could not restore client routing: ${frame.error}`)); return }
          this.#stopping = true
          this.#restored?.({ ownership: frame.ownership, codexRestartRequired: frame.codexRestartRequired })
        } else if ('id' in frame && frame.id !== undefined) {
          const pending = this.#pending.get(frame.id)
          if (pending === undefined) { fail(/* plain-error: A response whose id matches no in-flight request is a protocol violation. */ new Error('nexus composer sidecar answered an unknown request')); return }
          this.#pending.delete(frame.id)
          pending.resolve(frame)
        }
        // `exiting` precedes 'close'; an `error` frame without an id answers no request of this shell.
      })
    })
  }

  /**
   * Run `--restore-and-exit` instead of serving: release client routing left by a crashed sidecar, then exit.
   * Use a fresh instance; it never serves the bridge.
   * @returns what the sidecar released once it exited.
   */
  async restore(): Promise<ComposerRestored> {
    if (this.#readyPromise !== undefined) throw /* plain-error: Restore requires a fresh instance; calling it twice is sidecar-supervisor misuse. */ new Error('nexus composer sidecar already started')
    this.#restoring = true
    const restored = new Promise<ComposerRestored>((resolve) => { this.#restored = resolve })
    // A restore never reaches ready; the start promise settles only with a failure, including the exit after success.
    const failed = this.start().then(() => { throw /* plain-error: A restore run that reaches ready is a sidecar defect; the promise rejects with this message. */ new Error('nexus composer sidecar served instead of restoring') })
    failed.catch(() => { /* Observed through the race below. */ })
    const outcome = await Promise.race([restored, failed])
    await this.#exited
    return outcome
  }

  /**
   * Invoke one Composer command over the bridge.
   * @param command - Tauri command name.
   * @param args - camelCase arguments, as Tauri `invoke` takes them.
   * @returns the renderer envelope; command errors keep their raw backend value.
   */
  async invoke(command: string, args: unknown): Promise<ComposerInvokeResult> {
    const ready = this.#ready
    if (ready === undefined || this.#failed || this.#stopping) return { bridgeError: { code: 'app_not_ready', retryable: true } }
    if (!COMMAND_NAME.test(command)) return { bridgeError: { code: 'unknown_command', retryable: false } }
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      return { bridgeError: { code: 'invalid_arguments', retryable: false } }
    }
    const response = await (this.options.fetch ?? fetch)(`${ready.url}/v1/invoke/${command}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.#secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(args ?? {}),
    })
    const body = await response.json() as Record<string, unknown>
    if (response.status === 200 && 'ok' in body) return { ok: body.ok }
    if (response.status === 422 && 'err' in body) return { err: body.err }
    const error = body.error as { code?: unknown; retryable?: unknown } | undefined
    return {
      bridgeError: {
        code: typeof error?.code === 'string' ? error.code : 'bridge_failed',
        retryable: error?.retryable === true,
      },
    }
  }

  /**
   * Clients whose live profile points at this sidecar's routing; quitting would release them.
   * @returns client identifiers such as `codex` or `claude-desktop`.
   */
  async inspectQuit(): Promise<string[]> {
    const frame = await this.#request({ type: 'inspect-quit' })
    if (frame.type !== 'quit-inspection') throw /* plain-error: A mismatched inspect-quit answer is a sidecar protocol violation reported by message. */ new Error(`nexus composer sidecar answered inspect-quit with ${frame.type}`)
    return frame.routedClients
  }

  /**
   * Release client routing before quit, without any Composer dialog.
   * @returns `awaitingCodexDecision` when Codex Desktop must restart; answer with {@link codexDecision}.
   */
  async release(): Promise<ComposerRelease> {
    return releaseOutcome(await this.#request({ type: 'release' }))
  }

  /**
   * Answer `awaitingCodexDecision`.
   * @param decision - `continue` finishes the release; `resume` serves Codex again and cancels the quit.
   */
  async codexDecision(decision: 'continue' | 'resume'): Promise<ComposerRelease> {
    return releaseOutcome(await this.#request({ type: 'codex-decision', decision }))
  }

  #request(frame: Record<string, unknown>): Promise<ComposerFrame> {
    const child = this.#child
    if (this.#ready === undefined || child === undefined || this.#failed || this.#stopping || !child.stdin.writable) {
      return Promise.reject(/* plain-error: Quit and release callers report a stopped sidecar by message; no code is routed on. */ new Error('nexus composer sidecar is not running'))
    }
    const id = this.#nextRequest++
    return new Promise<ComposerFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(/* plain-error: A request timeout rejects the caller's request promise; callers report its message. */ new Error(`nexus composer sidecar did not answer ${String(frame.type)}`))
      }, REQUEST_TIMEOUT_MS)
      this.#pending.set(id, {
        resolve: (answer) => { clearTimeout(timer); resolve(answer) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      child.stdin.write(`${JSON.stringify({ ...frame, id })}\n`)
    })
  }

  /**
   * Ask for a clean exit, then escalate.
   * @returns when the process has exited.
   */
  async stop(): Promise<void> {
    const child = this.#child
    if (child === undefined || this.#exited === undefined) return
    this.#stopping = true
    if (child.exitCode === null && child.signalCode === null) {
      if (child.stdin.writable) child.stdin.end(`${JSON.stringify({ type: 'shutdown' })}\n`)
      if (!await exitsWithin(this.#exited, 10_000)) {
        child.kill('SIGTERM')
        if (!await exitsWithin(this.#exited, 5_000)) {
          child.kill('SIGKILL')
          if (!await exitsWithin(this.#exited, 5_000)) throw /* plain-error: A sidecar that ignores SIGKILL cannot be waited on; stop() rejects so the caller reports the stuck process. */ new Error('nexus composer sidecar did not exit after SIGKILL')
        }
      }
    }
    await this.#exited
  }
}

function releaseOutcome(frame: ComposerFrame): ComposerRelease {
  switch (frame.type) {
    case 'released': return { status: 'released' }
    case 'awaiting-codex-decision': return { status: 'awaitingCodexDecision' }
    case 'release-cancelled': return { status: 'cancelled' }
    case 'release-failed': return { status: 'failed', error: frame.error }
    case 'error': return { status: 'failed', error: frame.code }
    default: throw /* plain-error: A release answer other than the handled release frames is a sidecar protocol violation. */ new Error(`nexus composer sidecar answered a release with ${frame.type}`)
  }
}

async function exitsWithin(exited: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => { resolve(false) }, ms) })
  try { return await Promise.race([exited.then(() => true as const), timeout]) } finally { clearTimeout(timer) }
}
