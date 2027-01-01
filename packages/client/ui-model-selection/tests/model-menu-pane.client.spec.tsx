// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps, ReactNode } from 'react'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

beforeEach(() => {
  // jsdom has no layout; the active-row reveal only needs the call to exist.
  if (Element.prototype.scrollIntoView === undefined) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true, writable: true, value: (): void => {},
    })
  }
})

function setup(autoFocus = true, extraOption?: ReactNode) {
  const directory = createSnapshotStore<ModelDirectoryState>({
    current: { provider: 'fixture', model: 'fixture' }, routable: true,
    groups: [{ id: 'fixture', name: 'Fixture', models: [{ id: 'fixture', name: 'Fixture' }] }],
    failures: [], status: 'ready', pending: null, error: null,
  })
  const change = vi.fn()
  const select = vi.fn()
  const renderSlot: ComponentProps<typeof ModelSelect>['renderSlot'] = (name, owner, options) => {
    if (name === 'conversation.input.model.options') {
      const controls = owner as object as OwnerOf<'conversation.input.model.options'>
      return <><button type="button" role="menuitem" data-model-menu-pane="fixture" disabled={controls.locked}
        onClick={() => { controls.openPane({ key: 'fixture', title: 'Fixture settings' }) }}>Fixture settings</button>{extraOption}</>
    }
    if (name === 'conversation.input.model.pane') {
      const controls = owner as object as OwnerOf<'conversation.input.model.pane'>
      expect(options?.entryKey).toBe('fixture')
      return <><button type="button" role="switch" aria-checked="false" disabled={controls.locked}
        autoFocus={autoFocus} onClick={change}>Fixture setting</button><p>Fixture explanation</p></>
    }
    return options?.fallback ?? null
  }
  render(<ModelSelect {...responsiveHooks()}
    useProjection={(_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)}
    locked={false} available directory={directory} load={vi.fn()} select={select}
    openModelSettings={vi.fn()}
    resolveText={text => typeof text === 'string' ? text : text.en} t={makeTranslate(en)} renderSlot={renderSlot} />)
  const trigger = screen.getByRole('button', { name: /^Select model/ })
  fireEvent.click(trigger)
  return { trigger, change, select, directory }
}

it('dispatches a keyed page and returns focus to its invoking summary on Escape', () => {
  const { trigger, change, select } = setup()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  const toggle = screen.getByRole('switch')
  expect(document.activeElement).toBe(toggle)
  expect(screen.getByRole('group', { name: 'Fixture settings' })).toBeTruthy()
  fireEvent.blur(toggle, { relatedTarget: null })
  expect(screen.getByText('Fixture explanation')).toBeTruthy()
  // Explanation text keeps its default press so it stays selectable.
  expect(fireEvent.mouseDown(screen.getByText('Fixture explanation'))).toBe(true)
  fireEvent.keyDown(toggle, { key: 'Escape' })
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(change).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
})

it('keeps focus on the page surface when the page places none, so Escape still returns', () => {
  setup(false)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  const surface = screen.getByRole('group', { name: 'Fixture settings' })
  expect(document.activeElement).toBe(surface)
  fireEvent.keyDown(surface, { key: 'Escape' })
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Fixture settings' }))
})

it('closes a detail pane on an outside touch press that dispatches no mousedown', () => {
  const { trigger } = setup()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  fireEvent.blur(screen.getByRole('switch'), { relatedTarget: null })
  fireEvent.pointerDown(screen.getByText('Fixture explanation'))
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  fireEvent.pointerDown(document.body)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it.each([false, true])('closes a detail pane on Tab without changing its setting (shift: %s)', async (shiftKey) => {
  const { trigger, change } = setup()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  fireEvent.keyDown(screen.getByRole('switch'), { key: 'Tab', shiftKey })
  await act(async () => {})
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)
  expect(change).not.toHaveBeenCalled()
})

it('keeps the default press on focusable plugin options that are not buttons', () => {
  const { trigger } = setup(true, <>
    <div tabIndex={0} data-testid="tabbable"><span>Tabbable option</span></div>
    <a href="#fixture">Fixture link</a>
    <span>Plain option text</span>
  </>)
  const tabbable = screen.getByTestId('tabbable')
  // true = default kept, so the browser can move focus to the control.
  expect(fireEvent.mouseDown(screen.getByText('Tabbable option'))).toBe(true)
  expect(fireEvent.mouseDown(screen.getByRole('link', { name: 'Fixture link' }))).toBe(true)
  // Non-focusable option content still keeps the current focus.
  expect(fireEvent.mouseDown(screen.getByText('Plain option text'))).toBe(false)
  act(() => { tabbable.focus() })
  expect(document.activeElement).toBe(tabbable)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
})

it('keeps the baseline model-save lock on both summary and detail controls', () => {
  const { directory } = setup()
  act(() => { directory.update((state) => { state.pending = { provider: 'fixture', model: 'fixture' } }) })
  expect(screen.getByRole('menuitem', { name: 'Fixture settings' }).hasAttribute('disabled')).toBe(true)
  act(() => { directory.update((state) => { state.pending = null }) })
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  act(() => { directory.update((state) => { state.pending = { provider: 'fixture', model: 'fixture' } }) })
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true)
})

describe('keyless catalog', () => {
  function keyless(extra: Partial<ModelDirectoryState> = {}) {
    const directory = createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'deepseek-official', model: 'deepseek-flash' }, routable: false,
      groups: [],
      failures: [{ id: 'deepseek-official', name: 'DeepSeek API', reason: 'missing-api-key' }],
      status: 'ready', pending: null, error: null,
      ...extra,
    })
    const openModelSettings = vi.fn()
    const select = vi.fn()
    const view = () => render(<ModelSelect {...responsiveHooks()}
      useProjection={(_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)}
      locked={false} available directory={directory}
      load={vi.fn()} select={select} openModelSettings={openModelSettings}
      resolveText={text => typeof text === 'string' ? text : text.en} t={makeTranslate(en)} renderSlot={() => null} />)
    return { directory, openModelSettings, select, view }
  }

  it('asks for the key on the trigger and names the provider once, with one Settings action', () => {
    const { view, openModelSettings } = keyless()
    view()
    const trigger = screen.getByRole('button', { name: 'Add an API key' })
    expect(trigger.textContent).toBe('Add an API key')
    fireEvent.click(trigger)
    expect(screen.getByText('DeepSeek API needs an API key.')).toBeTruthy()
    // No inert "No models available" sentence beside the cause.
    expect(screen.queryByText(en['empty.models'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open model settings' }))
    expect(openModelSettings).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps a failed load on its own warning row and the loading label never becomes the key prompt', () => {
    const { view, directory } = keyless({
      failures: [
        { id: 'broken', name: 'Broken Provider', message: 'catalog offline' },
        { id: 'deepseek-official', name: 'DeepSeek API', reason: 'missing-api-key' },
      ],
    })
    view()
    // A load failure and a keyless route together: the unset trigger stays, and both rows appear once opened.
    fireEvent.click(screen.getByRole('button', { name: 'Select model' }))
    expect(screen.getByText('Broken Provider failed to load: catalog offline')).toBeTruthy()
    expect(screen.getByText('DeepSeek API needs an API key.')).toBeTruthy()
    // The load warning keeps its own retry; the keyless row offers Settings instead.
    const loadWarning = screen.getByText('Broken Provider failed to load: catalog offline').parentElement!
    expect(within(loadWarning).getByRole('button', { name: 'retry' })).toBeTruthy()
    const keylessRow = screen.getByText('DeepSeek API needs an API key.').parentElement!
    expect(within(keylessRow).getByRole('button', { name: 'Open model settings' })).toBeTruthy()
    expect(within(keylessRow).queryByRole('button', { name: 'retry' })).toBeNull()
    act(() => { directory.update((state) => { state.status = 'loading' }) })
    expect(screen.queryByText('DeepSeek API needs an API key.')).toBeNull()
    expect(screen.getByText(en['status.loading'])).toBeTruthy()
    act(() => { directory.set({ ...directory.getSnapshot(), status: 'ready', failures: [] }) })
    expect(screen.getByText(en['empty.models'])).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Select model' })).toBeTruthy()
  })

  it('renders one row per keyless route, never a load-failure row for it', () => {
    const { view } = keyless()
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Add an API key' }))
    expect(screen.getAllByText('DeepSeek API needs an API key.')).toHaveLength(1)
    expect(screen.queryByText(/failed to load/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'retry' })).toBeNull()
  })

  it('keeps the trigger on the model name when another provider still serves models', () => {
    const directory = createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'deepseek-official', model: 'deepseek-flash' }, routable: true,
      groups: [{ id: 'openai', name: 'OpenAI', models: [{ id: 'gpt', name: 'GPT' }] }],
      failures: [{ id: 'deepseek-official', name: 'DeepSeek API', reason: 'missing-api-key' }],
      status: 'ready', pending: null, error: null,
    })
    render(<ModelSelect {...responsiveHooks()}
      useProjection={(_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()}
      openModelSettings={vi.fn()} resolveText={text => typeof text === 'string' ? text : text.en}
      t={makeTranslate(en)} renderSlot={() => null} />)
    // The selected route is gone, but the catalog is usable: the unset trigger stays as before.
    const trigger = screen.getByRole('button', { name: 'Select model' })
    fireEvent.click(trigger)
    expect(screen.getByText('DeepSeek API needs an API key.')).toBeTruthy()
  })

  it('keeps the plain empty state when no failure explains the empty catalog', () => {
    const { view } = keyless({ failures: [] })
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Select model' }))
    expect(screen.getByText(en['empty.models'])).toBeTruthy()
  })
})
