// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  EnvironmentId, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type {
  DirectoryFlowOwnerProps, SectionActionRequest, WorkspaceActionRequest, WorkspaceBrowserProps, WorkspaceHeaderActionOwnerProps,
} from '../src/client/contract/slots.ts'
import { createWorkspaceShortcutControls } from '../src/client/shortcuts.ts'
import { createWorkspaceViewStore, FLAT_SESSION_ORDER_KEY } from '../src/client/stores.ts'
import { UNGROUPED_KEY } from '../src/client/tree.ts'
import { EMPTY_SELECTION, selectSession, type SessionSelection } from '../src/client/selection.ts'
import { SessionSearchAction } from '../src/client/rows/SessionSearchAction.tsx'
import { WorkspaceBrowser } from '../src/client/rows/WorkspaceBrowser.tsx'
import { renderMenuButton } from './menu-button.tsx'
import rowCss from '../src/client/rows/Rows.module.css'
import { zh } from '../src/client/locales.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

afterEach(cleanup)
const scrollIntoView = vi.fn()
beforeEach(() => {
  localStorage.clear()
  createWorkspaceViewStore().create().actions.setOrderBy('manual', {})
  Element.prototype.scrollIntoView = scrollIntoView
  scrollIntoView.mockClear()
})

// The seat's key domain is workspace ∪ common; the stub mirrors the real
// lookup chain (namespace, then common vocabulary, then the key).
const t: WorkspaceBrowserProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
const summary = (id: string, updatedAt: number, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id), title: overrides.displayTitle ?? id, displayTitle: id, running: false, blank: false, updatedAt, ...overrides,
  retainedBy: overrides.retainedBy ?? {},
})
const sessionState = (
  items: readonly SessionSummary[],
  overrides: Partial<SessionListState> & { main?: SessionId } = {},
): SessionListState => {
  const { main, ...stateOverrides } = overrides
  const state: SessionListState = {
    ids: items.map(item => item.id),
    byId: Object.fromEntries(items.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: {},
    ...stateOverrides,
  }
  if (main === undefined) return state
  const row = state.byId[main]
  if (row === undefined) return state
  return {
    ...state,
    byId: { ...state.byId, [main]: { ...row, retainedBy: { ...row.retainedBy, mainView: 1 } } },
  }
}
const workspace = (id: string, sessionIds: string[], title = id): WorkspaceView => ({
  workspaceId: wid(id), defaultEnvironmentId: `env-${id}` as EnvironmentId, path: `/projects/${id}`, title,
  sessionIds: sessionIds.map(sid), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaceState = (
  items: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[] = [],
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceSnapshot => ({
  items,
  archivedSessionIds,
  pinnedSessionIds,
  state: 'idle',
  phase: 'ready',
  error: null,
})
const noPendingInteraction: SessionStatusSnapshot = new Map()
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

/** jsdom lacks DragEvent — fireEvent builds no dataTransfer, which a Session row reads at drag end. */
function dragEnd(row: Element, dropEffect: DataTransfer['dropEffect'] = 'none'): void {
  fireEvent.dragEnd(row, { dataTransfer: { dropEffect } })
}

/** jsdom lacks DragEvent — the fireEvent fallback drops clientY, so pin it on the built event. */
function fireDrag(row: HTMLElement, kind: 'dragOver' | 'drop', clientY: number): void {
  const event = kind === 'dragOver' ? createEvent.dragOver(row) : createEvent.drop(row)
  Object.defineProperty(event, 'clientY', { value: clientY })
  Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '' } })
  fireEvent(row, event)
}

function dragData(): Pick<DataTransfer, 'effectAllowed' | 'dropEffect' | 'setData' | 'setDragImage'> {
  return { effectAllowed: 'uninitialized', dropEffect: 'none', setData: vi.fn(), setDragImage: vi.fn() }
}

// The default child stub: an open directory flow shows its marker; the two
// Session row lists stay empty (their entries have their own spec). A stub
// satisfies the generic render signature only with an erased owner type.
const renderDirectoryFlowOnly: WorkspaceBrowserProps['renderSlot'] = (name: string, owner: object) =>
  name === 'sidebar.workspaces.directoryFlow' && (owner as DirectoryFlowOwnerProps).open
    ? <div data-testid="directory-flow" />
    : null

// Mounted outside a sidebar, the browser binds its list area to nothing.
const SECTION_SCROLLER = { bindScrollerRef: () => {} }

/**
 * The browser with the search control the sidebar's New session row carries,
 * driven by the same requests, as the composed sidebar renders them.
 */
function Sidebar(props: WorkspaceBrowserProps) {
  return (
    <>
      <SessionSearchAction {...props}>{null}</SessionSearchAction>
      <WorkspaceBrowser {...props} />
    </>
  )
}

/** Whether the search field is open; the closed field stays mounted inside a hidden container. */
const searchOpen = (): boolean => screen.queryByPlaceholderText('搜索会话名称')?.closest('[hidden]') === null

/**
 * Mount the browser. Recents starts folded so tree specs find each Session
 * title once; Recents specs pass `recents: true`, or `'stored'` to keep the saved view.
 */
function mount(overrides: Partial<WorkspaceBrowserProps> = {}, options: { recents?: boolean | 'stored' } = {}) {
  const controls = createWorkspaceShortcutControls()
  const request = createSnapshotStore<WorkspaceActionRequest | null>(null)
  const sectionRequest = createSnapshotStore<SectionActionRequest | null>(null)
  const store = createWorkspaceViewStore().create()
  const selection = createSnapshotStore<SessionSelection>(EMPTY_SELECTION)
  if (options.recents !== 'stored') store.actions.setRecentsCollapsed(options.recents !== true)
  const props: WorkspaceBrowserProps = {
    useWorkspaceActionRequest: bindSnapshotSelector(request),
    settleWorkspaceAction: () => { request.set(null) },
    useSectionActionRequest: bindSnapshotSelector(sectionRequest),
    requestSectionAction: (next) => { sectionRequest.set(next) },
    settleSectionAction: () => { sectionRequest.set(null) },
    useContextMenuOpener: selector => selector(null),
    useShortcuts: select => select([]),
    useWorkspaceShortcuts: bindSnapshotSelector(controls.state),
    useRecentSessionLimit: select => select(5),
    requestSearch: controls.search,
    requestAddWorkspace: controls.add,
    closeAddWorkspace: controls.closeAdd,
    setDirectoryBusy: controls.directoryBusy,
    requestSessionRename: controls.rename,
    wide: true,
    expandSidebar: vi.fn(),
    useSessions: hook(sessionState([])),
    useSessionStatus: hook(noPendingInteraction),
    useSessionRetainInfo: () => undefined,
    usePanelInfo,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useResource,
    useWorkspaces: hook(workspaceState([])),
    ...allowAllAccess,
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    startSession: vi.fn(),
    open: vi.fn(),
    searchSessions: vi.fn(async () => ({ items: [], hasMore: false })),
    searchResultLimit: 20,
    useSectionScroller: () => SECTION_SCROLLER,
    notifyArchivedNotOpenable: vi.fn(),
    deleteWorkspace: vi.fn(async () => {}),
    unarchiveSession: vi.fn(async () => {}),
    useSessionSelection: bindSnapshotSelector(selection),
    selectSession: vi.fn<WorkspaceBrowserProps['selectSession']>((sessionId, gesture, order, current) => {
      act(() => { selection.set(selectSession(selection.getSnapshot(), sessionId, gesture, order, current)) })
    }),
    clearSessionSelection: vi.fn(() => { act(() => { selection.set(EMPTY_SELECTION) }) }),
    insertWorkspaceBefore: vi.fn(async () => {}),
    moveSession: vi.fn(),
    createWorkspace: vi.fn(async () => workspace('created', [])),
    useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => true, subscribe: () => () => {} }),
    useHeaderActionCount: select => select(0),
    useHostInfo: selector => selector({ home: undefined, isLoopback: true }),
    renderSlot: renderDirectoryFlowOnly,
    renderFactorySlot: renderMenuButton,
    t,
    ...overrides,
  }
  const view = render(<Sidebar {...props} />)
  return {
    view, props, store, controls, sectionRequest, request, selection,
    openDeleteDialog: (workspaceId: WorkspaceId, displayTitle: string) => {
      act(() => { request.set({ action: 'delete', workspaceId, displayTitle }) })
    },
  }
}

/** Re-render with (possibly) changed props — WorkspaceBrowser has no side channel. */
function rerender(b: ReturnType<typeof mount>, overrides: Partial<WorkspaceBrowserProps>) {
  Object.assign(b.props, overrides)
  b.view.rerender(<Sidebar {...b.props} />)
}

describe('WorkspaceBrowser', () => {
  it.each(['workspace', 'flat', 'ungrouped'] as const)('passes the standard menu factory through the %s list', (mode) => {
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    preferences.actions.setGroupExpanded(mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha', true)
    const renderFactorySlot = vi.fn(renderMenuButton)
    mount({
      useSessions: hook(sessionState([summary('session-one', 10)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['session-one'])])),
      renderFactorySlot,
    })
    expect(renderFactorySlot).toHaveBeenCalledWith('contextMenu.button', {
      target: { kind: 'session', value: { sessionId: sid('session-one'), displayTitle: 'session-one' } },
      label: '会话“session-one”的操作', size: 'row', opener: expect.any(String) as string,
    })
    if (mode === 'workspace') {
      expect(renderFactorySlot).toHaveBeenCalledWith('contextMenu.button', {
        target: { kind: 'workspace', value: { workspaceId: wid('alpha'), path: '/projects/alpha', displayTitle: 'alpha' } },
        label: '工作区“alpha”的操作', size: 'row', opener: expect.any(String) as string,
      })
    }
  })

  it('binds the list area as the section scroller only while the sidebar is wide', () => {
    const bindScrollerRef = vi.fn()
    const browser = mount({ useSectionScroller: () => ({ bindScrollerRef }) })
    const list = browser.view.container.querySelector<HTMLElement>('[data-sidebar-list-area]')!
    expect(bindScrollerRef).toHaveBeenLastCalledWith(list)
    rerender(browser, { wide: false })
    // React 19's development build detaches a callback ref with extra undefined arguments after null.
    expect(bindScrollerRef.mock.lastCall?.[0]).toBeNull()
    expect(browser.view.container.querySelector('[data-sidebar-list-area]')).toBe(list)
    rerender(browser, { wide: true })
    expect(bindScrollerRef).toHaveBeenLastCalledWith(list)
    browser.view.unmount()
    expect(bindScrollerRef.mock.lastCall?.[0]).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('keeps %s recency independent of arrival order and saved manual positions', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setSessionOrder(account, ['older', 'newer'], {})
    preferences.actions.setSessionOrder(UNGROUPED_KEY, ['older', 'newer'], {})
    preferences.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['older', 'newer'], {})
    preferences.actions.setGroupExpanded(account, true)
    preferences.actions.setGroupExpanded(UNGROUPED_KEY, true)
    localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({ ...preferences.getSnapshot(), orderBy: 'updated' }))
    const b = mount({
      useSessions: hook(sessionState([summary('newer', 100)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace(account, ['older', 'newer'])])),
    })
    const names = () => screen.getAllByRole('treeitem')
      .filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.textContent?.includes('newer') ? 'newer' : 'older')
    expect(names()).toEqual(['newer'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 20), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 120), summary('newer', 100)])) })
    expect(names()).toEqual(['older', 'newer'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['older', 'newer'])
    b.view.unmount()
    const restored = mount({
      useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])),
      useWorkspaces: b.props.useWorkspaces,
    })
    expect(names()).toEqual(['newer', 'older'])
    act(() => { restored.store.actions.setOrderBy('manual', {}) })
    expect(names()).toEqual(['newer', 'older'])
  })

  it('moves a thread advanced only by non-human activity above newer prompts and labels it with that time', () => {
    vi.useFakeTimers({ now: 10 * 3_600_000 })
    try {
      const now = Date.now()
      localStorage.clear()
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy('flat')
      localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({ ...preferences.getSnapshot(), orderBy: 'updated' }))
      const rows = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
      const prompted = [summary('newest-prompt', now - 2 * 3_600_000), summary('older-prompt', now - 3 * 3_600_000)]
      const b = mount({
        useSessions: hook(sessionState([...prompted, summary('scheduled', now - 4 * 3_600_000)])),
        useWorkspaces: hook(workspaceState([])),
      })
      expect(rows().map(row => row.querySelector('[class*="title"]')?.textContent))
        .toEqual(['newest-prompt', 'older-prompt', 'scheduled'])

      // The Session list advanced `updatedAt` for a scheduled run; no prompt was typed.
      rerender(b, { useSessions: hook(sessionState([...prompted, summary('scheduled', now - 5 * 60_000)])) })
      expect(rows().map(row => row.querySelector('[class*="title"]')?.textContent))
        .toEqual(['scheduled', 'newest-prompt', 'older-prompt'])
      expect(rows()[0]?.textContent).toContain('5分钟')
      expect(rows()[1]?.textContent).toContain('2小时')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('starts Manual from the current %s order and forgets discarded layouts', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setGroupExpanded(account, true)
    const b = mount({
      useSessions: hook(sessionState([summary('a', 30), summary('b', 20), summary('c', 10)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['c', 'a', 'b'])])),
    })
    const names = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    expect(names()).toEqual(['a', 'b', 'c'])
    pick('手动排序')
    expect(names()).toEqual(['a', 'b', 'c'])
    const source = screen.getByText('c').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('a').closest('[role="treeitem"]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 102)
    expect(names()).toEqual(['c', 'a', 'b'])
    rerender(b, { useSessions: hook(sessionState([summary('a', 30), summary('b', 40), summary('c', 10)])) })
    expect(names()).toEqual(['c', 'a', 'b'])
    b.view.unmount()
    const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
    expect(names()).toEqual(['c', 'a', 'b'])
    expect(restored.store.getSnapshot().orderBy).toBe('manual')
    pick('最近更新')
    expect(names()).toEqual(['b', 'a', 'c'])
    pick('手动排序')
    expect(names()).toEqual(['b', 'a', 'c'])
  })

  it.each(['workspace', 'flat'] as const)('keeps the provisional blank first and time ties stable in %s recency', (groupBy) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(groupBy)
    preferences.actions.setGroupExpanded('alpha', true)
    const b = mount({
      useSessions: hook(sessionState([
        summary('tie-b', 100), summary('blank', 1, { blank: true }), summary('tie-a', 100),
      ], { main: sid('blank') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['missing', 'tie-b', 'blank', 'tie-a'])])),
    })
    const rows = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('新会话'), expect.stringContaining('tie-a'), expect.stringContaining('tie-b'),
    ])
    expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    rerender(b, { useSessions: hook(sessionState([
      summary('tie-b', 100), summary('blank', 1), summary('tie-a', 100),
    ], { main: sid('blank') })) })
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('tie-a'), expect.stringContaining('tie-b'), expect.stringContaining('blank'),
    ])
    expect(b.store.getSnapshot().orderBy).toBe('updated')
  })

  it('moves focus into Workspace controls without selecting a Session while a main panel is active', () => {
    const panelInfo = { activePanelId: 'panel-a' as MainPanelId }
    const b = mount({
      usePanelInfo: hook(panelInfo),
      useSessions: hook(sessionState([summary('current', 1)], { main: sid('current') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['current'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const current = screen.getByText('current').closest('[role="treeitem"]')
    expect(current?.getAttribute('aria-selected')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const input = screen.getByPlaceholderText('搜索会话名称')
    expect(document.activeElement).toBe(input)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    const add = screen.getByRole('button', { name: '添加工作区' })
    add.focus()
    fireEvent.click(add)
    expect(document.activeElement).toBe(add)
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    expect(panelInfo.activePanelId).toBe('panel-a')
    expect(b.props.open).not.toHaveBeenCalled()
    expect(b.props.startSession).not.toHaveBeenCalled()
  })

  it('workspace hover card shows a POSIX home descendant as ~', () => {
    vi.useFakeTimers()
    try {
      mount({
        useWorkspaces: hook(workspaceState([{
          ...workspace('project', []),
          path: '/home/u/Documents/project',
          title: 'Project',
        }])),
        useHostInfo: selector => selector({ home: '/home/u', isLoopback: true }),
      })
      fireEvent.pointerEnter(screen.getByRole('treeitem').parentElement as HTMLElement)
      act(() => { vi.advanceTimersByTime(800) })
      expect(screen.getByText('~/Documents/project')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('%s Session hover card shows the Session directory with home as ~', (mode) => {
    vi.useFakeTimers()
    try {
      localStorage.clear()
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
      preferences.actions.setGroupExpanded(mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha', true)
      localStorage.setItem('dsh.workspace.view.v5', JSON.stringify(preferences.getSnapshot()))
      mount({
        useSessions: hook(sessionState([summary('located', 1, { cwd: '/home/u/Documents/project' })])),
        useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['located'])])),
        useHostInfo: selector => selector({ home: '/home/u', isLoopback: true }),
      })
      fireEvent.pointerEnter(screen.getByText('located').closest('[role="treeitem"]')?.parentElement as HTMLElement)
      act(() => { vi.advanceTimersByTime(800) })
      expect(screen.getByText('~/Documents/project')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('prunes deleted Workspace view state only after the Workspace baseline is ready', async () => {
    const pending = {
      ...workspaceState([]),
      phase: 'pending' as const,
      state: 'loading' as const,
    }
    const b = mount({ useWorkspaces: hook(pending) })
    act(() => {
      b.store.actions.setGroupExpanded('deleted', true)
      b.store.actions.setSessionOrder('deleted', ['session'], {})
    })
    expect(b.store.getSnapshot().groupExpansion).toEqual({ deleted: true })

    rerender(b, { useWorkspaces: hook(workspaceState([])) })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({})
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('retains the new Session position through a %s Workspace reconnect', (mode) => {
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    const old = summary('old', 10)
    const absent = summary('absent', 5)
    const blank = summary('blank', 1, { blank: true })
    const groups = (ids: string[]) => workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ids)])
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    preferences.actions.setGroupExpanded(account, true)
    preferences.actions.setSessionOrder(account, ['old', 'absent'], {})
    const b = mount({
      useSessions: hook(sessionState([old, absent])),
      useWorkspaces: hook(groups(['old', 'absent'])),
    })
    const names = () => screen.getAllByRole('treeitem')
      .filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.textContent)
    rerender(b, {
      useSessions: hook(sessionState([old, blank], { main: blank.id })),
      useWorkspaces: hook({ ...groups(['old', 'blank']), state: 'loading' }),
    })
    expect(names()).toEqual([expect.stringContaining('新会话'), expect.stringContaining('old')])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])

    rerender(b, {
      useSessions: hook(sessionState([old, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
    })
    expect(names()).toEqual([expect.stringContaining('blank'), expect.stringContaining('old')])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])

    rerender(b, {
      useSessions: hook(sessionState([old, absent, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
      useWorkspaces: hook(groups(['old', 'absent', 'blank'])),
    })
    expect(names()).toEqual([
      expect.stringContaining('blank'), expect.stringContaining('old'), expect.stringContaining('absent'),
    ])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])
    rerender(b, {
      useSessions: hook(sessionState([old, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
      useWorkspaces: hook(groups(['old', 'blank'])),
    })
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])
  })

  it('reconciles a late blank and its first prompt while the sidebar is collapsed', async () => {
    const old = summary('old', 10)
    const blank = summary('blank', 1, { blank: true })
    const b = mount({
      wide: false,
      useSessions: hook(sessionState([old])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['old', 'blank'])])),
    })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    rerender(b, {
      useSessions: hook(sessionState([old, blank], { main: blank.id })),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['blank', 'old'])
    })

    rerender(b, {
      useSessions: hook(sessionState([old, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['blank', 'old'])
    })

    rerender(b, { wide: true })
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('blank'),
      expect.stringContaining('old'),
    ])
  })

  it('drops the obsolete timestamp ledger from persisted viewing state', async () => {
    localStorage.clear()
    localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({
      groupBy: 'workspace',
      orderBy: 'manual',
      groupExpansion: {},
      sessionOrderByAccount: {},
      sessionUpdatedAtByAccount: { alpha: { old: 10 } },
    }))
    mount()
    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem('dsh.workspace.view.v5') ?? '{}') as Record<string, unknown>
      expect(persisted).not.toHaveProperty('sessionUpdatedAtByAccount')
    })
  })

  it('hides archived Sessions when a persisted v5 view has no archived filter', () => {
    const key = 'dsh.workspace.view.v5'
    const previous = localStorage.getItem(key)
    try {
      localStorage.setItem(key, JSON.stringify({
        groupBy: 'workspace', orderBy: 'manual', groupExpansion: { alpha: true }, sessionOrderByAccount: {},
      }))
      const b = mount({
        useSessions: hook(sessionState([summary('alive', 2), summary('gone', 1)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['alive', 'gone'])], [sid('gone')])),
      })
      expect(b.store.getSnapshot().archivedFilter).toBeUndefined()
      // The ready baseline's pruning writes the empty pin list a pre-pin blob lacks.
      expect(b.store.getSnapshot().pinnedWorkspaceIds).toEqual([])
      expect(screen.getByText('alive')).toBeTruthy()
      expect(screen.queryByText('gone')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
      expect(b.store.getSnapshot().archivedFilter).toBe('show')
      expect(screen.getByText('gone')).toBeTruthy()
    } finally {
      cleanup()
      if (previous === null) localStorage.removeItem(key)
      else localStorage.setItem(key, previous)
    }
  })

  it('pins a project from a persisted v5 view written before project pins', () => {
    const key = 'dsh.workspace.view.v5'
    const previous = localStorage.getItem(key)
    try {
      localStorage.setItem(key, JSON.stringify({ groupBy: 'workspace', orderBy: 'manual', groupExpansion: {}, sessionOrderByAccount: {} }))
      const store = createWorkspaceViewStore().create()
      expect(store.getSnapshot().pinnedWorkspaceIds).toBeUndefined()
      store.actions.setWorkspacePinned('alpha', true)
      expect(store.getSnapshot().pinnedWorkspaceIds).toEqual(['alpha'])
    } finally {
      if (previous === null) localStorage.removeItem(key)
      else localStorage.setItem(key, previous)
    }
  })

  it('reorders a project only among projects with the same pin state', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    const b = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha'), workspace('beta', [], 'Beta'), workspace('gamma', [], 'Gamma')])),
      insertWorkspaceBefore,
    })
    act(() => { b.store.actions.setWorkspacePinned('gamma', true) })
    const row = (name: string) => screen.getAllByRole('treeitem').find(item => item.textContent === name) as HTMLElement
    const section = (name: string) => {
      let element = row(name).parentElement as HTMLElement
      while (element.parentElement?.getAttribute('role') !== 'tree') element = element.parentElement as HTMLElement
      element.getBoundingClientRect = () => ({
        top: 0, bottom: 20, left: 0, right: 200, width: 200, height: 20, x: 0, y: 0, toJSON: () => ({}),
      })
      return element
    }
    // Alpha is unpinned: the pinned Gamma section ends the drag without a reorder.
    fireEvent.dragStart(row('Alpha'), { dataTransfer: dragData() })
    fireDrag(section('Gamma'), 'drop', 1)
    expect(insertWorkspaceBefore).not.toHaveBeenCalled()
    // Dropping after the last unpinned row moves Alpha to the Host list end.
    fireEvent.dragStart(row('Alpha'), { dataTransfer: dragData() })
    fireDrag(section('Beta'), 'drop', 19)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('alpha'), undefined)
  })

  it('renders the grouped tree by default and switches to the flat list via Group by', () => {
    const sessions = sessionState([summary('alpha-s', 2), summary('beta-s', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s']), workspace('beta', ['beta-s'])])),
    })
    expect(screen.getByText('工作区')).toBeTruthy()
    expect(screen.getByText('alpha')).toBeTruthy()
    // Sessions hidden while their group is folded.
    expect(screen.queryByText('alpha-s')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    expect(screen.getByText('分组方式')).toBeTruthy() // the menu heading label
    expect(screen.getAllByRole('separator')).toHaveLength(3)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '按工作区', '按工作区树', '单列表', '创建时间', '手动排序', '最近更新', '隐藏已归档', '全部对话（显示已归档）', '仅显示已归档',
      '新建分组',
    ])
    expect(screen.getByRole('menuitem', { name: '按工作区' }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '手动排序' }).querySelector('svg')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    // Store-driven flip: title changes, rows flatten newest-first, headers gone.
    expect(b.store.getSnapshot().groupBy).toBe('flat')
    expect(screen.getByText('会话')).toBeTruthy()
    expect(screen.queryByText('alpha')).toBeNull()
    expect(screen.getByText('alpha-s')).toBeTruthy()
    expect(screen.getByText('beta-s')).toBeTruthy()

    // Back to workspace grouping through the same menu.
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    expect(screen.getByRole('menuitem', { name: '手动排序' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('menuitem', { name: '按工作区' }))
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
    expect(screen.getByText('工作区')).toBeTruthy()

    // Escape closes the menu without picking.
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
  })

  it('picking 全部对话（显示已归档） keeps existing rows and reveals archived ones in place', () => {
    mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('stored')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()
  })

  it('the archived filters are one exclusive choice and re-picking keeps it', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }

    // 仅显示已归档 hides the live rows and shows the archived one.
    pick('仅显示已归档')
    expect(b.store.getSnapshot().archivedFilter).toBe('only')
    expect(screen.queryByText('kept')).toBeNull()
    expect(screen.getByText('stored')).toBeTruthy()

    // Picking another filter replaces it: everything visible.
    pick('全部对话（显示已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()

    // Re-picking the selected filter keeps it selected.
    pick('全部对话（显示已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()

    // 隐藏已归档 is the explicit way back to the default hidden view.
    pick('隐藏已归档')
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('stored')).toBeNull()
  })

  it('仅显示已归档 hides Workspaces without archived Sessions', () => {
    mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['kept', 'stored']), workspace('beta', ['kept'])],
        [sid('stored')],
      )),
    })
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.getByText('beta')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '仅显示已归档' }))
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.queryByText('beta')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '隐藏已归档' }))
    expect(screen.getByText('beta')).toBeTruthy()
  })

  it('the empty 仅显示已归档 view names its filter and offers the way back', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept', 2)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept'])])),
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '仅显示已归档' }))
    expect(screen.getByText('暂无已归档会话')).toBeTruthy()
    expect(screen.queryByText('暂无会话')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '查看其他会话' }))
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('暂无已归档会话')).toBeNull()
  })

  it('仅显示已归档 nests tree children of hidden Workspaces under the nearest shown ancestor', () => {
    mount({
      useSessions: hook(sessionState([summary('live', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState(
        [
          { ...workspace('root', ['live'], 'Projects'), path: '/projects' },
          workspace('child', ['stored'], 'Child'),
        ],
        [sid('stored')],
      )),
    })
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    choose('按工作区树')
    const parentSection = screen.getByText('Projects').closest<HTMLElement>('[class*="groupSection"]')!
    expect(within(parentSection).getByText('Child')).toBeTruthy()

    // Projects keeps no archived Sessions, so Child rises to the top level.
    choose('仅显示已归档')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.getByText('Child')).toBeTruthy()
  })

  it('keeps the picked archived filter across remounts through the view store', () => {
    const seats = {
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    }
    const b = mount(seats)
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
    expect(b.store.getSnapshot().archivedFilter).toBe('show')

    cleanup()
    const remounted = mount(seats)
    expect(remounted.store.getSnapshot().archivedFilter).toBe('show')
    // The persisted group expansion also survives, so the rows are already out.
    expect(screen.getByText('stored')).toBeTruthy()
  })

  it('keeps Workspaces as siblings by default and restores the selected tree grouping', () => {
    const workspaces = hook(workspaceState([
      { ...workspace('root', [], 'Projects'), path: '/projects' },
      workspace('child', ['child-session'], 'Child'),
    ]))
    const sessions = hook(sessionState([summary('child-session', 1)]))
    const b = mount({ useWorkspaces: workspaces, useSessions: sessions })
    const parentSection = () => screen.getByText('Projects').closest<HTMLElement>('[class*="groupSection"]')!
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
    expect(screen.getByText('Child')).toBeTruthy()
    expect(within(parentSection()).queryByText('Child')).toBeNull()
    choose('按工作区树')
    expect(b.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(within(parentSection()).getByText('Child')).toBeTruthy()
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('Child')).toBeNull()
    choose('按工作区')
    expect(screen.getByText('Child')).toBeTruthy()
    expect(within(parentSection()).queryByText('Child')).toBeNull()
    choose('按工作区树')
    expect(screen.queryByText('Child')).toBeNull()
    b.view.unmount()
    const restored = mount({ useWorkspaces: workspaces, useSessions: sessions })
    expect(restored.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(screen.queryByText('Child')).toBeNull()
    fireEvent.click(screen.getByText('Projects'))
    expect(within(parentSection()).getByText('Child')).toBeTruthy()
    choose('单列表')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.getByText('child-session')).toBeTruthy()
  })

  it('persists flat-list drag order locally and applies Last updated within that account', async () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const workspaces = workspaceState([
      workspace('alpha', ['one']),
      workspace('beta', ['two']),
    ])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaces),
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()

    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const three = screen.getByText('three').closest('[role="treeitem"]') as HTMLElement
    three.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(three, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'three', 'one'])

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
        expect.stringContaining('one'), expect.stringContaining('two'), expect.stringContaining('three'),
      ])
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '手动排序' }))
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(three, 'drop', 180)
    b.view.unmount()

    const restored = mount({ useSessions: hook(sessions), useWorkspaces: hook(workspaces) })
    expect(restored.store.getSnapshot().groupBy).toBe('flat')
    expect(restored.store.getSnapshot().orderBy).toBe('manual')
    expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
      expect.stringContaining('one'),
    ])
  })

  it.each(['workspace', 'flat'] as const)('orders %s rows newest created first under Created', (groupBy) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(groupBy)
    preferences.actions.setGroupExpanded('alpha', true)
    const b = mount({
      useSessions: hook(sessionState([
        summary('active-old', 50, { createdAt: 1 }),
        summary('quiet-new', 10, { createdAt: 30 }),
        summary('middle', 20, { createdAt: 20 }),
      ])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['active-old', 'quiet-new', 'middle'])])),
    })
    const names = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    expect(names()).toEqual(['active-old', 'middle', 'quiet-new'])
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '创建时间' }))
    expect(b.store.getSnapshot().orderBy).toBe('created')
    expect(names()).toEqual(['quiet-new', 'middle', 'active-old'])
  })

  describe('custom sections', () => {
    const sections = () => [...document.querySelectorAll('[data-row-key^="section:"]')]
      .map(row => row.textContent)
    const rowsIn = (name: string) => {
      const heading = screen.getByText(name).closest('[data-row-key^="section:"]') as HTMLElement
      const group = heading.parentElement?.querySelector('[role="group"]')
      return group === null || group === undefined
        ? []
        : within(group as HTMLElement).queryAllByRole('treeitem').map(row => row.getAttribute('data-row-key'))
    }

    it('creates a section from View options and lists moved Sessions and Workspaces before the default groups', () => {
      const b = mount({
        useSessions: hook(sessionState([summary('one', 3), summary('two', 2), summary('loose', 1)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one']), workspace('beta', ['two'])])),
      })
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '新建分组' }))
      const input = screen.getByRole('textbox', { name: '分组名称' })
      const create = screen.getByRole('button', { name: '创建' })
      expect(create.hasAttribute('disabled')).toBe(true)
      fireEvent.change(input, { target: { value: '  Focus  ' } })
      fireEvent.click(create)
      expect(b.store.getSnapshot().customSections).toEqual([{ id: '1', name: 'Focus' }])
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByText('将会话或项目拖到这里')).toBeTruthy()

      act(() => {
        b.store.actions.moveToSection('session:one', '1')
        b.store.actions.moveToSection('workspace:beta', '1')
        b.store.actions.moveToSection('session:loose', '1')
      })
      expect(sections()).toEqual([expect.stringContaining('Focus')])
      expect(rowsIn('Focus')).toEqual(['workspace:beta', 'session:one', 'session:loose'])
      // Moved rows leave their default place.
      const outside = [...document.querySelectorAll('[data-row-key]')]
        .filter(row => row.closest('[role="group"]') === null)
        .map(row => row.getAttribute('data-row-key'))
      expect(outside).toEqual(['section:1', 'workspace:alpha'])
    })

    it('adds a row inside a custom section to the multi-selection with Cmd-click', () => {
      const b = mount({
        useSessions: hook(sessionState([summary('one', 3), summary('two', 2)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
      })
      act(() => { b.store.actions.createSection('Focus', 'session:one') })
      const row = document.querySelector<HTMLElement>('[data-row-key="session:one"]')!
      expect(row.closest('[role="tree"]')?.getAttribute('aria-multiselectable')).toBe('true')
      fireEvent.click(row, { metaKey: true })
      expect(b.selection.getSnapshot().ids).toEqual(['one'])
      expect(row.getAttribute('aria-selected')).toBe('true')
      expect(b.props.open).not.toHaveBeenCalled()
    })

    it('renames and deletes a section through its dialog, returning members to their default place', () => {
      const b = mount({
        useSessions: hook(sessionState([summary('one', 3)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one'])])),
      })
      b.store.actions.setGroupExpanded('alpha', true)
      act(() => { b.store.actions.createSection('Focus', 'session:one') })
      expect(rowsIn('Focus')).toEqual(['session:one'])

      act(() => { b.sectionRequest.set({ action: 'rename', sectionId: '1', name: 'Focus' }) })
      const input = screen.getByRole('textbox', { name: '分组名称' })
      expect((input as HTMLInputElement).value).toBe('Focus')
      fireEvent.change(input, { target: { value: 'Today' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(b.store.getSnapshot().customSections).toEqual([{ id: '1', name: 'Today' }])

      act(() => { b.sectionRequest.set({ action: 'delete', sectionId: '1', name: 'Today' }) })
      expect(screen.getByText('将删除分组“Today”。其中的会话和项目会回到原来的位置。')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '取消' }))
      expect(b.store.getSnapshot().customSections).toHaveLength(1)
      act(() => { b.sectionRequest.set({ action: 'delete', sectionId: '1', name: 'Today' }) })
      fireEvent.click(screen.getByRole('button', { name: '删除分组' }))
      expect(b.store.getSnapshot()).toMatchObject({ customSections: [], sectionMembers: {} })
      expect(sections()).toEqual([])
      expect(screen.getByText('one').closest('[data-row-key]')?.getAttribute('data-row-key')).toBe('session:one')
    })

    it('ignores Enter while composing and an empty create', () => {
      const b = mount()
      act(() => { b.sectionRequest.set({ action: 'create', memberKey: 'session:one' }) })
      const input = screen.getByRole('textbox', { name: '分组名称' })
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.compositionStart(input)
      fireEvent.change(input, { target: { value: 'Draft' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(b.store.getSnapshot().customSections).toBeUndefined()
      fireEvent.compositionEnd(input)
      fireEvent.keyDown(input, { key: 'a' })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(b.store.getSnapshot()).toMatchObject({
        customSections: [{ id: '1', name: 'Draft' }], sectionMembers: { 'session:one': '1' },
      })
    })

    it.each(['workspace', 'flat'] as const)('moves a dragged Session into a section in the %s view', (groupBy) => {
      const b = mount({
        useSessions: hook(sessionState([summary('one', 3), summary('two', 2)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
      })
      act(() => {
        b.store.actions.setGroupBy(groupBy)
        b.store.actions.setGroupExpanded('alpha', true)
        b.store.actions.createSection('Focus')
      })
      const block = screen.getByText('Focus').closest('[data-row-key]')?.parentElement as HTMLElement
      const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
      fireEvent.dragOver(block)
      fireEvent.dragStart(two, { dataTransfer: dragData() })
      fireDrag(block, 'dragOver', 0)
      expect(block.className).toContain('customSectionDropTarget')
      const leave = (relatedTarget: Element | null) => {
        const event = createEvent.dragLeave(block)
        Object.defineProperty(event, 'relatedTarget', { value: relatedTarget })
        fireEvent(block, event)
      }
      leave(block.firstElementChild)
      expect(block.className).toContain('customSectionDropTarget')
      leave(document.body)
      expect(block.className).not.toContain('customSectionDropTarget')
      fireDrag(block, 'dragOver', 0)
      fireDrag(block, 'drop', 0)
      dragEnd(two, 'move')
      expect(b.store.getSnapshot().sectionMembers).toEqual({ 'session:two': '1' })
      expect(rowsIn('Focus')).toEqual(['session:two'])

      // A section row drags out to another section but takes no insert marker inside its own.
      act(() => { b.store.actions.createSection('Later') })
      const moved = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
      const later = screen.getByText('Later').closest('[data-row-key]')?.parentElement as HTMLElement
      fireEvent.dragStart(moved, { dataTransfer: dragData() })
      fireDrag(moved, 'dragOver', 0)
      expect(moved.className).not.toContain(rowCss.dropBefore)
      dragEnd(moved)
      fireEvent.dragStart(moved, { dataTransfer: dragData() })
      fireDrag(later, 'drop', 0)
      expect(b.store.getSnapshot().sectionMembers).toEqual({ 'session:two': '2' })
    })

    it('lets a row inside a section claim its own reorder drop', () => {
      const b = mount({
        useSessions: hook(sessionState([summary('a', 3), summary('b', 2)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['a', 'b'])])),
      })
      act(() => {
        b.store.actions.setGroupExpanded('alpha', true)
        b.store.actions.createSection('Focus', 'workspace:alpha')
      })
      const block = screen.getByText('Focus').closest('[data-row-key]')?.parentElement as HTMLElement
      const a = screen.getByText('a').closest('[role="treeitem"]') as HTMLElement
      const target = screen.getByText('b').closest('[role="treeitem"]') as HTMLElement
      target.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
      fireEvent.dragStart(a, { dataTransfer: dragData() })
      fireDrag(target, 'dragOver', 130)
      expect(block.className).not.toContain('customSectionDropTarget')
      fireDrag(target, 'drop', 130)
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['b', 'a'])
      expect(b.store.getSnapshot().sectionMembers).toEqual({ 'workspace:alpha': '1' })
    })

    it('keeps the actions of the section whose menu is open visible', () => {
      const openMenu = vi.fn()
      const b = mount({ useContextMenu: contextMenuHook(openMenu) })
      act(() => {
        b.store.actions.createSection('Focus')
        b.store.actions.createSection('Later')
      })
      const heading = (name: string) => screen.getByText(name).closest('[data-row-key]') as HTMLElement
      fireEvent.contextMenu(heading('Later'), { clientX: 10, clientY: 10 })
      const opener = openMenu.mock.lastCall?.[2] as string
      rerender(b, { useContextMenuOpener: selector => selector(opener) })
      expect(heading('Later').className).toContain('customSectionMenuOpen')
      expect(heading('Focus').className).not.toContain('customSectionMenuOpen')
      expect(within(heading('Later')).getByRole('button', { name: '分组“Later”的操作' })).toBeTruthy()
    })

    it('moves a dragged Workspace into a section, keeping descendants with it in the tree view', () => {
      const b = mount({
        useSessions: hook(sessionState([summary('one', 3), summary('two', 2)])),
        useWorkspaces: hook(workspaceState([
          { ...workspace('parent', ['one']), path: '/repo' },
          { ...workspace('child', ['two']), path: '/repo/child' },
        ])),
      })
      act(() => {
        b.store.actions.setGroupBy('workspace-tree')
        b.store.actions.createSection('Focus')
      })
      const block = screen.getByText('Focus').closest('[data-row-key]')?.parentElement as HTMLElement
      const parent = document.querySelector('[data-row-key="workspace:parent"]') as HTMLElement
      fireEvent.dragStart(parent, { dataTransfer: dragData() })
      fireDrag(parent.parentElement as HTMLElement, 'dragOver', 0)
      fireDrag(block, 'dragOver', 0)
      fireDrag(block, 'drop', 0)
      fireEvent.dragEnd(parent)
      expect(b.store.getSnapshot().sectionMembers).toEqual({ 'workspace:parent': '1' })
      expect(rowsIn('Focus')).toEqual(expect.arrayContaining(['workspace:parent', 'workspace:child']))
    })
  })

  it('expands a group on click and opens a session row', () => {
    const open = vi.fn()
    mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      open,
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha-s'))
    expect(open).toHaveBeenCalledWith(sid('alpha-s'))
    // Collapse hides the row again.
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('alpha-s')).toBeNull()
  })

  it.each(['workspace', 'flat'] as const)('selects rows with Cmd/Ctrl-click and Shift-click in the %s list, and a plain click opens and clears', (mode) => {
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('one', 4), summary('two', 3), summary('three', 2), summary('blank', 1, { blank: true, retainedBy: { mainView: 1 } })])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three', 'blank'])])),
      open,
    })
    act(() => {
      b.store.actions.setGroupBy(mode)
      b.store.actions.setGroupExpanded('alpha', true)
    })
    const row = (title: string) => screen.getByText(title).closest<HTMLElement>('[role="treeitem"]')!
    expect(row('one').closest('[role="tree"]')?.getAttribute('aria-multiselectable')).toBe('true')
    fireEvent.click(row('one'), { metaKey: true })
    fireEvent.click(row('three'), { shiftKey: true })
    expect(b.selection.getSnapshot()).toEqual({ ids: ['one', 'two', 'three'], anchor: 'one' })
    // The open blank row has nothing to select, so it seeds nothing.
    expect(b.props.selectSession).toHaveBeenLastCalledWith(sid('three'), 'range', ['one', 'two', 'three'], sid('blank'))
    expect(['one', 'two', 'three'].map(title => row(title).getAttribute('aria-selected'))).toEqual(['true', 'true', 'true'])
    fireEvent.click(row('two'), { ctrlKey: true })
    expect(b.selection.getSnapshot().ids).toEqual(['one', 'three'])
    expect(row('two').getAttribute('aria-selected')).toBe('false')
    expect(open).not.toHaveBeenCalled()
    // A blank row has nothing to select, so a modified click opens it.
    fireEvent.click(row('新会话'), { metaKey: true })
    expect(open).toHaveBeenCalledWith(sid('blank'))
    expect(b.selection.getSnapshot().ids).toEqual([])
    fireEvent.click(row('one'), { metaKey: true })
    fireEvent.click(row('two'))
    expect(open).toHaveBeenLastCalledWith(sid('two'))
    expect(b.props.clearSessionSelection).toHaveBeenCalledTimes(2)
    expect(b.selection.getSnapshot().ids).toEqual([])
  })

  it('a title double-click asks for the rename dialog with the row title', () => {
    const requestSessionRename = vi.fn()
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1, { displayTitle: 'Alpha session' })])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      requestSessionRename,
      open,
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 1 })
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 2 })
    fireEvent.doubleClick(screen.getByText('Alpha session'))
    expect(requestSessionRename).toHaveBeenCalledWith(sid('alpha-s'), 'Alpha session')
    expect(open).not.toHaveBeenCalled()
    // The flat list threads the same request.
    act(() => { b.store.actions.setGroupBy('flat') })
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 1 })
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 2 })
    fireEvent.doubleClick(screen.getByText('Alpha session'))
    expect(requestSessionRename).toHaveBeenCalledTimes(2)
  })

  it('renders row actions inline while Session menus belong to the global overlay', () => {
    const rendered = vi.fn()
    const renderSlot: WorkspaceBrowserProps['renderSlot'] = (name: string, owner: object) => {
      rendered(name, owner)
      return null
    }
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      renderSlot,
    })
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', expect.anything())
    fireEvent.click(screen.getByText('alpha'))
    const owner = { sessionId: sid('alpha-s'), displayTitle: 'alpha-s' }
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', owner)
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.row.action', owner)
    rendered.mockClear()
    act(() => { b.store.actions.setGroupBy('flat') })
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', owner)
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.row.action', owner)
  })

  it('shows five sessions by default and clears transient show-all when the Workspace collapses', () => {
    const items = Array.from({ length: 7 }, (_, index) => summary(`session-${index + 1}`, 7 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    for (const item of items.slice(0, 5)) expect(screen.getByText(item.displayTitle)).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.queryByText('session-7')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '展开其余 2 个会话' }))
    expect(screen.getByText('session-6')).toBeTruthy()
    expect(screen.getByText('session-7')).toBeTruthy()
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()

    fireEvent.click(screen.getByText('alpha'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: false })
    fireEvent.click(screen.getByText('alpha'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('raises the watermark to the last attention row and keeps it after the attention ends', () => {
    const items = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 12 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const status = (id: string, value: Partial<SessionStatus>) =>
      hook<SessionStatusSnapshot>(new Map([[sid(id), {
        running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false, ...value,
      }]]))
    const expectVisible = (count: number) => {
      expect(screen.getAllByRole('treeitem').map(row => within(row).getByText(/^(alpha|session-\d+)$/u).textContent))
        .toEqual(['alpha', ...items.slice(0, count).map(item => item.displayTitle)])
    }
    fireEvent.click(screen.getByText('alpha'))
    expectVisible(5)
    rerender(b, { useSessionStatus: status('session-9', { running: true }) })
    expectVisible(9)
    expect(screen.getByRole('button', { name: '展开其余 3 个会话' })).toBeTruthy()
    rerender(b, { useSessionStatus: status('session-9', {}) })
    expectVisible(9)

    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expectVisible(5)
    rerender(b, { useSessionStatus: status('session-7', {
      pendingInteraction: { key: 'question:1', kind: 'plan-review', sessionId: sid('session-7') } as SessionPendingInteraction,
    }) })
    expectVisible(7)
    rerender(b, { useSessionStatus: status('session-8', { completionUnread: true, completionFailed: false }) })
    expectVisible(8)
    fireEvent.click(screen.getByRole('button', { name: '展开其余 4 个会话' }))
    expectVisible(12)
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expectVisible(8)
  })

  it('keeps the raised row count, not the Session, when a new Session pushes it down', () => {
    const items = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 20 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const running = (value: boolean) => hook<SessionStatusSnapshot>(new Map([[sid('session-9'), {
      running: value, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
    }]]))
    rerender(b, { useSessionStatus: running(true) })
    rerender(b, { useSessionStatus: running(false) })
    expect(screen.getByText('session-9')).toBeTruthy()
    const newest = summary('newest', 30)
    rerender(b, {
      useSessions: hook(sessionState([newest, ...items])),
      useWorkspaces: hook(workspaceState([workspace('alpha', [newest.id, ...items.map(item => item.id)])])),
    })
    expect(screen.getByText('session-8')).toBeTruthy()
    expect(screen.queryByText('session-9')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 4 个会话' })).toBeTruthy()
  })

  it('stops automatic raises at 50 rows while Show more continues past them', () => {
    const items = Array.from({ length: 60 }, (_, index) => summary(`session-${index + 1}`, 60 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const running = (...ids: string[]) => hook<SessionStatusSnapshot>(new Map(ids.map(id => [sid(id), {
      running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
    }])))
    rerender(b, {
      useSessions: hook(sessionState(items, { main: sid('session-53') })),
      useSessionStatus: hook<SessionStatusSnapshot>(new Map([
        [sid('session-55'), { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
        [sid('session-56'), { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        [sid('session-57'), {
          running: false, completionUnread: false, completionFailed: false,
          pendingInteraction: { key: 'question:1', kind: 'question', sessionId: sid('session-57') } as SessionPendingInteraction,
        }],
      ])),
    })
    expect(screen.queryByText('session-6')).toBeNull()
    for (const id of ['session-53', 'session-55', 'session-56', 'session-57']) expect(screen.queryByText(id)).toBeNull()
    rerender(b, { useSessionStatus: running('session-50', 'session-55') })
    expect(screen.getByText('session-50')).toBeTruthy()
    expect(screen.queryByText('session-51')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 10 个会话' }))
    expect(screen.getByText('session-55')).toBeTruthy()
    expect(screen.queryByText('session-56')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 5 个会话' }))
    expect(screen.getByText('session-60')).toBeTruthy()
  })

  it('selects the parent row while the main view shows its subagent Session', () => {
    const child = summary('child', 0, { origin: 'subagent', parentId: sid('parent') })
    mount({
      useSessions: hook(sessionState([summary('parent', 2), summary('other', 1), child], { main: child.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['parent', 'other'])])),
    })
    const selected = (name: string) => screen.getByText(name).closest('[role="treeitem"]')?.getAttribute('aria-selected')
    expect(selected('parent')).toBe('true')
    expect(selected('other')).toBe('false')
    expect(screen.queryByText('child')).toBeNull()
  })

  it('covers the current session and a parent with a running child', () => {
    const items = Array.from({ length: 9 }, (_, index) => summary(`session-${index + 1}`, 9 - index))
    const child = summary('child', 0, { origin: 'subagent', running: true })
    const b = mount({
      useSessions: hook(sessionState([...items, child], {
        projectionsBySession: {
          [sid('session-7')]: {
            state: 'ready', error: null,
            values: { subagentCatalog: [{ id: child.id, mode: 'continuable', label: 'child', createdAt: 1 }] },
          },
        },
      })),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('session-7')).toBeTruthy()
    expect(screen.queryByText('session-8')).toBeNull()
    expect(screen.queryByText('child')).toBeNull()
    rerender(b, { useSessions: hook(sessionState(items, { main: sid('session-8') })) })
    expect(screen.getByText('session-8')).toBeTruthy()
    expect(screen.queryByText('session-9')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()
  })

  it.each([false, true])('expands 17 ordinary sessions five at a time and resets after the final partial batch (blank: %s)', (withBlank) => {
    const ordinary = Array.from({ length: 17 }, (_, index) => summary(`session-${index + 1}`, 17 - index))
    const blank = summary('blank', 18, { blank: true })
    const items = withBlank ? [blank, ...ordinary] : ordinary
    mount({
      useSessions: hook(sessionState(items, withBlank ? { main: blank.id } : {})),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    if (!withBlank) fireEvent.click(screen.getByText('alpha'))
    const expectVisible = (count: number) => {
      for (const [index, item] of ordinary.entries()) {
        expect(screen.queryByText(item.displayTitle) !== null).toBe(index < count)
      }
      expect(screen.getAllByRole('treeitem')).toHaveLength(count + 1 + Number(withBlank))
      expect(screen.queryByText('新会话') !== null).toBe(withBlank)
    }
    expectVisible(5)
    const labels: string[] = []
    for (const [remaining, visible] of [[12, 10], [7, 15], [2, 17]] as const) {
      const overflow = screen.getByRole('button', { name: `展开其余 ${remaining} 个会话` })
      labels.push(overflow.textContent ?? '')
      expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
      fireEvent.click(overflow)
      expectVisible(visible)
    }
    expect(screen.queryByRole('button', { name: /展开其余/ })).toBeNull()
    const collapse = screen.getByRole('button', { name: '收起' })
    labels.push(collapse.textContent ?? '')
    expect(labels).toMatchInlineSnapshot(`
      [
        "展开其余 12 个会话",
        "展开其余 7 个会话",
        "展开其余 2 个会话",
        "收起",
      ]
    `)
    fireEvent.click(collapse)
    expectVisible(5)
    fireEvent.click(screen.getByRole('button', { name: '展开其余 12 个会话' }))
    expectVisible(10)
    expect(screen.getByRole('button', { name: '展开其余 7 个会话' })).toBeTruthy()
  })

  it('keeps each Workspace batch limit independent when another Workspace expands or collapses', () => {
    const alpha = Array.from({ length: 17 }, (_, index) => summary(`alpha-${index + 1}`, 17 - index))
    const beta = Array.from({ length: 11 }, (_, index) => summary(`beta-${index + 1}`, 11 - index))
    mount({
      useSessions: hook(sessionState([...alpha, ...beta])),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', alpha.map(item => item.id)),
        workspace('beta', beta.map(item => item.id)),
      ])),
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('beta'))
    fireEvent.click(screen.getByRole('button', { name: '展开其余 12 个会话' }))
    expect(screen.getByText('alpha-10')).toBeTruthy()
    expect(screen.queryByText('alpha-11')).toBeNull()
    expect(screen.queryByText('beta-6')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 6 个会话' }))
    expect(screen.getByText('beta-10')).toBeTruthy()
    expect(screen.queryByText('beta-11')).toBeNull()
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('alpha-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
    expect(screen.getByText('beta-10')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 个会话' }))
    expect(screen.getByText('beta-11')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.queryByText('beta-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 6 个会话' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
  })

  it('keeps the blank New Session outside the five-row folding quota', () => {
    const ordinary = Array.from({ length: 6 }, (_, index) => summary(`session-${index + 1}`, 6 - index))
    const blank = summary('blank', 7, { blank: true })
    const b = mount({
      useSessions: hook(sessionState([blank, ...ordinary], { main: blank.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [blank.id, ...ordinary.map(item => item.id)])])),
    })
    expect(screen.getByText('新会话')).toBeTruthy()
    for (const item of ordinary.slice(0, 5)) expect(screen.getByText(item.displayTitle)).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 个会话' }))
    expect(screen.getByText('session-6')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.queryByText('session-6')).toBeNull()

    rerender(b, {
      useSessions: hook(sessionState([{ ...blank, blank: false }, ...ordinary], { main: blank.id })),
    })
    expect(screen.getByText('blank')).toBeTruthy()
    expect(screen.queryByText('session-5')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('pins the blank while collapsed drags keep an ordinary source visible', async () => {
    const ordinary = Array.from({ length: 6 }, (_, index) => summary(`session-${index + 1}`, 6 - index))
    const blank = summary('blank', 7, { blank: true })
    const b = mount({
      useSessions: hook(sessionState([blank, ...ordinary], { main: blank.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [blank.id, ...ordinary.map(item => item.id)])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
        .toEqual(['blank', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5', 'session-6'])
    })

    const blankRow = screen.getByText('新会话').closest('[role="treeitem"]') as HTMLElement
    expect(blankRow.draggable).toBe(false)
    fireEvent.dragStart(blankRow, { dataTransfer: dragData() })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
      .toEqual(['blank', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5', 'session-6'])

    blankRow.getBoundingClientRect = () => ({
      top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 200, toJSON: () => ({}),
    })
    const session5 = screen.getByText('session-5').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(session5, { dataTransfer: dragData() })
    fireDrag(blankRow, 'drop', 205)
    dragEnd(session5)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
      .toEqual(['blank', 'session-5', 'session-1', 'session-2', 'session-3', 'session-4', 'session-6'])
    expect(screen.getByText('session-5')).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
  })

  it('reorders a newly exposed batch row while preserving the blank and hidden tail', () => {
    const ordinary = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 12 - index))
    const blank = summary('blank', 13, { blank: true })
    const b = mount({
      useSessions: hook(sessionState([blank, ...ordinary], { main: blank.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [blank.id, ...ordinary.map(item => item.id)])])),
    })
    fireEvent.click(screen.getByRole('button', { name: '展开其余 7 个会话' }))
    const source = screen.getByText('session-10').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('session-6').closest('[role="treeitem"]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 105)

    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual([
      'blank', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5',
      'session-10', 'session-6', 'session-7', 'session-8', 'session-9', 'session-11', 'session-12',
    ])
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.querySelector('[class*="title"]')?.textContent)).toEqual([
      '新会话', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5',
      'session-10', 'session-6', 'session-7', 'session-8', 'session-9',
    ])
    expect(screen.queryByText('session-11')).toBeNull()
    expect(screen.queryByText('session-12')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('discards manual positions on recency selection and switches to Manual on drag', async () => {
    const initial = sessionState([summary('one', 3), summary('two', 2)])
    const b = mount({
      useSessions: hook(initial),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['two', 'one'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      const rows = screen.getAllByRole('treeitem').slice(1)
      expect(rows[0]?.textContent).toContain('one')
      expect(rows[1]?.textContent).toContain('two')
    })

    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(one, 'drop', 180)
    expect(b.store.getSnapshot().orderBy).toBe('updated')
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().orderBy).toBe('manual')
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '手动排序' }))
    expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')

    const updated = sessionState([summary('one', 4), summary('two', 2)])
    rerender(b, { useSessions: hook(updated) })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
    expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('one')
    })

    const promoted = sessionState([summary('one', 4), summary('two', 5)])
    rerender(b, { useSessions: hook(promoted) })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')
    })

    b.view.unmount()
    const restored = mount({
      useSessions: hook(promoted),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['two', 'one'])])),
    })
    expect(restored.store.getSnapshot().sessionOrderByAccount).toEqual({})
    expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')
  })

  it('hides archived rows in both modes once the archive set carries them', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept-s', 2), summary('gone-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept-s', 'gone-s'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('gone-s')).toBeTruthy()

    // The archive-set echo hides the row in grouped and flat modes.
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['kept-s', 'gone-s'])], [sid('gone-s')])) })
    expect(screen.queryByText('gone-s')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    expect(screen.getByText('kept-s')).toBeTruthy()
    expect(screen.queryByText('gone-s')).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)(
    'keeps complete %s order through archived filters and Pinned section drags',
    async (mode) => {
      const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
      const saved = ['a', 'p', 'kept-archive', 'b', 'q', 'c']
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
      preferences.actions.setGroupExpanded(account, true)
      preferences.actions.setSessionOrder(account, saved, {})
      const items = ['a', 'p', 'kept-archive', 'b', 'q', 'c', 'missing-archive']
        .map((id, index) => summary(id, 100 - index))
      const b = mount({
        useSessions: hook(sessionState(items)),
        useWorkspaces: hook(workspaceState(
          mode === 'ungrouped' ? [] : [workspace('alpha', items.map(item => item.id))],
          [sid('kept-archive'), sid('missing-archive')],
          [sid('p'), sid('q')],
        )),
      })
      const names = () => screen.getAllByRole('treeitem')
        .filter(row => row.getAttribute('aria-expanded') === null)
        .map(row => row.querySelector('[class*="title"]')?.textContent)
      expect(names()).toEqual(['p', 'q', 'a', 'b', 'c'])
      expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(saved)

      act(() => { b.store.actions.setArchivedFilter('only') })
      await waitFor(() => { expect(names()).toEqual(['kept-archive', 'missing-archive']) })
      expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(saved)
      act(() => { b.store.actions.setArchivedFilter('default') })
      await waitFor(() => { expect(names()).toEqual(['p', 'q', 'a', 'b', 'c']) })

      const dragBefore = (sourceId: string, targetId: string): void => {
        const source = screen.getByText(sourceId).closest('[role="treeitem"]') as HTMLElement
        const target = screen.getByText(targetId).closest('[role="treeitem"]') as HTMLElement
        target.getBoundingClientRect = () => ({
          top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
        })
        fireEvent.dragStart(source, { dataTransfer: dragData() })
        fireDrag(target, 'drop', 105)
      }
      dragBefore('b', 'a')
      expect(b.store.getSnapshot().sessionOrderByAccount[account])
        .toEqual(['b', 'a', 'p', 'kept-archive', 'q', 'c', 'missing-archive'])
      await waitFor(() => { expect(names()).toEqual(['p', 'q', 'b', 'a', 'c']) })
      // Pinned rows lead from the Pinned section; dragging them saves only the Pinned order.
      dragBefore('q', 'p')
      expect(b.store.getSnapshot()).toMatchObject({
        sessionOrderByAccount: { [account]: ['b', 'a', 'p', 'kept-archive', 'q', 'c', 'missing-archive'] },
        pinnedSessionOrder: ['q', 'p'],
      })
      await waitFor(() => { expect(names()).toEqual(['q', 'p', 'b', 'a', 'c']) })
      b.view.unmount()

      const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
      expect(names()).toEqual(['q', 'p', 'b', 'a', 'c'])
      act(() => { restored.store.actions.setArchivedFilter('only') })
      await waitFor(() => { expect(names()).toEqual(['kept-archive', 'missing-archive']) })
    },
  )

  it('does not replace a saved flat order when the archived-only view is empty', () => {
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy('flat')
    preferences.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['c', 'a', 'b'], {})
    const b = mount({
      useSessions: hook(sessionState([summary('a', 3), summary('b', 2), summary('c', 1)])),
    })
    act(() => { b.store.actions.setArchivedFilter('only') })
    expect(screen.queryByRole('treeitem')).toBeNull()
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toEqual(['c', 'a', 'b'])
    act(() => { b.store.actions.setArchivedFilter('default') })
    expect(screen.getAllByRole('treeitem').map(row => row.querySelector('[class*="title"]')?.textContent))
      .toEqual(['c', 'a', 'b'])
  })

  it.each(['show', 'only'] as const)('does not open an archived row in the %s filter; it raises the not-openable notice instead', (filter) => {
    const open = vi.fn()
    const notifyArchivedNotOpenable = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['gone'])], [sid('gone')])),
      open,
      notifyArchivedNotOpenable,
    })
    act(() => { b.store.actions.setArchivedFilter(filter) })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('gone'))
    expect(open).not.toHaveBeenCalled()
    expect(notifyArchivedNotOpenable).toHaveBeenCalledOnce()
    expect(screen.getByText('gone').closest('[role="treeitem"]')?.getAttribute('aria-description'))
      .toBe('已归档对话暂时无法查看，请取消归档后查看')
  })

  it('does not open an archived search result or clear its query; it raises the not-openable notice instead', async () => {
    const open = vi.fn()
    const notifyArchivedNotOpenable = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['gone'])], [sid('gone')])),
      open,
      notifyArchivedNotOpenable,
    })
    act(() => { b.store.actions.setArchivedFilter('show') })
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const input = screen.getByPlaceholderText('搜索会话名称')
    fireEvent.change(input, { target: { value: 'gone' } })
    await act(async () => { await Promise.resolve() })
    const row = within(screen.getByRole('tree', { name: '搜索结果' })).getByRole('treeitem')
    fireEvent.click(row)
    expect(open).not.toHaveBeenCalled()
    expect(notifyArchivedNotOpenable).toHaveBeenCalledOnce()
    expect(row.getAttribute('aria-description')).toBe('已归档对话暂时无法查看，请取消归档后查看')
    expect((input as HTMLInputElement).value).toBe('gone')
  })

  it('offers unarchive on archived search results only', async () => {
    const unarchiveSession = vi.fn(async () => {})
    mount({
      useSessions: hook(sessionState([summary('alive', 2), summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alive', 'gone'])], [sid('gone')])),
      unarchiveSession,
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: 'e' } })
    await act(async () => { await Promise.resolve() })
    const tree = screen.getByRole('tree', { name: '搜索结果' })
    expect(within(tree).getByText('alive')).toBeTruthy()
    expect(within(tree).getByText('gone')).toBeTruthy()
    const unarchive = within(tree).getAllByRole('button', { name: '取消归档' })
    expect(unarchive).toHaveLength(1)
    fireEvent.click(unarchive[0]!)
    expect(unarchiveSession).toHaveBeenCalledWith(sid('gone'))
  })

  it('renders a fork child as a top-level row without a session twist', () => {
    const parent = summary('parent-s', 2)
    const child = { ...summary('child-s', 1), parentId: parent.id }
    mount({
      useSessions: hook(sessionState([parent, child])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['parent-s', 'child-s'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('child-s')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /展开|收起/ })).toBeNull()
    expect(screen.getByText('child-s').closest('[role="treeitem"]')?.getAttribute('draggable')).toBe('true')
  })

  it('expands the target group before starting a session from its ＋', () => {
    const startSession = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      startSession,
    })
    startSession.mockImplementation(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    })
    expect(screen.queryByText('alpha-s')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '在“alpha”中新建会话' }))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    expect(screen.getByText('alpha-s')).toBeTruthy()
    expect(startSession).toHaveBeenCalledWith(wid('alpha'))
  })

  it('auto-expands the Ungrouped bucket for a loose current session; its header has neither menu nor ＋', () => {
    mount({
      useSessions: hook(sessionState([summary('loose', 1)], { main: sid('loose') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
    })
    // The loose session's group is UNGROUPED_KEY: expanded by the effect.
    expect(screen.getByText('loose')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '工作区“未分组”的操作' })).toBeNull()
    expect(screen.queryByRole('button', { name: '在“未分组”中新建会话' })).toBeNull()
  })

  it('keeps an already-expanded group when the selection moves within it', () => {
    const first = sessionState([summary('a', 2), summary('b', 1)], { main: sid('a') })
    const b = mount({
      useSessions: hook(first),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['a', 'b'])])),
    })
    expect(screen.getByText('a')).toBeTruthy()
    // Selection hop inside the same group: the effect re-runs and leaves the
    // expansion list unchanged (no duplicate key, group still open).
    rerender(b, { useSessions: hook({ ...first, main: sid('b') }) })
    expect(screen.getByText('b')).toBeTruthy()
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('b')).toBeNull()
  })

  it('shows only the current blank session as the localized New Session, excluded from search', () => {
    const currentBlank = summary('alpha-blank', 9, { blank: true })
    const staleBlank = summary('beta-blank', 8, { blank: true })
    const sessions = sessionState(
      [currentBlank, staleBlank],
      { main: currentBlank.id },
    )
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', ['alpha-blank']), workspace('beta', ['beta-blank']),
      ])),
    })
    expect(screen.getByText('新会话')).toBeTruthy()
    expect(screen.queryByText('alpha-blank')).toBeNull()
    expect(screen.queryByText('beta-blank')).toBeNull()

    rerender(b, { useSessions: hook({ ...sessions, main: staleBlank.id }) })
    expect(screen.getAllByText('新会话')).toHaveLength(1)
    b.store.actions.setGroupBy('flat')
    rerender(b, {})
    expect(screen.getAllByText('新会话')).toHaveLength(1)
    // Search excludes blank rows entirely — neither the canonical stored
    // title nor the localized display label participates in matching.
    fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: 'new session' } })
    expect(screen.queryByText('新会话')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: '新会话' } })
    expect(screen.queryByText('新会话')).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('keeps a new blank first across %s mode switches and enables drag after the first prompt', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setGroupExpanded(account, true)
    const groups = (ids: string[]) => hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ids)]))
    const b = mount({
      useSessions: hook(sessionState([summary('old', 100), summary('mid', 200)])),
      useWorkspaces: groups(['old', 'mid']),
    })
    const names = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    pick('手动排序')
    pick('最近更新')
    rerender(b, {
      useSessions: hook(sessionState([
        summary('old', 100), summary('mid', 200), summary('blank', 1, { blank: true }),
      ], { main: sid('blank') })),
      useWorkspaces: groups(['old', 'mid', 'blank']),
    })
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    expect(b.store.getSnapshot().orderBy).toBe('updated')
    pick('手动排序')
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    pick('最近更新')
    const blank = screen.getByText('新会话').closest('[role="treeitem"]') as HTMLElement
    expect(blank.draggable).toBe(false)
    const old = screen.getByText('old').closest('[role="treeitem"]') as HTMLElement
    old.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(blank, { dataTransfer: dragData() })
    fireDrag(old, 'drop', 180)
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    b.view.unmount()
    const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    rerender(restored, { useSessions: hook(sessionState([
      summary('old', 100), summary('mid', 200), summary('blank', 300),
    ], { main: sid('blank') })) })
    expect(names()).toEqual(['blank', 'mid', 'old'])
    const ordinaryBlank = screen.getByText('blank').closest('[role="treeitem"]') as HTMLElement
    expect(ordinaryBlank.draggable).toBe(true)
    const restoredOld = screen.getByText('old').closest('[role="treeitem"]') as HTMLElement
    restoredOld.getBoundingClientRect = () => old.getBoundingClientRect()
    fireEvent.dragStart(ordinaryBlank, { dataTransfer: dragData() })
    fireDrag(restoredOld, 'drop', 180)
    expect(names()).toEqual(['mid', 'old', 'blank'])
    rerender(restored, {
      useSessions: hook(sessionState([
        summary('old', 100), summary('mid', 200), summary('blank', 300), summary('new-blank', 1, { blank: true }),
      ], { main: sid('new-blank') })),
      useWorkspaces: groups(['old', 'mid', 'blank', 'new-blank']),
    })
    expect(names()).toEqual(['新会话', 'mid', 'old', 'blank'])
    pick('最近更新')
    expect(names()).toEqual(['新会话', 'blank', 'mid', 'old'])
    pick('手动排序')
    expect(names()).toEqual(['新会话', 'blank', 'mid', 'old'])
  })

  it('shows local metadata matches immediately, then clears back to the grouped tree', async () => {
    vi.useFakeTimers()
    try {
      const sessions = sessionState([
        summary('needle-row', 2, { displayTitle: 'Needle row' }),
        summary('other-row', 1, { displayTitle: 'Other row' }),
      ])
      mount({
        useSessions: hook(sessions),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['needle-row', 'other-row'])])),
      })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
      fireEvent.change(input, { target: { value: 'needle' } })
      const resultTree = screen.getByRole('tree', { name: '搜索结果' })
      expect(screen.getByText('Needle row')).toBeTruthy()
      expect(screen.queryByText('Other row')).toBeNull()
      const status = screen.getByRole('status')
      expect(status.getAttribute('aria-label')).toBe('正在搜索会话历史…')
      // Local matches already show, so only one skeleton row trails them.
      expect(status.childElementCount).toBe(1)
      expect(resultTree.contains(status)).toBe(false)

      fireEvent.change(input, { target: { value: 'zzz' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('无匹配会话')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
      expect(input.value).toBe('')
      expect(screen.getByRole('tree', { name: '会话' })).toBeTruthy()
      // Clicking the field row focuses the input (wide mode).
      fireEvent.click(input.parentElement as HTMLElement)
      expect(document.activeElement).toBe(input)
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapses an empty search on outside click but keeps a non-empty query expanded', () => {
    mount()
    const search = screen.getByRole('button', { name: '搜索会话' })
    fireEvent.click(search)
    expect(searchOpen()).toBe(true)
    fireEvent.click(document.body)
    expect(searchOpen()).toBe(false)

    fireEvent.click(search)
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(document.body)
    expect(searchOpen()).toBe(false)

    fireEvent.click(search)
    fireEvent.change(input, { target: { value: 'kept' } })
    fireEvent.click(document.body)
    expect(searchOpen()).toBe(true)
    expect(input.value).toBe('kept')
  })

  it('opens a Host content hit, exits search, and reveals its hidden grouped row', async () => {
    createWorkspaceViewStore().create().actions.setGroupBy('workspace-tree')
    createWorkspaceViewStore().create().actions.setGroupExpanded('root', false)
    vi.useFakeTimers()
    try {
      const open = vi.fn()
      const searchSessions = vi.fn(async () => ({
        items: [{ sessionId: sid('body-hit'), snippet: '…the waterfall token appears here…' }],
        hasMore: true,
      }))
      const b = mount({
        useSessions: hook(sessionState([
          summary('newest-1', 6),
          summary('newest-2', 5),
          summary('newest-3', 4),
          summary('newest-4', 3),
          summary('newest-5', 2),
          summary('body-hit', 1, { displayTitle: 'Research notes' }),
        ])),
        useWorkspaces: hook(workspaceState([
          { ...workspace('root', []), path: '/projects' },
          workspace('research', [
            'newest-1', 'newest-2', 'newest-3', 'newest-4', 'newest-5', 'body-hit',
          ], 'Research Workspace'),
        ])),
        open,
        searchSessions,
      })
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
      fireEvent.change(input, { target: { value: 'waterfall token' } })
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' })).toBeTruthy()
      expect(screen.queryByText('Research notes')).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(250) })

      expect(searchSessions).toHaveBeenCalledWith('waterfall token', expect.any(AbortSignal))
      expect(screen.getByText('Research notes')).toBeTruthy()
      expect(screen.getByText('Research Workspace')).toBeTruthy()
      expect(screen.getByText('…the waterfall token appears here…')).toBeTruthy()
      expect(screen.getByText('仅显示前 20 条结果，请缩小搜索范围。')).toBeTruthy()
      fireEvent.click(screen.getByRole('treeitem'))
      expect(open).toHaveBeenCalledWith(sid('body-hit'))
      expect(input.value).toBe('')
      expect(screen.queryByRole('tree', { name: '搜索结果' })).toBeNull()
      expect(screen.getByRole('tree', { name: '会话' })).toBeTruthy()
      expect(b.store.getSnapshot().groupExpansion).toEqual({ root: true, research: true })
      const targetRow = screen.getByText('Research notes').closest('[role="treeitem"]')
      expect(targetRow).toBeTruthy()
      expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
      expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for authoritative Workspace membership before revealing a grouped search result', async () => {
    const sessions = sessionState([
      summary('newest-1', 6),
      summary('newest-2', 5),
      summary('newest-3', 4),
      summary('newest-4', 3),
      summary('newest-5', 2),
      summary('target', 1, { displayTitle: 'Needle session' }),
    ])
    const pending = { ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(pending) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(b.store.getSnapshot().groupExpansion).toEqual({})

    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('research', [
        'newest-1', 'newest-2', 'newest-3', 'newest-4', 'newest-5', 'target',
      ])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ research: true })
      expect(screen.getByText('Needle session')).toBeTruthy()
    })
    const targetRow = screen.getByText('Needle session').closest('[role="treeitem"]')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
  })

  it('waits for the reconnect baseline before resolving reveal membership', async () => {
    const sessions = sessionState([
      summary('newest-1', 6),
      summary('newest-2', 5),
      summary('newest-3', 4),
      summary('newest-4', 3),
      summary('newest-5', 2),
      summary('target', 1, { displayTitle: 'Needle session' }),
    ])
    const reconnecting = {
      ...workspaceState([workspace('stale', [...sessions.ids])]),
      state: 'loading' as const,
    }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(reconnecting) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(b.store.getSnapshot().groupExpansion).toEqual({})
    expect(scrollIntoView).not.toHaveBeenCalled()

    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('current', [...sessions.ids])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ current: true })
      expect(screen.getByText('Needle session')).toBeTruthy()
    })
    const targetRow = screen.getByText('Needle session').closest('[role="treeitem"]')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(b.store.getSnapshot().groupExpansion).not.toHaveProperty('stale')
  })

  it('raises the watermark to a search result beyond the initial five rows', () => {
    const items = Array.from({ length: 17 }, (_, index) => summary(`session-${index + 1}`, 17 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: 'session-11' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(b.props.open).toHaveBeenCalledWith(sid('session-11'))
    expect(input.value).toBe('')
    expect(screen.getByText('session-11')).toBeTruthy()
    expect(screen.queryByText('session-12')).toBeNull()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(screen.getByText('session-11').closest('[role="treeitem"]'))
    fireEvent.click(screen.getByRole('button', { name: '展开其余 6 个会话' }))
    expect(screen.getByText('session-16')).toBeTruthy()
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
  })

  it('reveals a search result beyond the automatic 50-row limit', () => {
    const items = Array.from({ length: 60 }, (_, index) => summary(`session-${index + 1}`, 60 - index))
    mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: 'session-58' } })
    fireEvent.click(screen.getByRole('treeitem'))
    expect(screen.getByText('session-58')).toBeTruthy()
    expect(screen.queryByText('session-59')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('keeps the bounded group projection when the revealed result is already within it', () => {
    const sessions = sessionState([
      summary('target', 6, { displayTitle: 'Needle session' }),
      summary('second', 5),
      summary('third', 4),
      summary('fourth', 3),
      summary('fifth', 2),
      summary('hidden', 1),
    ])
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('research', [...sessions.ids])])),
    })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(screen.getByText('Needle session')).toBeTruthy()
    expect(screen.queryByText('hidden')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()
    expect(scrollIntoView).toHaveBeenCalledOnce()
  })

  it('cancels a pending row reveal when a new search begins', () => {
    const sessions = sessionState([summary('target', 1, { displayTitle: 'Needle session' })])
    const pending = { ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(pending) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    fireEvent.change(input, { target: { value: 'another query' } })
    fireEvent.change(input, { target: { value: '' } })
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('research', ['target'])])) })

    expect(b.store.getSnapshot().groupExpansion).toEqual({})
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('returns search navigation to the flat list and scrolls to the selected row', () => {
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([
        summary('target', 2, { displayTitle: 'Needle session' }),
        summary('other', 1),
      ])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['target', 'other'])])),
      open,
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(open).toHaveBeenCalledWith(sid('target'))
    expect(input.value).toBe('')
    expect(screen.queryByRole('tree', { name: '搜索结果' })).toBeNull()
    const targetRow = screen.getByText('Needle session').closest('[role="treeitem"]')
    expect(targetRow).toBeTruthy()
    expect(screen.queryByText('alpha')).toBeNull()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(b.store.getSnapshot().groupExpansion).toEqual({})
  })

  it('bounds programmatic search input to a schema-valid request without splitting an astral character', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async () => ({ items: [], hasMore: false }))
      mount({ searchSessions })
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
      expect(input.maxLength).toBe(500)
      fireEvent.change(input, { target: { value: 'y'.repeat(501) } })
      expect(input.value).toBe('y'.repeat(500))
      const expected = `prefix${'x'.repeat(493)}`
      fireEvent.change(input, {
        target: { value: `prefix\0${'x'.repeat(493)}😀tail` },
      })

      expect(input.value).toBe(expected)
      expect(input.value.length).toBe(499)
      expect(input.value).not.toContain('\0')
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(searchSessions).toHaveBeenCalledOnce()
      expect(searchSessions).toHaveBeenCalledWith(expected, expect.any(AbortSignal))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps local matches without a warning when Host search fails', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async () => { throw new Error('index unavailable') })
      mount({
        useSessions: hook(sessionState([
          summary('local-hit', 1, { displayTitle: 'Needle title' }),
        ])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['local-hit'])])),
        searchSessions,
      })
      fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), {
        target: { value: 'needle' },
      })
      expect(screen.getByText('Needle title')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('Needle title')).toBeTruthy()
      expect(screen.queryByText('内容搜索暂不可用，仅显示名称匹配。')).toBeNull()
      expect(screen.queryByText('无匹配会话')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts a superseded request and ignores its stale result', async () => {
    vi.useFakeTimers()
    try {
      let resolveFirst!: (value: {
        items: { sessionId: SessionId; snippet: string }[]
        hasMore: boolean
      }) => void
      const first = new Promise<{
        items: { sessionId: SessionId; snippet: string }[]
        hasMore: boolean
      }>((resolve) => { resolveFirst = resolve })
      const searchSessions = vi.fn((query: string, _signal: AbortSignal) => query === 'first'
        ? first
        : Promise.resolve({
          items: [{ sessionId: sid('second-hit'), snippet: 'second excerpt' }],
          hasMore: false,
        }))
      mount({
        useSessions: hook(sessionState([
          summary('first-hit', 2, { displayTitle: 'Old result' }),
          summary('second-hit', 1, { displayTitle: 'Fresh result' }),
        ])),
        searchSessions,
      })
      const input = screen.getByPlaceholderText('搜索会话名称')
      fireEvent.change(input, { target: { value: 'first' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      const firstSignal = searchSessions.mock.calls[0]?.[1] as AbortSignal
      expect(firstSignal.aborted).toBe(false)

      fireEvent.change(input, { target: { value: 'second' } })
      expect(firstSignal.aborted).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('Fresh result')).toBeTruthy()

      await act(async () => {
        resolveFirst({
          items: [{ sessionId: sid('first-hit'), snippet: 'stale excerpt' }],
          hasMore: false,
        })
        await Promise.resolve()
      })
      expect(screen.queryByText('Old result')).toBeNull()
      expect(screen.getByText('Fresh result')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a rejected request after it has been superseded', async () => {
    vi.useFakeTimers()
    try {
      let rejectFirst!: (reason: Error) => void
      const first = new Promise<never>((_resolve, reject) => { rejectFirst = reject })
      const searchSessions = vi.fn((query: string) => query === 'first'
        ? first
        : Promise.resolve({ items: [], hasMore: false }))
      mount({ searchSessions })
      const input = screen.getByPlaceholderText('搜索会话名称')
      fireEvent.change(input, { target: { value: 'first' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })

      fireEvent.change(input, { target: { value: 'second' } })
      await act(async () => {
        rejectFirst(new Error('stale failure'))
        await Promise.resolve()
      })
      expect(screen.queryByText('内容搜索暂不可用，仅显示名称匹配。')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the no-sessions empty state in both modes and resolves an empty search', async () => {
    vi.useFakeTimers()
    try {
      const b = mount()
      expect(screen.getByText('暂无会话')).toBeTruthy()
      b.store.actions.setGroupBy('flat')
      rerender(b, {})
      expect(screen.getByText('暂无会话')).toBeTruthy()
      fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: 'x' } })
      // No matches yet, so the empty list shows two skeleton rows.
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' }).childElementCount).toBe(2)
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('无匹配会话')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['clear', 'escape', 'outside'] as const)('animates %s search dismissal without carrying spacing motion through the rail', (dismissal) => {
    vi.useFakeTimers()
    try {
      const b = mount()
      const add = screen.getByRole('button', { name: '添加工作区' })
      const header = add.closest('[class*="sectionHeader"]')!
      // jsdom observes the motion opt-in; the browser suite measures the resulting transitions.
      const motionEnabled = () => header.className.includes('searchSpacingMotion')
      expect(motionEnabled()).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(motionEnabled()).toBe(true)
      rerender(b, { wide: false })
      expect(motionEnabled()).toBe(false)
      rerender(b, { wide: true })
      expect(motionEnabled()).toBe(false)
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话名称')
      if (dismissal === 'clear') {
        fireEvent.change(input, { target: { value: 'query' } })
        fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
      } else if (dismissal === 'escape') {
        fireEvent.change(input, { target: { value: 'query' } })
        fireEvent.keyDown(input, { key: 'Escape' })
      } else fireEvent.click(document.body)
      expect(motionEnabled()).toBe(true)
      expect(input.value).toBe('')
      expect(searchOpen()).toBe(false)
      expect(screen.getByRole('button', { name: '添加工作区' })).toBe(add)
      expect(add.closest('[class*="sectionHeader"]')).toBe(header)
      rerender(b, { wide: false })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      rerender(b, { wide: true })
      expect(motionEnabled()).toBe(false)
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索会话名称'))
      expect(screen.getByRole('button', { name: '添加工作区' })).toBe(add)
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves the add button and its open directory flow across rail layout changes', () => {
    const b = mount({ wide: false })
    const add = screen.getByRole('button', { name: '添加工作区' })
    fireEvent.click(add)
    const flow = screen.getByTestId('directory-flow')
    for (const wide of [true, false, true]) {
      rerender(b, { wide })
      expect(screen.getByRole('button', { name: '添加工作区' })).toBe(add)
      expect(screen.getByTestId('directory-flow')).toBe(flow)
    }
  })

  it.each([false, true])('commits rail search intent before synchronously expanding the shell (prior search: %s)', (usedSearch) => {
    const layout = createSnapshotStore({ wide: usedSearch })
    const useLayout = bindSnapshotSelector(layout)
    const b = mount({ wide: false, expandSidebar: () => { layout.set({ wide: true }) } })
    const committedSearchStates: boolean[] = []
    function Shell() {
      return <Sidebar {...b.props} wide={useLayout(state => state.wide)} />
    }
    b.view.rerender(<Profiler id="rail-search" onRender={() => {
      // The shell's external-store update can commit before state queued by a passive effect.
      if (screen.queryByPlaceholderText('搜索会话名称') === null) return
      committedSearchStates.push(searchOpen())
    }}><Shell /></Profiler>)
    if (usedSearch) {
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      fireEvent.keyDown(screen.getByPlaceholderText('搜索会话名称'), { key: 'Escape' })
      act(() => { layout.set({ wide: false }) })
    }
    committedSearchStates.length = 0
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(committedSearchStates.length).toBeGreaterThan(0)
    expect(committedSearchStates.every(Boolean)).toBe(true)
    expect(searchOpen()).toBe(true)
  })

  it('treats a new shortcut source with no request as idle', () => {
    const b = mount()
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.keyDown(screen.getByPlaceholderText('搜索会话名称'), { key: 'Escape' })
    const controls = createWorkspaceShortcutControls()
    rerender(b, { useWorkspaceShortcuts: bindSnapshotSelector(controls.state), requestSearch: controls.search })
    expect(searchOpen()).toBe(false)
    act(() => { controls.search() })
    expect(searchOpen()).toBe(true)
  })

  it('expands an inert drawer with retained wide content before focusing search', () => {
    vi.useFakeTimers()
    try {
      const expandSidebar = vi.fn(() => { b.view.container.removeAttribute('inert') })
      const b = mount({ wide: true, expandSidebar })
      b.view.container.setAttribute('inert', '')
      act(() => { b.controls.search() })
      expect(expandSidebar).toHaveBeenCalledOnce()
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索会话名称'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('rail state renders icon controls that request expansion', () => {
    vi.useFakeTimers()
    try {
      const expandSidebar = vi.fn()
      const b = mount({ wide: false, expandSidebar })
      // No wide chrome in rail state.
      expect(screen.queryByText('工作区')).toBeNull()
      expect(screen.queryByPlaceholderText('搜索会话名称')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(expandSidebar).toHaveBeenCalledTimes(1)
      // The wide flip mounts the input and focuses it after the slide.
      rerender(b, { wide: true })
      const input = screen.getByPlaceholderText('搜索会话名称')
      expect(document.activeElement).not.toBe(input)
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(input)
      // The wide control focuses the open field without another expand call.
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(expandSidebar).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the rail-opened search expanded when the initiating click reaches document', () => {
    vi.useFakeTimers()
    try {
      const b = mount({ wide: false })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      rerender(b, { wide: true })
      // In the browser the rail click keeps bubbling to document after the
      // wide flip mounted the outside-click listener, with the unmounted rail
      // control as its target — outside searchRoot. It must not dismiss the
      // search it just opened.
      fireEvent.click(document.body)
      expect(searchOpen()).toBe(true)
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索会话名称'))
      // The gesture has settled: outside clicks dismiss the search again.
      fireEvent.click(document.body)
      expect(searchOpen()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  describe('Recents', () => {
    const pending = (interaction: SessionPendingInteraction | undefined, value: Partial<SessionStatus> = {}): SessionStatus => ({
      running: false, pendingInteraction: interaction, completionUnread: false, completionFailed: false, ...value,
    })
    const sessions = () => sessionState([
      summary('a-old', 1), summary('b-run', 6), summary('a-ask', 5), summary('b-done', 4),
      summary('a-fail', 3), summary('a-idle', 2), summary('gone', 9),
    ], { main: sid('a-idle') })
    const statuses: SessionStatusSnapshot = new Map([
      [sid('b-run'), pending(undefined, { running: true })],
      [sid('a-ask'), pending({ key: 'approval:1', kind: 'approval', sessionId: sid('a-ask') } as SessionPendingInteraction)],
      [sid('b-done'), pending(undefined, { completionUnread: true })],
      [sid('a-fail'), pending(undefined, { completionUnread: true, completionFailed: true })],
    ])
    const recentsMount = (overrides: Partial<WorkspaceBrowserProps> = {}) => mount({
      useSessions: hook(sessions()),
      useSessionStatus: hook(statuses),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', ['a-old', 'a-ask', 'a-fail', 'a-idle'], 'Alpha'), workspace('beta', ['b-run', 'b-done', 'gone'], 'Beta'),
      ], [sid('gone')])),
      ...overrides,
    }, { recents: true })

    it('lists every Session that needs attention and the five newest others with each status label above the Workspaces toolbar', () => {
      recentsMount()
      const section = screen.getByRole('region', { name: '最近' })
      const header = screen.getByRole('button', { name: '添加工作区' }).closest('[data-sidebar-workspace-header]')!
      expect(section.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      const rows = within(section).getAllByRole('button').slice(1)
      expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([
        'b-run, Beta, 进行中', 'a-ask, Alpha, 等待审批', 'b-done, Beta, 未读', 'a-fail, Alpha, 运行出错', 'a-idle, Alpha', 'a-old, Alpha',
      ])
      expect(rows.map(row => row.querySelector('[data-state]')?.getAttribute('data-state') ?? null))
        .toEqual(['ongoing', 'warning', 'done', 'error', null, null])
      expect(rows[4]!.getAttribute('aria-current')).toBe('page')
      // The rows are buttons, outside the Sessions tree.
      expect(within(screen.getByRole('tree', { name: '会话' })).queryByRole('button', { name: /^b-run,/ })).toBeNull()
    })

    it('opens a recent Session and folds the section through the saved view state', () => {
      const open = vi.fn()
      const b = recentsMount({ open })
      fireEvent.click(screen.getByRole('button', { name: 'b-run, Beta, 进行中' }))
      expect(open).toHaveBeenCalledExactlyOnceWith(sid('b-run'))
      const heading = screen.getByRole('button', { name: '最近' })
      expect(heading.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(heading)
      expect(heading.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('button', { name: 'b-run, Beta, 进行中' })).toBeNull()
      expect(b.store.getSnapshot().recentsCollapsed).toBe(true)
      fireEvent.click(heading)
      expect(b.store.getSnapshot().recentsCollapsed).toBe(false)
    })

    it('reads a view saved before Recents existed as unfolded', () => {
      localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({
        groupBy: 'workspace', orderBy: 'manual', groupExpansion: {}, sessionOrderByAccount: {},
      }))
      const b = mount({ useSessions: hook(sessions()) }, { recents: 'stored' })
      expect(b.store.getSnapshot().recentsCollapsed).toBeUndefined()
      expect(screen.getByRole('button', { name: '最近' }).getAttribute('aria-expanded')).toBe('true')
    })

    it('leaves Recents out on the rail, while searching, and while no Session qualifies', () => {
      const b = recentsMount()
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(screen.queryByRole('region', { name: '最近' })).toBeNull()
      fireEvent.keyDown(screen.getByPlaceholderText('搜索会话名称'), { key: 'Escape' })
      expect(screen.getByRole('region', { name: '最近' })).toBeTruthy()
      rerender(b, { wide: false })
      expect(screen.queryByRole('region', { name: '最近' })).toBeNull()
      rerender(b, { wide: true, useSessions: hook(sessionState([])) })
      expect(screen.queryByRole('region', { name: '最近' })).toBeNull()
    })

    it.each([
      // Sessions that need attention take no slot, so a limit of 1 still shows all four.
      { limit: 1, names: ['b-run, Beta, 进行中', 'a-ask, Alpha, 等待审批', 'b-done, Beta, 未读', 'a-fail, Alpha, 运行出错', 'a-idle, Alpha'] },
      { limit: 0, names: [] },
      { limit: undefined, names: [] },
    ])('lists up to the synced limit and none before it arrives (limit: $limit)', ({ limit, names }) => {
      recentsMount({ useRecentSessionLimit: select => select(limit) })
      const section = screen.queryByRole('region', { name: '最近' })
      expect(section === null ? [] : within(section).getAllByRole('button').slice(1).map(row => row.getAttribute('aria-label')))
        .toEqual(names)
    })

    it('marks no recent row while a main panel covers the conversation', () => {
      recentsMount({ usePanelInfo: selector => selector({ activePanelId: 'panel-a' as MainPanelId }) })
      expect(screen.getByRole('button', { name: 'a-idle, Alpha' }).hasAttribute('aria-current')).toBe(false)
    })
  })

  it.each([true, false])('keeps a search control in the toolbar without New session access (wide: %s)', (wide) => {
    const expandSidebar = vi.fn()
    const useRemoteAccess = vi.fn((action: string) => action !== 'session/create')
    // The sidebar omits the New session row, and its search layer, without the permission.
    const b = mount({ useRemoteAccess, wide, expandSidebar })
    cleanup()
    render(<WorkspaceBrowser {...b.props} />)
    expect(useRemoteAccess).toHaveBeenCalledWith('session/create')
    const search = screen.getByRole('button', { name: '搜索会话' })
    expect(search.closest('[data-sidebar-workspace-header]')).not.toBeNull()
    fireEvent.click(search)
    if (wide) expect(searchOpen()).toBe(true)
    else expect(expandSidebar).toHaveBeenCalledOnce()
  })

  it.each([
    { carrier: 'New session row', dismissal: 'escape' },
    { carrier: 'New session row', dismissal: 'clear' },
    { carrier: 'toolbar', dismissal: 'escape' },
    { carrier: 'toolbar', dismissal: 'clear' },
  ] as const)('returns focus to the $carrier search control on $dismissal', ({ carrier, dismissal }) => {
    if (carrier === 'toolbar') {
      // Without the permission the sidebar renders neither New session nor its search layer.
      const b = mount({ useRemoteAccess: (action: string) => action !== 'session/create' })
      cleanup()
      render(<WorkspaceBrowser {...b.props} />)
    } else mount()
    const trigger = screen.getByRole('button', { name: '搜索会话' })
    fireEvent.click(trigger)
    const input = screen.getByPlaceholderText('搜索会话名称')
    expect(document.activeElement).toBe(input)
    if (dismissal === 'escape') fireEvent.keyDown(input, { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(searchOpen()).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('shows no toolbar search control while New session carries it', () => {
    mount()
    expect(screen.getAllByRole('button', { name: '搜索会话' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '搜索会话' }).closest('[data-sidebar-workspace-header]')).toBeNull()
  })

  it('rail add-workspace raises the directory flow in place, with no menu and no expansion', () => {
    const expandSidebar = vi.fn()
    mount({ wide: false, expandSidebar, useWorkspaces: hook(workspaceState([workspace('alpha', [])])) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(expandSidebar).not.toHaveBeenCalled()
    // Adding is the header's only action, so the gesture IS that action: no
    // one-row popover, and existing workspaces stay in the tree below.
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'alpha' })).toBeNull()
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
  })

  it('hides the add button when no directory-flow occupant is composed', () => {
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
      useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => false, subscribe: () => () => {} }),
    })
    // Nothing to add with, so the header offers no dead button.
    expect(screen.queryByRole('button', { name: '添加工作区' })).toBeNull()
    expect(screen.getByText('alpha')).toBeTruthy()
  })

  it('uses the full expanded Workspace section when resolving a Workspace drop half', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    const sessions = sessionState(Array.from({ length: 5 }, (_, index) => summary(`beta-${index}`, index)))
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', sessions.ids),
        workspace('tail', []),
      ])),
      insertWorkspaceBefore,
    })
    fireEvent.click(screen.getByText('beta'))
    const source = screen.getByText('tail').closest('[role="treeitem"]') as HTMLElement
    let targetSection = screen.getByText('beta').closest('[role="treeitem"]')?.parentElement as HTMLElement
    while (targetSection.parentElement?.getAttribute('role') !== 'tree') {
      targetSection = targetSection.parentElement as HTMLElement
    }
    targetSection.getBoundingClientRect = () => ({
      top: 100, bottom: 300, left: 0, right: 200, width: 200, height: 200, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    // y=190 is below the header row but still in the top half of the whole
    // expanded section, so the target is before beta rather than after it.
    fireDrag(targetSection, 'drop', 190)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('tail'), wid('beta'))
  })

  it('draws the first Workspace insertion boundary on the scroll container', () => {
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', []),
      ])),
    })
    const source = screen.getByText('beta').closest('[role="treeitem"]') as HTMLElement
    let firstSection = screen.getByText('alpha').closest('[role="treeitem"]')?.parentElement as HTMLElement
    while (firstSection.parentElement?.getAttribute('role') !== 'tree') {
      firstSection = firstSection.parentElement as HTMLElement
    }
    firstSection.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(firstSection, 'dragOver', 105)
    expect(firstSection.parentElement?.className).toContain('listTopDropActive')
    const marker = firstSection.parentElement?.previousElementSibling
    expect(marker?.className).toContain('listTopDropIndicator')
  })

  it('accepts a document-level drop and commits the last Workspace marker on drag end', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', []),
        workspace('tail', []),
      ])),
      insertWorkspaceBefore,
    })
    const source = screen.getByText('tail').closest('[role="treeitem"]') as HTMLElement
    let target = screen.getByText('beta').closest('[role="treeitem"]')?.parentElement as HTMLElement
    while (target.parentElement?.getAttribute('role') !== 'tree') {
      target = target.parentElement as HTMLElement
    }
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'dragOver', 105)
    const outsideDrop = createEvent.drop(document.body)
    Object.defineProperty(outsideDrop, 'dataTransfer', { value: dragData() })
    fireEvent(document.body, outsideDrop)
    expect(outsideDrop.defaultPrevented).toBe(true)
    dragEnd(source)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('tail'), wid('beta'))
  })

  describe('moving a Session onto another Workspace header', () => {
    const header = (title: string) => screen.getByText(title).closest('[role="treeitem"]') as HTMLElement
    /** jsdom lacks DragEvent — the fireEvent fallback drops relatedTarget, so pin it on the built event. */
    const leave = (row: HTMLElement, relatedTarget: Element): void => {
      const event = createEvent.dragLeave(row)
      Object.defineProperty(event, 'relatedTarget', { value: relatedTarget })
      fireEvent(row, event)
    }
    const twoProjects = (overrides: Partial<WorkspaceBrowserProps> = {}) => {
      const sessions = sessionState([summary('one', 2), summary('two', 1)])
      const b = mount({
        useSessions: hook(sessions),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two']), workspace('beta', [])])),
        ...overrides,
      })
      fireEvent.click(screen.getByText('alpha'))
      return b
    }

    it('highlights the hovered header and moves the Session on drop without reordering', () => {
      const b = twoProjects()
      const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
      fireEvent.dragStart(one, { dataTransfer: dragData() })
      // The Session's own Workspace header is not a move target.
      fireDrag(header('alpha'), 'dragOver', 0)
      expect(header('alpha').className).not.toContain('dropInto')
      fireDrag(header('beta'), 'dragOver', 0)
      expect(header('beta').className).toContain('dropInto')
      // Moving inside the header's own content keeps the highlight; leaving clears it.
      leave(header('beta'), screen.getByText('beta'))
      expect(header('beta').className).toContain('dropInto')
      leave(header('beta'), document.body)
      expect(header('beta').className).not.toContain('dropInto')
      fireDrag(header('beta'), 'dragOver', 0)
      fireDrag(header('beta'), 'drop', 0)
      dragEnd(one, 'move')
      expect(b.props.moveSession).toHaveBeenCalledExactlyOnceWith(sid('one'), wid('beta'))
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(header('beta').className).not.toContain('dropInto')
    })

    it('commits the hovered header when the drop lands elsewhere, and a row hover takes the marker back', () => {
      const b = twoProjects()
      const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
      const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
      fireEvent.dragStart(one, { dataTransfer: dragData() })
      fireDrag(header('beta'), 'dragOver', 0)
      dragEnd(one)
      expect(b.props.moveSession).toHaveBeenCalledExactlyOnceWith(sid('one'), wid('beta'))

      two.getBoundingClientRect = () => ({
        top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34, x: 0, y: 200, toJSON: () => ({}),
      })
      fireEvent.dragStart(one, { dataTransfer: dragData() })
      fireDrag(header('beta'), 'dragOver', 0)
      fireDrag(header('beta'), 'dragOver', 0)
      fireDrag(two, 'dragOver', 230)
      expect(header('beta').className).not.toContain('dropInto')
      dragEnd(one)
      expect(b.props.moveSession).toHaveBeenCalledOnce()
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
    })

    it.each([
      ['a running Session', { useSessions: hook(sessionState([{ ...summary('one', 2), running: true }, summary('two', 1)])) }],
      ['a Session without move access', {
        useSessionAccess: (_sessionId: SessionId, action: string) => action !== 'session/moveToWorkspace',
      }],
    ] as const)('offers no header target for %s', (_case, overrides: Partial<WorkspaceBrowserProps>) => {
      const b = twoProjects(overrides)
      const one = document.querySelector('[data-row-key="session:one"]') as HTMLElement
      fireEvent.dragStart(one, { dataTransfer: dragData() })
      fireDrag(header('beta'), 'dragOver', 0)
      expect(header('beta').className).not.toContain('dropInto')
      dragEnd(one)
      expect(b.props.moveSession).not.toHaveBeenCalled()
    })
  })

  it('persists a grouped drag locally and skips no-op drops', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const rows = screen.getAllByRole('treeitem').slice(1) // drop the group header
    const [one, , three] = rows as [HTMLElement, HTMLElement, HTMLElement]
    three.getBoundingClientRect = () => ({
      top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34, x: 0, y: 200, toJSON: () => ({}),
    })
    const dataTransfer = dragData()
    fireEvent.dragStart(one, { dataTransfer })
    // Drop on the top half of "three": insert one before three.
    fireDrag(three, 'dragOver', 205)
    fireDrag(three, 'drop', 205)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])

    // Dropping right back onto its own position is a no-op — top half
    // (anchor = itself) and bottom half (anchor = the next root) alike.
    fireEvent.dragStart(one, { dataTransfer })
    one.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])
    fireEvent.dragStart(one, { dataTransfer })
    fireDrag(one, 'drop', 130)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])
  })

  describe('Pinned section', () => {
    const titles = (container: HTMLElement): (string | null | undefined)[] => within(container).queryAllByRole('treeitem')
      .filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    const pinnedSection = (): HTMLElement => screen.getByRole('region', { name: '置顶' })
    const sessionsList = (): HTMLElement => screen.getByRole('tree', { name: '会话' })
    const pinnedMount = (overrides: Partial<WorkspaceBrowserProps> = {}) => mount({
      useSessions: hook(sessionState([summary('one', 4), summary('two', 3), summary('three', 2), summary('loose', 1)])),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three'])], [], [sid('two'), sid('loose'), sid('one')],
      )),
      ...overrides,
    })
    const placeRow = (row: HTMLElement): HTMLElement => {
      row.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
      return row
    }
    const pinnedRow = (title: string): HTMLElement =>
      within(pinnedSection()).getByText(title).closest('[role="treeitem"]') as HTMLElement

    it.each(['workspace', 'workspace-tree', 'flat'] as const)('lists pinned Sessions above Recents and leaves them out of the %s list', (groupBy) => {
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy(groupBy)
      preferences.actions.setGroupExpanded('alpha', true)
      preferences.actions.setGroupExpanded(UNGROUPED_KEY, true)
      mount({
        useSessions: hook(sessionState([summary('one', 4), summary('two', 3), summary('three', 2), summary('loose', 1)])),
        useWorkspaces: hook(workspaceState(
          [workspace('alpha', ['one', 'two', 'three'])], [], [sid('two'), sid('loose'), sid('one')],
        )),
      }, { recents: true })
      const section = pinnedSection()
      const recents = screen.getByRole('region', { name: '最近' })
      expect(section.compareDocumentPosition(recents) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Registry order: most recently pinned first.
      expect(titles(section)).toEqual(['two', 'loose', 'one'])
      expect(titles(sessionsList())).toEqual(['three'])
    })

    it('selects pinned rows with Cmd- and Shift-click over the Pinned order', () => {
      const b = pinnedMount()
      expect(within(pinnedSection()).getByRole('tree', { name: '置顶' }).getAttribute('aria-multiselectable')).toBe('true')
      fireEvent.click(pinnedRow('two'), { metaKey: true })
      expect(b.props.selectSession).toHaveBeenLastCalledWith(sid('two'), 'toggle', ['two', 'loose', 'one'], undefined)
      fireEvent.click(pinnedRow('one'), { shiftKey: true })
      expect(b.selection.getSnapshot().ids).toEqual(['two', 'loose', 'one'])
      expect(['two', 'loose', 'one'].map(title => pinnedRow(title).getAttribute('aria-selected')))
        .toEqual(['true', 'true', 'true'])
      expect(b.props.open).not.toHaveBeenCalled()
    })

    it('keeps status and update time on pinned rows', () => {
      pinnedMount({
        useSessionStatus: hook(new Map<SessionId, SessionStatus>([[sid('two'), {
          running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
        }]])),
      })
      expect(pinnedRow('two').querySelector('[data-state="ongoing"]')).not.toBeNull()
      expect(pinnedRow('one').querySelector('[class*="timestamp"]')?.textContent).toBeTruthy()
    })

    it('reorders by drag without changing the Session order mode, and the order survives a remount', () => {
      // The suite defaults to Manual; Last updated shows a Pinned drag leaves the mode alone.
      createWorkspaceViewStore().create().actions.setOrderBy('updated', {})
      const b = pinnedMount()
      fireEvent.dragStart(pinnedRow('one'), { dataTransfer: dragData() })
      fireDrag(placeRow(pinnedRow('two')), 'dragOver', 105)
      fireDrag(placeRow(pinnedRow('two')), 'drop', 105)
      dragEnd(pinnedRow('one'))
      expect(b.store.getSnapshot()).toMatchObject({
        orderBy: 'updated', sessionOrderByAccount: {}, pinnedSessionOrder: ['one', 'two', 'loose'],
      })
      expect(titles(pinnedSection())).toEqual(['one', 'two', 'loose'])

      // Restating the current position writes nothing.
      fireEvent.dragStart(pinnedRow('two'), { dataTransfer: dragData() })
      fireDrag(placeRow(pinnedRow('one')), 'drop', 130)
      expect(b.store.getSnapshot().pinnedSessionOrder).toEqual(['one', 'two', 'loose'])

      // A drag that ends on its last marker without a drop commits there.
      fireEvent.dragStart(pinnedRow('loose'), { dataTransfer: dragData() })
      fireDrag(placeRow(pinnedRow('one')), 'dragOver', 105)
      dragEnd(pinnedRow('loose'))
      expect(b.store.getSnapshot().pinnedSessionOrder).toEqual(['loose', 'one', 'two'])
      // A cancelled drag writes nothing.
      fireEvent.dragStart(pinnedRow('two'), { dataTransfer: dragData() })
      dragEnd(pinnedRow('two'))
      expect(b.store.getSnapshot().pinnedSessionOrder).toEqual(['loose', 'one', 'two'])

      b.view.unmount()
      pinnedMount()
      expect(titles(pinnedSection())).toEqual(['loose', 'one', 'two'])
    })

    it('returns an unpinned Session to its list position and hides the section without pins', () => {
      const b = pinnedMount()
      fireEvent.click(screen.getByText('alpha'))
      rerender(b, {
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])], [], [sid('loose')])),
      })
      expect(titles(pinnedSection())).toEqual(['loose'])
      expect(titles(sessionsList())).toEqual(['one', 'two', 'three'])
      rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])])) })
      expect(screen.queryByRole('region', { name: '置顶' })).toBeNull()
    })

    it('lists a pinned custom-section member only in Pinned until it is unpinned', () => {
      const b = pinnedMount()
      act(() => {
        b.store.actions.createSection('Focus')
        b.store.actions.moveToSection('session:one', '1')
        b.store.actions.moveToSection('session:three', '1')
      })
      const focus = (): string[] => [
        ...(screen.getByText('Focus').closest('[data-row-key^="section:"]')?.parentElement
          ?.querySelectorAll('[role="group"] [data-row-key]') ?? []),
      ].map(row => row.getAttribute('data-row-key') as string)
      expect(titles(pinnedSection())).toEqual(['two', 'loose', 'one'])
      expect(focus()).toEqual(['session:three'])
      rerender(b, {
        useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])], [], [sid('two'), sid('loose')])),
      })
      expect(focus()).toEqual(['session:one', 'session:three'])
    })

    it('opens a pinned row in place, and leaves the section out on the rail and while searching', () => {
      const open = vi.fn()
      const b = pinnedMount({
        open,
        useSessions: hook(sessionState([summary('one', 4), summary('two', 3), summary('three', 2), summary('loose', 1)], {
          main: sid('one'),
        })),
      })
      expect(pinnedRow('one').getAttribute('aria-selected')).toBe('true')
      fireEvent.click(pinnedRow('two'))
      expect(open).toHaveBeenCalledExactlyOnceWith(sid('two'))
      // The pinned Session's Workspace stays folded: the section already shows the row.
      expect(b.store.getSnapshot().groupExpansion).not.toHaveProperty('alpha')
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(screen.queryByRole('region', { name: '置顶' })).toBeNull()
      fireEvent.keyDown(screen.getByPlaceholderText('搜索会话名称'), { key: 'Escape' })
      rerender(b, { wide: false })
      expect(screen.queryByRole('region', { name: '置顶' })).toBeNull()
    })
  })

  it('persists Ungrouped drag order in both modes', async () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([])),
    })
    fireEvent.click(screen.getByText('未分组'))

    const dragAfter = (sourceTitle: string, targetTitle: string): void => {
      const source = screen.getByText(sourceTitle).closest('[role="treeitem"]') as HTMLElement
      const target = screen.getByText(targetTitle).closest('[role="treeitem"]') as HTMLElement
      target.getBoundingClientRect = () => ({
        top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
      })
      fireEvent.dragStart(source, { dataTransfer: dragData() })
      fireDrag(target, 'drop', 180)
      dragEnd(source)
    }

    dragAfter('one', 'three')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])
    dragAfter('two', 'one')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['three', 'one', 'two'])

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
        expect.stringContaining('one'), expect.stringContaining('two'), expect.stringContaining('three'),
      ])
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })
    dragAfter('one', 'three')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])

    b.view.unmount()
    const restored = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([])),
    })
    expect(restored.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
      expect.stringContaining('one'),
    ])
  })

  it('ignores a drag whose source left the group in flight', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    // The host dropped "one" from the workspace account while the drag is in
    // flight: the source index is gone but the drop still resolves its anchor.
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['two'])])) })
    const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireDrag(two, 'drop', 155)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()
  })

  it('drag end without a drop clears markers; bottom-half drop appends past the last row', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    const dataTransfer = dragData()
    fireEvent.dragStart(one, { dataTransfer })
    dragEnd(one)
    // The drag ended: rows no longer accept drops.
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    // Bottom half of the last row: append (anchor omitted).
    fireEvent.dragStart(one, { dataTransfer })
    fireDrag(two, 'dragOver', 180)
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
  })

  it('accepts a document-level drop and commits the last Session marker on drag end', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('one', 2), summary('two', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 180)
    const outsideDrop = createEvent.drop(document.body)
    Object.defineProperty(outsideDrop, 'dataTransfer', { value: dragData() })
    fireEvent(document.body, outsideDrop)
    expect(outsideDrop.defaultPrevented).toBe(true)
    dragEnd(one)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
  })

  it('discards the last Session marker when another drop target claims the Session as a copy', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('one', 2), summary('two', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    const rect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    two.getBoundingClientRect = rect
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 180)
    dragEnd(one, 'copy')
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    const flatOne = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const flatTwo = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    flatTwo.getBoundingClientRect = rect
    fireEvent.dragStart(flatOne, { dataTransfer: dragData() })
    fireDrag(flatTwo, 'dragOver', 180)
    dragEnd(flatOne, 'copy')
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()
    // The marker is gone: an ordinary drag end afterwards commits nothing.
    dragEnd(flatOne)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()
  })

  it('labels an unrenamed default Workspace in the reader’s language and every other title verbatim', () => {
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', [], 'default-workspace'),
        workspace('beta', [], 'default-workspace backup'),
      ])),
    })
    expect(screen.getByRole('button', { name: '工作区“默认工作区”的操作' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '工作区“default-workspace backup”的操作' })).toBeTruthy()
  })

  it('confirms Workspace deletion, explains retention, and blocks duplicate submission', async () => {
    let resolveDelete!: () => void
    const deleteWorkspace = vi.fn(() => new Promise<void>((resolve) => { resolveDelete = resolve }))
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', ['session'], 'Alpha')])),
      deleteWorkspace,
    })
    browser.openDeleteDialog(wid('alpha'), 'Alpha')
    const dialog = screen.getByRole('dialog', { name: '删除工作区' })
    // The removal is a warning: its title carries the warning mark.
    expect(within(dialog).getByRole('heading', { name: '删除工作区' }).querySelector('svg')).not.toBeNull()
    expect(dialog.textContent).toContain('将把“Alpha”从工作区列表中移除')
    expect(dialog.textContent).toContain('文件夹与会话记录会保留')
    expect(dialog.textContent).toContain('其会话将显示在“未分组”下')

    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '删除' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(deleteWorkspace).toHaveBeenCalledOnce()
    expect(deleteWorkspace).toHaveBeenCalledWith(wid('alpha'))
    expect(confirm.disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '取消' }).disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('正在删除工作区…')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    await act(async () => { resolveDelete() })
    // RPC success alone does not close: the component waits until its
    // useWorkspaces projection has committed the removal, preventing a stale
    // Workspace frame from leaking into the next gesture.
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    rerender(browser, { useWorkspaces: hook(workspaceState([])) })
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('keeps the delete dialog open on failure and allows retry or cancellation', async () => {
    const deleteWorkspace = vi.fn()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockRejectedValueOnce('denied')
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      deleteWorkspace,
    })
    browser.openDeleteDialog(wid('alpha'), 'Alpha')
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('storage unavailable') })
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('denied') })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('lists pinned projects first in Host order and marks them pinned', () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha'), workspace('beta', [], 'Beta'), workspace('gamma', [], 'Gamma')])),
    })
    const projects = () => screen.getAllByRole('treeitem').map(row => row.textContent)
    expect(projects()).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(screen.queryByLabelText('已置顶')).toBeNull()
    act(() => { b.store.actions.setWorkspacePinned('gamma', true) })
    act(() => { b.store.actions.setWorkspacePinned('beta', true) })
    expect(projects()).toEqual([expect.stringContaining('Beta'), expect.stringContaining('Gamma'), 'Alpha'])
    expect(screen.getAllByLabelText('已置顶')).toHaveLength(2)
    act(() => { b.store.actions.setWorkspacePinned('gamma', false) })
    expect(projects()).toEqual([expect.stringContaining('Beta'), 'Alpha', 'Gamma'])
  })

  it('Cancel, Escape, and Close dismiss deletion without calling the action', () => {
    const deleteWorkspace = vi.fn(async () => {})
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      deleteWorkspace,
    })
    const open = () => {
      browser.openDeleteDialog(wid('alpha'), 'Alpha')
    }
    open()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    open()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(deleteWorkspace).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('search hides drag affordances (rows are not draggable during search)', () => {
    const sessions = sessionState([summary('needle-a', 2, { displayTitle: 'Needle A' })])
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['needle-a'])])),
    })
    fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: 'needle' } })
    const row = screen.getByText('Needle A').closest('[role="treeitem"]') as HTMLElement
    expect(row.hasAttribute('draggable')).toBe(false)
  })
})


describe('Workspace tree grouping', () => {
  beforeEach(() => {
    createWorkspaceViewStore().create().actions.setGroupBy('workspace-tree')
  })
  const root = { ...workspace('root', ['root-session'], 'Projects'), path: '/projects' }
  const team = workspace('team', ['team-session'], 'Team')
  const child = { ...workspace('child', ['child-session'], 'Child'), path: '/projects/team/child' }
  const section = (title: string) => screen.getByText(title).closest<HTMLElement>('[class*="groupSection"]')!

  it('adopts a parent directory and preserves its existing draft without confirmation', async () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([child])),
      createWorkspace: vi.fn(async () => root),
      renderSlot: ((_name: string, owner: DirectoryFlowOwnerProps) => owner.open
        ? <button onClick={() => { owner.onPicked('/projects') }}>Pick directory</button> : null) as WorkspaceBrowserProps['renderSlot'],
    })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(b.props.startSession).toHaveBeenCalledWith(wid('root'), { clearPreviousDraft: false }) })
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/projects' })
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(b, { useWorkspaces: hook(workspaceState([child, root])) })
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
  })

  it('folding a parent Workspace resets descendant watermarks', () => {
    const rootItems = Array.from({ length: 7 }, (_, index) => summary(`root-${index + 1}`, 30 - index))
    const childItems = Array.from({ length: 7 }, (_, index) => summary(`child-${index + 1}`, 20 - index))
    mount({
      useSessions: hook(sessionState([...rootItems, ...childItems])),
      useWorkspaces: hook(workspaceState([
        { ...root, sessionIds: rootItems.map(item => item.id) },
        { ...child, sessionIds: childItems.map(item => item.id) },
      ])),
    })
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(within(section('Child')).getByRole('button', { name: '展开其余 2 个会话' }))
    fireEvent.click(within(section('Projects')).getAllByRole('button', { name: '展开其余 2 个会话' })[0]!)
    expect(screen.getByText('child-7')).toBeTruthy()
    expect(screen.getByText('root-7')).toBeTruthy()
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(screen.getByText('Child'))
    expect(screen.queryByText('child-6')).toBeNull()
    expect(screen.getByText('root-7')).toBeTruthy()
    fireEvent.click(within(section('Child')).getByRole('button', { name: '展开其余 2 个会话' }))
    fireEvent.click(screen.getByText('Projects'))
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('root-6')).toBeNull()
    expect(screen.queryByText('child-6')).toBeNull()
  })

  it('does not raise a nested watermark while a folded ancestor hides it', () => {
    const rootItems = [summary('root-1', 30)]
    const childItems = Array.from({ length: 8 }, (_, index) => summary(`child-${index + 1}`, 20 - index))
    const b = mount({
      useSessions: hook(sessionState([...rootItems, ...childItems])),
      useWorkspaces: hook(workspaceState([
        { ...root, sessionIds: rootItems.map(item => item.id) },
        { ...child, sessionIds: childItems.map(item => item.id) },
      ])),
    })
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(screen.getByText('Projects'))
    const status = (running: boolean) => hook<SessionStatusSnapshot>(new Map([[sid('child-8'), {
      running, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
    }]]))
    rerender(b, { useSessionStatus: status(true) })
    rerender(b, { useSessionStatus: status(false) })
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.getByText('child-5')).toBeTruthy()
    expect(screen.queryByText('child-6')).toBeNull()
    expect(screen.queryByText('child-8')).toBeNull()
  })

  it('nests newly registered ancestors and children while retaining each Workspace session', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('root-session', 1), summary('team-session', 2), summary('child-session', 3)])),
      useWorkspaces: hook(workspaceState([child, root])),
    })
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
    rerender(b, { useWorkspaces: hook(workspaceState([child, team, root])) })
    expect(within(section('Projects')).getByText('Team')).toBeTruthy()
    expect(within(section('Team')).getByText('Child')).toBeTruthy()
    expect(within(section('Team')).queryByText('root-session')).toBeNull()
    expect(within(section('Projects')).getByText('root-session')).toBeTruthy()
    expect(within(section('Team')).getByText('team-session')).toBeTruthy()
    expect(screen.getAllByText('Child')).toHaveLength(1)
    fireEvent.click(screen.getByText('Child'))
    expect(within(section('Child')).getByText('child-session')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '在“Projects”中新建会话' }))
    expect(b.props.startSession).toHaveBeenCalledWith(root.workspaceId)
    rerender(b, { useWorkspaces: hook(workspaceState([child, root])) })
    expect(screen.queryByText('Team')).toBeNull()
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
  })

  it('restores collapsed ancestors and keeps the flat view independent', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child])) })
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('Team')).toBeNull()
    b.view.unmount()
    const restored = mount({ useWorkspaces: b.props.useWorkspaces })
    expect(screen.queryByText('Child')).toBeNull()
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.getByText('Child')).toBeTruthy()
    act(() => { restored.store.actions.setGroupBy('flat') })
    expect(screen.queryByText('Projects')).toBeNull()
    act(() => { restored.store.actions.setGroupBy('workspace-tree') })
    expect(screen.getByText('Child')).toBeTruthy()
  })

  it('drops after an expanded parent through its last descendant', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const tail = { ...workspace('tail', []), path: '/tail' }
    const b = mount({ useWorkspaces: hook(workspaceState([outside, root, team, child, tail])) })
    section('Projects').getBoundingClientRect = () => ({
      top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200,
      x: 0, y: 0, toJSON: () => ({}),
    })
    const source = screen.getByText('outside').closest('[role="treeitem"]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('Child'), 'dragOver', 190)
    fireDrag(section('Child'), 'drop', 190)
    dragEnd(source)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledExactlyOnceWith(wid('outside'), wid('tail'))
  })

  it('avoids a Host reorder when only descendants separate adjacent siblings', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const b = mount({ useWorkspaces: hook(workspaceState([root, child, outside])) })
    section('outside').getBoundingClientRect = () => ({
      top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200,
      x: 0, y: 0, toJSON: () => ({}),
    })
    const source = screen.getByText('Projects').closest('[role="treeitem"]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('outside'), 'drop', 10)
    dragEnd(source)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
  })

  it('moves a parent with its descendants while preserving their order', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const other = workspace('other', [])
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child, other, outside])) })
    const source = screen.getByText('Projects').closest('[role="treeitem"]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('outside'), 'drop', 100)
    dragEnd(source)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledExactlyOnceWith(root.workspaceId, undefined)
    rerender(b, { useWorkspaces: hook(workspaceState([team, child, other, outside, root])) })
    expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
      'outside', 'Projects', 'Team', 'Child', 'other',
    ])
    expect(within(section('Team')).getByText('Child')).toBeTruthy()
  })

  it('keeps a saved ancestor collapse and highlights the current descendant', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child])) })
    fireEvent.click(screen.getByText('Projects'))
    rerender(b, {
      useSessions: hook(sessionState([summary('child-session', 1)], { main: sid('child-session') })),
    })
    expect(screen.queryByText('Child')).toBeNull()
    expect(b.store.getSnapshot().groupExpansion.root).toBe(false)
    expect(section('Projects').querySelector('[class*="folderActive"]')).not.toBeNull()
  })

  it('reveals a search hit without persisting default-expanded ancestors', () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([root, team, child])),
      useSessions: hook(sessionState([summary('child-session', 1)])),
    })
    fireEvent.change(screen.getByPlaceholderText('搜索会话名称'), { target: { value: 'child-session' } })
    fireEvent.click(screen.getByRole('treeitem'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ child: true })
    expect(screen.getByText('child-session')).toBeTruthy()
  })

  it('keeps Workspace drag within its parent and uses the next displayed sibling as anchor', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([
      workspace('alpha', []), { ...workspace('outside', []), path: '/elsewhere/outside' },
      workspace('beta', []), workspace('gamma', []), root,
    ])) })
    const alpha = screen.getByText('alpha').closest('[role="treeitem"]') as HTMLElement
    const beta = screen.getByText('beta').closest('[role="treeitem"]') as HTMLElement
    const outside = screen.getByText('outside').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(alpha, { dataTransfer: dragData() })
    fireDrag(beta.parentElement as HTMLElement, 'dragOver', 100)
    fireDrag(outside.parentElement as HTMLElement, 'dragOver', 100)
    fireDrag(outside.parentElement as HTMLElement, 'drop', 100)
    dragEnd(alpha)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
    fireEvent.dragStart(beta, { dataTransfer: dragData() })
    fireDrag(alpha.parentElement as HTMLElement, 'drop', 100)
    dragEnd(beta)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
    fireEvent.dragStart(alpha, { dataTransfer: dragData() })
    fireDrag(beta.parentElement as HTMLElement, 'drop', 100)
    dragEnd(alpha)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledOnce()
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledWith(wid('alpha'), wid('gamma'))
  })
})

describe('Sidebar header actions', () => {
  const header = (): HTMLElement => document.querySelector<HTMLElement>('[data-sidebar-workspace-header]')!
  const cluster = (): HTMLElement => screen.getByRole('button', { name: '视图选项' }).closest<HTMLElement>('[class*="headerActions"]')!
  const tags = (): string[] => [...header().children].map(child => child.tagName.toLowerCase())
  const buttons = (): string[] => [...header().querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent)
  /** The header's markup without the ids React generates for each mount. */
  const markup = (): string => header().outerHTML.replace(/_r_[0-9a-z]+_/gu, '_r_')

  /**
   * The slots as a composition with one header action renders them: the action is a button that adds a fixed
   * directory, and the directory flow shows a way to pick and a way to fail while it is open.
   */
  function withAction() {
    const owners: WorkspaceHeaderActionOwnerProps[] = []
    const outcomes: boolean[] = []
    const rendered: string[] = []
    const renderSlot = ((name: string, owner: object) => {
      rendered.push(name)
      if (name === 'sidebar.workspaces.header.action') {
        const action = owner as WorkspaceHeaderActionOwnerProps
        owners.push(action)
        return (
          <button
            type="button"
            aria-label="Add from elsewhere"
            disabled={action.busy}
            onClick={() => { void action.addWorkspace('/elsewhere/project').then((added) => { outcomes.push(added) }) }}
          />
        )
      }
      const flow = owner as DirectoryFlowOwnerProps
      if (name !== 'sidebar.workspaces.directoryFlow' || !flow.open) return null
      return (
        <div data-testid="directory-flow">
          <button onClick={() => { flow.onPicked('/projects/picked') }}>Pick directory</button>
          <button onClick={() => { flow.onError('the chooser is missing') }}>Fail flow</button>
        </div>
      )
    }) as WorkspaceBrowserProps['renderSlot']
    return { owners, outcomes, rendered, renderSlot, action: () => screen.getByRole<HTMLButtonElement>('button', { name: 'Add from elsewhere' }) }
  }
  const counted = (count: number): WorkspaceBrowserProps['useHeaderActionCount'] => select => select(count)

  it('leaves the header as it is while no action is registered: the list is not rendered and nothing makes room for it', () => {
    const slots = withAction()
    mount({ renderSlot: slots.renderSlot })
    expect(slots.rendered).not.toContain('sidebar.workspaces.header.action')
    // The label, the search seat, the cluster of the two buttons the header always had, and the add menu's root.
    expect(tags()).toEqual(['span', 'div', 'div', 'span'])
    expect(buttons()).toEqual(['清除搜索', '视图选项', '添加工作区'])
    expect(cluster().childElementCount).toBe(2)
    expect(header().querySelector('[style*="workspace-header-action-count"]')).toBeNull()
    // An entry that registers adds one element to the header; when it unregisters, the header is as it was.
    const before = markup()
    cleanup()
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    expect(tags()).toEqual(['span', 'div', 'div', 'div', 'span'])
    rerender(b, { useHeaderActionCount: counted(0) })
    expect(markup()).toBe(before)
  })

  it('renders the actions immediately after the add button, and makes room for each in the cluster', () => {
    const slots = withAction()
    mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(2) })
    // The actions follow the add button in the layout and in the focus order.
    expect(buttons()).toEqual(['清除搜索', '视图选项', '添加工作区', 'Add from elsewhere'])
    // They have a cluster of their own, the element after the one that ends with the add button, which is told
    // how many buttons it holds.
    const list = slots.action().parentElement!
    expect(list.previousElementSibling).toBe(cluster())
    expect(cluster().lastElementChild).toBe(screen.getByRole('button', { name: '添加工作区' }))
    expect(list.style.getPropertyValue('--workspace-header-action-count')).toBe('2')
    expect(slots.owners.at(-1)).toMatchObject({ busy: false })
    // The expanded search hides both clusters, which takes their controls out of the focus order.
    const hidden = (element: Element): boolean => element.className.includes('headerActionsHidden')
    expect([hidden(cluster()), hidden(list)]).toEqual([false, false])
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect([hidden(cluster()), hidden(list)]).toEqual([true, true])
  })

  it('adds a workspace for the directory an action obtained, as for a picked one, and is busy meanwhile', async () => {
    let answer!: (workspace: WorkspaceView) => void
    const created = workspace('elsewhere', [], 'Elsewhere')
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      createWorkspace: vi.fn(() => new Promise<WorkspaceView>((resolve) => { answer = resolve })),
    })
    fireEvent.click(slots.action())
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/elsewhere/project' })
    // The region is busy as while it adopts a pick of its own: the action is disabled, and so is the add command.
    await waitFor(() => { expect(slots.action().disabled).toBe(true) })
    expect(b.controls.state.getSnapshot().directoryBusy).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(screen.queryByTestId('directory-flow')).toBeNull()

    await act(async () => { answer(created); await Promise.resolve() })
    await waitFor(() => { expect(slots.outcomes).toEqual([true]) })
    // The Workspace opens with a new Session, and its draft stays, as after a picked directory.
    expect(b.props.startSession).toHaveBeenCalledWith(created.workspaceId, { clearPreviousDraft: false })
    await waitFor(() => { expect(slots.action().disabled).toBe(false) })
    expect(b.controls.state.getSnapshot().directoryBusy).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('disables an action while the directory flow is open', async () => {
    const slots = withAction()
    mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    // One interaction that adds a workspace at a time: the flow may be a system chooser, which leaves the page usable.
    await waitFor(() => { expect(slots.action().disabled).toBe(true) })
  })

  it('refuses a second request before the first is answered, so one request adds one workspace', async () => {
    let answer!: (workspace: WorkspaceView) => void
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      createWorkspace: vi.fn(() => new Promise<WorkspaceView>((resolve) => { answer = resolve })),
    })
    const { addWorkspace } = slots.owners.at(-1)!
    // Both requests arrive in one step, before the header has rendered the first as busy.
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    act(() => {
      first = addWorkspace('/elsewhere/one')
      second = addWorkspace('/elsewhere/two')
    })
    await expect(second).resolves.toBe(false)
    expect(b.props.createWorkspace).toHaveBeenCalledTimes(1)
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/elsewhere/one' })
    await act(async () => {
      answer(workspace('one', []))
      await first
    })
    await expect(first).resolves.toBe(true)
    expect(b.props.startSession).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    // Once the first is answered, the next request is taken.
    let third!: Promise<boolean>
    act(() => { third = addWorkspace('/elsewhere/three') })
    expect(b.props.createWorkspace).toHaveBeenLastCalledWith({ path: '/elsewhere/three' })
    await act(async () => {
      answer(workspace('three', []))
      await third
    })
    expect(b.props.startSession).toHaveBeenCalledTimes(2)
  })

  it('refuses a request while the directory flow is open, and leaves the flow open', async () => {
    const slots = withAction()
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    // An action's own dialog can ask although the action's button is disabled.
    let outcome!: Promise<boolean>
    act(() => { outcome = slots.owners.at(-1)!.addWorkspace('/elsewhere/project') })
    await expect(outcome).resolves.toBe(false)
    expect(b.props.createWorkspace).not.toHaveBeenCalled()
    expect(b.props.startSession).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The flow is still open, and its own pick is adopted.
    fireEvent.click(within(screen.getByTestId('directory-flow')).getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(b.props.startSession).toHaveBeenCalledWith(wid('created'), { clearPreviousDraft: false }) })
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/projects/picked' })
  })

  it('shows an action\'s failure in the folder-error dialog without the retry, which only the directory flow can serve', async () => {
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      createWorkspace: vi.fn(async () => { throw new Error('the directory is gone') }),
    })
    fireEvent.click(slots.action())
    await waitFor(() => { expect(slots.outcomes).toEqual([false]) })
    const dialog = screen.getByRole('dialog', { name: '无法打开文件夹' })
    expect(within(dialog).getByRole('alert').textContent).toBe('the directory is gone')
    expect(within(dialog).queryByRole('button', { name: '重新选择' })).toBeNull()
    expect(b.props.startSession).not.toHaveBeenCalled()
    // The outcome and the busy state settle in separate updates, so wait for the button rather than race the render.
    await waitFor(() => { expect(slots.action().disabled).toBe(false) })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // A failure of the directory flow, of its interaction or of the adoption of its pick, still offers the retry.
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fail flow' }))
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('the chooser is missing')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新选择' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('the directory is gone') })
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: '重新选择' })).toBeTruthy()
  })

  it('keeps an action where the page has no directory flow, so the header offers it alone', async () => {
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => false, subscribe: () => () => {} }),
    })
    expect(buttons()).toEqual(['清除搜索', '视图选项', 'Add from elsewhere'])
    fireEvent.click(slots.action())
    await waitFor(() => { expect(slots.outcomes).toEqual([true]) })
    expect(b.props.startSession).toHaveBeenCalledWith(wid('created'), { clearPreviousDraft: false })
  })

  it('adds nothing for an action that answers after the region is gone', async () => {
    const slots = withAction()
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    const { addWorkspace } = slots.owners.at(-1)!
    b.view.unmount()
    await expect(addWorkspace('/elsewhere/project')).resolves.toBe(false)
    expect(b.props.createWorkspace).not.toHaveBeenCalled()
  })

  it('renders no action in the collapsed rail, whose header keeps the add button alone', () => {
    const slots = withAction()
    const plain = mount({ renderSlot: slots.renderSlot, wide: false })
    const before = markup()
    plain.view.unmount()
    mount({ renderSlot: slots.renderSlot, wide: false, useHeaderActionCount: counted(1) })
    expect(slots.rendered).not.toContain('sidebar.workspaces.header.action')
    expect(markup()).toBe(before)
    expect(buttons()).toEqual(['添加工作区'])
  })
})
