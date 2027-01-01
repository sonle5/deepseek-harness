// @vitest-environment jsdom
/**
 * New Session run-location picker, Session header worktree label, and the
 * Remove worktree confirmation: when the picker offers Local and New worktree,
 * the optimistic choice, the header branch and its directory menu, and the
 * uncommitted-changes warning.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionWorktree } from '@deepseek-ai/dsh-experimental-worktree/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en, zh } from '../src/client/locales.ts'
import {
  RemoveWorktreeConfirmation, type RemoveWorktreeConfirmationInjected, type RemoveWorktreeConfirmationProps, type RemoveWorktreeRequest,
} from '../src/client/RemoveWorktreeConfirmation.tsx'
import { RunLocationPicker, type RunLocationPickerInjected, type RunLocationPickerProps } from '../src/client/RunLocationPicker.tsx'
import type { WorktreeSnapshot } from '../src/client/source.ts'
import { createValueSource } from '../src/client/source.ts'
import { WorktreeHeader, type WorktreeHeaderProps } from '../src/client/WorktreeHeader.tsx'
import type { WorktreeUiCheckout, WorktreeUiState, WorktreeUiWorktree } from '../src/types.ts'
import { created, creation, ready, worktree } from './fixtures.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)
const S1 = brandString<SessionId>('s1')

/** Worktree state of a Session that can still start in a worktree. */
function editable(overrides: Partial<WorktreeUiWorktree> = {}, checkout?: WorktreeUiCheckout): WorktreeUiState {
  const state = ready({ worktree: worktree({ editable: true, ...overrides }) })
  return checkout === undefined ? state : { ...state, checkout }
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<T>((settle, fail) => { resolve = settle; reject = fail })
  return { promise, resolve, reject }
}

function picker(state: WorktreeUiState | null, local = true, translate = t) {
  const source = createSnapshotStore<WorktreeSnapshot>({ state })
  const request = vi.fn<RunLocationPickerInjected['request']>(async () => true)
  const cancel = vi.fn<RunLocationPickerInjected['cancel']>(async () => true)
  const props = {
    sessionId: S1, local, label: local ? 'This computer' : 'Remote host',
    useWorktree: bindSnapshotSelector(source), request, cancel, t: translate,
  }
  const view = render(<RunLocationPicker {...props as RunLocationPickerProps} />)
  const trigger = (): HTMLButtonElement => {
    const button = view.container.querySelector('button[aria-haspopup="menu"]')
    if (!(button instanceof HTMLButtonElement)) throw new Error('no run-location trigger')
    return button
  }
  const publish = (next: WorktreeUiState): void => {
    act(() => { source.set({ state: next }) })
  }
  const choose = async (name: string): Promise<void> => {
    fireEvent.click(trigger())
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${name}`) })) })
  }
  return { view, request, cancel, trigger, publish, choose }
}

describe('RunLocationPicker', () => {
  it.each([
    ['before the first state', null],
    ['once the Session can no longer change its worktree', ready()],
    ['while the first inspection runs', editable({}, { state: 'pending' })],
    ['outside a Git checkout', editable({ blocker: 'not-git' }, { state: 'none' })],
  ])('shows the owner\'s static label %s', (_label, state) => {
    const p = picker(state)
    expect(p.view.container.querySelector('button')).toBeNull()
    expect(p.view.container.textContent).toBe('This computer')
    expect(p.view.container.querySelector('[data-run-location]')?.getAttribute('data-run-location')).toBe('local')
  })

  it('names a remote Host in the static label', () => {
    const p = picker(null, false)
    expect(p.view.container.textContent).toBe('Remote host')
    expect(p.view.container.querySelector('[data-run-location]')?.getAttribute('data-run-location')).toBe('remote')
  })

  it('offers Local and New worktree in a Git checkout, with Local chosen', () => {
    const p = picker(editable())
    expect(p.trigger().getAttribute('aria-label')).toBe('Run location: Local')
    expect(p.trigger().textContent).toBe(en['runLocation.local'])
    fireEvent.click(p.trigger())
    const menu = screen.getByRole('menu', { name: en['runLocation.menu'] })
    expect(within(menu).getAllByRole('menuitem').map(row => row.textContent)).toEqual([en['runLocation.local'], en['worktree.label']])
    expect(within(menu).getByRole('menuitem', { name: en['runLocation.local'] }).getAttribute('aria-current')).toBe('page')
  })

  it('requests a worktree from the current branch and shows the choice until the Host answers', async () => {
    const p = picker(editable())
    const answer = deferred<boolean>()
    p.request.mockReturnValueOnce(answer.promise)
    await p.choose(en['worktree.label'])
    expect(p.request).toHaveBeenCalledWith('refs/heads/main')
    expect(p.trigger().textContent).toBe(en['worktree.label'])
    expect(p.trigger().disabled).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
    p.publish(editable({ request: { from: 'refs/heads/main', name: null } }))
    await act(async () => { answer.resolve(true) })
    expect(p.trigger().textContent).toBe(en['worktree.label'])
    expect(p.trigger().disabled).toBe(false)
  })

  it('closes the menu on Escape without a request', () => {
    const p = picker(editable())
    fireEvent.click(p.trigger())
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(p.trigger().getAttribute('aria-expanded')).toBe('false')
    expect(p.request).not.toHaveBeenCalled()
  })

  it('requests a worktree from HEAD on a detached checkout', async () => {
    const p = picker(ready({ worktree: worktree({ editable: true }) }, { branch: null }))
    await p.choose(en['worktree.label'])
    expect(p.request).toHaveBeenCalledWith(null)
  })

  it('returns to the Host state when the Host refuses the request', async () => {
    const p = picker(editable())
    p.request.mockResolvedValueOnce(false)
    await p.choose(en['worktree.label'])
    expect(p.trigger().textContent).toBe(en['runLocation.local'])
    expect(p.trigger().disabled).toBe(false)
  })

  it('returns to the Host state when the request rejects', async () => {
    const p = picker(editable())
    const answer = deferred<boolean>()
    p.request.mockReturnValueOnce(answer.promise)
    await p.choose(en['worktree.label'])
    expect(p.trigger().disabled).toBe(true)
    await act(async () => {
      answer.reject(new Error('connection lost'))
      await answer.promise.catch(() => {})
    })
    expect(p.trigger().textContent).toBe(en['runLocation.local'])
    expect(p.trigger().disabled).toBe(false)
  })

  it('withdraws an open request when Local is chosen, and closes without a request when the choice is chosen again', async () => {
    const p = picker(editable({ request: { from: 'release', name: null } }))
    expect(p.trigger().textContent).toBe(en['worktree.label'])
    await p.choose(en['worktree.label'])
    expect(p.cancel).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
    await p.choose(en['runLocation.local'])
    expect(p.cancel).toHaveBeenCalledOnce()
    expect(p.request).not.toHaveBeenCalled()
  })

  it.each(['read-only', 'outside-writable-root'] as const)('disables New worktree when %s blocks it and says why', (blocker) => {
    const p = picker(editable({ blocker }))
    fireEvent.click(p.trigger())
    const row = screen.getByRole('menuitem', { name: en['worktree.label'] })
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.getAttribute('aria-description') ?? screen.getByText(en[`worktree.blocked.${blocker}`]).textContent)
      .toBe(en[`worktree.blocked.${blocker}`])
    fireEvent.click(row)
    expect(p.request).not.toHaveBeenCalled()
  })

  it('keeps a blocked request withdrawable', async () => {
    const p = picker(editable({ blocker: 'read-only', request: { from: 'main', name: null } }))
    await p.choose(en['runLocation.local'])
    expect(p.cancel).toHaveBeenCalledOnce()
  })

  it('stays fixed while the worktree is being created', () => {
    const p = picker(editable({ request: { from: 'main', name: null }, creation: creation() }))
    expect(p.trigger().disabled).toBe(true)
  })

  it('explains each choice in its tooltip after the pointer rests', () => {
    vi.useFakeTimers()
    const p = picker(editable())
    fireEvent.pointerEnter(p.trigger())
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('tooltip').textContent).toBe(en['runLocation.localTip'])
  })

  it('uses Chinese copy', () => {
    const p = picker(editable({ request: { from: 'main', name: null } }), true, makeTranslate(zh))
    expect(p.trigger().textContent).toBe(zh['worktree.label'])
  })
})

/** A Session list with `S1`, which carries `worktree` when one is given. */
function listed(worktree: SessionWorktree | null | undefined): SessionListState {
  const row = { displayTitle: 'S1', running: false, blank: false, updatedAt: 0, retainedBy: {} }
  return {
    ids: [S1],
    byId: {
      [S1]: { ...row, id: S1, ...(worktree === undefined ? {} : { projectionValues: { sessionWorktree: worktree } }) },
    },
    phase: 'ready',
    projectionsBySession: {},
  }
}

describe('WorktreeHeader', () => {
  function header(worktree: SessionWorktree | null | undefined) {
    const sessions = createSnapshotStore<SessionListState>(listed(worktree))
    const getTriggerProps = vi.fn(() => ({ 'data-context-menu-trigger': '' }))
    const renderFactorySlot = vi.fn((_name: string, props: { label: string }) => <button type="button">{props.label}</button>)
    const props = {
      sessionId: S1, useSessions: bindSnapshotSelector(sessions), useContextMenu: () => ({ getTriggerProps }), renderFactorySlot, t,
    }
    const view = render(<WorktreeHeader {...props as WorktreeHeaderProps} />)
    return { view, sessions, getTriggerProps, renderFactorySlot }
  }

  it('shows nothing while the Session does not work in its created worktree', () => {
    expect(header(undefined).view.container.innerHTML).toBe('')
    cleanup()
    expect(header(null).view.container.innerHTML).toBe('')
  })

  it('shows the branch and opens the shared directory menu on the worktree', () => {
    const h = header(created())
    expect(h.view.container.querySelector('[data-forge-header-worktree]')?.textContent).toContain('dsh/0a1b2c3d')
    const target = { kind: 'directory', value: { sessionId: S1, path: '/work/repo-dsh' } }
    expect(h.getTriggerProps).toHaveBeenCalledWith(target)
    expect(h.renderFactorySlot).toHaveBeenCalledWith('contextMenu.button', { target, label: en['header.actions'], size: 'sm' })
    expect(h.view.getByRole('button', { name: en['header.actions'] })).toBeTruthy()
  })
})

describe('RemoveWorktreeConfirmation', () => {
  const REQUEST: RemoveWorktreeRequest = { sessionId: S1, branch: 'dsh/0a1b2c3d', path: '/work/repo-dsh' }

  function confirmation(request: RemoveWorktreeRequest | null = REQUEST) {
    const removal = createValueSource<RemoveWorktreeRequest | null>(request)
    const close = vi.fn<RemoveWorktreeConfirmationInjected['close']>(() => { removal.set(null) })
    const remove = vi.fn<RemoveWorktreeConfirmationInjected['remove']>(async () => 'removed')
    const props = { useRemoval: bindSnapshotSelector(removal.observable), close, remove, t }
    const view = render(<RemoveWorktreeConfirmation {...props as RemoveWorktreeConfirmationProps} />)
    const dialog = (): HTMLElement => screen.getByRole('dialog', { name: en['remove.title'] })
    return { view, removal, close, remove, dialog }
  }

  it('renders nothing without a request', () => {
    expect(confirmation(null).view.container.innerHTML).toBe('')
  })

  it('names the kept branch and the path, warns about uncommitted changes, and removes on confirm', async () => {
    const c = confirmation()
    const dialog = c.dialog()
    expect(dialog.textContent).toContain('The branch dsh/0a1b2c3d and its commits are kept.')
    expect(dialog.textContent).toContain('/work/repo-dsh')
    expect(dialog.textContent).toContain(en['remove.uncommitted'])
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en['remove.confirm'] })) })
    expect(c.remove).toHaveBeenCalledWith(S1, false)
    expect(c.close).toHaveBeenCalledWith(S1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps a dirty worktree, warns that removing it discards the changes, and removes it with force on the second confirm', async () => {
    const c = confirmation()
    c.remove.mockResolvedValueOnce('dirty')
    await act(async () => { fireEvent.click(within(c.dialog()).getByRole('button', { name: en['remove.confirm'] })) })
    expect(within(c.dialog()).getByRole('alert').textContent).toBe(en['remove.dirty'])
    expect(c.close).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(c.dialog()).getByRole('button', { name: en['remove.force'] })) })
    expect(c.remove).toHaveBeenLastCalledWith(S1, true)
    expect(c.close).toHaveBeenCalledOnce()
  })

  it('shows a failure and keeps the dialog open', async () => {
    const c = confirmation()
    c.remove.mockResolvedValueOnce({ failed: 'git exploded' })
    await act(async () => { fireEvent.click(within(c.dialog()).getByRole('button', { name: en['remove.confirm'] })) })
    expect(within(c.dialog()).getByRole('alert').textContent).toBe('Could not remove the worktree: git exploded')
    expect(c.close).not.toHaveBeenCalled()
  })

  it('ignores Cancel while the removal runs and closes on Cancel otherwise', async () => {
    const c = confirmation()
    const answer = deferred<'removed'>()
    c.remove.mockReturnValueOnce(answer.promise)
    fireEvent.click(within(c.dialog()).getByRole('button', { name: en['remove.confirm'] }))
    expect(within(c.dialog()).getByRole('button', { name: en['remove.cancel'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(c.close).not.toHaveBeenCalled()
    await act(async () => { answer.resolve('removed') })
    expect(c.close).toHaveBeenCalledOnce()
    cleanup()
    const again = confirmation()
    fireEvent.click(within(again.dialog()).getByRole('button', { name: en['remove.cancel'] }))
    expect(again.close).toHaveBeenCalledWith(S1)
    expect(again.remove).not.toHaveBeenCalled()
  })
})
