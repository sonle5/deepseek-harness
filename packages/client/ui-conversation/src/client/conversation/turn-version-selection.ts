/**
 * The version one Session's reader last chose for its latest edited or retried
 * Turn topic, kept in browser storage so it outlives a renderer reload and a
 * relaunch.
 *
 * This is view state and nothing else: the Session log, the Session list, the
 * "Last updated" time and the SDK history always report the current version.
 * A {@link TurnVersionSelectionStore} therefore never decides what a version
 * is — it only remembers a Turn number, and the reader of the snapshot checks
 * that number against the topic the loaded log currently names before using it.
 *
 * Storage holds whatever an earlier build or the reader wrote, so every entry
 * is read through {@link readSelection} rather than trusted, and an entry that
 * names no Turn of the current topic reads as no choice at all. A profile with
 * no choice keeps no key at all, so a later build's defaults are never masked
 * by an empty object left behind.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/**
 * The localStorage key the chosen Turn version of every Session is stored under.
 *
 * The value maps a Session id to the Turn it shows in place of its topic's
 * current one. A Session the reader never switched has no entry, and choosing
 * the current version again removes its entry, so a stale Turn number from an
 * earlier log can never be mistaken for a choice.
 */
export const TURN_VERSION_SELECTION_KEY = 'dsh.conversation.turn-version.v1'

/** The chosen Turn version of every Session, persisted across renderer reloads. */
export interface TurnVersionSelectionStore {
  /**
   * The Turn one Session shows in place of its topic's current one.
   * @param sessionId - Session owning the Turn topic.
   * @returns the chosen Turn number, or undefined while the Session shows every current Turn.
   */
  readonly read: (sessionId: SessionId) => number | undefined
  /**
   * Record one Session's choice, or clear it with undefined.
   * @param sessionId - Session owning the Turn topic.
   * @param turn - chosen Turn number, or undefined to show every current Turn.
   */
  readonly write: (sessionId: SessionId, turn: number | undefined) => void
}

/**
 * One stored entry, without trusting the stored value's type.
 * @param stored - the storage value, as rehydrated.
 * @param key - a Session id.
 * @returns the entry's Turn number, or undefined when it is not a non-negative integer.
 */
function readSelection(stored: unknown, key: string): number | undefined {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return undefined
  if (!Object.hasOwn(stored, key)) return undefined
  const value: unknown = Object.getOwnPropertyDescriptor(stored, key)?.value
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/**
 * Keep the chosen Turn version of every Session in one storage value.
 *
 * The value is read and written whole: it holds at most one small integer per
 * Session the reader switched, so there is nothing to merge or observe.
 * @param storage - the storage to keep the choices in, or undefined off-browser (no persistence).
 * @returns the per-Session choices.
 */
export function createTurnVersionSelectionStore(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
): TurnVersionSelectionStore {
  const readAll = (): unknown => {
    if (storage === undefined) return undefined
    try {
      const raw = storage.getItem(TURN_VERSION_SELECTION_KEY)
      if (raw === null) return undefined
      const parsed: unknown = JSON.parse(raw)
      return parsed
    } catch {
      // An unreadable value reads as no choice; the next write replaces it.
      return undefined
    }
  }
  return {
    read: sessionId => readSelection(readAll(), sessionId),
    write(sessionId, turn) {
      if (storage === undefined) return
      const stored = readAll()
      const entries = typeof stored === 'object' && stored !== null && !Array.isArray(stored)
        ? Object.entries(stored).filter(([name]) => name !== sessionId && readSelection(stored, name) !== undefined)
        : []
      if (turn !== undefined) entries.push([sessionId, turn])
      const value = entries.length === 0 ? undefined : JSON.stringify(Object.fromEntries(entries))
      try {
        replaceStoredValue(storage, value)
      } catch (_writeFailed) {
        // Quota and private mode only cost the memory of the choice, never the Session.
      }
    },
  }
}

/**
 * Replace the stored choices with one value, or remove the key when there is none.
 * @param storage - the storage that keeps the choices.
 * @param value - the serialized choices, or undefined to keep no key at all.
 */
function replaceStoredValue(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  value: string | undefined,
): void {
  if (value === undefined) storage.removeItem(TURN_VERSION_SELECTION_KEY)
  else storage.setItem(TURN_VERSION_SELECTION_KEY, value)
}

/**
 * Reopen the choices a previous process wrote, ready for one service instance.
 * @returns the per-Session choices held by this browser profile.
 */
export function openTurnVersionSelections(): TurnVersionSelectionStore {
  // Non-browser runs (node e2e booting the client tree) have no localStorage.
  return createTurnVersionSelectionStore(typeof localStorage === 'undefined' ? undefined : localStorage)
}
