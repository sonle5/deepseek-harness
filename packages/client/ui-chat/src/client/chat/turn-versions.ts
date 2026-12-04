/** Earlier Turn versions the Chat flow compares after an in-place edit or retry. */
import type { ConversationTurnVersions } from '@deepseek-ai/dsh-client-ui-conversation/client'

/**
 * Positions one Prompt row shows: the versions of its edited or retried Turn,
 * and the version the reader selected.
 */
export interface PromptVersionPositions {
  /** Versions in display order, oldest first, each with why it ended. */
  readonly versions: ConversationTurnVersions['versions']
  /** Latest Turn number of the topic. */
  readonly latest: number
  /** Selected version Turn, or undefined while the current version shows. */
  readonly selected: number | undefined
}

/**
 * Read the versions one Prompt row compares.
 *
 * Every Prompt row of the topic compares the same versions, so the row that
 * carries the switcher is the one that stays visible: the chosen version's own
 * Prompt while an earlier version shows, and otherwise the Prompt that opened
 * the current version. A retry repeats its Prompt, so that Prompt carries one
 * too; an edit started new text, so the Prompt it replaced does not.
 * @param turn - Turn number of the Prompt row.
 * @param topic - versions of the latest edited or retried Turn topic.
 * @param selected - version Turn the reader selected, or undefined for the current one.
 * @returns the row's version positions, or undefined when the row carries no switcher.
 */
export function promptVersionPositions(
  turn: number,
  topic: ConversationTurnVersions | undefined,
  selected: number | undefined,
): PromptVersionPositions | undefined {
  if (topic === undefined || topic.versions.length === 0) return undefined
  const shown = selected !== undefined && topic.versions.some(version => version.turn === selected)
    ? selected
    : topic.latest
  // The row that opened the shown version carries it; while the current version shows, the Prompt a
  // retry repeated carries it too, so the same text keeps its control once it appears again.
  const opened = turn === shown + 1 || (selected !== undefined && turn === shown)
  const repeated = shown === topic.latest && topic.versions.some(version => version.turn === turn - 1 && version.reason === 'retry')
  if (!opened && !repeated) return undefined
  return {
    versions: topic.versions,
    latest: topic.latest,
    selected: shown === topic.latest ? undefined : shown,
  }
}
