/** Shared write state of a settings switch: busy while a write is in flight, and whether the last write was refused or failed. */
import { useState } from 'react'

/** Write state and the handler that starts a write. */
export interface SwitchWrite {
  /** Whether a write is in flight; the switch is disabled meanwhile. */
  readonly busy: boolean
  /** Whether the last write was refused or failed. */
  readonly failed: boolean
  /**
   * Write the requested value and record its outcome.
   * @param enabled - requested value.
   * @param write - writer; a rejection counts as a failure.
   */
  write(enabled: boolean, write: (enabled: boolean) => Promise<boolean>): void
}

/**
 * Track one settings switch's write, clearing an earlier failure when a new write starts.
 * @returns the write state and its handler.
 */
export function useSwitchWrite(): SwitchWrite {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return {
    busy,
    failed,
    write(enabled, write) {
      setFailed(false)
      setBusy(true)
      void write(enabled).then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
        .finally(() => { setBusy(false) })
    },
  }
}
