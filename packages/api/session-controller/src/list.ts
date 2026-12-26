/** Cold-safe Session list and search projection. */

import { performance } from 'node:perf_hooks'
import { scheduler, setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ImageAttachmentLimits } from '@deepseek-ai/dsh-attachment'
import { checkSessionLog } from '@deepseek-ai/dsh-session'
import type { Session, SessionHeader, SessionId, SessionOrigin } from '@deepseek-ai/dsh-session'
import { ReadonlyArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import { readColdSessionLog, SessionQueryError, type SessionRecord, type SessionSearchCursor } from '@deepseek-ai/dsh-session-query'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { sessionListUpdatedAt } from './list-activity.ts'
import {
  SESSION_SEARCH_RESULT_LIMIT,
  SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS,
} from './types.ts'
import type {
  SessionProjectionHints, SessionSearchItem,
  SessionSearchValue, SessionSummary,
} from './types.ts'

const SEARCH_PROVIDER_CALL_LIMIT = 100
const SESSION_SEARCH_QUERY_MAX_CHARS = 500
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])

const imageLimitsSchema = z.object({
  maxImageBytes: z.number().int().positive(),
  maxImagesPerMessage: z.number().int().positive(),
  maxMessageImageBytes: z.number().int().positive(),
  maxImagePixels: z.number().int().positive(),
  maxImageDimension: z.number().int().positive(),
  mediaTypes: z.array(z.string()),
}) as unknown as z.ZodType<ImageAttachmentLimits>

/**
 * Return the longest prefix containing at most `maximum` Unicode code points.
 * @param value - source text.
 * @param maximum - maximum number of Unicode code points.
 * @returns the source text or its longest allowed prefix.
 */
export function truncateUnicodeCodePoints(value: string, maximum: number): string {
  let count = 0
  let end = 0
  for (const codePoint of value) {
    if (count === maximum) return value.slice(0, end)
    count++
    end += codePoint.length
  }
  return value
}

/** Owns list projection registration, bounded cold summaries, cold activity rebuilds, and authorized search. */
export class ApiSessionList {
  /** Cold Sessions waiting for an activity rebuild, in listing order. */
  private readonly activityRebuilds = new Map<SessionId, SessionHeader>()
  /** Sessions already queued in this process; a failed rebuild is not retried until restart. */
  private readonly activityRebuildsQueued = new Set<SessionId>()
  private activityRebuildDrain: Promise<void> | undefined
  private readonly activityRebuildAbort = new AbortController()

  /**
   * @param ctx - Host context carrying Session, query, persistence, and projection services.
   * @param workSliceMs - Resolved positive integral list-work budget in milliseconds.
   */
  constructor(private readonly ctx: Context, private readonly workSliceMs: number) {}

  /**
   * Acquire projection readers before exposing dependent operations.
   * @returns when all required registrations are ready.
   */
  async initialize(): Promise<void> {
    this.ctx.effect(() => async () => {
      this.activityRebuildAbort.abort()
      await this.activityRebuildDrain
    }, 'session-controller.activity-rebuild')
    await this.ctx.sessionProjections.register<'imageLimits', null>({
      key: 'imageLimits',
      stateSchema: z.null(),
      init: () => null,
      apply: state => state,
      wire: {
        viewSchema: imageLimitsSchema,
        view: () => this.ctx.attachments.imageLimits,
        summary: false,
      },
      stateVersion: 1,
    })
  }

  /**
   * Build one current attached-Session summary.
   * Blankness comes from `sessionQuery.getListMetadata`, and recency from it
   * and `sessionQuery.getListActivity`; projection
   * hints carry every summary key computed through `snapshot`. The first call
   * for a Session computes these projections over its whole in-memory log, and
   * later calls advance them incrementally. The metadata read and the hint with
   * the same key come from one cell; the metadata read does not depend on any
   * other unit's view.
   * @param session - attached Session to summarize.
   * @returns current list metadata and available projections.
   */
  summaryFor(session: Session): SessionSummary {
    const metadata = this.ctx.sessionQuery.getListMetadata(session)
    const activity = this.ctx.sessionQuery.getListActivity(session)
    const projections = this.projectionsFor(session.header, session)
    return {
      sessionId: session.id,
      updatedAt: sessionListUpdatedAt(session.header.createdAt, {
        sessionListMetadata: metadata,
        sessionListActivity: activity,
      }),
      createdAt: session.header.createdAt,
      agentAvailable: this.ctx.agents.get(session.id)?.session === session,
      formatStatus: 'current',
      running: this.ctx.agents.get(session.id)?.status === 'running',
      blank: metadata.blank,
      ...listFields(session.header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Read every visible attached and persisted Session without activating an Agent.
   * @param signal - optional cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  async list(signal?: AbortSignal): Promise<SessionSummary[]> {
    signal?.throwIfAborted()
    const records = await this.ctx.sessionQuery.listSessions(signal)
    signal?.throwIfAborted()
    const items: SessionSummary[] = []
    const cold: SessionRecord[] = []
    let yieldDeadline = performance.now() + this.workSliceMs
    for (const record of records) {
      signal?.throwIfAborted()
      const live = this.ctx.sessions.get(record.header.id)
      if (live !== undefined) {
        items.push(this.summaryFor(live))
      } else if (record.header.cwd !== undefined) {
        cold.push(record)
      }
      if (performance.now() >= yieldDeadline) {
        await scheduler.yield()
        signal?.throwIfAborted()
        yieldDeadline = performance.now() + this.workSliceMs
      }
    }
    for (const record of cold) {
      signal?.throwIfAborted()
      items.push(this.summarizeCold(record))
      if (performance.now() >= yieldDeadline) {
        await scheduler.yield()
        signal?.throwIfAborted()
        yieldDeadline = performance.now() + this.workSliceMs
      }
    }
    signal?.throwIfAborted()
    items.sort((left, right) => right.updatedAt - left.updatedAt)
    this.startActivityRebuilds()
    return items
  }

  private summarizeCold({ header, formatStatus }: SessionRecord): SessionSummary {
    const projections = this.projectionsFor(header, undefined)
    const metadata = projections?.values.sessionListMetadata
    // A checkpoint written before `sessionListActivity` existed has no activity
    // row; the row is rebuilt from the log after this listing returns. A blank
    // Session has no turn, so its human prompts are its only activity.
    if (metadata?.blank === false && projections?.values.sessionListActivity === undefined
      && formatStatus !== 'migration-required') {
      this.queueActivityRebuild(header)
    }
    return {
      sessionId: header.id,
      updatedAt: sessionListUpdatedAt(header.createdAt, projections?.values),
      createdAt: header.createdAt,
      agentAvailable: false,
      ...(formatStatus === undefined ? {} : { formatStatus }),
      running: false,
      // A large, metadata-less, or inaccessible cache miss remains unknown and visible.
      blank: metadata?.blank ?? false,
      ...listFields(header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Search current visible message content without activating any matching Session.
   * @param query - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  async search(query: string, signal: AbortSignal): Promise<SessionSearchValue> {
    const normalizedQuery = normalizeSearchQuery(query)
    signal.throwIfAborted()
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'session search is unavailable: this deployment does not mount @deepseek-ai/dsh-session-query',
        {},
      )
    }
    try {
      const visible = await provider.listSessions(signal)
      signal.throwIfAborted()
      // Subagent children and side conversations are not sidebar rows, so they take no result slot; a rewind child is one.
      const visibleIds = new Set(visible
        .filter(record => record.header.cwd !== undefined && record.header.origin !== 'subagent' && record.header.origin !== 'side')
        .map(record => record.header.id))
      if (visibleIds.size === 0) return { items: [], hasMore: false }
      const authorized: SessionSearchItem[] = []
      const acceptedIds = new Set<SessionId>()
      const seenCursors = new Set<SessionSearchCursor>()
      let cursor: SessionSearchCursor | undefined
      let providerCalls = 0
      let pageLimit = SESSION_SEARCH_RESULT_LIMIT
      while (authorized.length <= SESSION_SEARCH_RESULT_LIMIT) {
        signal.throwIfAborted()
        if (providerCalls >= SEARCH_PROVIDER_CALL_LIMIT) {
          throw new Error(`session search provider exceeded the ${SEARCH_PROVIDER_CALL_LIMIT}-call work budget`)
        }
        providerCalls++
        const requestedCursor = cursor
        const requestedLimit = pageLimit
        let page
        try {
          page = await provider.searchSessions({
            query: normalizedQuery,
            eventFilters: [
              { kind: 'type', values: ['user/message', 'assistant/message'] },
              { kind: 'surface', values: ['current'] },
            ],
            limit: requestedLimit,
            ...(requestedCursor === undefined ? {} : { cursor: requestedCursor }),
          }, { signal })
          signal.throwIfAborted()
        } catch (error: unknown) {
          signal.throwIfAborted()
          if (requestedCursor === undefined
            && error instanceof SessionQueryError
            && error.code === 'SESSION_QUERY_INVALID_LIMIT'
            && requestedLimit > 1) {
            pageLimit = Math.max(1, Math.floor(requestedLimit / 2))
            continue
          }
          if (requestedCursor !== undefined
            && error instanceof SessionQueryError
            && error.code === 'SESSION_QUERY_STALE_CURSOR') {
            authorized.length = 0
            acceptedIds.clear()
            seenCursors.clear()
            cursor = undefined
            continue
          }
          throw error
        }
        if (page.items.length > requestedLimit) {
          throw new Error(`session search provider returned ${String(page.items.length)} items; maximum is ${String(requestedLimit)}`)
        }
        for (const hit of page.items) {
          if (authorized.length > SESSION_SEARCH_RESULT_LIMIT) continue
          if (!visibleIds.has(hit.header.id)
            || hit.bestMatch.sessionId !== hit.header.id
            || hit.bestMatch.surface !== 'current'
            || !MESSAGE_TYPES.has(hit.bestMatch.type)
            || acceptedIds.has(hit.header.id)) continue
          acceptedIds.add(hit.header.id)
          authorized.push({
            sessionId: hit.header.id,
            snippet: truncateUnicodeCodePoints(hit.bestMatch.snippet, SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS),
          })
        }
        if (page.nextCursor !== undefined) {
          if (seenCursors.has(page.nextCursor)) {
            throw new Error('session search provider repeated a continuation cursor')
          }
          seenCursors.add(page.nextCursor)
        }
        if (authorized.length > SESSION_SEARCH_RESULT_LIMIT || page.nextCursor === undefined) break
        cursor = page.nextCursor
      }
      return {
        items: authorized.slice(0, SESSION_SEARCH_RESULT_LIMIT),
        hasMore: authorized.length > SESSION_SEARCH_RESULT_LIMIT,
      }
    } catch (error: unknown) {
      signal.throwIfAborted()
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_ABORTED') {
        throw new RemoteError('gateway/cancelled', 'session search was aborted', {})
      }
      throw new RemoteError('gateway/internal', `session search failed: ${String(error)}`, {})
    }
  }

  private queueActivityRebuild(header: SessionHeader): void {
    if (this.activityRebuildsQueued.has(header.id)) return
    this.activityRebuildsQueued.add(header.id)
    this.activityRebuilds.set(header.id, header)
  }

  private startActivityRebuilds(): void {
    if (this.activityRebuilds.size === 0 || this.activityRebuildDrain !== undefined
      || this.activityRebuildAbort.signal.aborted) return
    this.activityRebuildDrain = this.drainActivityRebuilds().finally(() => {
      this.activityRebuildDrain = undefined
      this.startActivityRebuilds()
    })
  }

  /**
   * Rebuild queued cold activity rows one Session at a time, after the
   * listing that queued them has returned, and publish each rebuilt time as
   * Session activity.
   */
  private async drainActivityRebuilds(): Promise<void> {
    const signal = this.activityRebuildAbort.signal
    await setImmediate()
    for (const [sessionId, header] of this.activityRebuilds) {
      this.activityRebuilds.delete(sessionId)
      try {
        await this.rebuildActivity(header, signal)
      } catch (error) {
        // After disposal the read rejects with the abort; that is not a rebuild failure.
        if (signal.aborted) return
        this.ctx.logger.warn(
          `api-session.list: activity rebuild for "${sessionId}" failed; the row keeps its cached recency: ${String(error)}`,
        )
      }
    }
  }

  /** Fold one cold Session's stored log through the projection registry to rebuild its activity row. */
  private async rebuildActivity(header: SessionHeader, signal: AbortSignal): Promise<void> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return
    const loaded = await readColdSessionLog(persistence, header.id, signal)
    // An attached Session folds and checkpoints its own projections.
    if (signal.aborted || this.ctx.sessions.get(header.id) !== undefined) return
    // Interrupted-turn closers stay out of the fold until a resume writes them.
    const stored = loaded.events.slice(0, loaded.persistedEventCount)
    const data = new ReadonlyArraySessionData(
      checkSessionLog(loaded.header.id, loaded.header, stored, loaded.inheritedEventCount, 'detached'),
      this.ctx.sessionData,
    )
    const snapshot = this.ctx.sessionProjections.getProjections(data, ['sessionListActivity'])
    if ('error' in snapshot) throw snapshot.error
    this.ctx.emit('api-session/activity', header.id, sessionListUpdatedAt(loaded.header.createdAt, snapshot.values))
  }

  private projectionsFor(
    header: SessionHeader,
    session: Session | undefined,
  ): SessionProjectionHints | undefined {
    try {
      // The registry derives the summary key set from its registrations and
      // hands back one stable set until the key table changes; both faces below
      // serve only those keys, so a list row cannot carry a unit that declares
      // itself summary-excluded.
      const keys = this.ctx.sessionProjections.summaryKeys()
      if (session !== undefined) {
        // The live registry computes the block for this Session: its watermark
        // shares the sequence space of the Session's baselines and frames.
        const snapshot = this.ctx.sessionProjections.getProjections(session, keys)
        // A unit stopped by a failed transition drops the column as its own fold did.
        if ('error' in snapshot) throw snapshot.error
        return hintsOf('sequenced', snapshot)
      }
      // A cold row reads the persisted states by header alone; they serve
      // seeded and unseeded lifecycles alike because a listing never seeds a
      // fold. The watermark is the stored record's own. A record written under
      // an earlier Session format still lends its title.
      const projections = this.ctx.sessionProjections
      return hintsOf('cached', projections.getProjectionsFromCache(header, keys)
        ?? projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true }))
    } catch (error) {
      this.ctx.logger.warn(
        `api-session.list: projection column for "${header.id}" failed; serving the row without it: ${String(error)}`,
      )
      return undefined
    }
  }
}

/**
 * Wrap one summary projection block as Session-list hints of the named sequence space.
 * The block is the summary key set's values, not every value the source holds.
 * @param kind - which sequence space the block's watermark belongs to.
 * @param block - the block, or `undefined` when no source served one.
 * @returns the hints, or `undefined` when the block is absent or carries no value.
 */
function hintsOf(
  kind: SessionProjectionHints['kind'],
  block: ProjectionSnapshot | undefined,
): SessionProjectionHints | undefined {
  if (block === undefined || Object.keys(block.values).length === 0) return undefined
  // Listing hints contain every summary wire value the source holds; cached
  // hints remain partial because missing cache rows are never folded here.
  return { kind, asOfSeq: block.asOfSeq, values: block.values }
}

function normalizeSearchQuery(query: string): string {
  const normalized = query.trim()
  if (normalized.length === 0) {
    throw new RemoteError('gateway/bad-request', 'session search query must not be empty', {})
  }
  if (normalized.length > SESSION_SEARCH_QUERY_MAX_CHARS) {
    throw new RemoteError(
      'gateway/bad-request',
      `session search query must contain at most ${SESSION_SEARCH_QUERY_MAX_CHARS} UTF-16 code units`,
      {},
    )
  }
  if (normalized.includes('\0')) {
    throw new RemoteError('gateway/bad-request', 'session search query must not contain NUL', {})
  }
  return normalized
}

function listFields(header: SessionHeader): {
  readonly parentSessionId?: SessionId
  readonly origin?: SessionOrigin
  readonly cwd?: string
} {
  return {
    ...(header.parentSession === undefined ? {} : { parentSessionId: header.parentSession }),
    ...(header.origin === undefined ? {} : { origin: header.origin }),
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
  }
}
