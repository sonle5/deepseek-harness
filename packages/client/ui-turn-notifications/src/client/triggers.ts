/** Turn attention triggers derived from successive Session status tables. */
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TurnAttentionKind } from '../types.ts'

/** One Session that started needing the user since the previous table. */
export interface TurnAttentionTrigger {
  readonly kind: TurnAttentionKind
  readonly sessionId: SessionId
}

/**
 * Remembers the latest completion and approval request seen per Session. A completion or approval present when
 * observation starts, or when reading records return after a reconnection, is a baseline and raises nothing.
 */
export class TurnAttentionTracker {
  private readonly completedTurns = new Map<SessionId, number>()
  private readonly approvals = new Map<SessionId, string>()
  private observing = false

  /**
   * Compare a status table with the previous one.
   * @param status - current Session status table.
   * @param readingReady - whether the Host reading records have arrived; until then completions are unknown.
   * @returns new completions, failures and approval requests, in table order.
   */
  observe(status: SessionStatusSnapshot, readingReady: boolean): TurnAttentionTrigger[] {
    const baseline = !this.observing
    this.observing = readingReady
    const triggers: TurnAttentionTrigger[] = []
    for (const [sessionId, entry] of status) {
      const completion = entry.completion
      if (readingReady && completion !== undefined && completion.turn > (this.completedTurns.get(sessionId) ?? 0)) {
        this.completedTurns.set(sessionId, completion.turn)
        if (!baseline) triggers.push({ kind: completion.failed ? 'failed' : 'completed', sessionId })
      }
      const pending = entry.pendingInteraction
      if (pending?.kind !== 'approval') this.approvals.delete(sessionId)
      else if (this.approvals.get(sessionId) !== pending.key) {
        this.approvals.set(sessionId, pending.key)
        triggers.push({ kind: 'approval', sessionId })
      }
    }
    for (const sessionId of this.approvals.keys()) {
      if (!status.has(sessionId)) this.approvals.delete(sessionId)
    }
    return triggers
  }
}

/**
 * Count Sessions whose current pending interaction is an approval request.
 * @param status - current Session status table.
 * @returns the number of Sessions waiting on approval.
 */
export function approvalCount(status: SessionStatusSnapshot): number {
  let count = 0
  for (const entry of status.values()) if (entry.pendingInteraction?.kind === 'approval') count += 1
  return count
}
