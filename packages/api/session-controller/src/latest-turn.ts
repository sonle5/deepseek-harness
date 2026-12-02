/**
 * Recoverable facts about the latest closed Turn that the edit and retry
 * commands withdraw: its boundary seqs, its human prompt, and the current
 * conversation nodes a `turn/rollback` must name with their heuristic price.
 */
import type {} from './types.ts'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import { isTurnRollbackNode } from '@deepseek-ai/dsh-session/surface'
import type { SessionEvent, SessionSeq, UserMessage } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'

const seqSchema = z.number().int().nonnegative().transform(brandNumber<SessionSeq>)

const stateSchema = z.object({
  turn: z.number().int().nonnegative(),
  start: seqSchema,
  end: seqSchema.nullable(),
  /** The Turn's human prompt, or null when it started from an empty retry or has none yet. */
  prompt: z.custom<UserMessage>().nullable(),
  /** Whether a second human prompt, a replacement inside the Turn, or a later node prevents a rollback. */
  blocked: z.boolean(),
  nodes: z.array(z.object({ seq: seqSchema, tokens: z.number().int().nonnegative() })),
}).nullable()

/** Latest-Turn facts; null before the first Turn and after a rollback withdraws it. */
export type LatestTurnState = z.infer<typeof stateSchema>

const viewSchema = z.number().int().nonnegative().nullable()

/** The latest Turn's facts once edit and retry may withdraw it. */
type ReplaceableTurn = NonNullable<LatestTurnState> & { end: SessionSeq; prompt: UserMessage }

/**
 * Whether edit and retry may withdraw the latest Turn: it closed, carries
 * exactly one human prompt, and no replacement or later node changed its surface.
 * @param state - latest-Turn facts.
 * @returns the replaceable Turn's facts, or undefined.
 */
export function replaceableTurn(state: LatestTurnState): ReplaceableTurn | undefined {
  if (state === null || state.end === null || state.prompt === null || state.blocked) return undefined
  return { ...state, end: state.end, prompt: state.prompt }
}

function withNode(state: NonNullable<LatestTurnState>, event: SessionEvent): NonNullable<LatestTurnState> {
  const message = deriveEventMessage(event)
  return { ...state, nodes: [...state.nodes, { seq: event.seq, tokens: message === null ? 0 : estimateMessage(message) }] }
}

/**
 * Fold the latest Turn. State grows with that Turn's conversation nodes only;
 * the next `turn/start` discards it.
 */
export const latestTurnProjectionDefinition = {
  key: 'latestTurn',
  stateVersion: 1,
  stateSchema,
  init: (): LatestTurnState => null,
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start':
        return { turn: event.data.turn, start: event.seq, end: null, prompt: null, blocked: false, nodes: [] }
      case 'turn/end':
        return state?.turn === event.data.turn && state.end === null ? { ...state, end: event.seq } : state
      case 'turn/rollback':
        return null
      default: {
        if (state === null || event.surfaceOp === undefined) return state
        // Surface appends after the Turn closed, or a replacement inside it, leave nothing to withdraw safely.
        if (state.end !== null || event.surfaceOp !== 'append') return state.blocked ? state : { ...state, blocked: true }
        if (!isTurnRollbackNode(event)) return state
        const next = withNode(state, event)
        if (event.type !== 'user/message' || event.data.source.kind !== 'user') return next
        // A Turn that claimed several queued prompts has no single prompt to edit or rerun.
        return state.prompt === null ? { ...next, prompt: event.data } : { ...next, blocked: true }
      }
    }
  },
  wire: {
    viewSchema,
    view: state => replaceableTurn(state)?.turn ?? null,
    summary: false,
  },
} satisfies ProjectionDefinition<'latestTurn', LatestTurnState>
