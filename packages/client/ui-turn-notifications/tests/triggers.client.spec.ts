/** Trigger detection reports only changes after the baseline: new completions, failures and approval requests. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it } from 'vitest'
import { approvalCount, TurnAttentionTracker } from '../src/client/triggers.ts'

const a = brandString<SessionId>('a')
const b = brandString<SessionId>('b')
const idle: SessionStatus = { running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false }

function done(turn: number, failed = false): SessionStatus {
  return { ...idle, completion: { turn, failed } }
}
function approval(sessionId: SessionId, key: string, kind: SessionPendingInteraction['kind'] = 'approval'): SessionStatus {
  return { ...idle, running: true, pendingInteraction: { key, kind, sessionId } as SessionPendingInteraction }
}
function table(entries: Record<string, SessionStatus>): SessionStatusSnapshot {
  return new Map(Object.entries(entries).map(([id, status]) => [brandString<SessionId>(id), status]))
}

it('treats completions and failures present at the first ready table as a baseline', () => {
  const tracker = new TurnAttentionTracker()
  expect(tracker.observe(table({ a: done(2), b: done(1, true) }), true)).toEqual([])
  expect(tracker.observe(table({ a: done(3), b: done(2, true) }), true)).toEqual([
    { kind: 'completed', sessionId: a },
    { kind: 'failed', sessionId: b },
  ])
  expect(tracker.observe(table({ a: done(3), b: done(2, true) }), true)).toEqual([])
})

it('waits for the reading baseline and takes a new one after a reconnection', () => {
  const tracker = new TurnAttentionTracker()
  expect(tracker.observe(table({ a: done(1) }), false)).toEqual([])
  expect(tracker.observe(table({ a: done(1) }), true)).toEqual([])
  expect(tracker.observe(table({ a: done(1) }), false)).toEqual([])
  // Turns that ended while disconnected are part of the new baseline.
  expect(tracker.observe(table({ a: done(4) }), true)).toEqual([])
  expect(tracker.observe(table({ a: done(5) }), true)).toEqual([{ kind: 'completed', sessionId: a }])
})

it('reports a Session whose first turn ends after the baseline', () => {
  const tracker = new TurnAttentionTracker()
  tracker.observe(table({ a: idle }), true)
  expect(tracker.observe(table({ a: idle, b: done(1) }), true)).toEqual([{ kind: 'completed', sessionId: b }])
})

it('reports each new approval request once, including one present at startup', () => {
  const tracker = new TurnAttentionTracker()
  expect(tracker.observe(table({ a: approval(a, 'k1') }), false)).toEqual([{ kind: 'approval', sessionId: a }])
  expect(tracker.observe(table({ a: approval(a, 'k1') }), true)).toEqual([])
  expect(tracker.observe(table({ a: approval(a, 'k2') }), true)).toEqual([{ kind: 'approval', sessionId: a }])
  expect(tracker.observe(table({ a: approval(a, 'q1', 'question') }), true)).toEqual([])
  expect(tracker.observe(table({ a: approval(a, 'k2') }), true)).toEqual([{ kind: 'approval', sessionId: a }])
  expect(tracker.observe(table({}), true)).toEqual([])
  expect(tracker.observe(table({ a: approval(a, 'k2') }), true)).toEqual([{ kind: 'approval', sessionId: a }])
})

it('counts Sessions waiting on approval, not other interactions', () => {
  expect(approvalCount(table({ a: approval(a, 'k'), b: approval(b, 'k', 'plan-review'), c: idle }))).toBe(1)
  expect(approvalCount(table({}))).toBe(0)
})
