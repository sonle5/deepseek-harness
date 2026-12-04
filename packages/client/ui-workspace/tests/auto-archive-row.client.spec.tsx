// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { AutoArchiveRow, type AutoArchiveRowProps } from '../src/client/settings/AutoArchiveRow.tsx'
import { en } from '../src/client/locales.ts'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']

afterEach(() => { cleanup() })

function mount(initial: number) {
  const days = createSnapshotStore(initial)
  const setAutoArchiveDays = vi.fn((value: number) => { days.set(value) })
  const props: AutoArchiveRowProps = {
    usePanelInfo: selector => selector({ activePanelId: null }),
    useSessions: bindSnapshotSelector(createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })),
    useSessionStatus: bindSnapshotSelector(createSnapshotStore<SessionStatusSnapshot>(new Map())),
    useSessionRetainInfo: () => undefined,
    useResource,
    useWorkspaces: bindSnapshotSelector(createSnapshotStore<WorkspaceSnapshot>({
      items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    })),
    ...allowAllAccess, ...responsiveHooks(), ...themeHooks(),
    useContextMenu: contextMenuHook(),
    useAutoArchiveDays: bindSnapshotSelector(days),
    setAutoArchiveDays,
    t: makeTranslate(en),
  }
  render(<AutoArchiveRow {...props} />)
  return { days, setAutoArchiveDays }
}

describe('AutoArchiveRow', () => {
  it('shows the setting off by default and turns it on for a chosen number of days', () => {
    const b = mount(0)
    expect(screen.getByText('Automatically archive inactive sessions')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: /Off/ }))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Off', '7 days', '14 days', '30 days', '90 days'])
    fireEvent.click(screen.getByRole('menuitem', { name: '30 days' }))
    expect(b.setAutoArchiveDays).toHaveBeenCalledWith(30)
    expect(screen.getByRole('button', { name: /30 days/ }).getAttribute('aria-expanded')).toBe('false')
  })

  it('lists a configured day count outside the menu choices and follows later changes', () => {
    const b = mount(45)
    fireEvent.click(screen.getByRole('button', { name: /45 days/ }))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Off', '7 days', '14 days', '30 days', '45 days', '90 days'])
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menuitem')).toBeNull()
    act(() => { b.days.set(0) })
    expect(screen.getByRole('button', { name: /Off/ })).toBeDefined()
  })
})
