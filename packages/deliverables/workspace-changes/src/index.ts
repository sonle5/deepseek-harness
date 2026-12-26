/**
 * Summarizes the files each top-level turn changed from git working-tree
 * snapshots taken at turn start and turn end, plus whole-file captures taken
 * around each file-tool edit for paths git does not cover, and serves each
 * listed file's before-and-after comparison on demand. Each summary is
 * announced by a `workspace/changes` Session event that carries only the turn
 * number; summaries and comparisons are served through the `workspaceChanges`
 * service from memory while the Session lives and from the Session's record
 * files under the harness home afterwards, including after a Host restart.
 * Outside a git repository, or without git, the summary lists file-tool edits
 * only. A review reads and acts through the record file itself once no
 * recorder holds its Session, as after a Host restart.
 */
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import { GitRunner } from './git.ts'
import { TurnRecorder } from './recorder.ts'
import { diffRecord, readRecord, sessionDirectory, sweepSessionDirectories } from './records.ts'
import type { RecordReview, RecordReviewer } from './records.ts'
import type { WorkspaceChanges } from './types.ts'

export type {
  WorkspaceActionResult, WorkspaceChangedFile, WorkspaceChanges, WorkspaceChangesSummary, WorkspaceDiffHunk, WorkspaceFileDiff,
  WorkspaceReviewFile, WorkspaceReviewState,
} from './types.ts'

/** Stable Loader identity. */
export const name = 'workspace-changes'

/** Services used to run git, resolve mutation targets, and observe turns. */
export const inject = ['subprocess', 'fs']

/** Storage location, retention, and snapshot, capture, and comparison bounds. Invalid values fail plugin load. */
export interface Config {
  /** Explicit harness home; omitted follows `DSH_HOME`, then `~/.dsh`. Records live under its `state/workspace-changes`. */
  dshHome?: string
  /** Days a Session's records are kept after its last recorded turn; older ones are removed when the plugin loads. */
  retentionDays: number
  /**
   * Milliseconds one git command may run. A snapshot command over the limit abandons the turn's record; a review action
   * over it fails, which bounds a commit together with the repository's hooks.
   */
  timeoutMs: number
  /** Bytes of git output retained per command; a larger diff listing abandons the record. */
  outputMaxBytes: number
  /** Maximum files carried by one summary; `total` still reports the complete count. */
  maxFiles: number
  /**
   * Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison.
   * A larger file gets no comparison; one captured around a file-tool edit is also listed without counts.
   */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  dshHome: z.string(),
  retentionDays: z.number().default(30),
  timeoutMs: z.number().default(3_000),
  outputMaxBytes: z.number().default(8 * 1024 * 1024),
  maxFiles: z.number().default(500),
  maxFileBytes: z.number().default(2 * 1024 * 1024),
  diffTimeoutMs: z.number().default(100),
})

/** The original directory of a summarized Session: a top-level Session with a recorded directory. */
function eligible(session: Session): string | undefined {
  const { cwd, origin, delegationDepth } = session.header
  return origin === 'subagent' || (delegationDepth ?? 0) > 0 ? undefined : cwd
}

/**
 * Resolve the git executable once. On macOS the Xcode stub at `/usr/bin/git`
 * opens an installer dialog instead of running, so it counts as absent until
 * developer tools are selected.
 * @param ctx - subprocess capability.
 * @param signal - plugin lifetime.
 * @returns the executable path, or null when git is unavailable.
 */
async function resolveGit(ctx: Context, signal: AbortSignal): Promise<string | null> {
  let executable: string
  try {
    executable = await ctx.subprocess.resolveExecutable('git', undefined, signal)
  } catch {
    return null
  }
  if (process.platform !== 'darwin' || executable !== '/usr/bin/git') return executable
  const probe = ctx.subprocess.spawn({
    argv: ['/usr/bin/xcode-select', '-p'], cwd: homedir(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } }, graceMs: 1_000, signal,
  })
  const outcome = await probe.done.catch(() => ({ exitCode: null }))
  return outcome.exitCode === 0 ? executable : null
}

/**
 * Observe top-level turns of every Session with a working directory, capture
 * file-tool edits, announce change summaries, and serve them with their
 * comparisons as `workspaceChanges`.
 * @param ctx - host context with `subprocess` and `fs`.
 * @param config - validated bounds.
 */
export function apply(ctx: Context, config: Config): void {
  for (const [field, value] of [
    ['timeoutMs', config.timeoutMs], ['outputMaxBytes', config.outputMaxBytes], ['maxFiles', config.maxFiles],
    ['maxFileBytes', config.maxFileBytes], ['diffTimeoutMs', config.diffTimeoutMs], ['retentionDays', config.retentionDays],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`workspace-changes requires a positive integer ${field}`)
  }
  const lifetime = new AbortController()
  const root = dshPath({ category: 'state', dshHome: config.dshHome }, 'workspace-changes')
  const warn = (message: string): void => { ctx.logger.warn(message) }
  /** The detail of an action failure; the record path rejects with Error values. */
  const failureDetail = (error: unknown): string => {
    /* v8 ignore next -- the record path rejects with Error values; the String arm keeps the detail total. */
    return error instanceof Error ? error.message : String(error)
  }
  const swept = sweepSessionDirectories(root, Date.now() - config.retentionDays * 86_400_000, warn)
  const limits = { maxFileBytes: config.maxFileBytes, diffTimeoutMs: config.diffTimeoutMs }
  const recorders = new Map<Session, TurnRecorder>()
  const mutations = new WeakMap<object, TurnRecorder>()
  const byId = new Map<SessionId, TurnRecorder>()
  /** Sessions this Host disposed, which review nothing through their record files until a turn opens them again. */
  const disposed = new Set<SessionId>()
  const forget = (session: Session): Promise<void> => {
    const recorder = recorders.get(session)
    recorders.delete(session)
    byId.delete(session.id)
    disposed.add(session.id)
    return recorder?.dispose() ?? Promise.resolve()
  }
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.all([...recorders.keys()].map(forget))
  })
  let runner: Promise<GitRunner | null> | undefined
  const gitRunner = (): Promise<GitRunner | null> => {
    runner ??= resolveGit(ctx, lifetime.signal).then((executable) => {
      if (executable === null) {
        ctx.logger.info('workspace-changes: git is unavailable; only file-tool edits are summarized')
        return null
      }
      return new GitRunner(ctx.subprocess, executable, { timeoutMs: config.timeoutMs, outputMaxBytes: config.outputMaxBytes })
    })
    return runner
  }
  /** A record this process did not keep in memory, read from the Session's directory. */
  const stored = async (sessionId: SessionId, seq: number) => {
    await swept
    return readRecord(sessionDirectory(root, sessionId), seq)
  }
  /**
   * Reviews of records read back from their files, by Session and sequence, so a revert stays reported after the call
   * that performed it. An unreadable record is not kept, since it may be readable later.
   */
  const reviewers = new Map<SessionId, Map<number, RecordReviewer>>()
  ctx.effect(() => () => { reviewers.clear() })
  const cachedReviewerFor = async (sessionId: SessionId, seq: number): Promise<RecordReviewer | undefined> => {
    let known = reviewers.get(sessionId)
    if (known === undefined) {
      known = new Map()
      reviewers.set(sessionId, known)
    }
    const remembered = known.get(seq)
    if (remembered !== undefined) return remembered
    const loaded = await stored(sessionId, seq)
    const review = await loaded?.reviewer(await gitRunner(), limits)
    if (review === undefined) return undefined
    known.set(seq, review)
    return review
  }
  const reviewerFor = async (sessionId: SessionId, seq: number): Promise<RecordReviewer> => {
    const review = await cachedReviewerFor(sessionId, seq)
    if (review !== undefined) return review
    const loaded = await stored(sessionId, seq)
    throw /* plain-error: record-file lookup failure; actions report it in their failed result detail. */ new Error(loaded === undefined
      ? `record ${seq} of Session ${sessionId} is missing`
      : `record ${seq} of Session ${sessionId} names no readable repository`)
  }
  /**
   * Serve one review read or action from a record file this process did not write, one review action per Session at a
   * time and in the repository the record names. An unreadable record answers a read with undefined and settles an
   * action as `failed`.
   */
  const reviewRecordFile = async <T>(
    sessionId: SessionId, seq: number, signal: AbortSignal,
    read: (review: RecordReview, signal: AbortSignal) => Promise<T | undefined>,
    failure: (error: unknown) => T | undefined,
  ): Promise<T | undefined> => {
    if (disposed.has(sessionId)) return undefined
    try {
      const review = (await reviewerFor(sessionId, seq)).record()
      return await read(review, AbortSignal.any([signal, lifetime.signal]))
    } catch (error: unknown) {
      signal.throwIfAborted()
      return failure(error)
    }
  }
  const service: WorkspaceChanges = {
    async summary(sessionId, seq) {
      const live = byId.get(sessionId)?.record(seq)
      if (live !== undefined) return live.summary
      try {
        return (await stored(sessionId, seq))?.summary
      } catch (error: unknown) {
        warn(`workspace-changes: unreadable record ${seq} of Session ${sessionId}: ${String(error)}`)
        return undefined
      }
    },
    async diff(sessionId, seq, index, signal) {
      const record = byId.get(sessionId)?.record(seq) ?? await (await stored(sessionId, seq))?.materialize(await gitRunner())
      return record === undefined ? undefined : diffRecord(record, index, limits, AbortSignal.any([signal, lifetime.signal]))
    },
    async reviewState(sessionId, seq, signal) {
      if (disposed.has(sessionId)) return undefined
      const live = byId.get(sessionId)
      if (live?.record(seq) !== undefined) return live.reviewState(seq, signal)
      try {
        const loaded = await stored(sessionId, seq)
        if (loaded === undefined) return undefined
        // A record whose repository has since been removed, or one that predates stored repositories, stays view-only.
        const reviewer = await cachedReviewerFor(sessionId, seq)
        if (reviewer === undefined) {
          const { snapshot, files } = loaded.summary
          if (snapshot === undefined) return { git: false }
          return {
            git: true,
            hasStaged: false,
            files: files.map(() => ({ stageable: false, staged: false, revertible: false, reverted: false, revertedHunks: [] })),
          }
        }
        return await reviewer.record().reviewState(AbortSignal.any([signal, lifetime.signal]))
      } catch (error: unknown) {
        signal.throwIfAborted()
        warn(`workspace-changes: unreadable record ${seq} of Session ${sessionId}: ${String(error)}`)
        return undefined
      }
    },
    revert: (sessionId, seq, index, hunk, signal) => byId.get(sessionId)?.revert(seq, index, hunk, signal)
      ?? reviewRecordFile(sessionId, seq, signal, (record, combined) => record.revert(index, hunk, combined),
        (error: unknown) => ({ ok: false, reason: 'failed', detail: failureDetail(error) })),
    stage: (sessionId, seq, index, staged, signal) => byId.get(sessionId)?.stage(seq, index, staged, signal)
      ?? reviewRecordFile(sessionId, seq, signal, (record, combined) => record.stage(index, staged, combined),
        (error: unknown) => ({ ok: false, reason: 'failed', detail: failureDetail(error) })),
    commit: (sessionId, seq, message, signal) => byId.get(sessionId)?.commit(seq, message, signal)
      ?? reviewRecordFile(sessionId, seq, signal, (record, combined) => record.commit(message, combined),
        (error: unknown) => ({ ok: false, reason: 'failed', detail: failureDetail(error) })),
  }
  ctx.provide('workspaceChanges', service)
  const recorderFor = (session: Session, original: string): TurnRecorder => {
    let recorder = recorders.get(session)
    if (recorder === undefined) {
      // The Session's directory now; `workspace-root/change` events report later moves.
      recorder = new TurnRecorder(session, ctx.get('workingDirectory')?.get(session) ?? original, {
        git: gitRunner(), root, swept, maxFiles: config.maxFiles,
        maxFileBytes: config.maxFileBytes, diffTimeoutMs: config.diffTimeoutMs, warn,
      })
      recorders.set(session, recorder)
      byId.set(session.id, recorder)
      disposed.delete(session.id)
    }
    return recorder
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      const original = eligible(session)
      if (original !== undefined) recorderFor(session, original).start(event.data.turn)
      return
    }
    if (event.type === 'workspace-root/change') recorders.get(session)?.moveTo(event.data.cwd)
    else if (event.type === 'tool/result') recorders.get(session)?.observe(event)
    else if (event.type === 'turn/end') recorders.get(session)?.end(event.data.turn)
  })
  ctx.on('session/disposed', (session) => { void forget(session) })
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    await recorders.get(agent.session)?.stopping(turn)
  })
  const capture = async (target: FsTarget, actor: object | undefined): Promise<void> => {
    const recorder = actor === undefined ? undefined : mutations.get(actor)
    if (recorder === undefined) return
    recorder.capture(ctx.fs.processPath(target))
    await recorder.settled()
  }
  ctx.on('fs/write-intent', async (target, actor, next) => {
    const intent = await next()
    await capture(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('fs/edit-intent', async (target, actor, next) => {
    const intent = await next()
    await capture(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('fs/delete-intent', async (target, actor, next) => {
    const intent = await next()
    await capture(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('tools/pre-execute', async (exec, next) => {
    const session = exec.agent?.session
    // A call bound to a non-local host mutates that host's files, not the Session directory.
    const recorder = session === undefined || exec.host !== undefined ? undefined : recorders.get(session)
    if (recorder !== undefined) {
      mutations.set(exec, recorder)
      await recorder.settled()
    }
    return next()
  })
}
