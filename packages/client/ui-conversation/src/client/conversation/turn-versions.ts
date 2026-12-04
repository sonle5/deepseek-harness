/** Earlier versions of a Turn that an in-place edit or retry withdrew, read from the loaded log. */
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ConversationTurnVersion, TurnLocation } from '../contract/conversation.ts'

/** One Turn's opening Prompt and the seq it was recorded at. */
interface OpeningPrompt {
  readonly prompt: ConversationTurnVersion['prompt']
  readonly seq: number
}

/** Version facts of one Session Topic Transcript. */
export interface TurnTopicVersions {
  /** Why each withdrawn Turn ended, per Turn it withdrew. */
  readonly reasons: ReadonlyMap<number, 'edit' | 'retry'>
  /** Prompt that opened each Turn, per Turn it opened. */
  readonly prompts: ReadonlyMap<number, OpeningPrompt>
  /** First rollback seq that withdrew each Turn, per Turn it withdrew. */
  readonly withdrawals: ReadonlyMap<number, number>
}

/** Whether one event is the human or retry Prompt that opens a Turn. */
function isOpeningPrompt(event: SessionEventLikeEntry['event']): event is SessionEventLikeEntry['event'] & {
  type: 'user/message'
} {
  if (event.type !== 'user/message') return false
  const kind = (event.data.source as { kind?: unknown }).kind
  return kind === 'user' || kind === 'retry'
}

/**
 * Read the version facts of every edited or retried Turn in the loaded log.
 * A replacement Prompt opens the Turn after the rollback it follows, and the
 * first Prompt of a Turn opens it.
 * @param entries - loaded events, in any order.
 * @param turnOf - Turn a loaded event belongs to, as the Location index resolves it.
 * @returns version facts, with an absent Prompt for a version whose Prompt is not loaded.
 */
export function turnTopicVersions(
  entries: readonly SessionEventLikeEntry[],
  turnOf: (event: SessionEventLikeEntry['event']) => number | undefined,
  turnStart: (turn: number) => { readonly seq: number } | undefined = () => undefined,
): TurnTopicVersions {
  const reasons = new Map<number, 'edit' | 'retry'>()
  const withdrawals = new Map<number, number>()
  for (const { event } of entries) {
    if (event.type !== 'turn/rollback') continue
    // The first rollback names where each version ended and why.
    if (!reasons.has(event.data.turn)) reasons.set(event.data.turn, event.data.reason)
    withdrawals.set(event.data.turn, Math.min(withdrawals.get(event.data.turn) ?? event.seq, event.seq))
  }
  const prompts = new Map<number, OpeningPrompt>()
  for (const { event } of [...entries].sort((left, right) => left.event.seq - right.event.seq)) {
    if (!isOpeningPrompt(event)) continue
    const turn = turnOf(event)
    if (turn === undefined) continue
    const current = prompts.get(turn)
    const start = turnStart(turn)?.seq ?? Number.NEGATIVE_INFINITY
    // The Prompt right after the Turn's start opens it and is never replaced; otherwise the earliest one does.
    if (current?.seq === start) continue
    if (current === undefined || (current.seq < start && start < event.seq)) {
      prompts.set(turn, { prompt: event.data.id, seq: event.seq })
    }
  }
  return { reasons, prompts, withdrawals }
}

/**
 * List one Topic Transcript's versions in display order.
 *
 * Reloading the same log yields the same versions from the same Turn numbers,
 * so a version selected before a reload is selected again from these identities.
 * @param timeline - loaded Turn locations, including withdrawn ones.
 * @param topic - version facts read from the log.
 * @param latest - latest loaded Turn; only its Topic's withdrawn Turns are versions.
 * @returns one version per withdrawn Turn, with its Prompt; the current Turn is not a version.
 */
export function turnVersions(
  timeline: ReadonlyMap<number, TurnLocation>,
  topic: TurnTopicVersions,
  latest: number | undefined,
): ConversationTurnVersion[] {
  const versions: ConversationTurnVersion[] = []
  for (const turn of [...timeline.values()].sort((left, right) => left.turn - right.turn)) {
    const prompt = topic.prompts.get(turn.turn)?.prompt
    const reason = topic.reasons.get(turn.turn)
    const rollback = topic.withdrawals.get(turn.turn)
    // A version is a closed, withdrawn Turn of the latest Turn's Topic; its Prompt is optional display data.
    if (turn.withdrawn !== true || turn.start === undefined || turn.end === undefined) continue
    if (reason === undefined || rollback === undefined) continue
    if (latest === undefined || turn.turn >= latest) continue
    versions.push({ turn: turn.turn, start: turn.start.seq, end: turn.end.seq, prompt: prompt ?? null, rollback, reason })
  }
  return versions
}

/** One Session's in-memory choice of an earlier Turn version. */
export interface TurnVersionSelectionStore {
  /**
   * @param sessionId - Session whose Topic choice is read.
   * @param turn - current Turn number of the Topic.
   * @returns chosen earlier version Turn, or undefined while the Topic shows its current version.
   */
  get(sessionId: SessionId, turn: number): number | undefined
  /**
   * @param sessionId - Session owning the Topic.
   * @param turn - current Turn number of the Topic.
   * @param version - earlier version Turn to show, or undefined for the current version.
   */
  set(sessionId: SessionId, turn: number, version: number | undefined): void
}
