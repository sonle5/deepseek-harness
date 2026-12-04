/** The latest refused folder choice for a Session whose directory disappeared. */

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

/** One reported refusal; the sequence restarts the notice when the same message repeats. */
export interface FolderFailure {
  readonly seq: number
  readonly text: string
}

/** Operations the plugin performs on the folder-refusal channel the notice renders. */
export interface FolderFailureActions {
  /**
   * Publish the Host's reason for refusing the chosen folder, replacing any earlier one.
   * @param text - the Host's message.
   */
  report(text: string): void
  /** Withdraw the notice after it faded or the person dismissed it. */
  clear(): void
}

/**
 * Create the folder-refusal channel; one instance per plugin activation. Synchronous notification keeps the
 * plugin's own reads current.
 * @returns the live channel and the operations on it.
 */
export function createFolderFailureStore(): FolderFailureActions & { readonly source: ObservableSnapshot<FolderFailure | null> } {
  const store = createSnapshotStore<FolderFailure | null>(null, { flush: 'sync' })
  let reports = 0
  return {
    source: {
      getSnapshot: () => store.getSnapshot(),
      subscribe: listener => store.subscribe(listener),
    },
    report: (text) => { store.set({ seq: ++reports, text }) },
    clear: () => { store.set(null) },
  }
}
