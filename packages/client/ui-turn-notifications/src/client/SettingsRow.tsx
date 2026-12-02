/** General settings row for the Desktop turn notification switch. */
import { useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './SettingsRow.module.css'

/** The Host `ui-turn-notifications` field this row edits. */
export interface NotificationSettings {
  enabled: boolean
}

/** Accepted settings and the writer supplied by the plugin. */
export interface SettingsRowInjected {
  hooks: {
    notificationSettings: HostObservable<ConfigFormSnapshot<NotificationSettings>>
    /** Whether the system refused the latest notification. */
    notificationsBlocked: HostObservable<boolean>
  }
  /**
   * Write the switch.
   * @param enabled - requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setEnabled(enabled: boolean): Promise<boolean>
  /** Open the system notification settings page. */
  openSystemSettings(): void
}

/**
 * Render the accepted value; a refused or failed write keeps it and shows an error. While the switch is on and the
 * system refuses notifications, a hint links to the system notification settings.
 * @param props - settings hook, writer and localized copy.
 * @returns the General settings row.
 */
export function SettingsRow({ useNotificationSettings, useNotificationsBlocked, setEnabled, openSystemSettings, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'turnNotifications'> & InjectFace<SettingsRowInjected>) {
  const settings = useNotificationSettings(value => value)
  const blocked = useNotificationsBlocked(value => value)
  const enabled = settings.value?.enabled !== false
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('settings.title')}</div>
      <div className={css.description}>{t('settings.description')}</div>
      {failed && <div role="alert">{t('settings.error')}</div>}
      {enabled && blocked && <div className={css.blocked}>
        <span>{t('settings.blocked')}</span>
        <Button size="sm" variant="outline" onClick={openSystemSettings}>{t('settings.openSystemSettings')}</Button>
      </div>}
    </div>
    <Switch checked={enabled} label={t('settings.title')}
      disabled={busy || settings.status !== 'ready' || !settings.writable}
      onChange={(enabled) => {
        setFailed(false)
        setBusy(true)
        void setEnabled(enabled).then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
          .finally(() => { setBusy(false) })
      }} />
  </div>
}
