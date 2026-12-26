/**
 * Reduce motion row registered into the General section item slot after the
 * font rows. The switch shows the persisted preference: on reduces
 * non-essential motion regardless of the OS; off follows the OS
 * `prefers-reduced-motion` setting.
 */
import { useCallback } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ReduceMotionPreference } from '../theme-settings.ts'
import type { createAppearanceRowStore } from './settings-store.ts'
import css from './MotionRow.module.css'

/** Injected business face: the motion preference write. */
export interface MotionRowInjected {
  /** Change the motion preference. */
  setReduceMotion: (preference: ReduceMotionPreference) => void
}

/** Full component props: runtime share + store share + locale seat + injected face. */
export type MotionRowComponentProps =
  PropsRuntime<'settings.general.item'> & PropsStore<ReturnType<typeof createAppearanceRowStore>>
  & PropsLocale<'settings.theme'> & MotionRowInjected

/**
 * Render the Reduce motion row.
 * @param props - composed slot props.
 * @returns the row element tree.
 */
export function MotionRow({ t, setReduceMotion, useStore }: MotionRowComponentProps) {
  const reduceMotion = useStore(s => s.reduceMotion)
  const changeReduceMotion = useCallback((next: boolean): void => {
    setReduceMotion(next ? 'on' : 'system')
  }, [setReduceMotion])
  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{t('motion.title')}</div>
        <div className={css.desc}>{t('motion.description')}</div>
      </div>
      <Switch
        checked={reduceMotion === 'on'}
        label={t('motion.title')}
        onChange={changeReduceMotion}
      />
    </div>
  )
}
