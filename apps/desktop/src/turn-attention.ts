/** System notifications and the application badge for Sessions that need the user while the window is in the background. */
import { app, type BrowserWindow, Notification, shell } from 'electron'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TurnAttentionKind, TurnAttentionNotice } from '@deepseek-ai/dsh-client-ui-turn-notifications/types'
import type { DesktopLocale } from './locale.ts'

/** Window operations the attention owner needs; the main window satisfies it. */
export type TurnAttentionWindow = Pick<BrowserWindow, 'isDestroyed' | 'isFocused' | 'isMinimized' | 'restore' | 'show' | 'focus'>

/** System notification settings pages; other platforms report no blocked state and have no page to open. */
const NOTIFICATION_SETTINGS_URLS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.notifications',
  win32: 'ms-settings:notifications',
}

/** Inputs of {@link DesktopTurnAttention}. */
export interface DesktopTurnAttentionOptions {
  /** Current shell copy, read when each notification is built. */
  readonly locale: () => DesktopLocale
  /** Current main window, or undefined while none exists. */
  readonly window: () => TurnAttentionWindow | undefined
  /** Delivers the clicked Session to the application page after the window is focused. */
  readonly open: (sessionId: SessionId) => void
  /** Delivers each change of {@link DesktopTurnAttention.blocked} to the application page. */
  readonly blockedChanged: (blocked: boolean) => void
  /** Build platform; selects the notification settings page. */
  readonly platform: NodeJS.Platform
}

/** Shows at most one notification per Session and releases each once clicked, replaced or cleared. */
export class DesktopTurnAttention {
  private readonly notifications = new Map<SessionId, Notification>()
  private blockedBySystem = false

  /** @param options - copy, window, click and blocked-state delivery, and platform. */
  constructor(private readonly options: DesktopTurnAttentionOptions) {}

  /** Whether the system refused the latest notification, such as after the user denied permission; a later shown notification clears it. */
  get blocked(): boolean {
    return this.blockedBySystem
  }

  /**
   * Show a system notification unless the main window is focused; a later notice for the same Session replaces it.
   * @param notice - trigger kind, Session and title.
   * @returns whether a notification was shown.
   */
  notify(notice: TurnAttentionNotice): boolean {
    const window = this.options.window()
    if (window === undefined || window.isDestroyed() || window.isFocused()) return false
    try {
      if (!Notification.isSupported()) return false
      this.release(notice.sessionId)
      const locale = this.options.locale()
      const messages = locale.messages
      const notification = new Notification({
        title: { completed: messages.turnCompleted, failed: messages.turnFailed, approval: messages.turnApproval }[notice.kind],
        body: notice.title === '' ? genericBody(locale, notice.kind) : notice.title,
      })
      this.notifications.set(notice.sessionId, notification)
      // A replaced or released notification loses these listeners, so each one acts only for the current notification.
      notification.on('show', () => { this.setBlocked(false) })
      notification.on('failed', (_event, error) => {
        this.forget(notice.sessionId, notification)
        if (!this.blockedBySystem) console.warn('desktop notifications: the system refused a notification', error)
        // Only a platform with a settings page can offer a remedy; elsewhere the warning is the whole report.
        if (this.settingsUrl() !== undefined) this.setBlocked(true)
      })
      notification.on('close', () => { this.forget(notice.sessionId, notification) })
      notification.once('click', () => {
        this.forget(notice.sessionId, notification)
        const target = this.options.window()
        if (target === undefined || target.isDestroyed()) return
        if (target.isMinimized()) target.restore()
        target.show()
        target.focus()
        this.options.open(notice.sessionId)
      })
      notification.show()
      return true
    } catch (error) {
      console.warn('desktop notifications: notification unavailable', error)
      return false
    }
  }

  /**
   * Set the application badge; on macOS this is the Dock badge.
   * @param count - Sessions waiting on approval; zero clears the badge.
   */
  setBadge(count: number): void {
    try { app.setBadgeCount(count) }
    catch (error) { console.warn('desktop notifications: badge unavailable', error) }
  }

  /**
   * Open the system notification settings page.
   * @returns whether the platform has such a page and the system accepted the request.
   */
  async openSettings(): Promise<boolean> {
    const url = this.settingsUrl()
    if (url === undefined) return false
    try {
      await shell.openExternal(url)
      return true
    } catch (error) {
      console.warn('desktop notifications: could not open notification settings', error)
      return false
    }
  }

  /** Close shown notifications and clear the badge. */
  dispose(): void {
    for (const sessionId of [...this.notifications.keys()]) this.release(sessionId)
    this.setBadge(0)
  }

  private release(sessionId: SessionId): void {
    const notification = this.notifications.get(sessionId)
    if (notification === undefined) return
    this.notifications.delete(sessionId)
    notification.removeAllListeners()
    try { notification.close() }
    catch (error) { console.warn('desktop notifications: could not close notification', error) }
  }

  private settingsUrl(): string | undefined {
    return NOTIFICATION_SETTINGS_URLS[this.options.platform]
  }

  private setBlocked(blocked: boolean): void {
    if (this.blockedBySystem === blocked) return
    this.blockedBySystem = blocked
    this.options.blockedChanged(blocked)
  }

  private forget(sessionId: SessionId, notification: Notification): void {
    this.notifications.delete(sessionId)
    notification.removeAllListeners()
  }
}

function genericBody(locale: DesktopLocale, kind: TurnAttentionKind): string {
  switch (kind) {
    case 'completed': return locale.messages.turnCompletedBody
    case 'failed': return locale.messages.turnFailedBody
    case 'approval': return locale.messages.turnApprovalBody
  }
}

/**
 * Validate a renderer-supplied notice at the IPC boundary.
 * @param value - IPC argument.
 * @returns the notice, or undefined when any field is malformed.
 */
export function parseTurnAttentionNotice(value: unknown): TurnAttentionNotice | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { kind, sessionId, title } = value as Record<string, unknown>
  if (kind !== 'completed' && kind !== 'failed' && kind !== 'approval') return undefined
  if (typeof sessionId !== 'string' || sessionId === '' || typeof title !== 'string') return undefined
  return { kind, sessionId: sessionId as SessionId, title: title.slice(0, 200) }
}
