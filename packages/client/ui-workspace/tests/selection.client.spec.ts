import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { EMPTY_SELECTION, selectSession, selectionTargets, type SessionSelection } from '../src/client/selection.ts'

const sid = (id: string) => id as SessionId
const order = ['a', 'b', 'c', 'd', 'e'].map(sid)
const selection = (ids: readonly string[], anchor: string | null): SessionSelection => ({
  ids: ids.map(sid), anchor: anchor === null ? null : sid(anchor),
})

describe('selectSession', () => {
  it('toggles rows in and out and moves the anchor to the clicked row', () => {
    const one = selectSession(EMPTY_SELECTION, sid('b'), 'toggle', order, undefined)
    expect(one).toEqual(selection(['b'], 'b'))
    const two = selectSession(one, sid('d'), 'toggle', order, undefined)
    expect(two).toEqual(selection(['b', 'd'], 'd'))
    expect(selectSession(two, sid('b'), 'toggle', order, undefined)).toEqual(selection(['d'], 'b'))
  })

  it('starts the first gesture from the open row when it is visible and not the clicked row', () => {
    expect(selectSession(EMPTY_SELECTION, sid('d'), 'toggle', order, sid('b'))).toEqual(selection(['b', 'd'], 'd'))
    expect(selectSession(EMPTY_SELECTION, sid('d'), 'range', order, sid('b'))).toEqual(selection(['b', 'c', 'd'], 'b'))
    // Cmd-clicking the open row selects only it; an open row outside the list is not added.
    expect(selectSession(EMPTY_SELECTION, sid('b'), 'toggle', order, sid('b'))).toEqual(selection(['b'], 'b'))
    expect(selectSession(EMPTY_SELECTION, sid('d'), 'toggle', order, sid('hidden'))).toEqual(selection(['d'], 'd'))
    // An existing selection is not reseeded.
    expect(selectSession(selection(['e'], 'e'), sid('d'), 'toggle', order, sid('b'))).toEqual(selection(['e', 'd'], 'd'))
  })

  it('selects the visible range between the anchor and the clicked row in either direction, keeping the anchor', () => {
    const anchored = selection(['c'], 'c')
    expect(selectSession(anchored, sid('e'), 'range', order, undefined)).toEqual(selection(['c', 'd', 'e'], 'c'))
    expect(selectSession(anchored, sid('a'), 'range', order, undefined)).toEqual(selection(['a', 'b', 'c'], 'c'))
    // A second Shift-click replaces the first range from the same anchor.
    const ranged = selectSession(anchored, sid('e'), 'range', order, undefined)
    expect(selectSession(ranged, sid('b'), 'range', order, undefined)).toEqual(selection(['b', 'c'], 'c'))
  })

  it('selects only the clicked row when a range has no anchor or its anchor left the list', () => {
    expect(selectSession(EMPTY_SELECTION, sid('c'), 'range', order, undefined)).toEqual(selection(['c'], 'c'))
    expect(selectSession(selection(['gone'], 'gone'), sid('c'), 'range', order, undefined)).toEqual(selection(['c'], 'c'))
    expect(selectSession(selection(['a'], 'a'), sid('gone'), 'range', order, undefined)).toEqual(selection(['gone'], 'gone'))
  })
})

describe('selectionTargets', () => {
  it('acts on the clicked row alone outside a selection of two or more', () => {
    expect(selectionTargets(EMPTY_SELECTION, sid('a'), [])).toEqual(['a'])
    expect(selectionTargets(selection(['a'], 'a'), sid('a'), [])).toEqual(['a'])
    expect(selectionTargets(selection(['b', 'c'], 'c'), sid('a'), [])).toEqual(['a'])
  })

  it('acts on the selected rows that share the clicked row\'s archived state, clicked row first', () => {
    const mixed = selection(['a', 'b', 'c', 'd'], 'd')
    expect(selectionTargets(mixed, sid('c'), [sid('b')])).toEqual(['c', 'a', 'd'])
    expect(selectionTargets(mixed, sid('b'), [sid('b'), sid('d')])).toEqual(['b', 'd'])
  })
})
