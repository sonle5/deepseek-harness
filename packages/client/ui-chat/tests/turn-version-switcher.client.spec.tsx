// @vitest-environment jsdom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { ConversationTurnVersion } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { zh } from '../src/client/locale.ts'
import { TurnVersionSwitcher } from '../src/client/chat/TurnVersionSwitcher.tsx'
import { promptVersionPositions } from '../src/client/chat/turn-versions.ts'
import { showsTurnVersion } from '../src/client/conversation-nodes/common.ts'
import type { TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'

const t = makeTranslate(zh, commonZh)

function version(turn: number, reason: 'edit' | 'retry'): ConversationTurnVersion {
  return { turn, rollback: turn * 5 + 4, reason }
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

const EDITED_THEN_RETRIED = [version(1, 'edit'), version(2, 'retry')]
const RETRIED_TWICE = [version(1, 'retry'), version(2, 'retry')]

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('turn version positions', () => {
  it('shows every version on the Prompt that opened the current one, current version selected', () => {
    expect(promptVersionPositions(3, EDITED_THEN_RETRIED, undefined)).toEqual({
      versions: EDITED_THEN_RETRIED,
      selected: undefined,
    })
  })

  it('compares the Prompt a retry repeated, and hides the one an edit replaced', () => {
    // The edit started new text, so the Prompt it replaced keeps no switcher; the retry repeated
    // its Prompt, which compares with the version the run started from.
    expect(promptVersionPositions(1, EDITED_THEN_RETRIED, undefined)).toBeUndefined()
    expect(promptVersionPositions(2, RETRIED_TWICE, undefined)?.versions).toEqual(RETRIED_TWICE)
  })

  it('hides the Prompt an edit replaced inside a version chain', () => {
    const editedStartsTheRun = [version(1, 'edit'), version(2, 'edit')]
    expect(promptVersionPositions(1, editedStartsTheRun, undefined)).toBeUndefined()
    expect(promptVersionPositions(2, editedStartsTheRun, undefined)).toBeUndefined()
    expect(promptVersionPositions(3, editedStartsTheRun, undefined)?.versions).toEqual(editedStartsTheRun)
  })

  it('selects the reader’s earlier version only when it belongs to the versions shown', () => {
    expect(promptVersionPositions(3, EDITED_THEN_RETRIED, 1)?.selected).toBe(1)
    expect(promptVersionPositions(3, EDITED_THEN_RETRIED, 9)?.selected).toBeUndefined()
  })

  it('carries no switcher without versions or on a row before the replaced Turn', () => {
    expect(promptVersionPositions(3, [], undefined)).toBeUndefined()
    expect(promptVersionPositions(1, EDITED_THEN_RETRIED, undefined)).toBeUndefined()
    expect(promptVersionPositions(4, EDITED_THEN_RETRIED, undefined)).toBeUndefined()
  })

  it('opens no switcher on a Prompt that opened neither a version nor the current one', () => {
    expect(promptVersionPositions(1, RETRIED_TWICE, undefined)).toBeUndefined()
  })
})

describe('which Turn versions the flow shows', () => {
  it('shows every current Turn while no version is chosen', () => {
    expect(showsTurnVersion({ kind: 'turn', turn: location(1, false) }, {})).toBe(true)
    expect(showsTurnVersion({ kind: 'step', turn: location(1, true), step: location(1, true).steps[0] as never }, {})).toBe(false)
    expect(showsTurnVersion({ kind: 'session' }, {})).toBe(true)
  })

  it('shows the chosen version in place of its topic and keeps later topics current', () => {
    const view = { selectedTurn: 1 }
    // Topic Turns up to the one that replaced the chosen Turn show only the chosen version.
    expect(showsTurnVersion({ kind: 'turn', turn: location(1, true) }, view)).toBe(true)
    expect(showsTurnVersion({ kind: 'turn', turn: location(2, false) }, view)).toBe(false)
    // A later topic keeps its current Turns, and its own replaced Turns stay hidden.
    expect(showsTurnVersion({ kind: 'turn', turn: location(3, false) }, view)).toBe(true)
    expect(showsTurnVersion({ kind: 'turn', turn: location(4, true) }, view)).toBe(false)
  })
})

describe('TurnVersionSwitcher', () => {
  function switcher(selected: number | undefined, choose = vi.fn()) {
    const view = render(<TurnVersionSwitcher index={{ versions: EDITED_THEN_RETRIED, selected, choose }} t={t} />)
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

  it('steps one position per click and stops at both ends', () => {
    const view = switcher(undefined)
    fireEvent.click(view.getByLabelText('上一个版本'))
    expect(view.choose).toHaveBeenLastCalledWith(2)
    view.rerender(<TurnVersionSwitcher index={{ versions: EDITED_THEN_RETRIED, selected: 2, choose: view.choose }} t={t} />)
    fireEvent.click(view.getByLabelText('下一个版本'))
    expect(view.choose).toHaveBeenLastCalledWith(3)
    view.rerender(<TurnVersionSwitcher index={{ versions: EDITED_THEN_RETRIED, selected: 1, choose: view.choose }} t={t} />)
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
    expect(view.choose).toHaveBeenLastCalledWith(3)
  })
})
