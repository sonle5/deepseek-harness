/**
 * The review's repository facts and actions: each summary's review state read
 * from the Host, and the revert, stage, and commit requests made from the
 * review tab with the phase of the latest one. Every settled action rereads
 * the review state, so staged and reverted marks follow the repository.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  changesCommitUrl, changesReviewUrl, changesRevertUrl, changesStageUrl, isChangesActionResult, isChangesReviewState,
  type ChangesActionResult, type ChangesReviewState,
} from '../changes.ts'

/** A summary's review state, `'missing'` once the Host no longer serves it, or `'error'` after a failed read. */
export type ChangesReviewValue = ChangesReviewState | 'missing' | 'error'

/** Which action a phase belongs to. */
export type ChangesReviewAction = 'revert' | 'stage' | 'unstage' | 'commit'

/**
 * The latest action of one summary's review: running, refused or failed with the Host's reason, `error` when the
 * request itself failed, or a commit that succeeded.
 */
export type ChangesActionPhase =
  | { readonly kind: 'running'; readonly action: ChangesReviewAction }
  | { readonly kind: 'failed'; readonly action: ChangesReviewAction; readonly reason: Extract<ChangesActionResult, { ok: false }>['reason'] | 'error'; readonly detail?: string }
  | { readonly kind: 'committed'; readonly commit: string }

/** A request that failed before the Host answered with an action result. */
type RequestFailure = { ok: false; reason: 'error'; detail?: undefined }

/** One browser plugin's review states and actions, keyed by the summary's review URL. */
export class ChangesReviewController {
  /** Review states by review URL; absent until the first read settles. */
  readonly state = createSnapshotStore<Record<string, ChangesReviewValue | undefined>>({})
  /** The latest action phase by review URL; absent before any action and after a success without a message. */
  readonly actions = createSnapshotStore<Record<string, ChangesActionPhase | undefined>>({})
  private readonly lifetime = new AbortController()
  /** The connection generation the current states belong to; a reset aborts it so no older read publishes. */
  private generation = new AbortController()
  private readonly reads = new Map<string, Promise<void>>()
  private readonly pending = new Set<Promise<unknown>>()

  /**
   * Read one summary's review state again; a read already running for it is shared.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @returns after the state is published.
   */
  load(sessionId: SessionId, seq: number): Promise<void> {
    const url = changesReviewUrl(sessionId, seq)
    const running = this.reads.get(url)
    if (running !== undefined) return running
    if (this.lifetime.signal.aborted) return Promise.resolve()
    const task = this.read(url, AbortSignal.any([this.lifetime.signal, this.generation.signal]))
    this.reads.set(url, task)
    return this.track(task).finally(() => { this.reads.delete(url) })
  }

  /**
   * Revert a listed file, or one of its hunks, to its turn-start content.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @param index - original index in the summary's files array.
   * @param hunk - index into the file's comparison hunks, or undefined for the whole file.
   * @returns whether the Host reverted it.
   */
  revert(sessionId: SessionId, seq: number, index: number, hunk?: number): Promise<boolean> {
    return this.act(sessionId, seq, 'revert', changesRevertUrl(sessionId, seq, index, hunk))
  }

  /**
   * Stage or unstage a listed file in its repository's index.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @param index - original index in the summary's files array.
   * @param staged - true to stage, false to unstage.
   * @returns whether the Host changed the index.
   */
  stage(sessionId: SessionId, seq: number, index: number, staged: boolean): Promise<boolean> {
    return this.act(sessionId, seq, staged ? 'stage' : 'unstage', changesStageUrl(sessionId, seq, index, staged))
  }

  /**
   * Commit everything staged in the summary's repository.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @param message - the commit message.
   * @returns whether the Host committed.
   */
  commit(sessionId: SessionId, seq: number, message: string): Promise<boolean> {
    return this.act(sessionId, seq, 'commit', changesCommitUrl(sessionId, seq), JSON.stringify({ message }))
  }

  /** Forget every state and phase and abandon in-flight reads; a replaced connection may reach another Host. */
  reset(): void {
    this.generation.abort()
    this.generation = new AbortController()
    this.reads.clear()
    this.state.set({})
    this.actions.set({})
  }

  /** Cancel outstanding requests and wait until none can publish state. */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    await Promise.all(this.pending)
  }

  private async track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task)
    try {
      return await task
    } finally {
      this.pending.delete(task)
    }
  }

  private async read(url: string, signal: AbortSignal): Promise<void> {
    let next: ChangesReviewValue = 'error'
    try {
      const response = await fetch(url, { signal })
      if (response.status === 404) next = 'missing'
      else if (response.ok) {
        const value: unknown = await response.json()
        if (isChangesReviewState(value)) next = value
      }
    } catch {
      // A transport failure publishes the retryable error state.
      next = 'error'
    }
    if (!signal.aborted) this.state.update((state) => { state[url] = next })
  }

  private async act(sessionId: SessionId, seq: number, action: ChangesReviewAction, url: string, body?: string): Promise<boolean> {
    const key = changesReviewUrl(sessionId, seq)
    if (this.lifetime.signal.aborted || this.actions.getSnapshot()[key]?.kind === 'running') return false
    const signal = AbortSignal.any([this.lifetime.signal, this.generation.signal])
    this.actions.update((state) => { state[key] = { kind: 'running', action } })
    const result = await this.track(this.post(url, body, signal))
    if (signal.aborted) return false
    this.actions.update((state) => {
      if (!result.ok) state[key] = { kind: 'failed', action, reason: result.reason, ...result.detail === undefined ? {} : { detail: result.detail } }
      else if (result.commit !== undefined) state[key] = { kind: 'committed', commit: result.commit }
      else Reflect.deleteProperty(state, key)
    })
    await this.load(sessionId, seq)
    return result.ok
  }

  private async post(url: string, body: string | undefined, signal: AbortSignal): Promise<ChangesActionResult | RequestFailure> {
    try {
      const response = await fetch(url, {
        method: 'POST', signal, ...body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } },
      })
      if (!response.ok) return { ok: false, reason: 'error' }
      const value: unknown = await response.json()
      return isChangesActionResult(value) ? value : { ok: false, reason: 'error' }
    } catch {
      // A transport failure is reported like a refused request; the review state is reread either way.
      return { ok: false, reason: 'error' }
    }
  }
}
