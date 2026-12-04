// @vitest-environment jsdom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { ConversationTurnVersions, TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { zh } from '../src/client/locale.ts'
import { TurnVersionSwitcher } from '../src/client/chat/TurnVersionSwitcher.tsx'
import { promptVersionPositions } from '../src/client/chat/turn-versions.ts'
import { showsTurnVersion } from '../src/client/conversation-nodes/common.ts'

const t = makeTranslate(zh, commonZh)

/** Two replaced Turns under a current Turn 3: 1 (edited), 2 (retried), 3 current. */
const TOPIC: ConversationTurnVersions = {
  latest: 3,
  first: 1,
  versions: [{ turn: 1, reason: 'edit' }, { turn: 2, reason: 'retry' }],
}

function location(turn: number, withdrawn: boolean): TurnLocation {
  return {
    turn,
    start: { type: 'turn/start', seq: SessionSeq(turn * 5), time: turn, data: { turn } },
    end: { type: 'turn/end', seq: SessionSeq(turn * 5 + 3), time: turn, data: { turn, reason: { kind: 'completed' } } },
    status: 'closed',
    ...withdrawn ? { withdrawn: true as const } : {},
    steps: [],
    data: { get: () => undefined, source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }) },
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('which Turn versions the flow shows', () => {
  it('shows every current Turn while no version is chosen', () => {
    expect(showsTurnVersion({ kind: 'turn', turn: location(1, false) }, {})).toBe(true)
    expect(showsTurnVersion({ kind: 'turn', turn: location(1, true) }, {})).toBe(false)
    expect(showsTurnVersion({ kind: 'session' }, {})).toBe(true)
  })

  it('replaces its own topic with the chosen version and keeps other topics', () => {
    const view = { turnVersions: { latest: 4, first: 2, selected: 2 } }
    // Turn 1 is an earlier topic and stays; the chosen Turn 2 replaces Turns 3 and 4.
    expect(showsTurnVersion({ kind: 'turn', turn: location(1, false) }, view)).toBe(true)
    expect(showsTurnVersion({ kind: 'turn', turn: location(2, true) }, view)).toBe(true)
    expect(showsTurnVersion({ kind: 'turn', turn: location(3, true) }, view)).toBe(false)
    expect(showsTurnVersion({ kind: 'turn', turn: location(4, false) }, view)).toBe(false)
    // A later topic keeps its current Turns.
    expect(showsTurnVersion({ kind: 'turn', turn: location(5, false) }, view)).toBe(true)
    expect(showsTurnVersion({ kind: 'turn', turn: location(6, true) }, view)).toBe(false)
  })
})

describe('where the switcher sits', () => {
  it('stays on the Prompt of the current version', () => {
    expect(promptVersionPositions(3, TOPIC, undefined)).toMatchObject({ selected: undefined })
    expect(promptVersionPositions(2, TOPIC, undefined)).toBeUndefined()
    expect(promptVersionPositions(4, TOPIC, undefined)).toBeUndefined()
  })

  it('carries the switcher on the edited Prompt that opened the current version', () => {
    const editedOnce = { latest: 2, first: 1, versions: [{ turn: 1, reason: 'edit' as const }] }
    expect(promptVersionPositions(2, editedOnce, undefined)).toMatchObject({ selected: undefined })
    expect(promptVersionPositions(1, editedOnce, undefined)).toBeUndefined()
  })

  it('keeps the switcher on the Prompt a retry repeated, at the same position', () => {
    // Turn 2 replaced Turn 1 by retrying its Prompt, and Turn 3 is a later Turn of the same topic.
    const retried = { latest: 3, first: 1, versions: [{ turn: 2, reason: 'retry' as const }] }
    // Turn 2 was a retry, so once Turn 3 repeats that Prompt it carries the switcher beside Turn 3's.
    expect(promptVersionPositions(3, retried, undefined)).toMatchObject({ selected: undefined })
    expect(promptVersionPositions(2, retried, undefined)).toBeUndefined()
  })

  it('moves to the chosen version\'s own Prompt, so the reader can switch back', () => {
    expect(promptVersionPositions(1, TOPIC, 1)).toMatchObject({ selected: 1 })
    expect(promptVersionPositions(3, TOPIC, 1)).toBeUndefined()
  })

  it('carries none on the edited Prompt while the current version shows', () => {
    expect(promptVersionPositions(1, TOPIC, undefined)).toBeUndefined()
  })

  it('does not carry a switcher without a replaced Turn', () => {
    expect(promptVersionPositions(1, undefined, undefined)).toBeUndefined()
    expect(promptVersionPositions(1, { latest: 2, first: 1, versions: [] }, 1)).toBeUndefined()
  })
})

describe('TurnVersionSwitcher', () => {
  function switcher(selected: number | undefined, choose = vi.fn()) {
    const view = render(<TurnVersionSwitcher index={{ ...TOPIC, selected, choose }} t={t} />)
    return { ...view, choose }
  }

  it('shows the current version as the last of its count', () => {
    const view = switcher(undefined)
    expect(view.getByRole('group').textContent).toBe('第 3 个版本，共 3 个')
    expect(view.getByLabelText('上一个版本').getAttribute('aria-disabled')).toBeNull()
    expect(view.getByLabelText('下一个版本').getAttribute('aria-disabled')).toBe('true')
  })

  it('shows an earlier version as selected', () => {
    const view = switcher(1)
    expect(view.getByRole('group').textContent).toBe('第 1 个版本，共 3 个')
    expect(view.getByLabelText('上一个版本').getAttribute('aria-disabled')).toBe('true')
    expect(view.getByLabelText('下一个版本').getAttribute('aria-disabled')).toBeNull()
  })

  it('steps one version per click and returns to the current version at the end', () => {
    const view = switcher(undefined)
    fireEvent.click(view.getByLabelText('上一个版本'))
    expect(view.choose).toHaveBeenLastCalledWith(2)
    view.rerender(<TurnVersionSwitcher index={{ ...TOPIC, selected: 2, choose: view.choose }} t={t} />)
    fireEvent.click(view.getByLabelText('下一个版本'))
    expect(view.choose).toHaveBeenLastCalledWith(undefined)
    view.rerender(<TurnVersionSwitcher index={{ ...TOPIC, selected: 1, choose: view.choose }} t={t} />)
    fireEvent.click(view.getByLabelText('上一个版本'))
    expect(view.choose).toHaveBeenLastCalledWith(1)
    expect(view.choose).toHaveBeenCalledTimes(3)
  })

  it('reaches both arrows from the keyboard', () => {
    const view = switcher(undefined)
    const previous = view.getByLabelText('上一个版本')
    previous.focus()
    expect(document.activeElement).toBe(previous)
    fireEvent.click(view.getByLabelText('下一个版本'))
    expect(view.choose).toHaveBeenLastCalledWith(undefined)
  })
})
