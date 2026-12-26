// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { CommandPalette } from '../src/client/Palette.tsx'
import { createPaletteStore } from '../src/client/palette-store.ts'
import { en } from '../src/client/locales.ts'

const scrollIntoView = vi.fn()
beforeAll(() => { Element.prototype.scrollIntoView = scrollIntoView })
afterEach(cleanup)

const entry = (id: string, label: string, aliases: string[], keys: string[] = [], aria?: string): ShortcutCatalogEntry => ({
  id: id as ShortcutCommandId, label, aliases, keys, aria, binding: null, modified: false, conflicts: [], issue: null,
})
const session = (id: string, title: string | undefined, updatedAt: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id: id as SessionId, ...(title === undefined ? {} : { title }), displayTitle: title ?? 'scratch-dir',
  running: false, retainedBy: {}, blank: false, updatedAt, ...extra,
})

function paletteFixture() {
  const store = createPaletteStore().create()
  const catalog = createSnapshotStore<readonly ShortcutCatalogEntry[]>([
    entry('commandPalette.open', 'Open command palette', ['commands'], ['⇧', '⌘', 'P'], 'Shift+Meta+P'),
    entry('extension.zulu', 'Zulu extension', []),
    entry('extension.alpha', 'Alpha extension', []),
    entry('settings.open', 'Open settings', ['preferences'], ['⌘', ','], 'Meta+,'),
    entry('session.new', 'New session', ['new thread'], ['⌘', 'N'], 'Meta+N'),
  ])
  const sessions = createSnapshotStore<SessionListState>({
    ids: ['s-old', 's-new', 's-blank', 's-child', 's-archived', 's-orphan', 's-same'] as SessionId[],
    byId: {
      ['s-old' as SessionId]: session('s-old', 'Refactor parser', 1),
      ['s-new' as SessionId]: session('s-new', 'Fix login bug', 3),
      ['s-same' as SessionId]: session('s-same', 'Tie breaker', 1),
      ['s-blank' as SessionId]: session('s-blank', '', 4, { blank: true }),
      ['s-child' as SessionId]: session('s-child', 'Subagent work', 5, { origin: 'subagent' }),
      ['s-archived' as SessionId]: session('s-archived', 'Archived work', 6),
      ['s-orphan' as SessionId]: session('s-orphan', undefined, 2),
    },
    phase: 'ready',
  } as SessionListState)
  const stamp = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [
      { workspaceId: 'w1' as WorkspaceId, defaultEnvironmentId: 'env-w1' as EnvironmentId, path: '/repo', title: 'harness', sessionIds: ['s-old', 's-new'] as SessionId[], ...stamp },
      { workspaceId: 'w2' as WorkspaceId, defaultEnvironmentId: 'env-w2' as EnvironmentId, path: '/other', title: 'other', sessionIds: ['s-new'] as SessionId[], ...stamp },
    ],
    archivedSessionIds: ['s-archived'] as SessionId[], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  const invoke = vi.fn<(id: ShortcutCommandId) => void>()
  const openSession = vi.fn<(id: SessionId) => void>()
  const props = {
    useStore: bindSnapshotSelector(store), actions: store.actions, useCatalog: bindSnapshotSelector(catalog),
    useSessions: bindSnapshotSelector(sessions), useWorkspaces: bindSnapshotSelector(workspaces),
    invoke, openSession, t: makeTranslate(en),
  } as Parameters<typeof CommandPalette>[0]
  const view = render(<CommandPalette {...props} />)
  return { store, catalog, invoke, openSession, view }
}

const options = () => screen.getAllByRole('option').map(option => option.textContent)
const input = () => screen.getByRole('combobox', { name: en['palette-search'] })

it('renders nothing while closed and lists recent Sessions before commands when opened', () => {
  const f = paletteFixture()
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => { f.store.actions.open() })
  const dialog = screen.getByRole('dialog', { name: en['palette-title'] })
  expect(document.activeElement).toBe(input())
  expect(input().getAttribute('aria-expanded')).toBe('true')
  const listbox = within(dialog).getByRole('listbox', { name: en['palette-title'] })
  expect(input().getAttribute('aria-controls')).toBe(listbox.id)
  expect(within(dialog).getAllByRole('group').map(group => group.getAttribute('aria-labelledby') === null ? '' : group.textContent?.slice(0, 15)))
    .toEqual([expect.stringContaining(en['palette-recent']), expect.stringContaining(en['palette-commands'])])
  // Recency order; blank, subagent and archived Sessions are hidden; the first Workspace title labels a Session.
  expect(options()).toEqual(['Fix login bugharness', 'Untitled', 'Refactor parserharness', 'Tie breaker',
    'New session⌘N', 'Open settings⌘,', 'Alpha extension', 'Zulu extension'])
  expect(screen.getByRole('option', { name: /Open settings/ }).getAttribute('aria-keyshortcuts')).toBe('Meta+,')
  expect(input().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[0]!.id)
  expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true')
})

it('filters commands by label and alias ahead of Sessions and runs the highlighted command after closing', () => {
  const f = paletteFixture()
  act(() => { f.store.actions.open() })
  fireEvent.change(input(), { target: { value: 'preferences' } })
  expect(options()).toEqual(['Open settings⌘,'])
  fireEvent.change(input(), { target: { value: 'new' } })
  expect(options()[0]).toBe('New session⌘N')
  f.invoke.mockImplementation(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(f.invoke).toHaveBeenCalledWith('session.new')
  expect(f.store.getSnapshot()).toEqual({ open: false, query: '', active: 0 })
})

it('moves the highlight with wrapping arrows, Home and End, and opens the selected Session', () => {
  const f = paletteFixture()
  act(() => { f.store.actions.open() })
  const selected = () => screen.getAllByRole('option').findIndex(option => option.getAttribute('aria-selected') === 'true')
  fireEvent.keyDown(input(), { key: 'ArrowUp' })
  expect(selected()).toBe(7)
  fireEvent.keyDown(input(), { key: 'ArrowDown' })
  expect(selected()).toBe(0)
  fireEvent.keyDown(input(), { key: 'End' })
  expect(selected()).toBe(7)
  fireEvent.keyDown(input(), { key: 'Home' })
  fireEvent.keyDown(input(), { key: 'ArrowDown' })
  expect(selected()).toBe(1)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  fireEvent.keyDown(input(), { key: 'a' })
  fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
  expect(f.openSession).not.toHaveBeenCalled()
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(f.openSession).toHaveBeenCalledWith('s-orphan')
  expect(f.invoke).not.toHaveBeenCalled()
})

it('follows the pointer, keeps input focus on press, and runs a clicked row', () => {
  const f = paletteFixture()
  act(() => { f.store.actions.open() })
  const row = screen.getByRole('option', { name: /Zulu extension/ })
  fireEvent.mouseMove(row)
  expect(row.getAttribute('aria-selected')).toBe('true')
  fireEvent.mouseMove(row)
  expect(fireEvent.mouseDown(row)).toBe(false)
  fireEvent.click(screen.getByRole('option', { name: /Fix login bug/ }))
  expect(f.openSession).toHaveBeenCalledWith('s-new')
})

it('searches Sessions by title, Workspace, and id, and reports an empty result', () => {
  const f = paletteFixture()
  act(() => { f.store.actions.open() })
  fireEvent.change(input(), { target: { value: 'harness' } })
  expect(options()).toEqual(['Fix login bugharness', 'Refactor parserharness'])
  expect(screen.getAllByRole('group')).toHaveLength(1)
  fireEvent.change(input(), { target: { value: 's-orphan' } })
  expect(options()).toEqual([en['palette-untitled']])
  // Like the sidebar, an unnamed Session does not match its directory-name fallback title.
  fireEvent.change(input(), { target: { value: 'scratch' } })
  expect(screen.queryAllByRole('option')).toEqual([])
  fireEvent.change(input(), { target: { value: 'zzzz' } })
  expect(screen.queryAllByRole('option')).toEqual([])
  expect(screen.getByRole('status').textContent).toBe(en['palette-empty'])
  expect(input().hasAttribute('aria-activedescendant')).toBe(false)
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(f.invoke).not.toHaveBeenCalled()
  fireEvent.keyDown(input(), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(f.store.getSnapshot().query).toBe('')
})

it('clamps a stale highlight when the result list shrinks', () => {
  const f = paletteFixture()
  act(() => { f.store.actions.open(); f.store.actions.highlight(6) })
  act(() => { f.catalog.set(f.catalog.getSnapshot().slice(0, 2)) })
  expect(screen.getAllByRole('option').at(-1)!.getAttribute('aria-selected')).toBe('true')
})
