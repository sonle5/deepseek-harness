// @vitest-environment jsdom
import { describe, expect, onTestFinished, vi } from 'vitest'
import { createElement, Fragment, useSyncExternalStore } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-shortcuts/client'
import type { DesktopKeyboardApi, DesktopShortcutInput, ShortcutCommandId, ShortcutDefinition } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import { normalizeBinding, overlappingBindings, resolveShortcutDefault } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import type { createSettingsShellStore } from '../../ui-settings-general/src/client/shell-store.ts'
import type { createLayoutStore } from '../../ui-layout/src/client/stores.ts'
import type { ReferenceInjected } from '../src/client/Reference.tsx'
import type { createShortcutsStore } from '../src/client/store.ts'
import type { PaletteInjected } from '../src/client/Palette.tsx'
import type { createPaletteStore } from '../src/client/palette-store.ts'

const it = createClientTest({ roster: webApp })

describe('assembled shortcut command owners', () => {
  it('keeps desktop defaults out of Web and removes commands on owner unload', async ({ start }) => {
    const client = await start()
    const shortcuts = client.ctx.shortcuts
    const overlay = client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'shortcuts')!
    const injected: Partial<ReferenceInjected> | undefined = overlay.inject?.()
    if (injected?.hooks === undefined || injected.describeBinding === undefined
      || injected.recording === undefined || injected.edit === undefined) {
      throw new Error('expected the shortcut reference actions')
    }
    expect(injected.hooks.catalog).toBe(shortcuts.catalog)
    await vi.waitFor(() => { expect(shortcuts.config.getSnapshot().status).toBe('ready') })
    expect(injected.describeBinding(null).keys).toEqual([])
    await injected.recording(false)
    const shortcut = shortcuts.catalog.getSnapshot().find(row => row.id === 'shortcuts.open')!
    expect((await injected.edit({ type: 'reset', id: shortcut.id }, shortcuts.config.getSnapshot().revision)).status).toBe('saved')
    const row = client.ctx.slots.entries('settings.general.group.interaction.item').find(entry => entry.options.id === 'shortcuts')!
    const rowInjected: Partial<ReferenceInjected> | undefined = row.inject?.()
    expect(rowInjected?.hooks?.catalog).toBe(shortcuts.catalog)
    const ownerIds = ['settings.open', 'shortcuts.open', 'sidebar.left.toggle']
    const ownedRows = () => shortcuts.catalog.getSnapshot().filter(row => ownerIds.includes(row.id))
    expect(ownedRows().map(row => row.id).sort()).toEqual(ownerIds)
    expect(ownedRows().filter(row => row.keys.length > 0).map(row => row.id)).toEqual(['shortcuts.open'])
    const conversationIds = ['fixed.send', 'fixed.newline', 'fixed.complementary', 'fixed.slash', 'fixed.mention', 'response.stop']
    const fixedIds = () => shortcuts.fixedCatalog.getSnapshot().map(row => row.id)
    expect(fixedIds()).toEqual(expect.arrayContaining(conversationIds))
    expect(shortcuts.fixedCatalog.getSnapshot().find(row => row.id === 'response.stop'))
      .toMatchObject({ group: 'input', keys: ['Esc', 'Esc'] })
    await client.unload('@deepseek-ai/dsh-client-ui-shortcuts')
    expect(fixedIds()).toEqual(expect.arrayContaining(conversationIds))
    expect(fixedIds()).not.toContain('fixed.move')
    await client.unload('@deepseek-ai/dsh-client-ui-conversation')
    for (const id of conversationIds) expect(fixedIds()).not.toContain(id)
    for (const owner of ['ui-settings-general', 'ui-layout']) await client.unload(`@deepseek-ai/dsh-client-${owner}`)
    expect(ownedRows()).toEqual([])
    expect(shortcuts.fixedCatalog.getSnapshot().some(row => row.id.startsWith('fixed.'))).toBe(false)
  }, 60_000)

  it('registers product-wide editable defaults that are unique on every runtime and platform', async ({ start }) => {
    // The Desktop bridge receives the complete serializable catalog, the one main validates for menu accelerators.
    const previous = document.documentElement.dataset.platform
    const previousBridge = Object.getOwnPropertyDescriptor(window, 'dshDesktop')
    let catalog: readonly ShortcutDefinition[] = []
    const keyboard: DesktopKeyboardApi = { subscribe: () => () => {}, closeWindow: async () => {} }
    Object.defineProperty(window, 'dshDesktop', { configurable: true, value: { keyboard, shortcuts: {
      get: async (definitions: readonly ShortcutDefinition[]) => { catalog = definitions; return new Promise(() => {}) },
      edit: async () => new Promise(() => {}), subscribe: () => () => {}, recording: async () => {},
    } } })
    document.documentElement.dataset.platform = 'darwin'
    onTestFinished(() => {
      if (previousBridge === undefined) Reflect.deleteProperty(window, 'dshDesktop')
      else Object.defineProperty(window, 'dshDesktop', previousBridge)
      if (previous === undefined) delete document.documentElement.dataset.platform
      else document.documentElement.dataset.platform = previous
    })
    await start()
    const ids = catalog.map(definition => definition.id)
    expect(ids).toEqual(expect.arrayContaining(['page.close', 'terminal.new', 'session.previous', 'session.next',
      'tab.previous', 'tab.next', 'sidebar.right.toggle', 'feedback.open', 'history.back', 'history.forward', 'find.open']))
    expect(new Set(ids).size).toBe(ids.length)
    for (const runtime of ['desktop', 'web'] as const) {
      for (const platform of ['macos', 'windows', 'linux'] as const) {
        const owners: { id: string; binding: ReturnType<typeof normalizeBinding> }[] = []
        for (const definition of catalog) {
          const candidate = resolveShortcutDefault(definition, runtime, platform)
          if (candidate === undefined) continue
          const binding = normalizeBinding(candidate, platform)
          const clash = owners.find(other => overlappingBindings(other.binding, binding))
          expect(clash === undefined ? undefined : `${runtime}:${platform} ${clash.id} and ${definition.id}`).toBeUndefined()
          owners.push({ id: definition.id, binding })
        }
      }
    }
  }, 60_000)

  it('toggles foreground dialogs, permits shortcuts above settings, and blocks settings behind shortcuts', async ({ start }) => {
    const previous = document.documentElement.dataset.platform
    const previousBridge = Object.getOwnPropertyDescriptor(window, 'dshDesktop')
    const listeners = new Set<(input: DesktopShortcutInput) => void>()
    const keyboard: DesktopKeyboardApi = {
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      closeWindow: async () => {},
    }
    Object.defineProperty(window, 'dshDesktop', { configurable: true, value: { keyboard } })
    document.documentElement.dataset.platform = 'darwin'
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    onTestFinished(() => {
      cleanup()
      modal.remove()
      if (previousBridge === undefined) Reflect.deleteProperty(window, 'dshDesktop')
      else Object.defineProperty(window, 'dshDesktop', previousBridge)
      if (previous === undefined) delete document.documentElement.dataset.platform
      else document.documentElement.dataset.platform = previous
    })
    const client = await start()
    const shortcuts = client.ctx.shortcuts
    const settings = (client.ctx.slots.entries('sidebar.settings')[0]!.store as ReturnType<typeof createSettingsShellStore>).create()
    const reference = (client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'shortcuts')!.store as ReturnType<typeof createShortcutsStore>).create()
    const layout = (client.ctx.slots.entries('root')[0]!.store as ReturnType<typeof createLayoutStore>).create()
    function Dialogs() {
      const settingsState = useSyncExternalStore(listener => settings.subscribe(listener), () => settings.getSnapshot())
      const referenceState = useSyncExternalStore(listener => reference.subscribe(listener), () => reference.getSnapshot())
      return createElement(Fragment, null,
        createElement(Modal, { open: settingsState.open, title: 'Settings', closeLabel: 'Close settings',
          shortcutModal: 'settings', onClose: settings.actions.close }),
        createElement(Modal, { open: referenceState.open, title: 'Shortcuts', closeLabel: 'Close shortcuts',
          shortcutModal: 'shortcuts', onClose: reference.actions.close }))
    }
    render(createElement(Dialogs))
    const press = (code: string, repeat = false): void => {
      act(() => {
        for (const listener of listeners) listener({ kind: 'keyboard', revision: shortcuts.config.getSnapshot().revision,
          frameName: '', code, control: false, alt: false, shift: false, meta: true, repeat })
      })
    }
    press('Comma')
    expect(settings.getSnapshot().open).toBe(true)
    const opened = settings.getSnapshot()
    press('Comma', true)
    expect(settings.getSnapshot()).toBe(opened)
    press('Comma')
    expect(settings.getSnapshot().open).toBe(false)
    press('Comma')
    act(() => { settings.actions.select('general') })
    const selected = settings.getSnapshot()
    press('Slash')
    expect(reference.getSnapshot().open).toBe(true)
    act(() => { reference.actions.search('session') })
    const searched = reference.getSnapshot()
    press('Slash', true)
    press('Comma')
    expect(settings.getSnapshot()).toBe(selected)
    expect(reference.getSnapshot()).toBe(searched)

    document.body.append(modal)
    press('Comma')
    press('Slash')
    expect(settings.getSnapshot()).toBe(selected)
    expect(reference.getSnapshot()).toBe(searched)
    modal.remove()

    press('Slash')
    expect(reference.getSnapshot()).toMatchObject({ open: false, query: '' })
    expect(settings.getSnapshot()).toBe(selected)
    press('Comma')
    expect(settings.getSnapshot()).toEqual({ open: false, activeId: undefined })
    press('Slash')
    expect(reference.getSnapshot().open).toBe(true)
    press('Comma')
    expect(settings.getSnapshot().open).toBe(false)
    const sidebar = layout.getSnapshot().layoutInfo.sidebar
    press('KeyB')
    expect(layout.getSnapshot().layoutInfo.sidebar).toBe(sidebar)
    press('Slash')
    expect(reference.getSnapshot().open).toBe(false)
    press('KeyB')
    expect(layout.getSnapshot().layoutInfo.sidebar).not.toBe(sidebar)
    press('KeyB', true)
    expect(layout.getSnapshot().layoutInfo.sidebar).not.toBe(sidebar)
    press('KeyB')
    expect(layout.getSnapshot().layoutInfo.sidebar).toBe(sidebar)
    const menu = (commandId: ShortcutCommandId): void => {
      act(() => {
        for (const listener of listeners) listener({ kind: 'menu', commandId, revision: shortcuts.config.getSnapshot().revision })
      })
    }
    menu('settings.open' as ShortcutCommandId)
    expect(settings.getSnapshot().open).toBe(true)
    press('KeyB')
    expect(layout.getSnapshot().layoutInfo.sidebar).toBe(sidebar)
    menu('settings.open' as ShortcutCommandId)
    expect(settings.getSnapshot().open).toBe(false)
    menu('shortcuts.open' as ShortcutCommandId)
    expect(reference.getSnapshot().open).toBe(true)
    menu('settings.open' as ShortcutCommandId)
    expect(settings.getSnapshot().open).toBe(false)
    menu('shortcuts.open' as ShortcutCommandId)
    expect(reference.getSnapshot().open).toBe(false)
  })

  it('toggles the command palette from the menu, runs commands and Sessions, and removes it on owner unload', async ({ start }) => {
    const client = await start()
    const shortcuts = client.ctx.shortcuts
    const entry = () => client.ctx.slots.entries('shell.overlay').find(item => item.options.id === 'command-palette')
    const palette = (entry()!.store as ReturnType<typeof createPaletteStore>).create()
    const injected: Partial<PaletteInjected> | undefined = entry()!.inject?.()
    if (injected?.invoke === undefined || injected.openSession === undefined || injected.hooks === undefined) {
      throw new Error('expected the command palette actions')
    }
    expect(injected.hooks.catalog).toBe(shortcuts.catalog)
    const id = 'commandPalette.open' as ShortcutCommandId
    expect(shortcuts.catalog.getSnapshot().find(row => row.id === id)).toMatchObject({ label: 'Open command palette' })
    act(() => { shortcuts.invoke(id) })
    expect(palette.getSnapshot().open).toBe(true)
    onTestFinished(cleanup)
    render(createElement(Modal, { open: true, title: 'Palette', headless: true, shortcutModal: 'command-palette', onClose: palette.actions.close }))
    act(() => { shortcuts.invoke(id) })
    expect(palette.getSnapshot().open).toBe(false)
    cleanup()
    const invoke = vi.spyOn(shortcuts, 'invoke')
    injected.invoke('settings.open' as ShortcutCommandId)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('settings.open')
    const workspace = client.ctx.get('uiWorkspace')!
    const openSession = vi.spyOn(workspace, 'openSession').mockImplementation(() => {})
    injected.openSession('s-1' as Parameters<PaletteInjected['openSession']>[0])
    expect(openSession).toHaveBeenCalledExactlyOnceWith('s-1')
    await client.unload('@deepseek-ai/dsh-client-ui-shortcuts')
    expect(entry()).toBeUndefined()
    expect(shortcuts.catalog.getSnapshot().some(row => row.id === id)).toBe(false)
  }, 60_000)
})
