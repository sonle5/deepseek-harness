// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { MotionRow, type MotionRowComponentProps } from '../src/client/MotionRow.tsx'
import { createAppearanceRowStore } from '../src/client/settings-store.ts'
import { en } from '../src/client/locales.ts'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']

afterEach(cleanup)

function mount() {
  const store = createAppearanceRowStore().create()
  store.actions.sync('system', 'system', 0)
  const setReduceMotion = vi.fn()
  const props: MotionRowComponentProps = {
    usePanelInfo: selector => selector({ activePanelId: null }),
    useSessions: bindSnapshotSelector(createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })),
    useSessionStatus: bindSnapshotSelector(createSnapshotStore<SessionStatusSnapshot>(new Map())),
    useSessionRetainInfo: () => undefined,
    useResource,
    useWorkspaces: bindSnapshotSelector(createSnapshotStore<WorkspaceSnapshot>({
      items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    })),
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    t: makeTranslate(en),
    setReduceMotion,
  }
  render(<MotionRow {...props} />)
  return { store, setReduceMotion }
}

describe('MotionRow', () => {
  it('starts off to follow the system and turns motion reduction on and off', () => {
    const b = mount()
    expect(screen.getByText('Turn off non-essential animations and transitions. When off, follows the system setting')).toBeDefined()
    const toggle = screen.getByRole('switch', { name: 'Reduce motion' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(b.setReduceMotion).toHaveBeenLastCalledWith('on')
    act(() => { b.store.actions.sync('system', 'on', 1) })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(b.setReduceMotion).toHaveBeenLastCalledWith('system')
  })
})
