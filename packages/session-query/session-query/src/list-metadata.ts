/** Session-list metadata and activity projection definitions registered by `SessionQueryEngine`. */

import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { SessionListActivity, SessionListMetadata } from './types.ts'

const sessionListMetadataSchema: z.ZodType<SessionListMetadata> = z.object({
  blank: z.boolean(),
  lastPromptAt: z.number().nullable(),
})

const sessionListActivitySchema: z.ZodType<SessionListActivity> = z.object({
  lastActivityAt: z.number().nullable(),
})

/** Advance blankness and human-prompt recency without retaining history. */
function applySessionListMetadata(
  state: SessionListMetadata,
  event: SessionEvent,
): SessionListMetadata {
  const blank = state.blank && event.type !== 'turn/start'
  const lastPromptAt = event.type === 'user/message' && event.data.source.kind === 'user'
    ? event.time
    : state.lastPromptAt
  return blank === state.blank && lastPromptAt === state.lastPromptAt
    ? state
    : { blank, lastPromptAt }
}

/** Blankness and latest human-prompt time folded per Session; persisted at state version 1. */
export const sessionListMetadataDefinition = {
  key: 'sessionListMetadata',
  stateSchema: sessionListMetadataSchema,
  init: () => ({ blank: true, lastPromptAt: null }),
  apply: applySessionListMetadata,
  wire: { viewSchema: sessionListMetadataSchema, view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'sessionListMetadata', SessionListMetadata>

/**
 * Whether one committed event advances a Session's list activity time: every
 * `user/message`, whatever its source, and every `turn/end`, whatever its reason.
 * @param event - committed Session event.
 * @returns `true` when `event.time` becomes the Session's `lastActivityAt`.
 */
export function isSessionListActivity(event: SessionEvent): boolean {
  return event.type === 'user/message' || event.type === 'turn/end'
}

/** Latest activity time folded per Session; persisted at state version 1. */
export const sessionListActivityDefinition = {
  key: 'sessionListActivity',
  stateSchema: sessionListActivitySchema,
  init: () => ({ lastActivityAt: null }),
  apply: (state, event) => isSessionListActivity(event) && event.time !== state.lastActivityAt
    ? { lastActivityAt: event.time }
    : state,
  wire: { viewSchema: sessionListActivitySchema, view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'sessionListActivity', SessionListActivity>
