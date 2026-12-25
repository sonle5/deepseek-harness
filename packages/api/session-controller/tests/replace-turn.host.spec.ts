/** Latest-Turn edit and retry over the real AgentLoop and the Session Remote owner. */
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { createMessage, createUserMessage, type ImageBlock, type Message } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { expect, it, onTestFinished } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { latestTurnProjectionDefinition, replaceableTurn } from '../src/latest-turn.ts'
import type { SessionReplaceTurnRequest, SessionRequestId, TurnReplacement } from '../src/types.ts'
import { createSessionTestRemote } from './test-remote.ts'

async function setup(responses = [textResponse('first reply'), textResponse('second reply'), textResponse('third reply')]) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter(responses)
  ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
  const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: '/workspace' })
  const agent = await ctx.agentLoop.create(brandString<SessionId>('replace-turn'), { provider: 'mock', model: 'mock' })
  const request = (id: string, turn: number, action: TurnReplacement): SessionReplaceTurnRequest => ({
    sessionId: agent.id, requestId: id as SessionRequestId, turn, action,
  })
  const userTexts = (index: number) => adapter.requests[index]!.messages
    .filter((message): message is Message & { role: 'user' } => message.role === 'user' && (message.source as { kind?: string } | null | undefined)?.kind === 'user')
    .map(message => message.content)
  return { ctx, remote, agent, adapter, request, userTexts }
}

function rollbacks(events: readonly SessionEvent[]) {
  return events.flatMap(event => event.type === 'turn/rollback' ? [event] : [])
}

it('retries the latest turn in place with its original prompt', async () => {
  const { remote, agent, adapter, request, userTexts } = await setup()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const before = agent.session.surface.nodes
  expect((await remote.replaceTurn(request('retry-1', 1, { kind: 'retry' }))).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect(userTexts(1)).toEqual([[{ type: 'text', text: 'first task' }]])
  expect(JSON.stringify(adapter.requests[1]!.messages)).not.toContain('first reply')
  const events = agent.session.snapshotEvents()
  const [rollback] = rollbacks(events)
  expect(rollback).toMatchObject({ ignorable: true, data: { turn: 1, reason: 'retry' } })
  const withdrawn = before.filter(seq => rollback!.data.shadowedSeqs.includes(seq))
  expect(withdrawn).toEqual(rollback!.data.shadowedSeqs)
  expect(rollback!.data.shadowedTokenCount).toBe(
    withdrawn.reduce((total, seq) => total + estimateMessage(deriveEventMessage(events[seq]!)!), 0),
  )
  // The replaced turn stays in the log; the replacement prompt is an ordinary user prompt with this request id.
  expect(events.filter(event => event.type === 'turn/start')).toHaveLength(2)
  expect(events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [(event.data.source as { rpcId?: string }).rpcId] : []))
    .toEqual([undefined, 'retry-1'])
  // Duplicate delivery of one request is acknowledged without a second rollback.
  expect((await remote.replaceTurn(request('retry-1', 2, { kind: 'retry' }))).ok).toBe(true)
  expect(rollbacks(agent.session.snapshotEvents())).toHaveLength(1)
})

it('edits the latest prompt text and keeps its attachments, leaving earlier turns current', async () => {
  const { remote, agent, adapter, request, userTexts } = await setup()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const image: ImageBlock = { type: 'image', attachment: { attachmentId: brandString<AttachmentId>('img'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 } }
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second task' }, image], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect((await remote.replaceTurn(request('edit-old', 1, { kind: 'edit', text: 'nope' }))).ok).toBe(false)
  expect((await remote.replaceTurn(request('edit-1', 2, { kind: 'edit', text: 'edited task' }))).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(3)
  expect(userTexts(2)).toEqual([[{ type: 'text', text: 'first task' }], [{ type: 'text', text: 'edited task' }, image]])
  expect(JSON.stringify(adapter.requests[2]!.messages)).toContain('first reply')
  expect(JSON.stringify(adapter.requests[2]!.messages)).not.toContain('second reply')
  expect(rollbacks(agent.session.snapshotEvents())).toMatchObject([{ data: { turn: 2, reason: 'edit' } }])
})

it('rejects blank edits, stale turns, queued input, running turns and fresh sessions without changing the log', async () => {
  const { remote, agent, adapter, request } = await setup()
  const refused = async (body: SessionReplaceTurnRequest) => {
    const before = agent.session.seq
    const result = await remote.replaceTurn(body)
    expect(result.ok).toBe(false)
    expect(agent.session.seq).toBe(before)
    return result
  }
  expect(await refused(request('fresh', 0, { kind: 'retry' }))).toMatchObject({ error: { code: 'session/agent-busy' } })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect(await refused(request('blank', 1, { kind: 'edit', text: '  ' }))).toMatchObject({ error: { code: 'gateway/bad-request' } })
  // An untyped wire caller can submit any kind; the gateway refuses it before touching the log.
  const unknownKind = await refused({ ...request('unknown', 1, { kind: 'retry' }), action: { kind: 'append' } } as never)
  expect(unknownKind).toMatchObject({ error: { code: 'gateway/bad-request' } })
  await refused(request('stale', 3, { kind: 'retry' }))
  const pending = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } })
  agent.inbox.append('next-turn', pending)
  await refused(request('queued', 1, { kind: 'retry' }))
  expect(agent.inbox.nextTurn).toEqual([pending])
  agent.inbox.clear()
  agent.inject(createUserMessage({ content: [{ type: 'text', text: 'context' }], source: { kind: 'user-approval' } }))
  await refused(request('steering', 1, { kind: 'retry' }))
  agent.inbox.clear()
  await agent.runMaintenance(async () => {
    await refused(request('maintenance', 1, { kind: 'retry' }))
  })
  expect(adapter.requests).toHaveLength(1)
})

it('recovers the replaceable turn from replay and withdraws it only once', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('latest-turn') })
  const reduce = () => session.snapshotEvents().reduce(
    (state, event) => latestTurnProjectionDefinition.apply(state, event),
    latestTurnProjectionDefinition.init(),
  )
  const view = () => latestTurnProjectionDefinition.wire.view(reduce())
  expect(view()).toBeNull()
  session.append('turn/start', { turn: 0 })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'task' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  expect(view()).toBeNull()
  session.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
  expect(view()).toBe(0)
  expect(replaceableTurn(reduce())).toMatchObject({ turn: 0, start: 0, end: 2, prompt: { content: [{ type: 'text', text: 'task' }] } })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'late' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  expect(view()).toBeNull()

  // An empty assistant surface node prices at zero.
  session.append('turn/start', { turn: 1 })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    stream: [],
    message: createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
  }, { surfaceOp: 'append' })
  const open = reduce()
  if (open === null) throw new Error('the open turn must fold a latest-turn state')
  expect(open.nodes).toEqual([{ seq: session.seq - 1, tokens: 0 }])
  // A turn/end for another Turn leaves the open one alone.
  session.append('turn/end', { turn: 7, reason: { kind: 'completed' } })
  expect(view()).toBeNull()
})
