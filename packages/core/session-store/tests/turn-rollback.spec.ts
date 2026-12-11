import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type ToolCallId,
  createMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  type SessionEvent,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore, { foldSurface, validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { memoryContext } from './context.ts'
import { fixtureLive } from './fixtures.ts'

/** A Context with Memory Session data and the Session Store plugin mounted. */
async function storeContext() {
  const ctx = await memoryContext()
  await ctx.plugin(SessionStore)
  return ctx
}

function userPrompt(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function assistant(turn: number, text: string) {
  return {
    stream: [],
    turn,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: { kind: 'model', provider: 'mock', model: 'mock' },
    }),
  }
}

/** Append one closed turn with an optional system prompt, a prompt, a runtime context, a tool result, and a reply. */
function appendTurn(session: SessionInterface, turn: number, text: string, withSystem = false): { start: SessionSeq; end: SessionSeq } {
  const start = session.append('turn/start', { turn }).seq
  session.append('step/start', { turn, step: 1 })
  if (withSystem) {
    session.append('system/message', {
      turn, step: 1,
      message: createSystemMessage('system'),
    }, { surfaceOp: 'append' })
  }
  session.append('user/message', userPrompt(text), { surfaceOp: 'append' })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'context' }], source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
  }), { surfaceOp: 'append' })
  session.append('tool/result', {
    turn, step: 1,
    message: createToolResultMessage({
      callId: brandString<ToolCallId>(`call-${turn}`), content: [{ type: 'text', text: 'ok' }], isError: false,
    }),
  }, { surfaceOp: 'append' })
  session.append('assistant/message', assistant(turn, `reply ${text}`), { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  const end = session.append('turn/end', { turn, reason: { kind: 'completed' } }).seq
  return { start, end }
}

/** Conversation nodes the latest turn contributes: prompt, tool result, and reply. */
function conversationNodes(session: SessionInterface, start: SessionSeq): SessionSeq[] {
  const events = session.snapshotEvents()
  return session.surface.nodes.filter((seq) => {
    if (seq < start) return false
    const event = events[seq]
    if (event?.type === 'user/message') return event.data.source.kind === 'user'
    return event?.type === 'assistant/message' || event?.type === 'tool/result'
  })
}

async function sessionWithTwoTurns() {
  const ctx = await storeContext()
  const session = await fixtureLive(ctx, brandString<SessionId>('rollback'))
  appendTurn(session, 1, 'first', true)
  const second = appendTurn(session, 2, 'second')
  return { ctx, session, second }
}

function texts(session: SessionInterface): string[] {
  return session.deriveMessages().map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''))
}

describe('turn/rollback', () => {
  it('withdraws the latest turn conversation nodes and keeps every logged event', async () => {
    const { session, second } = await sessionWithTwoTurns()
    const before = session.surface.nodes
    const shadowedSeqs = conversationNodes(session, second.start)
    const generations = [session.surface.replaceGeneration, session.surface.contentGeneration]
    const logLength = session.seq
    expect(texts(session)).toContain('reply second')

    const event = session.append('turn/rollback', {
      turn: 2, reason: 'edit', shadowedRange: second, shadowedSeqs, shadowedTokenCount: 12,
    })

    expect(event.ignorable).toBe(true)
    expect(session.seq).toBe(logLength + 1)
    expect(session.surface.nodes).toEqual(before.filter(seq => !shadowedSeqs.includes(seq)))
    expect(session.surface.replaceGeneration).toBe(generations[0]! + 1)
    expect(session.surface.contentGeneration).toBe(generations[1]! + 1)
    // The turn's runtime context stays model-visible; its prompt, tool result, and reply leave.
    expect(texts(session)).toEqual(['system', 'first', 'context', 'ok', 'reply first', 'context'])
  })

  it('reports the rollback in the complete fold and replays to the same surface', async () => {
    const { session, second } = await sessionWithTwoTurns()
    const shadowedSeqs = conversationNodes(session, second.start)
    const rollback = session.append('turn/rollback', {
      turn: 2, reason: 'retry', shadowedRange: second, shadowedSeqs, shadowedTokenCount: 3,
    })
    appendTurn(session, 3, 'second')

    const folded = foldSurface(session.snapshotEvents())
    expect(folded.nodes).toEqual(session.surface.nodes)
    expect(folded.replacements).toEqual([{ seq: rollback.seq, start: second.start, end: second.end, shadowedSeqs }])
    expect(() => { validateSessionLog(session.header, session.snapshotEvents(), SessionLogOffset(0)) }).not.toThrow()
  })

  it('applies inside a validated append batch', async () => {
    const { session, second } = await sessionWithTwoTurns()
    const shadowedSeqs = conversationNodes(session, second.start)
    const [rollback] = session.append([
      ['turn/rollback', { turn: 2, reason: 'retry', shadowedRange: second, shadowedSeqs, shadowedTokenCount: 3 }],
      ['turn/start', { turn: 3 }],
    ])
    expect(rollback?.ignorable).toBe(true)
    expect(session.surface.nodes.some(seq => shadowedSeqs.includes(seq))).toBe(false)
  })

  describe('rejects', () => {
    function rollbackEvent(session: SessionInterface, data: Partial<SessionEvent<'turn/rollback'>['data']>, ignorable = true): SessionEvent {
      return {
        type: 'turn/rollback',
        seq: SessionSeq(session.seq),
        time: 0,
        data: {
          turn: 2,
          reason: 'edit',
          shadowedRange: { start: SessionSeq(0), end: SessionSeq(0) },
          shadowedSeqs: [],
          shadowedTokenCount: 0,
          ...data,
        },
        ...ignorable ? { ignorable: true as const } : {},
      }
    }

    function expectRejected(session: SessionInterface, event: SessionEvent, message: RegExp): void {
      expect(() => foldSurface([...session.snapshotEvents(), event])).toThrow(message)
    }

    it('an unmarked event', async () => {
      const { session, second } = await sessionWithTwoTurns()
      const shadowedSeqs = conversationNodes(session, second.start)
      expectRejected(session, rollbackEvent(session, { shadowedRange: second, shadowedSeqs }, false), /must be marked ignorable/)
    })

    it('a range that is not ordered before the rollback', async () => {
      const { session, second } = await sessionWithTwoTurns()
      expectRejected(session, rollbackEvent(session, {
        shadowedRange: { start: second.end, end: second.start },
      }), /invalid turn range/)
      expectRejected(session, rollbackEvent(session, {
        shadowedRange: { start: second.start, end: SessionSeq(session.seq) },
      }), /invalid turn range/)
    })

    it('a range that does not open and close the named turn', async () => {
      const { session, second } = await sessionWithTwoTurns()
      expectRejected(session, rollbackEvent(session, {
        shadowedRange: { start: SessionSeq(second.start + 1), end: second.end },
      }), /turn\/start and turn\/end of turn 2/)
      expectRejected(session, rollbackEvent(session, {
        shadowedRange: { start: second.start, end: SessionSeq(second.end - 1) },
      }), /turn\/start and turn\/end of turn 2/)
      expectRejected(session, rollbackEvent(session, { turn: 1, shadowedRange: second }), /turn\/start and turn\/end of turn 1/)
    })

    it('a turn that is not the latest on the surface', async () => {
      const ctx = await storeContext()
      const session = await fixtureLive(ctx, brandString<SessionId>('older'))
      const first = appendTurn(session, 1, 'first')
      appendTurn(session, 2, 'second')
      expectRejected(session, rollbackEvent(session, {
        turn: 1, shadowedRange: first, shadowedSeqs: conversationNodes(session, first.start),
      }), /latest turn/)
    })

    it('nodes that differ from the turn conversation nodes', async () => {
      const { session, second } = await sessionWithTwoTurns()
      const shadowedSeqs = conversationNodes(session, second.start)
      expectRejected(session, rollbackEvent(session, { shadowedRange: second, shadowedSeqs: shadowedSeqs.slice(1) }), /must list/)
      expectRejected(session, rollbackEvent(session, { shadowedRange: second, shadowedSeqs: shadowedSeqs.toReversed() }), /must list/)
    })

    it('a turn without conversation nodes', async () => {
      const ctx = await storeContext()
      const session = await fixtureLive(ctx, brandString<SessionId>('empty'))
      const start = session.append('turn/start', { turn: 1 }).seq
      const end = session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }).seq
      expectRejected(session, rollbackEvent(session, { turn: 1, shadowedRange: { start, end } }), /must list/)
    })

    it('a turn whose nodes hold a replacement', async () => {
      const ctx = await storeContext()
      const session = await fixtureLive(ctx, brandString<SessionId>('pruned'))
      const start = session.append('turn/start', { turn: 2 }).seq
      session.append('user/message', userPrompt('prompt'), { surfaceOp: 'append' })
      const message = createToolResultMessage({ callId: brandString<ToolCallId>('call'), content: [{ type: 'text', text: 'long' }], isError: false })
      const original = session.append('tool/result', { turn: 2, step: 1, message }, { surfaceOp: 'append' }).seq
      const pruned = session.append('tool/result', { turn: 2, step: 1, message: { ...message, content: [{ type: 'text', text: 'short' }] } }, {
        surfaceOp: { op: 'replace', startSeq: original, endSeq: original }, sourceEventSeqs: [original],
      })
      const end = session.append('turn/end', { turn: 2, reason: { kind: 'completed' } }).seq
      const shadowedSeqs = conversationNodes(session, start)
      expect(shadowedSeqs).toContain(pruned.seq)
      expectRejected(session, rollbackEvent(session, { shadowedRange: { start, end }, shadowedSeqs }), /holds a surface replacement/)
    })

    it('through Session.append before the log changes', async () => {
      const { session, second } = await sessionWithTwoTurns()
      const length = session.seq
      expect(() => session.append('turn/rollback', {
        turn: 2, reason: 'edit', shadowedRange: second, shadowedSeqs: [], shadowedTokenCount: 0,
      })).toThrow(/must list/)
      expect(session.seq).toBe(length)
    })
  })
})
