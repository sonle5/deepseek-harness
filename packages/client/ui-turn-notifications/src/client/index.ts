/**
 * Desktop turn attention: system notifications for finished, failed and approval-waiting turns, the approval badge on
 * the application icon, and the Settings → General switch. Without the Desktop bridge the plugin registers nothing.
 */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { UiSessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { DesktopTurnAttention, TurnNotificationsConfig } from '../types.ts'
import { SettingsRow, type NotificationSettings, type SettingsRowInjected } from './SettingsRow.tsx'
import { approvalCount, TurnAttentionTracker } from './triggers.ts'
import { de, en, es, fr, ja, pt, ru, zh, type TurnNotificationKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { turnNotifications: TurnNotificationKey }
}

/** Host entry whose `enabled` field the General settings row edits. */
const SETTINGS_NAMESPACE = 'ui-turn-notifications'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'sessions', 'uiWorkspace', 'uiSession', 'uiSession.sessionStatus', 'configForms']

/**
 * Follow Session status and drive the Desktop notification bridge while the preference is on.
 * @param ctx - Client plugin context.
 * @param config - Host-synced preference.
 */
export function apply(ctx: Context, config: SyncedConfig<TurnNotificationsConfig>): void {
  const carrier = (globalThis as typeof globalThis & {
    dshDesktop?: { protocolVersion: number; turnAttention?: DesktopTurnAttention }
  }).dshDesktop
  const bridge = carrier?.protocolVersion === 1 ? carrier.turnAttention : undefined
  if (bridge === undefined) return
  ctx.effect(() => ctx.locale.register('turnNotifications', { en, zh, ja, es, fr, de, ru, pt }), 'turn-notifications: locale')
  const status = ctx.uiSession.sessionStatus
  ctx.effect(() => followStatus(ctx, bridge, status, config), 'turn-notifications: Session status')
  ctx.effect(() => bridge.onOpen((sessionId) => { ctx.uiWorkspace.openSession(sessionId) }), 'turn-notifications: open on click')
  const blocked = createSnapshotStore(false)
  ctx.effect(() => followBlocked(bridge, (value) => { blocked.set(value) }), 'turn-notifications: blocked state')
  const form = ctx.configForms.get<NotificationSettings>(SETTINGS_NAMESPACE)
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NAMESPACE], () => ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register({
      name: 'settings.general.item', id: 'turn-notifications', order: 18, locale: 'turnNotifications',
      inject: (): SettingsRowInjected => ({
        hooks: { notificationSettings: form, notificationsBlocked: blocked },
        setEnabled: enabled => form.set('enabled', enabled),
        openSystemSettings: () => {
          void bridge.openSettings().catch((error: unknown) => {
            console.error('[turn-notifications] could not open notification settings', error)
          })
        },
      }),
    }, SettingsRow))), 'turn-notifications: settings row')
}

/**
 * Mirror the shell's blocked state: subscribe first, then read it, so a change between the two is not lost.
 * @returns stops following.
 */
function followBlocked(bridge: DesktopTurnAttention, publish: (blocked: boolean) => void): () => void {
  let changed = false
  const stop = bridge.onBlockedChange((value) => {
    changed = true
    publish(value)
  })
  void bridge.blocked().then((value) => { if (!changed) publish(value) }, (error: unknown) => {
    console.error('[turn-notifications] could not read the notification blocked state', error)
  })
  return stop
}

/**
 * Notify for each new trigger and keep the badge equal to the approval count; the switch turned off clears the badge.
 * @returns stops following and clears the badge.
 */
function followStatus(ctx: Context, bridge: DesktopTurnAttention, status: UiSessionStatus,
  config: SyncedConfig<TurnNotificationsConfig>): () => void {
  const tracker = new TurnAttentionTracker()
  let badge = 0
  const setBadge = (count: number): void => {
    if (count === badge) return
    badge = count
    void bridge.setBadge(count).catch((error: unknown) => { console.error('[turn-notifications] badge update failed', error) })
  }
  const update = (): void => {
    const snapshot = status.getSnapshot()
    const triggers = tracker.observe(snapshot, status.readingReady.getSnapshot())
    const enabled = config.enabled.get() !== false
    setBadge(enabled ? approvalCount(snapshot) : 0)
    if (!enabled) return
    for (const trigger of triggers) {
      const title = ctx.sessions.list.getSnapshot().byId[trigger.sessionId]?.title?.trim() ?? ''
      void bridge.notify({ ...trigger, title }).catch((error: unknown) => {
        console.error('[turn-notifications] notification failed', error)
      })
    }
  }
  const stopStatus = status.subscribe(update)
  const stopReading = status.readingReady.subscribe(update)
  const stopConfig = config.enabled.subscribe(update)
  update()
  return () => {
    stopStatus()
    stopReading()
    stopConfig()
    setBadge(0)
  }
}
