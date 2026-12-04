/** Earlier Turn versions the Chat flow compares after an in-place edit or retry. */
import type { ConversationTurnVersion } from '@deepseek-ai/dsh-client-ui-conversation/client'

/**
 * Positions one Prompt row shows: the versions of its edited or retried Turn,
 * and the version the reader selected.
 */
export interface PromptVersionPositions {
  /** Versions in display order, oldest first. */
  readonly versions: readonly ConversationTurnVersion[]
  /** Selected version Turn, or undefined while the current version shows. */
  readonly selected: number | undefined
}

/**
 * Read the versions one Prompt row compares.
 *
 * The Prompt that opened the current version compares every version the run
 * replaced. The Prompt a retry repeated compares them too, because it is the
 * same text again; an edit started new text, so the Prompt it replaced keeps
 * no switcher.
 * @param turn - Turn number of the Prompt row.
 * @param versions - versions of the latest edited or retried Turn, oldest first.
 * @param selected - version Turn the reader selected, or undefined for the current one.
 * @returns the row's version positions, or undefined when the row carries no switcher.
 */
export function promptVersionPositions(
  turn: number,
  versions: readonly ConversationTurnVersion[] | undefined,
  selected: number | undefined,
): PromptVersionPositions | undefined {
  if (versions === undefined || versions.length === 0) return undefined
  const latest = versions[versions.length - 1] as ConversationTurnVersion
  // A retry repeats the Prompt of the Turn before the one it withdrew.
  const repeated = versions.some(version => version.turn === turn - 1 && version.reason === 'retry')
  if (turn !== latest.turn + 1 && !repeated) return undefined
  const shown = versions.some(version => version.turn === selected)
  return { versions, selected: shown ? selected : undefined }
}
