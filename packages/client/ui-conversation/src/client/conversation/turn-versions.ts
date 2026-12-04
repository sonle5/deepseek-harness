/** Earlier Turn versions that an in-place edit or retry replaced, read from the loaded log. */
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationTurnVersion, TurnLocation } from '../contract/conversation.ts'

/** Version facts of one Turn topic: the Turns a retry or edit replaced in place, in version order. */
export interface TurnTopicVersions {
  /** Why each withdrawn Turn ended, per Turn it withdrew. */
  readonly reasons: ReadonlyMap<number, 'edit' | 'retry'>
  /** First rollback seq that withdrew each Turn, per Turn it withdrew. */
  readonly withdrawals: ReadonlyMap<number, number>
}

/**
 * Read the version facts of every edited or retried Turn in the loaded log.
 * A replacement Prompt opens the Turn after the rollback it follows, so each
 * withdrawn Turn is one version of the Turn that replaced it.
 * @param entries - loaded events, in any order.
 * @returns version facts keyed by the Turn a rollback withdrew.
 */
export function turnTopicVersions(entries: readonly SessionEventLikeEntry[]): TurnTopicVersions {
  const reasons = new Map<number, 'edit' | 'retry'>()
  const withdrawals = new Map<number, number>()
  for (const { event } of entries) {
    if (event.type !== 'turn/rollback') continue
    // The first rollback names where each version ended and why.
    if (!reasons.has(event.data.turn)) reasons.set(event.data.turn, event.data.reason)
    withdrawals.set(event.data.turn, Math.min(withdrawals.get(event.data.turn) ?? event.seq, event.seq))
  }
  return { reasons, withdrawals }
}

/**
 * List one Turn topic's versions in display order.
 *
 * Reloading the same log yields the same versions from the same Turn numbers,
 * so a version selected before a reload is selected again from these identities.
 * @param timeline - loaded Turn locations, including withdrawn ones.
 * @param topic - version facts read from the log.
 * @param latest - latest loaded Turn; only its topic's withdrawn Turns are versions.
 * @returns the withdrawn Turns of the latest topic, oldest first.
 */
export function turnVersions(
  timeline: ReadonlyMap<number, TurnLocation>,
  topic: TurnTopicVersions,
  latest: number | undefined,
): ConversationTurnVersion[] {
  if (latest === undefined) return []
  const versions: ConversationTurnVersion[] = []
  // A replacement Turn follows the rollback it answered, so the topic runs back from the latest Turn.
  for (let turn = latest - 1; turn >= 0; turn--) {
    const reason = topic.reasons.get(turn)
    const rollback = topic.withdrawals.get(turn)
    if (reason === undefined || rollback === undefined) break
    const location = timeline.get(turn)
    if (location?.start === undefined || location.end === undefined) break
    versions.unshift({ turn, rollback, reason })
  }
  return versions
}
