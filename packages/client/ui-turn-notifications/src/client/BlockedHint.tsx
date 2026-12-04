/** Hint shown under the Notifications switch while the system refuses notifications. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './SettingsRow.module.css'

/**
 * Name the blocked state and offer the system notification settings.
 * @param props.openSettings - opens the system notification settings page.
 * @param props.t - row copy.
 * @returns the hint line.
 */
export function BlockedHint({ openSettings, t }: { openSettings: () => void } & PropsLocale<'turnNotifications'>) {
  return <div className={css.blocked}>
    <span>{t('settings.blocked')}</span>
    <Button size="sm" variant="outline" onClick={openSettings}>{t('settings.openSystemSettings')}</Button>
  </div>
}
