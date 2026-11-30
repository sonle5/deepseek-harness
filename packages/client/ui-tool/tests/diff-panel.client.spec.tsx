// @vitest-environment jsdom
/** The Sidebar diff panel and the file-mutation rows' path to it. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { en } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DiffPanel, DiffPanelTitle, type DiffPanelContent } from '../src/client/tool/components/DiffPanel.tsx'
import { fileMutationToolview, type FileMutationInjected } from '../src/client/tool/toolviews/file-mutation-row.tsx'

afterEach(cleanup)

const t = makeTranslate(en, commonEn)
const SID = 's1' as SessionId
const CONTENT: DiffPanelContent = {
  path: '/w/src/app.ts',
  diffs: [{ path: 'src/app.ts', oldText: Array.from({ length: 30 }, (_, i) => `a${i}`).join('\n'), newText: 'b' }],
}

function panelProps(params: unknown) {
  const openResource = vi.fn<(address: string) => void>()
  const props = {
    sessionId: SID, t,
    useTabInfo: () => ({ tab: { navigation: { address: 'a', params, revision: 1 }, actions: { openResource } } }),
  } as Parameters<typeof DiffPanel>[0]
  return { props, openResource }
}

describe('DiffPanel', () => {
  it('shows every line of the call\'s diff and opens the file in the Sidebar', () => {
    const { props, openResource } = panelProps(CONTENT)
    const view = render(<DiffPanel {...props} />)
    expect(screen.getByRole('region', { name: 'File diff' })).toBeTruthy()
    expect(view.getByText('a29')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /more diff lines/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'View diff in sidebar' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open file' }))
    expect(openResource).toHaveBeenCalledWith('dsh-resource://file/session/s1//w/src/app.ts')
  })

  it.each([undefined, { line: 1 }])('shows the expired notice without content', (params) => {
    render(<DiffPanel {...panelProps(params).props} />)
    expect(screen.getByRole('status').textContent).toBe(en['diff.panelExpired'])
  })

  it('names the tab after the changed file, or generically without content', () => {
    const view = render(<DiffPanelTitle {...panelProps(CONTENT).props} />)
    expect(view.container.textContent).toBe('app.ts')
    expect(view.container.querySelector('svg')).not.toBeNull()
    view.rerender(<DiffPanelTitle {...panelProps(undefined).props} />)
    expect(view.container.textContent).toBe('File diff')
  })
})

describe('diff panel registration', () => {
  /** Run the plugin with the Sidebar scope invoked, collecting its effects. */
  function boot() {
    let rowInject: ((sessionId: SessionId) => FileMutationInjected) | undefined
    let sidebarScope: ((scope: never) => void) | undefined
    const tabs: { register: ReturnType<typeof vi.fn> } = { register: vi.fn(() => vi.fn()) }
    const openContent = vi.fn()
    const effects: (() => () => void)[] = []
    const registered: { name: string; key: string }[] = []
    const slots = {
      inject: (_name: string, callback: () => unknown) => {
        const result = callback()
        if (typeof result === 'object' && result !== null && Symbol.iterator in result) {
          for (const entry of result as Iterable<unknown>) void entry
        }
        return vi.fn()
      },
      register: (options: { name: string; key: string; inject?: (sessionId: SessionId) => FileMutationInjected }) => {
        registered.push({ name: options.name, key: options.key })
        if (options.name === 'tool.call.toolview') rowInject = options.inject
        return vi.fn()
      },
    }
    const ctx = {
      slots,
      sessions: { binding: () => undefined, list: { getSnapshot: () => ({ projectionsBySession: {}, byId: { [SID]: { cwd: '/w' } } }) } },
      inject: (_names: string[], callback: (scope: never) => void) => { sidebarScope = callback },
    }
    fileMutationToolview.apply(ctx as never)
    const compose = () => {
      sidebarScope!({
        slots, sidebarRightTabs: tabs, sidebarRight: { openContent },
        locale: { bind: () => (key: string) => key },
        effect: (callback: () => () => void) => { effects.push(callback) },
      } as never)
    }
    return { rowInject: () => rowInject!, compose, effects, tabs, openContent, registered }
  }

  it('offers the panel only while the Sidebar scope is active, keyed by Session and call', () => {
    const b = boot()
    const face = b.rowInject()(SID)
    expect(face.hooks.diffPanel.getSnapshot()).toBe(false)
    face.openDiffPanel('c1', 'src/app.ts', CONTENT.diffs)
    expect(b.openContent).not.toHaveBeenCalled()
    b.compose()
    expect(b.registered).toEqual(expect.arrayContaining([
      { name: 'sidebar.right.pane.tab', key: '@deepseek-ai/dsh-client-ui-tool/diff' },
      { name: 'sidebar.right.pane.tab.title', key: '@deepseek-ai/dsh-client-ui-tool/diff' },
    ]))
    const disposers = b.effects.map(effect => effect())
    const definition = b.tabs.register.mock.calls[0]![0] as { kind: string; title: () => string }
    expect(definition.kind).toBe('tool-diff')
    expect(definition.title()).toBe('diff.panelTitle')
    expect(face.hooks.diffPanel.getSnapshot()).toBe(true)
    face.openDiffPanel('c1', 'src/app.ts', CONTENT.diffs)
    expect(b.openContent).toHaveBeenCalledWith('tool-diff', { path: '/w/src/app.ts', diffs: CONTENT.diffs }, { key: '["s1","c1"]' })
    for (const dispose of disposers) dispose()
    expect(face.hooks.diffPanel.getSnapshot()).toBe(false)
    face.openDiffPanel('c1', 'src/app.ts', CONTENT.diffs)
    expect(b.openContent).toHaveBeenCalledTimes(1)
  })
})
