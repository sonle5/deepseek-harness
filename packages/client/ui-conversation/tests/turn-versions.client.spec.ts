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
  const event = { seq: SessionSeq(seq), time: 1_700_000_000_000 + seq, type, data }
  if (type === 'turn/rollback') return { ...event, ignorable: true as const } as SessionEvent
  if (type === 'user/message' || type === 'assistant/message') return { ...event, surfaceOp: 'append' as const } as SessionEvent
  return event as SessionEvent
}

function input(...events: SessionEvent[]): SessionEventLikeEntry[] {
  return events.map(event => ({ type: 'event', event }))
}

function prompt(seq: number, turn: number, id: string): SessionEvent {
  return at(seq, 'user/message', {
    id: brandString<MessageId>(id), turn, role: 'user',
    content: [{ type: 'text', text: id }], source: { kind: 'user', rpcId: `${id}-rpc` },
  })
}

function rollback(seq: number, turn: number, reason: 'edit' | 'retry', start: number, end: number, shadowed: number[]): SessionEvent {
  return at(seq, 'turn/rollback', {
    turn, reason, shadowedRange: { start: SessionSeq(start), end: SessionSeq(end) },
    shadowedSeqs: shadowed.map(SessionSeq), shadowedTokenCount: 12,
  })
}

/** One closed Turn: start, prompt, reply, end. */
function closedTurn(turn: number, firstSeq: number): SessionEvent[] {
  return [
    at(firstSeq, 'turn/start', { turn }),
    prompt(firstSeq + 1, turn, `prompt-${String(turn)}`),
    at(firstSeq + 2, 'assistant/message', { turn, step: 1 }),
    at(firstSeq + 3, 'turn/end', { turn }),
  ]
}

function read(entries: readonly SessionEventLikeEntry[]) {
  const index = new ConversationLocationIndex()
  index.rebuild(entries)
  return turnVersions(index.snapshot().turns, turnTopicVersions(entries), index.latestTurn())
}

describe('turn versions read from turn/rollback', () => {
  it('lists the latest topic\'s replaced Turns with their reason, oldest first', () => {
    const entries = input(
      ...closedTurn(1, 1),
      rollback(5, 1, 'edit', 1, 4, [2, 3]),
      ...closedTurn(2, 6),
      rollback(10, 2, 'retry', 6, 9, [7, 8]),
      ...closedTurn(3, 11),
    )

    expect(read(entries)).toEqual({
      latest: 3,
      first: 1,
      versions: [{ turn: 1, reason: 'edit' }, { turn: 2, reason: 'retry' }],
    })
  })

  it('reads the same versions from a rebuilt window and an incremental tail', () => {
    const entries = input(
      ...closedTurn(1, 1),
      rollback(5, 1, 'retry', 1, 4, [2, 3]),
      ...closedTurn(2, 6),
    )
    const appended = new ConversationLocationIndex()
    for (const entry of entries) {
      const event = entry.event
      if (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'turn/rollback') appended.appendBoundary(event)
      else appended.appendNonBoundary(event)
    }

    expect(turnVersions(appended.snapshot().turns, turnTopicVersions(entries), appended.latestTurn())).toEqual(read(entries))
  })

  it('stops at the first Turn the topic did not replace', () => {
    const entries = input(
      ...closedTurn(1, 1),
      rollback(5, 1, 'retry', 1, 4, [2, 3]),
      ...closedTurn(2, 6),
      ...closedTurn(3, 10),
      rollback(14, 3, 'edit', 10, 13, [11, 12]),
      ...closedTurn(4, 15),
    )

    // The latest Turn replaced Turn 3 only, so Turn 1 and Turn 2 belong to an earlier topic.
    expect(read(entries)).toEqual({ latest: 4, first: 3, versions: [{ turn: 3, reason: 'edit' }] })
  })

  it('reports no versions while no Turn was replaced or none is loaded', () => {
    expect(read(input(...closedTurn(1, 1)))).toBeUndefined()
    expect(turnVersions(new Map(), { reasons: new Map() }, undefined)).toBeUndefined()
  })
})
