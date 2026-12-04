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

/** Turn 1 answered, then an edit replaced it with Turn 2, then a retry replaced Turn 2 with Turn 3. */
const EDITED_THEN_RETRIED: SessionEventLikeEntry[] = input(
  ...closedTurn(1, prompt(2, 1, 'prompt-one', 'first wording'), 1),
  rollback(5, 1, 'edit', 1, 4, [2, 3]),
  ...closedTurn(2, prompt(7, 2, 'prompt-two', 'second wording'), 6),
  rollback(10, 2, 'retry', 6, 9, [7, 8]),
  ...closedTurn(3, prompt(12, 3, 'prompt-three', 'second wording'), 11),
)

function read(entries: readonly SessionEventLikeEntry[]) {
  const index = new ConversationLocationIndex()
  index.rebuild(entries)
  return {
    timeline: index.snapshot(),
    latest: index.latestTurn(),
    versions: () => turnVersions(
      index.snapshot().turns,
      turnTopicVersions(entries),
      index.latestTurn(),
    ),
  }
}

describe('turn versions read from turn/rollback', () => {
  it('lists the latest topic\'s replaced Turns with their rollback and reason, oldest first', () => {
    expect(read(EDITED_THEN_RETRIED).versions()).toEqual([
      { turn: 1, rollback: 5, reason: 'edit' },
      { turn: 2, rollback: 10, reason: 'retry' },
    ])
  })

  it('reads the same versions from a rebuilt window, an incremental tail, and a reload', () => {
    const rebuilt = read(EDITED_THEN_RETRIED).versions()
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
      turnTopicVersions(EDITED_THEN_RETRIED),
      appended.latestTurn(),
    )

    expect(incremental).toEqual(rebuilt)
    // A reload folds the same window again, so a chosen version keeps its identity.
    expect(read([...EDITED_THEN_RETRIED]).versions()).toEqual(rebuilt)
  })

  it('stops at the first Turn the topic did not replace, and lists nothing without a rollback', () => {
    const stopped = input(
      ...closedTurn(1, prompt(2, 1, 'prompt-one', 'first'), 1),
      rollback(5, 1, 'retry', 1, 4, [2, 3]),
      ...closedTurn(2, prompt(7, 2, 'prompt-two', 'first'), 6),
      ...closedTurn(3, prompt(11, 3, 'third', 'third'), 10),
      rollback(14, 3, 'edit', 10, 13, [11, 12]),
      ...closedTurn(4, prompt(16, 4, 'prompt-four', 'fourth'), 15),
    )
    const unreplaced = input(...closedTurn(1, prompt(2, 1, 'prompt-one', 'only wording'), 1))

    // The latest Turn replaced Turn 3 only, so Turn 1 and Turn 2 belong to an earlier topic.
    expect(read(stopped).versions()).toEqual([{ turn: 3, rollback: 14, reason: 'edit' }])
    expect(read(unreplaced).versions()).toEqual([])
  })

  it('lists nothing while no Turn is loaded', () => {
    expect(turnVersions(new Map(), { reasons: new Map(), withdrawals: new Map() }, undefined)).toEqual([])
  })
})
