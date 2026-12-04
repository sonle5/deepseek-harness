import { describe, expect, it } from 'vitest'
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { ConversationLocationIndex } from '../src/client/conversation/location-index.ts'
import { turnTopicVersions, turnVersions } from '../src/client/conversation/turn-versions.ts'

/** Only surface events carry a marker, as a recorded log does. */
function at(seq: number, type: string, data: unknown): SessionEvent {
  const surface = type === 'turn/rollback'
    ? { ignorable: true as const }
    : type === 'user/message' || type === 'assistant/message' ? { surfaceOp: 'append' as const } : {}
  return { seq: SessionSeq(seq), time: 1_700_000_000_000 + seq, type, data, ...surface } as SessionEvent
}

function input(...events: SessionEvent[]): SessionEventLikeEntry[] {
  return events.map(event => ({ type: 'event', event }))
}

function prompt(seq: number, turn: number, id: string, text: string): SessionEvent {
  return at(seq, 'user/message', {
    id: brandString<MessageId>(id),
    turn,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user', rpcId: `${id}-rpc` },
  })
}

function rollback(seq: number, turn: number, reason: 'edit' | 'retry', start: number, end: number, shadowed: number[]): SessionEvent {
  return at(seq, 'turn/rollback', {
    turn, reason, shadowedRange: { start: SessionSeq(start), end: SessionSeq(end) },
    shadowedSeqs: shadowed.map(SessionSeq), shadowedTokenCount: 12,
  })
}

/** One closed Turn: start, prompt, reply, end. */
function closedTurn(turn: number, promptEvent: SessionEvent, firstSeq: number): SessionEvent[] {
  return [
    at(firstSeq, 'turn/start', { turn }),
    promptEvent,
    at(firstSeq + 2, 'assistant/message', { turn, step: 1 }),
    at(firstSeq + 3, 'turn/end', { turn }),
  ]
}

/**
 * Turn 1 answered, then an edit replaced it with Turn 2, then a retry replaced
 * Turn 2 with Turn 3.
 */
const EDITED_THEN_RETRIED: SessionEventLikeEntry[] = input(
  ...closedTurn(1, prompt(2, 1, 'prompt-one', 'first wording'), 1),
  rollback(5, 1, 'edit', 1, 4, [2, 3]),
  ...closedTurn(2, prompt(7, 2, 'prompt-two', 'second wording'), 6),
  rollback(10, 2, 'retry', 6, 9, [7, 8]),
  ...closedTurn(3, prompt(12, 3, 'prompt-three', 'second wording'), 11),
)

/** A retry of a retry: two versions of the same wording. */
const RETRIED_TWICE: SessionEventLikeEntry[] = input(
  ...closedTurn(1, prompt(2, 1, 'prompt-one', 'same wording'), 1),
  rollback(5, 1, 'retry', 1, 4, [2, 3]),
  ...closedTurn(2, prompt(7, 2, 'prompt-two', 'same wording'), 6),
  rollback(10, 2, 'retry', 6, 9, [7, 8]),
  ...closedTurn(3, prompt(12, 3, 'prompt-three', 'same wording'), 11),
)

function read(entries: readonly SessionEventLikeEntry[]) {
  const index = new ConversationLocationIndex()
  index.rebuild(entries)
  return {
    timeline: index.snapshot(),
    topic: turnTopicVersions(entries, event => index.turnOf(event), turn => index.turnStart(turn)),
    latest: index.latestTurn(),
  }
}

describe('turn versions read from turn/rollback', () => {
  it('reads every replaced version with its Prompt, range, rollback, and reason, in version order', () => {
    const { timeline, topic, latest } = read(EDITED_THEN_RETRIED)
    const versions = turnVersions(timeline.turns, topic, latest)

    expect(versions).toEqual([
      {
        turn: 1, start: 1, end: 4, prompt: 'prompt-one', rollback: 5, reason: 'edit',
      },
      {
        turn: 2, start: 6, end: 9, prompt: 'prompt-two', rollback: 10, reason: 'retry',
      },
    ])
  })

  it('reads the same versions from a rebuilt window, an incremental tail, and a reload', () => {
    const state = read(EDITED_THEN_RETRIED)
    const rebuilt = turnVersions(state.timeline.turns, state.topic, state.latest)
    const appended = new ConversationLocationIndex()
    for (const entry of EDITED_THEN_RETRIED) {
      const event = entry.event
      if (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'turn/rollback') {
        appended.appendBoundary(event)
        continue
      }
      appended.appendNonBoundary(event)
    }
    const incremental = turnVersions(
      appended.snapshot().turns,
      turnTopicVersions(EDITED_THEN_RETRIED, event => appended.turnOf(event), turn => appended.turnStart(turn)),
      appended.latestTurn(),
    )

    expect(incremental).toEqual(rebuilt)
    // A reload folds the same window again, so no choice depends on the earlier fold.
    const reloaded = read([...EDITED_THEN_RETRIED])
    expect(turnVersions(reloaded.timeline.turns, reloaded.topic, reloaded.latest)).toEqual(rebuilt)
  })

  it('reports an edited Prompt as an edit and a repeated Prompt as a retry', () => {
    const edited = read(EDITED_THEN_RETRIED)
    const twice = read(RETRIED_TWICE)
    const types = turnVersions(edited.timeline.turns, edited.topic, edited.latest).map(version => version.reason)
    const retried = turnVersions(twice.timeline.turns, twice.topic, twice.latest).map(version => version.reason)

    expect(types).toEqual(['edit', 'retry'])
    expect(retried).toEqual(['retry', 'retry'])
  })

  it('lists no version while the latest Turn was never replaced', () => {
    const entries = input(...closedTurn(1, prompt(2, 1, 'prompt-one', 'only wording'), 1))

    const { timeline, topic, latest } = read(entries)
    expect(turnVersions(timeline.turns, topic, latest)).toEqual([])
  })

  it('reads a version whose Prompt is not loaded without naming a Prompt', () => {
    // The window opens at the rollback, so the withdrawn Turn and its Prompt are both outside it.
    const entries = input(
      rollback(5, 1, 'edit', 1, 4, [2, 3]),
      ...closedTurn(2, prompt(7, 2, 'prompt-two', 'second wording'), 6),
      rollback(10, 2, 'retry', 6, 9, [7, 8]),
      ...closedTurn(3, prompt(12, 3, 'prompt-three', 'second wording'), 11),
    )
    const { timeline, topic, latest } = read(entries)

    expect(topic.prompts.has(1)).toBe(false)
    expect(turnVersions(timeline.turns, topic, latest)).toEqual([
      {
        turn: 2, start: 6, end: 9, prompt: 'prompt-two', rollback: 10, reason: 'retry',
      },
    ])
  })
})
