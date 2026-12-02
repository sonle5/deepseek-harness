// @vitest-environment jsdom
/**
 * The General settings switch follows the accepted Host value, reports refused or failed writes and links blocked
 * notifications to system settings.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { SettingsRow, type NotificationSettings } from '../src/client/SettingsRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
type Props = Parameters<typeof SettingsRow>[0]

function fixture(snapshot: Partial<ConfigFormSnapshot<NotificationSettings>> = {}, blockedBySystem = false) {
  let current: ConfigFormSnapshot<NotificationSettings> = {
    status: 'ready', value: { enabled: true }, base: {}, user: {}, revision: 0, writable: true, ...snapshot,
  }
  const listeners = new Set<() => void>()
  const form = {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const setEnabled = vi.fn(async (enabled: boolean) => {
    current = { ...current, value: { enabled } }
    for (const listener of listeners) listener()
    return true
  })
  const blocked = createSnapshotStore(blockedBySystem)
  const openSystemSettings = vi.fn()
  const props = {
    useNotificationSettings: bindSnapshotSelector(form), useNotificationsBlocked: bindSnapshotSelector(blocked),
    setEnabled, openSystemSettings, t: makeTranslate(en),
  } as Props
  return { props, setEnabled, openSystemSettings }
}

it('shows the accepted value with its copy and writes a toggle', async () => {
  const { props, setEnabled } = fixture()
  render(<SettingsRow {...props} />)
  expect(screen.getByText(en['settings.description'])).toBeTruthy()
  const toggle = screen.getByRole('switch', { name: en['settings.title'] })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('false') })
  expect(setEnabled).toHaveBeenCalledWith(false)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(en['settings.blocked'])).toBeNull()
})

it('links blocked notifications to system settings while the switch is on', async () => {
  const { props, openSystemSettings } = fixture({}, true)
  render(<SettingsRow {...props} />)
  expect(screen.getByText(en['settings.blocked'])).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['settings.openSystemSettings'] }))
  expect(openSystemSettings).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => { expect(screen.queryByText(en['settings.blocked'])).toBeNull() })
})

it.each(['refused', 'rejected'] as const)('keeps the accepted value and reports a %s write', async (failure) => {
  const { props, setEnabled } = fixture()
  if (failure === 'refused') setEnabled.mockResolvedValueOnce(false)
  else setEnabled.mockRejectedValueOnce(new Error('Disconnected'))
  render(<SettingsRow {...props} />)
  fireEvent.click(screen.getByRole('switch'))
  expect((await screen.findByRole('alert')).textContent).toBe(en['settings.error'])
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
})

it('shows the default as on and disables the switch until the Host value is ready and writable', () => {
  const { props } = fixture({ status: 'loading', value: undefined, writable: false })
  render(<SettingsRow {...props} />)
  const toggle = screen.getByRole('switch')
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(toggle.hasAttribute('disabled') || toggle.getAttribute('aria-disabled') === 'true').toBe(true)
})
