/** Workspace navigation configuration and the Desktop thread-link bridge, shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Live Workspace navigation preferences; the browser receives every field through its synced Config. */
export interface WorkspaceNavigationConfig {
  /** Recently viewed Sessions needing no attention kept loaded besides the main-view Session. */
  recentViewLimit: Volatile<number>
  /** Sessions the sidebar's Recents section lists; zero hides the section. */
  recentSessionLimit: Volatile<number>
  /**
   * Days without activity after which a top-level Session that is not pinned,
   * running, or open in this window is archived; zero turns automatic archive off.
   */
  autoArchiveDays: Volatile<number>
}

/**
 * Desktop application links to one Session (`<scheme>://thread/<session id>`), exposed as `window.dshDesktop.threadLinks`.
 * Session ids cross a process boundary here as plain text; the Client checks them against its Session list.
 */
export interface DesktopThreadLinks {
  /**
   * Put the application link of one Session on the system clipboard.
   * @param sessionId - Session the link opens.
   * @returns whether the clipboard received the link.
   */
  copy(sessionId: string): Promise<boolean>
  /**
   * Receive the Session ids of opened thread links, starting with any link that arrived before this call.
   * @param listener - called once per link, latest link last.
   * @returns stops delivery.
   */
  subscribe(listener: (sessionId: string) => void): () => void
}
