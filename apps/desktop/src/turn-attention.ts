/** System notifications and the application badge for Sessions that need the user while the window is in the background. */
import { app, type BrowserWindow, Notification } from 'electron'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TurnAttentionKind, TurnAttentionNotice } from '@deepseek-ai/dsh-client-ui-turn-notifications/types'
import type { DesktopLocale } from './locale.ts'

/** Window operations the attention owner needs; the main window satisfies it. */
export type TurnAttentionWindow = Pick<BrowserWindow, 'isDestroyed' | 'isFocused' | 'isMinimized' | 'restore' | 'show' | 'focus'>

/** Shows at most one notification per Session and releases each once clicked, replaced or cleared. */
export class DesktopTurnAttention {
  private readonly notifications = new Map<SessionId, Notification>()

  /**
   * @param locale - Current shell copy, read when each notification is built.
   * @param window - Current main window, or undefined while none exists.
   * @param open - Delivers the clicked Session to the application page after the window is focused.
   */
  constructor(
    private readonly locale: () => DesktopLocale,
    private readonly window: () => TurnAttentionWindow | undefined,
    private readonly open: (sessionId: SessionId) => void,
  ) {}

  /**
   * Show a system notification unless the main window is focused; a later notice for the same Session replaces it.
   * @param notice - trigger kind, Session and title.
   * @returns whether a notification was shown.
   */
  notify(notice: TurnAttentionNotice): boolean {
    const window = this.window()
    if (window === undefined || window.isDestroyed() || window.isFocused()) return false
    try {
      if (!Notification.isSupported()) return false
      this.release(notice.sessionId)
      const messages = this.locale().messages
      const notification = new Notification({
        title: { completed: messages.turnCompleted, failed: messages.turnFailed, approval: messages.turnApproval }[notice.kind],
        body: notice.title === '' ? genericBody(this.locale(), notice.kind) : notice.title,
      })
      this.notifications.set(notice.sessionId, notification)
      // A replaced or released notification loses these listeners, so each one acts only for the current notification.
      notification.on('failed', () => { this.forget(notice.sessionId, notification) })
      notification.on('close', () => { this.forget(notice.sessionId, notification) })
      notification.once('click', () => {
        this.forget(notice.sessionId, notification)
        const target = this.window()
        if (target === undefined || target.isDestroyed()) return
        if (target.isMinimized()) target.restore()
        target.show()
        target.focus()
        this.open(notice.sessionId)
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
