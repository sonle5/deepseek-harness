/** Desktop attention bridge shared by the Electron shell and the browser plugin; types only. */
import type { Volatile } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Why a Session needs the user. */
export type TurnAttentionKind = 'completed' | 'failed' | 'approval'

/** One system notification request; the shell supplies localized copy for its kind. */
export interface TurnAttentionNotice {
  readonly kind: TurnAttentionKind
  readonly sessionId: SessionId
  /** Session title shown as the notification body; empty uses the shell's generic body. */
  readonly title: string
}

/** Desktop-owned attention exposed only to the trusted application frame. */
export interface DesktopTurnAttention {
  /**
   * Show a system notification unless the application window is focused.
   * @param notice - trigger kind, Session and title.
   * @returns whether a notification was shown.
   */
  notify(this: void, notice: TurnAttentionNotice): Promise<boolean>
  /**
   * Set the application badge, such as the macOS Dock badge.
   * @param count - Sessions waiting on approval; zero clears the badge.
   */
  setBadge(this: void, count: number): Promise<void>
  /**
   * Observe notification clicks after the shell has shown and focused the window.
   * @param listener - receives the Session the clicked notification named.
   * @returns unsubscribe.
   */
  onOpen(this: void, listener: (sessionId: SessionId) => void): () => void
  /**
   * Read whether the system refused the latest notification, such as after the user denied permission.
   * @returns the current blocked state; a later shown notification clears it.
   */
  blocked(this: void): Promise<boolean>
  /**
   * Observe changes of the blocked state.
   * @param listener - receives each new blocked state.
   * @returns unsubscribe.
   */
  onBlockedChange(this: void, listener: (blocked: boolean) => void): () => void
  /**
   * Open the system notification settings page.
   * @returns whether the platform has such a page and the system accepted the request.
   */
  openSettings(this: void): Promise<boolean>
}

/** Host preferences the Settings row edits; the browser receives them through its synced Config. */
export interface TurnNotificationsConfig {
  /** Whether Desktop shows notifications and the approval badge. */
  enabled: Volatile<boolean>
}
