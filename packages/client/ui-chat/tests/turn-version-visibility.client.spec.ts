import { describe, expect, it } from 'vitest'
import type {
  ChatConversationViewNode, ChatSnapshot,
} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { SessionLiveEventEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import {
  ConversationNodeAssembler,
  type ConversationNodeDefinition,
  type ConversationViewDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { inspectSystemPrompt } from '../../ui-conversation/src/client/contract/system-prompt.ts'
import { inspectRequestPrompt } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { assistantDefinition } from '../src/client/conversation-nodes/assistant.ts'
import { chatViewDefinition } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import { commandDefinition } from '../src/client/conversation-nodes/command.ts'
import { compactionDefinition } from '../src/client/conversation-nodes/compaction.ts'
import { unknownFallbackDefinition } from '../src/client/conversation-nodes/fallback.ts'
import { nextStepInboxDefinition, nextTurnInboxDefinition } from '../src/client/conversation-nodes/inbox.ts'
import { inheritedHistoryDefinition } from '../src/client/conversation-nodes/inherited-history.ts'
import { developerMessageDefinition, messageDefinition } from '../src/client/conversation-nodes/message.ts'
import { requestPromptDefinition, systemMessageDefinition } from '../src/client/conversation-nodes/request-prompt.ts'
import { retryDefinition } from '../src/client/conversation-nodes/retry.ts'
import { toolDefinition } from '../src/client/conversation-nodes/tool.ts'
import { turnErrorDefinition } from '../src/client/conversation-nodes/turn-error.ts'
import { turnMaxTokensDefinition } from '../src/client/conversation-nodes/turn-max-tokens.ts'
import { turnTailDefinition } from '../src/client/conversation-nodes/turn-tail.ts'
import { processEvidenceDefinition, turnProcessDefinition } from '../src/client/conversation-nodes/turn-process.ts'
import { promptVersionPositions } from '../src/client/chat/turn-versions.ts'
import {
  turnTopicVersions, turnVersions,
} from '../../ui-conversation/src/client/conversation/turn-versions.ts'
import { ConversationLocationIndex } from '../../ui-conversation/src/client/conversation/location-index.ts'

const DEFINITIONS: readonly ConversationNodeDefinition[] = [
  nextStepInboxDefinition,
  nextTurnInboxDefinition,
  messageDefinition,
  developerMessageDefinition,
  systemMessageDefinition(inspectSystemPrompt),
  requestPromptDefinition(inspectRequestPrompt),
  assistantDefinition,
  turnProcessDefinition,
  processEvidenceDefinition,
  toolDefinition,
  commandDefinition,
  compactionDefinition,
  inheritedHistoryDefinition,
  retryDefinition,
  turnErrorDefinition,
  turnMaxTokensDefinition,
  turnTailDefinition,
]

class TestEventDefinitions {
  entries(): readonly ConversationNodeDefinition[] {
    return DEFINITIONS
  }

  fallbackEntry(): ConversationNodeDefinition {
    return unknownFallbackDefinition
  }
}

class TestViewDefinitions {
  entries(): readonly ConversationViewDefinition[] {
    return [chatViewDefinition]
  }
}

function at(seq: number, type: string, data: unknown, extra: Record<string, unknown> = {}): SessionLiveEventEntry {
  const payload = type === 'assistant/message' && typeof data === 'object' && data !== null
    ? { ...(data as Record<string, unknown>), stream: (data as { stream?: unknown }).stream ?? [] }
    : data
  return { type: 'event', event: { seq, time: 1_700_000_000_000 + seq, type, data: payload, ...extra } as unknown as SessionEvent }
}

function textMessage(id: string, text: string) {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

function assistantMessage(id: string, text: string) {
  return { id, role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model', provider: 'fake', model: 'fake' } }
}

/**
 * One closed Turn: start, prompt, reply, end.
 * @param turn - Turn number.
 * @param seq - First seq of the Turn.
 * @param prompt - Human prompt text.
 * @param reply - Assistant reply text.
 * @returns the Turn's events.
 */
function closedTurn(turn: number, seq: number, prompt: string, reply: string): SessionLiveEventEntry[] {
  return [
    at(seq, 'turn/start', { turn }),
    at(seq + 1, 'user/message', textMessage(`user-${String(turn)}`, prompt), { surfaceOp: 'append' }),
    at(seq + 2, 'step/start', { turn, step: 1 }),
    at(seq + 3, 'assistant/message', { turn, step: 1, message: assistantMessage(`assistant-${String(turn)}`, reply) }, { surfaceOp: 'append' }),
    at(seq + 4, 'step/end', { turn, step: 1, finishReason: 'stop' }),
    at(seq + 5, 'turn/end', { turn, reason: 'completed' }),
  ]
}

/** The rollback that withdrew one Turn, followed by the Turn that replaced it. */
function replacement(seq: number, turn: number, reason: 'edit' | 'retry', prompt: string, reply: string): SessionLiveEventEntry[] {
  const start = seq - 11
  return [
    at(seq, 'turn/rollback', {
      turn, reason, shadowedRange: { start, end: seq - 1 }, shadowedSeqs: [start + 1, start + 3], shadowedTokenCount: 9,
    }, { ignorable: true }),
    ...closedTurn(turn + 1, seq + 1, prompt, reply),
  ]
}

/** The Prompt rows of one assembled view, in render order, with whether each carries a switcher. */
function promptRows(state: ChatSnapshot, versions: ReturnType<typeof turnVersions>, selected: number | undefined) {
  return [...state.order]
    .map(key => state.nodes.get(key))
    .filter(node => node?.kind === 'user')
    .map(node => ({
      text: (node.data as { content: { text: string }[] }).content.map(block => block.text).join(''),
      turn: node.location.kind === 'turn' || node.location.kind === 'step' ? node.location.turn.turn : undefined,
      switcher: node.location.kind === 'turn' || node.location.kind === 'step'
        ? promptVersionPositions(node.location.turn.turn, versions, selected) !== undefined
        : false,
    }))
}

/** Assemble one log into the Chat target with the real Definitions. */
function assemble(entries: readonly SessionLiveEventEntry[]): {
  snapshot: ChatSnapshot
  versions: ReturnType<typeof turnVersions>
  /** The Prompt text of every visible Turn row, in render order. */
  rows: () => string[]
} {
  const view = new ConversationNodeAssembler(new TestEventDefinitions(), new TestViewDefinitions())
  view.replaceWindow(entries, false)
  view.activateTarget('chat')
  const snapshot = view.snapshot('chat') as ChatSnapshot
  const index = new ConversationLocationIndex()
  index.rebuild(entries)
  const versions = turnVersions(
    index.snapshot().turns,
    turnTopicVersions(entries),
    index.latestTurn(),
  )
  const rows = (state: ChatSnapshot = snapshot): string[] => [...state.order]
    .map(key => state.nodes.get(key))
    .filter((node): node is ChatConversationViewNode => node?.visibility === 'visible' && node.kind === 'user')
    .map(node => (node.data as { content: { text: string }[] }).content.map(block => block.text).join(''))
  return { snapshot, versions, rows: () => rows() }
}

describe('turn version visibility through the real assembler', () => {
  it('shows the chosen version of a simple edit in place of the edited Turn', () => {
    const log = [...closedTurn(1, 1, 'first prompt', 'first reply'), ...replacement(20, 1, 'edit', 'edited prompt', 'edited reply')]
    const assembled = assemble(log)
    expect(assembled.versions).toEqual({ latest: 2, first: 1, versions: [{ turn: 1, reason: 'edit' }] })
    expect(assembled.rows()).toEqual(['edited prompt'])
    // With no selection the edited Prompt, which opened the current version, carries the switcher.
    expect(promptRows(assembled.snapshot, assembled.versions, undefined)).toEqual([
      { text: 'edited prompt', turn: 2, switcher: true },
    ])

    const view = new ConversationNodeAssembler(new TestEventDefinitions(), new TestViewDefinitions())
    view.replaceWindow(log, false)
    view.activateTarget('chat')
    view.selectTurnVersion('chat', { latest: 2, first: 1, selected: 1 })
    view.flush()
    const chosen = view.snapshot('chat') as ChatSnapshot
    const prompts = [...chosen.order]
      .map(key => chosen.nodes.get(key))
      .filter((node): node is ChatConversationViewNode => node?.kind === 'user')
      .map(node => (node.data as { content: { text: string }[] }).content.map(block => block.text).join(''))
    expect(prompts).toEqual(['first prompt'])
    // The chosen version's own Prompt still carries the switcher, so the reader can switch back.
    expect(promptVersionPositions(1, assembled.versions, 1)).toMatchObject({ selected: 1 })
    expect(promptVersionPositions(1, assembled.versions, undefined)).toBeUndefined()
  })

  it('keeps every version of a retried Turn and hides only the one replacement', () => {
    const log = [
      ...closedTurn(1, 1, 'same prompt', 'first reply'),
      ...replacement(20, 1, 'retry', 'same prompt', 'second reply'),
      ...replacement(39, 2, 'retry', 'same prompt', 'third reply'),
    ]
    const assembled = assemble(log)
    expect(assembled.versions).toEqual({ latest: 3, first: 1, versions: [{ turn: 1, reason: 'retry' }, { turn: 2, reason: 'retry' }] })
    expect(assembled.rows()).toEqual(['same prompt'])
    // The Prompt that opened the current version carries the switcher, last position current.
    expect(promptVersionPositions(3, assembled.versions, undefined)).toMatchObject({ selected: undefined })
    expect(promptVersionPositions(1, assembled.versions, undefined)).toBeUndefined()
  })

  it('carries the switcher on the Prompt that opened a chain ending in an edit', () => {
    const log = [
      ...closedTurn(1, 1, 'original prompt', 'first reply'),
      ...replacement(20, 1, 'retry', 'original prompt', 'second reply'),
      ...replacement(39, 2, 'edit', 'rewritten prompt', 'third reply'),
    ]
    const assembled = assemble(log)
    expect(assembled.versions).toEqual({
      latest: 3,
      first: 1,
      versions: [{ turn: 1, reason: 'retry' }, { turn: 2, reason: 'edit' }],
    })
    expect(promptRows(assembled.snapshot, assembled.versions, undefined)).toEqual([
      { text: 'rewritten prompt', turn: 3, switcher: true },
    ])
  })

  it('keeps earlier topics, and hides every other Turn of the chosen chain', () => {
    const log = [
      ...closedTurn(1, 1, 'early topic question', 'early topic answer'),
      ...closedTurn(2, 7, 'chain question', 'first chain answer'),
      ...replacement(20, 2, 'edit', 'edited chain question', 'second chain answer'),
      ...replacement(39, 3, 'retry', 'edited chain question', 'third chain answer'),
    ]
    const assembled = assemble(log)
    // Versions stop at the first Turn the chain did not replace, so Turn 1 is an earlier topic.
    expect(assembled.versions).toEqual({ latest: 4, first: 2, versions: [{ turn: 2, reason: 'edit' }, { turn: 3, reason: 'retry' }] })

    const view = new ConversationNodeAssembler(new TestEventDefinitions(), new TestViewDefinitions())
    view.replaceWindow(log, false)
    view.activateTarget('chat')
    view.selectTurnVersion('chat', { latest: 4, first: 2, selected: 2 })
    view.flush()
    const chosen = view.snapshot('chat') as ChatSnapshot
    const prompts = [...chosen.order]
      .map(key => chosen.nodes.get(key))
      .filter((node): node is ChatConversationViewNode => node?.kind === 'user')
      .map(node => (node.data as { content: { text: string }[] }).content.map(block => block.text).join(''))
    // Turn 1 belongs to an earlier topic and stays; Turn 3 and Turn 4 left the flow.
    expect(prompts).toEqual(['early topic question', 'chain question'])
    expect(promptVersionPositions(2, assembled.versions, 2)).toMatchObject({ selected: 2 })
  })
})
