/** Sidebar Session multi-selection: Cmd/Ctrl-click toggles a row, Shift-click selects a visible range. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Selected Session rows in selection order, plus the row a range extends from. */
export interface SessionSelection {
  readonly ids: readonly SessionId[]
  /** Last toggled or range-starting row; null until the first gesture. */
  readonly anchor: SessionId | null
}

/** Modifier gesture on a Session row: Cmd/Ctrl-click toggles, Shift-click selects a range. */
export type SessionSelectGesture = 'toggle' | 'range'

/** No selected rows. */
export const EMPTY_SELECTION: SessionSelection = { ids: [], anchor: null }

/**
 * Apply one modifier click. A first gesture starts from the open Session when
 * it is a visible row, so Cmd-clicking a second row selects both. A range
 * replaces the selection with the visible rows between the anchor and the
 * clicked row and keeps the anchor; an anchor that is no longer visible
 * restarts the selection at the clicked row.
 * @param selection - current selection.
 * @param sessionId - clicked row.
 * @param gesture - toggle or range.
 * @param order - selectable rows in their rendered order.
 * @param current - Session open in the main view, if any.
 * @returns the next selection.
 */
export function selectSession(
  selection: SessionSelection,
  sessionId: SessionId,
  gesture: SessionSelectGesture,
  order: readonly SessionId[],
  current: SessionId | undefined,
): SessionSelection {
  const seed = selection.ids.length === 0 && current !== undefined && current !== sessionId && order.includes(current)
    ? current
    : undefined
  if (gesture === 'toggle') {
    const base = seed === undefined ? selection.ids : [seed]
    return {
      ids: base.includes(sessionId) ? base.filter(id => id !== sessionId) : [...base, sessionId],
      anchor: sessionId,
    }
  }
  const anchor = selection.anchor ?? seed ?? sessionId
  const from = order.indexOf(anchor)
  const to = order.indexOf(sessionId)
  if (from === -1 || to === -1) return { ids: [sessionId], anchor: sessionId }
  return { ids: order.slice(Math.min(from, to), Math.max(from, to) + 1), anchor }
}

/**
 * The rows a selection action applies to from one row's menu: the selected
 * rows sharing the clicked row's archived state when the clicked row is part
 * of a selection of two or more, otherwise the clicked row alone.
 * @param selection - current selection.
 * @param sessionId - row whose menu opened.
 * @param archived - archived Session ids.
 * @returns the rows the action applies to, the clicked row first.
 */
export function selectionTargets(
  selection: SessionSelection,
  sessionId: SessionId,
  archived: readonly SessionId[],
): readonly SessionId[] {
  if (selection.ids.length < 2 || !selection.ids.includes(sessionId)) return [sessionId]
  const restoring = archived.includes(sessionId)
  return [sessionId, ...selection.ids.filter(id => id !== sessionId && archived.includes(id) === restoring)]
}
