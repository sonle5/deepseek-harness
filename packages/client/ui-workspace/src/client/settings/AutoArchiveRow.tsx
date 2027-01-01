/** General Settings row for automatic archive of inactive Sessions. */
import { useCallback, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import css from './AutoArchiveRow.module.css'

/** Day counts offered by the menu; zero turns automatic archive off. */
const CHOICES = [0, 7, 14, 30, 90] as const

/** Registration-side automatic-archive preference. */
export interface AutoArchiveRowInjected {
  hooks: {
    /** Accepted day count, bound as useAutoArchiveDays; zero means off. */
    autoArchiveDays: ObservableSnapshot<number>
  }
  /** Persist a new day count; zero turns automatic archive off. */
  setAutoArchiveDays: (days: number) => void
}

/** Full Settings-row props. */
export type AutoArchiveRowProps =
  PropsRuntime<'settings.general.item'> & PropsLocale<'workspace'> & InjectFace<AutoArchiveRowInjected>

/**
 * Render the automatic-archive selector. A day count set in the configuration
 * file outside the menu choices is shown as the current selection.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function AutoArchiveRow({ useAutoArchiveDays, setAutoArchiveDays, t }: AutoArchiveRowProps) {
  const days = useAutoArchiveDays(value => value)
  const [open, setOpen] = useState(false)
  const label = (count: number): string => count === 0 ? t('settings.autoArchive.off') : t('settings.autoArchive.days', { n: count })
  const choices = CHOICES.some(choice => choice === days) ? CHOICES : [...CHOICES, days].sort((a, b) => a - b)
  const close = useCallback((): void => { setOpen(false) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    setAutoArchiveDays(Number(id))
  }, [setAutoArchiveDays])
  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{t('settings.autoArchive.title')}</div>
        <div className={css.desc}>{t('settings.autoArchive.description')}</div>
      </div>
      <Menu
        open={open}
        onClose={close}
        items={choices.map(count => ({ id: String(count), label: label(count) }))}
        selectedId={String(days)}
        onSelect={select}
        align="end"
        portal
        anchor={(
          <button
            type="button"
            className={css.selector}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => { setOpen(value => !value) }}
          >
            {label(days)}
            <IconChevronDownOutlineRegular className={css.chevron} />
          </button>
        )}
      />
    </div>
  )
}
