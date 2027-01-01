/** General Settings consent switch for product usage data. */
import { useCallback, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './DeveloperToolsRow.module.css'

/** The Host `product-analytics` field this row edits. */
export interface UsageDataSettings {
  enabled: boolean
}

/** Accepted consent and the writer supplied by the plugin. */
export interface UsageDataRowInjected {
  hooks: { usageData: HostObservable<ConfigFormSnapshot<UsageDataSettings>> }
  /**
   * Write the consent.
   * @param enabled - requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setEnabled(enabled: boolean): Promise<boolean>
}

/**
 * Render the accepted consent; a refused or failed write keeps it and shows an error.
 * @param props - settings hook, writer and localized copy.
 * @returns the General Settings row.
 */
export function UsageDataRow({ useUsageData, setEnabled, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<UsageDataRowInjected>) {
  const settings = useUsageData(value => value)
  const [write, setWrite] = useState<'idle' | 'busy' | 'failed'>('idle')
  const ready = settings.status === 'ready' && settings.writable
  const changeEnabled = useCallback((next: boolean): void => {
    setWrite('busy')
    void setEnabled(next).then(accepted => accepted, () => false)
      .then((accepted) => { setWrite(accepted ? 'idle' : 'failed') })
  }, [setEnabled])
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('usageData.title')}</div>
      <div className={css.description}>{t('usageData.description')}</div>
      {write === 'failed' && <div role="alert">{t('usageData.error')}</div>}
    </div>
    <Switch checked={settings.value?.enabled === true} label={t('usageData.title')} disabled={!ready || write === 'busy'}
      onChange={changeEnabled} />
  </div>
}
