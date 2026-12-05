/** `< n/N >` switcher between the versions an in-place edit or retry left in the log. */
import { memo, useCallback, useId } from 'react'
import {
  IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConversationTurnVersions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatFlowSlotProps } from '../contract/slots.ts'
import css from './TurnVersionSwitcher.module.css'

/** Version positions of one edited or retried Turn topic, as its Prompt row shows them. */
export interface TurnVersionIndex {
  /** Withdrawn versions in display order. */
  readonly versions: ConversationTurnVersions['versions']
  /** Latest Turn number of the topic; its current version follows the last earlier one. */
  readonly latest: number
  /** Selected version Turn, or undefined while the current version shows. */
  readonly selected: number | undefined
  /** Show one version Turn, or the topic's current version with undefined. */
  readonly choose: (version: number | undefined) => void
}

/**
 * Render the compact switcher for one Prompt row.
 * @param props - version positions, the choice callback, and the locale seat.
 * @returns the labelled `role="group"` switcher.
 */
export const TurnVersionSwitcher = memo(function TurnVersionSwitcher({ index, t }: {
  readonly index: TurnVersionIndex
  readonly t: ChatFlowSlotProps['t']
}) {
  const labelId = useId()
  const total = index.versions.length + 1
  // An earlier version shows as its own position; the current version is the last one.
  const chosen = index.versions.findIndex(version => version.turn === index.selected) + 1
  const position = chosen === 0 ? total : chosen
  const label = t('message.version.index', { index: String(position), count: String(total) })
  const go = useCallback((next: number) => {
    index.choose(index.versions[Math.min(total, Math.max(1, next)) - 1]?.turn)
  }, [index, total])
  return (
    <div className={css.root} role="group" aria-labelledby={labelId} data-turn-versions="">
      <Tooltip label={t('message.version.previous')} side="bottom">
        <button type="button" className={css.button} aria-label={t('message.version.previous')}
          aria-disabled={position === 1 || undefined} onClick={() => { go(position - 1) }}>
          <IconChevronLeftOutlineRegular size={14} />
        </button>
      </Tooltip>
      <span id={labelId} className={css.label} aria-live="polite">{label}</span>
      <Tooltip label={t('message.version.next')} side="bottom">
        <button type="button" className={css.button} aria-label={t('message.version.next')}
          aria-disabled={position === total || undefined} onClick={() => { go(position + 1) }}>
          <IconChevronRightOutlineRegular size={14} />
        </button>
      </Tooltip>
    </div>
  )
})
