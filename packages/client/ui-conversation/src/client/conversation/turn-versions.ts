/** Earlier Turn versions that an in-place edit or retry replaced, read from the loaded log. */
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationTurnVersions, TurnLocation } from '../contract/conversation.ts'

/** Version facts of every replaced Turn in the loaded log. */
export interface TurnTopicVersions {
  /** Why each withdrawn Turn ended, per Turn it withdrew. */
  readonly reasons: ReadonlyMap<number, 'edit' | 'retry'>
}

/**
 * Read the version facts of every edited or retried Turn in the loaded log.
 * A replacement Turn follows the rollback it answered, and its first rollback
 * names where the version ended and why.
 * @param entries - loaded events, in any order.
 * @returns version facts keyed by the Turn a rollback withdrew.
 */
export function turnTopicVersions(entries: readonly SessionEventLikeEntry[]): TurnTopicVersions {
  const reasons = new Map<number, 'edit' | 'retry'>()
  for (const { event } of entries) {
    if (event.type !== 'turn/rollback' || reasons.has(event.data.turn)) continue
    reasons.set(event.data.turn, event.data.reason)
  }
  return { reasons }
}

/**
 * Read the versions of the latest loaded Turn's topic.
 *
 * A replacement Turn follows the rollback it answered, so the topic runs back
 * from the latest Turn while each earlier Turn was withdrawn.
 * @param timeline - loaded Turn locations, including withdrawn ones.
 * @param topic - version facts read from the log.
 * @param latest - latest loaded Turn, or undefined while no Turn is loaded.
 * @returns the topic's versions, or undefined when the latest Turn replaced none.
 */
export function turnVersions(
  timeline: ReadonlyMap<number, TurnLocation>,
  topic: TurnTopicVersions,
  latest: number | undefined,
): ConversationTurnVersions | undefined {
  if (latest === undefined) return undefined
  const versions: { turn: number; reason: 'edit' | 'retry' }[] = []
  for (let turn = latest - 1; turn >= 0; turn--) {
    const reason = topic.reasons.get(turn)
    if (reason === undefined || timeline.get(turn)?.withdrawn !== true) break
    versions.unshift({ turn, reason })
  }
  const first = versions[0]?.turn ?? latest
  return versions.length === 0 ? undefined : { latest, first, versions }
}
