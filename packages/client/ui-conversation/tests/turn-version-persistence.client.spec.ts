// @vitest-environment jsdom
// The chosen Turn version outlives a renderer reload and a relaunch: it is
// browser view state, stored per Session, and it never becomes a second source
// of truth about the log.
import { Context } from '@deepseek-ai/cordis'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  createScope, MutableSessionEventSource,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  ISessions, SessionBinding, SessionFace, SessionListState, SessionSnapshot,
} from '@deepseek-ai/dsh-api-session-controller/client'
import { UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  ConversationNodeDefinition, ConversationViewDefinition, ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  createTurnVersionSelectionStore, openTurnVersionSelections, TURN_VERSION_SELECTION_KEY,
} from '../src/client/conversation/turn-version-selection.ts'

const SESSION_ID = 'persisted' as SessionId

beforeEach(() => { localStorage.clear() })

function sessionSnapshot(): SessionSnapshot {
  return {
    sessionId: SESSION_ID,
    pendingSubmissions: [],
    running: false,
    subagent: null,
    removed: false,
    openState: 'open',
    openError: null,
    hasMore: false,
    loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: false,
    promptError: null,
    blank: true,
    lastAgentError: null,
    promptAttempted: false,
    awaitingFirstTurn: false,
  }
}

function fakeSession(): SessionFace {
  const snapshot = createSnapshotStore(sessionSnapshot())
  const unused = () => Promise.reject(new Error('unused fake Session operation'))
  return {
    sessionId: SESSION_ID,
    projections: { faceOf: () => createSnapshotStore<unknown>(undefined) },
    getSnapshot: () => snapshot.getSnapshot(),
    subscribe: listener => snapshot.subscribe(listener),
    beginSubmission: () => ({ requestId: 'test-req' as never, abandon: () => {} }),
    workingDirectory: () => undefined,
    executionWorkingDirectory: () => undefined,
    prompt: unused,
    readAttachment: unused,
    updateQueue: unused,
    replaceTurn: unused,
    resumeQueue: unused,
    cancel: unused,
    rename: unused,
    loadOlder: unused,
    consumeOlder: () => { throw new Error('unused fake Session operation') },
    loadThrough: unused,
    command: unused,
  }
}

function fakeSessions(ctx: Context): {
  sessions: ISessions
  binding: SessionBinding
  retained: SnapshotStore<boolean>
} {
  const scope = createScope(ctx, SESSION_ID)
  const retained = createSnapshotStore(true)
  const binding: SessionBinding = {
    sessionId: SESSION_ID,
    session: fakeSession(),
    eventSource: new MutableSessionEventSource(),
    ctx: scope.ctx,
  }
  const list = createSnapshotStore<SessionListState>({
    ids: [],
    byId: {},
    phase: 'ready',
    projectionsBySession: {},
  })
  const reference = {
    sessionId: SESSION_ID,
    binding,
    ready: Promise.resolve(binding),
    release: () => {},
    [Symbol.dispose]() {},
  }
  const sessions: ISessions = {
    list,
    searchResultLimit: 50,
    create: () => Promise.reject(new Error('unused fake Sessions operation')),
    retain: () => reference,
    using: async (_target, _options, operation) => await operation(reference),
    retainInfo: () => ({
      getSnapshot: () => ({
        referenceCount: 1, retainedBy: {}, ...(retained.getSnapshot() ? { retainedFacets: { conversation: 1 } } : {}),
      }),
      subscribe: listener => retained.subscribe(listener),
    }),
    subagentAddress: () => undefined,
    refreshProjections: () => Promise.reject(new Error('unused fake Sessions operation')),
    refresh: () => Promise.reject(new Error('unused fake Sessions operation')),
    search: () => Promise.reject(new Error('unused fake Sessions operation')),
    fork: () => Promise.reject(new Error('unused fake Sessions operation')),
    scope: id => id === SESSION_ID ? binding.ctx : undefined,
    scopeOf: candidate => candidate === binding.ctx ? SESSION_ID : undefined,
    sessionOf: candidate => candidate === binding.ctx ? binding.session : undefined,
    binding: id => id === SESSION_ID ? binding : undefined,
  }
  return { sessions, binding, retained }
}

const at = (seq: number, type: string, data: unknown): SessionEvent => {
  const surface = type === 'turn/rollback'
    ? { ignorable: true as const }
    : { surfaceOp: 'append' as const }
  return { seq: SessionSeq(seq), time: 1_700_000_000_000 + seq, type, data, ...surface } as SessionEvent
}

const prompt = (seq: number, turn: number, text: string): SessionEvent => at(seq, 'user/message', {
  id: brandString<MessageId>(`m${String(seq)}`), turn, role: 'user',
  content: [{ type: 'text', text }], source: { kind: 'user', rpcId: `rpc-${String(seq)}` },
})

/** One Turn, then the rollback that withdrew it: the second Turn is the topic's current version. */
function versionedLog(): SessionEvent[] {
  return [
    at(1, 'turn/start', { turn: 1 }),
    prompt(2, 1, 'first version'),
    at(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    at(4, 'turn/rollback', {
      turn: 1, reason: 'edit',
      shadowedRange: { start: SessionSeq(2), end: SessionSeq(3) }, shadowedSeqs: [], shadowedTokenCount: 0,
    }),
    at(5, 'turn/start', { turn: 2 }),
    prompt(6, 2, 'second version'),
    at(7, 'turn/end', { turn: 2, reason: { kind: 'completed' } }),
  ]
}

/**
 * A view on the Chat target that records the version facts each of its builders
 * is given, so a test can tell whether the stored choice reached the builders
 * and not only the published snapshot. The real Chat target is registered by
 * ui-chat; this probe stands in for it and is read through a local array.
 */
function probeTarget(): {
  definition: ConversationNodeDefinition<null>
  view: ConversationViewDefinition<ConversationViewNode, null>
  seen: () => (number | undefined)[]
} {
  const seen: (number | undefined)[] = []
  const definition: ConversationNodeDefinition<null> = {
    kind: 'version-probe',
    target: 'chat',
    match: event => event.type === 'turn/start' ? { id: String(event.data.turn), role: 'start' } : null,
    start: () => null,
    update: context => context.state,
    buildViewNode: (context, view) => {
      seen.push(view?.turnVersions?.selected)
      return { key: context.key, kind: 'version-probe', id: context.id, target: 'chat', data: null }
    },
  }
  const view: ConversationViewDefinition<ConversationViewNode, null> = {
    target: 'chat',
    create: () => ({ empty: null, replace: () => null, apply: () => null }),
  }
  return { definition, view, seen: () => seen }
}

/** A fresh service over the same browser profile, as a reload or relaunch gives. */
async function boot(
  probe?: ReturnType<typeof probeTarget>,
  options: { readonly deferHistory?: boolean } = {},
): Promise<{
  uiConversation: UiConversation
  binding: SessionBinding
  conversation: ReturnType<UiConversation['binding']>
  /** End this browser process, as a reload does. */
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const { sessions, binding } = fakeSessions(ctx)
  const uiConversation = new UiConversation(ctx, sessions)
  const source = binding.eventSource as MutableSessionEventSource
  // A reload binds before history is back: the whole log then arrives as one replacement.
  if (options.deferHistory !== true) {
    source.replace(versionedLog().map(event => ({ type: 'event', event })), false)
  }
  if (probe !== undefined) {
    uiConversation.events.register(probe.definition)
    uiConversation.views.register(probe.view)
  }
  const conversation = uiConversation.binding(binding)
  if (probe !== undefined) conversation.activate('chat')
  return { uiConversation, binding, conversation, dispose: () => ctx.fiber.dispose() }
}

describe('the chosen Turn version survives a reload', () => {
  it('restores the stored choice when a later process reopens the Session', async () => {
    const first = await boot()
    expect(first.conversation.versions()).toMatchObject({ latest: 2, first: 1 })
    first.conversation.selectTurnVersion(1)
    expect(first.conversation.snapshot.getSnapshot().selectedTurnVersion).toBe(1)
    expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 1 })

    // A reload drops the whole service; only browser storage is left.
    await first.dispose()
    const probe = probeTarget()
    const reloaded = await boot(probe)
    expect(reloaded.conversation.snapshot.getSnapshot().selectedTurnVersion).toBe(1)
    // The stored choice reaches the view builders too, not only the published snapshot.
    expect(probe.seen().length).toBeGreaterThan(0)
    expect(probe.seen().every(selected => selected === 1)).toBe(true)
  })

  it('restores the stored choice when history arrives after the binding is created', async () => {
    createTurnVersionSelectionStore(localStorage).write(SESSION_ID, 1)
    const probe = probeTarget()
    const { conversation, binding } = await boot(probe, { deferHistory: true })
    // The reload binds before history is back, so it folds an empty window first.
    expect(conversation.snapshot.getSnapshot().selectedTurnVersion).toBeUndefined()

    const source = binding.eventSource as MutableSessionEventSource
    source.replace(versionedLog().map(event => ({ type: 'event', event })), false)

    // The replacement window names the topic, so the remembered choice is applied on that path too.
    expect(conversation.snapshot.getSnapshot().selectedTurnVersion).toBe(1)
    expect(probe.seen().at(-1)).toBe(1)
  })

  it('rebuilds an active view with no choice when nothing was stored', async () => {
    const probe = probeTarget()
    const { conversation } = await boot(probe)
    expect(conversation.snapshot.getSnapshot().selectedTurnVersion).toBeUndefined()
    expect(probe.seen().length).toBeGreaterThan(0)
    expect(probe.seen().every(selected => selected === undefined)).toBe(true)
  })

  it('starts from the current version when nothing was stored', async () => {
    const { conversation } = await boot()
    expect(conversation.snapshot.getSnapshot().selectedTurnVersion).toBeUndefined()
    expect(localStorage.getItem(TURN_VERSION_SELECTION_KEY)).toBeNull()
  })

  it('drops a choice that names no version of the loaded topic, and forgets it', async () => {
    createTurnVersionSelectionStore(localStorage).write(SESSION_ID, 9)
    expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 9 })
    const { conversation } = await boot()
    expect(conversation.snapshot.getSnapshot().selectedTurnVersion).toBeUndefined()
    expect(localStorage.getItem(TURN_VERSION_SELECTION_KEY)).toBeNull()
  })

  it('remembers the current version as no choice at all', async () => {
    const { conversation } = await boot()
    conversation.selectTurnVersion(1)
    expect(localStorage.getItem(TURN_VERSION_SELECTION_KEY)).not.toBeNull()
    conversation.selectTurnVersion(2)
    expect(conversation.snapshot.getSnapshot().selectedTurnVersion).toBeUndefined()
    expect(localStorage.getItem(TURN_VERSION_SELECTION_KEY)).toBeNull()
  })
})

describe('stored values are read, never trusted', () => {
  it('ignores an entry that is not a Turn number', () => {
    const selections = createTurnVersionSelectionStore(localStorage)
    for (const value of ['1', -1, 1.5, null, { turn: 1 }, Number.NaN]) {
      localStorage.setItem(TURN_VERSION_SELECTION_KEY, JSON.stringify({ [SESSION_ID]: value }))
      expect(selections.read(SESSION_ID)).toBeUndefined()
    }
    localStorage.setItem(TURN_VERSION_SELECTION_KEY, JSON.stringify({ [SESSION_ID]: 0 }))
    expect(selections.read(SESSION_ID)).toBe(0)
  })

  it('treats unreadable storage as no choice, and persists nothing without storage', () => {
    localStorage.setItem(TURN_VERSION_SELECTION_KEY, '{not json')
    expect(createTurnVersionSelectionStore(localStorage).read(SESSION_ID)).toBeUndefined()
    const offline = createTurnVersionSelectionStore(undefined)
    offline.write(SESSION_ID, 2)
    expect(offline.read(SESSION_ID)).toBeUndefined()
  })

  it('persists through the browser store when one exists', () => {
    openTurnVersionSelections().write(SESSION_ID, 5)
    expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 5 })
    expect(openTurnVersionSelections().read(SESSION_ID)).toBe(5)
  })

  it('reads a stored value the profile already holds', () => {
    localStorage.setItem(TURN_VERSION_SELECTION_KEY, JSON.stringify({ [SESSION_ID]: 3 }))
    expect(createTurnVersionSelectionStore(localStorage).read(SESSION_ID)).toBe(3)
  })

  it('replaces a stored value that is not a table of Sessions', () => {
    const selections = createTurnVersionSelectionStore(localStorage)
    for (const stored of [[1, 2], 'choice', 7, null]) {
      localStorage.setItem(TURN_VERSION_SELECTION_KEY, JSON.stringify(stored))
      expect(selections.read(SESSION_ID)).toBeUndefined()
      selections.write(SESSION_ID, 4)
      expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 4 })
    }
  })

  it('keeps the other Sessions\' choices when one is replaced or cleared', () => {
    const selections = createTurnVersionSelectionStore(localStorage)
    const other = 'other' as SessionId
    selections.write(SESSION_ID, 1)
    selections.write(other, 2)
    expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 1, [other]: 2 })
    selections.write(SESSION_ID, 3)
    expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 3, [other]: 2 })
    // An entry whose stored value stopped being a Turn number is dropped on the next write.
    localStorage.setItem(TURN_VERSION_SELECTION_KEY, JSON.stringify({ [SESSION_ID]: 1, [other]: 'two' }))
    selections.write(SESSION_ID, 3)
    expect(JSON.parse(localStorage.getItem(TURN_VERSION_SELECTION_KEY) ?? 'null')).toEqual({ [SESSION_ID]: 3 })
  })

  it('survives storage that refuses to write', () => {
    const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError') },
      removeItem: () => { throw new Error('SecurityError') },
    }
    const selections = createTurnVersionSelectionStore(storage)
    // Quota and private mode only cost the memory of the choice, never the Session.
    expect(() => { selections.write(SESSION_ID, 1) }).not.toThrow()
    expect(selections.read(SESSION_ID)).toBeUndefined()
  })
})
