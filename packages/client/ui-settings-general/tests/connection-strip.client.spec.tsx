// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ConnectionStrip } from '../src/client/ConnectionStrip.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const t = ((key: string) => (en as Record<string, string>)[key] ?? key) as never

function strip(initial: ConnectionState | undefined) {
  const reconnect = vi.fn()
  // The strip subscribes through its bound hook seat, as the slot renderer binds it.
  const connection = createSnapshotStore<ConnectionState | undefined>(initial)
  const useConnectionState = bindSnapshotSelector(connection)
  const view = render(<ConnectionStrip useConnectionState={useConnectionState} reconnect={reconnect} t={t} />)
  return {
    reconnect,
    set: (connectionState: ConnectionState | undefined) => {
      act(() => { connection.set(connectionState) })
    },
    query: () => view.container.querySelector('[data-connection-strip]'),
    button: () => view.queryByRole('button'),
    status: () => view.queryByRole('status'),
  }
}

describe('ConnectionStrip', () => {
  it('reserves no space while the connection is healthy', () => {
    const s = strip('connected')
    expect(s.query()?.children).toHaveLength(0)
    s.set(undefined)
    expect(s.query()?.children).toHaveLength(0)
  })

  it('names the outage and reconnects immediately on click', () => {
    const s = strip('disconnected')
    expect(s.button()?.getAttribute('aria-label')).toBe(en['connection.reconnect'])
    expect(s.button()?.textContent).toBe(en['connection.error'])
    fireEvent.click(s.button()!)
    expect(s.reconnect).toHaveBeenCalledOnce()
  })

  it('shows the retry attempt as restartable', () => {
    const s = strip('disconnected')
    s.set('connecting')
    expect(s.button()?.getAttribute('aria-label')).toBe(en['connection.restart'])
    expect(s.button()?.textContent).toContain(en['connection.connecting'])
    s.set('disconnected')
    expect(s.button()?.getAttribute('aria-label')).toBe(en['connection.reconnect'])
  })

  it('confirms recovery, then withdraws the strip', () => {
    vi.useFakeTimers()
    const s = strip('disconnected')
    act(() => { s.set('connected') })
    expect(s.status()?.textContent).toBe(en['connection.connected'])
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(s.status()?.className).toContain('leaving')
    act(() => { vi.advanceTimersByTime(150) })
    expect(s.status()).toBeNull()
    expect(s.query()?.children).toHaveLength(0)
  })

  it('confirms only a recovery from an outage, not a connection that never left', () => {
    const s = strip(undefined)
    s.set('connected')
    expect(s.status()).toBeNull()
    expect(s.query()?.children).toHaveLength(0)
  })
})
