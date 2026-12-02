/** Session-list activity time shared by the Host listing and the Client's live list merge. */

import type { SessionListActivity, SessionListMetadata } from '@deepseek-ai/dsh-session-query/types'

/** Folded list projections that can advance a Session row's `updatedAt`. */
export interface SessionListRecency {
  readonly sessionListMetadata?: SessionListMetadata | undefined
  readonly sessionListActivity?: SessionListActivity | undefined
}

/**
 * Compute one Session row's `updatedAt`, which orders the list and labels the row.
 * @param floor - creation time on the Host, or the listed `updatedAt` on the Client.
 * @param values - available `sessionListMetadata` and `sessionListActivity` values.
 * @returns the later of `floor`, the latest human prompt, and the latest activity.
 */
export function sessionListUpdatedAt(floor: number, values: SessionListRecency | undefined): number {
  return Math.max(
    floor,
    values?.sessionListMetadata?.lastPromptAt ?? 0,
    values?.sessionListActivity?.lastActivityAt ?? 0,
  )
}
