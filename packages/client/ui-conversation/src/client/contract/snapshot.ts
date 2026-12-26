/** Target-neutral Conversation state assembled from one Session event window. */
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationTurnVersions, ConversationViewSnapshotStore } from './conversation.ts'

/** Latest registered target snapshots and their shell-level activity. */
export interface ConversationSnapshot {
  readonly views: ConversationViewSnapshotStore
  readonly activeTargets: ReadonlySet<string>
  /** Versions of the latest edited or retried Turn topic; absent while no Turn was replaced. */
  readonly turnVersions: ConversationTurnVersions | undefined
  /**
   * Version Turn the browser shows for the latest edited or retried Turn, or
   * undefined while it shows the current one. A viewer choice; the log, the
   * list, and the SDK always keep the current version.
   */
  readonly selectedTurnVersion: number | undefined
  /** Whether loaded rows before the Session's latest inherited `session/end-seed` marker are withheld; absent means none. */
  readonly inheritedHistoryFolded?: boolean
}

/** Empty Conversation value used before a Session binding is available. */
export const EMPTY_CONVERSATION_SNAPSHOT: ConversationSnapshot = {
  views: { get: () => undefined, grouped: () => undefined },
  activeTargets: new Set(),
  turnVersions: undefined,
  selectedTurnVersion: undefined,
}

/** Shell phase derived from Session lifecycle and registered target activity. */
export type ConversationPhase = 'blank' | 'engaging' | 'active'

/**
 * Resolve the shell phase without adding Conversation data to the Session snapshot.
 * @param session - current Session lifecycle state.
 * @param conversation - current target-neutral Conversation state.
 * @returns the phase used by the header, View ring, and composer layout.
 */
export function conversationPhase(
  session: SessionSnapshot,
  conversation: ConversationSnapshot,
): ConversationPhase {
  const active = conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running
  return active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
}
