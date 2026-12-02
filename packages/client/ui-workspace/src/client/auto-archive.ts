/**
 * Automatic archive of inactive Sessions. While the Host-synced
 * `autoArchiveDays` is positive, a top-level Session that is listed by the
 * Host, not pinned, not archived, not blank, not running, and not held open
 * by this window is archived once its last activity (`updatedAt`) is that
 * many days old. The check reruns when the Session list, the Workspace
 * registry, or the setting changes, and a timer fires at the next Session's
 * due time, so no polling interval exists.
 */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const DAY_MS = 24 * 60 * 60 * 1000
/** Largest delay `setTimeout` accepts; a later due time re-arms on expiry. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Sources and operations the automatic archive reads and calls. */
export interface AutoArchiveSources {
  /** Client Session list. */
  sessions: ObservableSnapshot<SessionListState>
  /** Client Workspace registry state with the pin and archive sets. */
  workspaces: ObservableSnapshot<WorkspaceSnapshot>
  /** Days without activity before archiving; zero, negative, or absent turns the feature off. */
  days: ObservableSnapshot<number | undefined>
  /** Whether the current Peer may archive this Session. */
  allowed: (sessionId: SessionId) => boolean
  /** Archive one Session; a rejection leaves it unarchived until its activity changes. */
  archive: (sessionId: SessionId) => Promise<void>
}

/**
 * Start archiving inactive Sessions.
 * @param sources - list sources, the setting, and the archive operation.
 * @returns disposer that cancels the timer and stops observing; in-flight archives settle unobserved.
 */
export function startAutoArchive(sources: AutoArchiveSources): () => void {
  const inFlight = new Set<SessionId>()
  // A rejected Session waits for new activity, which changes its updatedAt.
  const rejected = new Map<SessionId, number>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const eligible = (row: SessionSummary, pinned: ReadonlySet<SessionId>, archived: ReadonlySet<SessionId>): boolean =>
    row.parentId === undefined && row.origin === undefined && !row.blank && !row.running
    && Object.keys(row.retainedBy).length === 0
    && !pinned.has(row.id) && !archived.has(row.id) && !inFlight.has(row.id)
    && rejected.get(row.id) !== row.updatedAt

  const evaluate = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    const days = sources.days.getSnapshot()
    const list = sources.sessions.getSnapshot()
    const registry = sources.workspaces.getSnapshot()
    if (days === undefined || days <= 0 || list.phase !== 'ready' || registry.phase !== 'ready') return
    const pinned = new Set(registry.pinnedSessionIds)
    const archived = new Set(registry.archivedSessionIds)
    const now = Date.now()
    let next = Infinity
    for (const id of list.ids) {
      const row = list.byId[id]
      /* v8 ignore next -- the list contract gives every id a row in the same snapshot */
      if (row === undefined || !eligible(row, pinned, archived)) continue
      const due = row.updatedAt + days * DAY_MS
      if (due > now) {
        next = Math.min(next, due)
        continue
      }
      if (!sources.allowed(id)) continue
      inFlight.add(id)
      sources.archive(id).catch((error: unknown) => {
        rejected.set(id, row.updatedAt)
        console.warn('automatic session archive rejected:', error)
      }).finally(() => {
        inFlight.delete(id)
      })
    }
    if (next !== Infinity) timer = setTimeout(evaluate, Math.min(next - now, MAX_TIMER_MS))
  }

  const unsubscribe = [sources.sessions, sources.workspaces, sources.days].map(source => source.subscribe(evaluate))
  evaluate()
  return () => {
    for (const off of unsubscribe) off()
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
}
