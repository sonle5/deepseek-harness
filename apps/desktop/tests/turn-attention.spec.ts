import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopTurnAttention, parseTurnAttentionNotice, type TurnAttentionWindow } from '../src/turn-attention.ts'
import { resolveDesktopLocale } from '../src/locale.ts'

const native = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const notices: Notice[] = []
  class Notice extends EventEmitter {
    static isSupported = vi.fn(() => true)
    show = vi.fn()
    close = vi.fn()
    constructor(readonly options: unknown) { super(); notices.push(this) }
  }
  return { notices, Notice, app: { setBadgeCount: vi.fn(() => true) }, shell: { openExternal: vi.fn(async () => {}) } }
})
vi.mock('electron', () => ({ Notification: native.Notice, app: native.app, shell: native.shell }))
afterEach(() => { native.notices.length = 0; vi.clearAllMocks(); native.Notice.isSupported.mockReturnValue(true) })

const sessionA = brandString<SessionId>('session-a')
const sessionB = brandString<SessionId>('session-b')

function setup(locale = 'en', platform: NodeJS.Platform = 'darwin') {
  const calls: string[] = []
  const state = { focused: false, minimized: false, destroyed: false }
  const window = {
    isDestroyed: () => state.destroyed,
    isFocused: () => state.focused,
    isMinimized: () => state.minimized,
    restore: vi.fn(() => { calls.push('restore') }),
    show: vi.fn(() => { calls.push('show') }),
    focus: vi.fn(() => { calls.push('focus') }),
  } satisfies TurnAttentionWindow
  let current: TurnAttentionWindow | undefined = window
  const open = vi.fn((sessionId: SessionId) => { calls.push(`open:${sessionId}`) })
  const blockedChanged = vi.fn()
  const attention = new DesktopTurnAttention({
    locale: () => resolveDesktopLocale(locale), window: () => current, open, blockedChanged, platform,
  })
  return { attention, window, state, open, calls, blockedChanged, drop: () => { current = undefined } }
}

it('notifies each kind with localized copy, using the Session title as the body', () => {
  const f = setup()
  expect(f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'Refactor parser' })).toBe(true)
  expect(f.attention.notify({ kind: 'failed', sessionId: sessionB, title: '' })).toBe(true)
  expect(native.notices.map(notice => notice.options)).toEqual([
    { title: 'Task finished', body: 'Refactor parser' },
    { title: 'Task failed', body: 'A task ended with an error.' },
  ])
  expect(native.notices.every(notice => notice.show.mock.calls.length === 1)).toBe(true)
  const zh = setup('zh')
  zh.attention.notify({ kind: 'approval', sessionId: sessionA, title: '' })
  expect(native.notices.at(-1)!.options).toEqual({ title: '需要审批', body: '有任务正在等待你的审批。' })
  zh.attention.notify({ kind: 'completed', sessionId: sessionB, title: '' })
  expect(native.notices.at(-1)!.options).toEqual({ title: '任务已完成', body: '有任务已完成。' })
})

it('shows nothing while the window is focused, missing, destroyed or notifications are unsupported', () => {
  const f = setup()
  const notice = { kind: 'completed', sessionId: sessionA, title: 'x' } as const
  f.state.focused = true
  expect(f.attention.notify(notice)).toBe(false)
  f.state.focused = false
  f.state.destroyed = true
  expect(f.attention.notify(notice)).toBe(false)
  f.state.destroyed = false
  native.Notice.isSupported.mockReturnValueOnce(false)
  expect(f.attention.notify(notice)).toBe(false)
  f.drop()
  expect(f.attention.notify(notice)).toBe(false)
  expect(native.notices).toHaveLength(0)
})

it('focuses the window before opening the clicked Session, restoring a minimized window', () => {
  const f = setup()
  f.state.minimized = true
  f.attention.notify({ kind: 'approval', sessionId: sessionA, title: 'Deploy' })
  native.notices[0]!.emit('click')
  expect(f.calls).toEqual(['restore', 'show', 'focus', 'open:session-a'])
  native.notices[0]!.emit('click')
  expect(f.open).toHaveBeenCalledOnce()
})

it('replaces an earlier notification of the same Session and ignores its later click', () => {
  const f = setup()
  f.attention.notify({ kind: 'approval', sessionId: sessionA, title: 'Deploy' })
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'Deploy' })
  const [first, second] = native.notices
  expect(first!.close).toHaveBeenCalledOnce()
  first!.emit('click')
  expect(f.open).not.toHaveBeenCalled()
  second!.emit('click')
  expect(f.open).toHaveBeenCalledExactlyOnceWith(sessionA)
})

it('forgets closed or failed notifications and skips a click after the window is gone', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const f = setup()
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })
  f.attention.notify({ kind: 'completed', sessionId: sessionB, title: 'b' })
  native.notices[0]!.emit('close')
  native.notices[1]!.emit('failed', {}, 'denied')
  f.attention.dispose()
  expect(native.notices.map(notice => notice.close.mock.calls.length)).toEqual([0, 0])
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })
  f.drop()
  native.notices[2]!.emit('click')
  expect(f.open).not.toHaveBeenCalled()
  expect(f.window.show).not.toHaveBeenCalled()
})

it('sets the badge, clears it on dispose and contains native failures', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const f = setup()
  f.attention.setBadge(3)
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })
  native.notices[0]!.close.mockImplementationOnce(() => { throw new Error('gone') })
  f.attention.dispose()
  expect(native.app.setBadgeCount.mock.calls).toEqual([[3], [0]])
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  native.app.setBadgeCount.mockImplementationOnce(() => { throw new Error('no dock') })
  f.attention.setBadge(1)
  native.Notice.isSupported.mockImplementationOnce(() => { throw new Error('no service') })
  expect(f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })).toBe(false)
  expect(warn).toHaveBeenCalledTimes(3)
  warn.mockRestore()
})

it('reports a system refusal once, as a blocked state that a later shown notification clears', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const f = setup()
  expect(f.attention.blocked).toBe(false)
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })
  f.attention.notify({ kind: 'failed', sessionId: sessionB, title: 'b' })
  native.notices[0]!.emit('failed', {}, 'UNErrorDomain error 1')
  native.notices[1]!.emit('failed', {}, 'UNErrorDomain error 1')
  expect(f.attention.blocked).toBe(true)
  expect(f.blockedChanged.mock.calls).toEqual([[true]])
  expect(warn).toHaveBeenCalledExactlyOnceWith('desktop notifications: the system refused a notification', 'UNErrorDomain error 1')
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })
  native.notices[2]!.emit('show', {})
  native.notices[2]!.emit('show', {})
  expect(f.attention.blocked).toBe(false)
  expect(f.blockedChanged.mock.calls).toEqual([[true], [false]])
  warn.mockRestore()
})

it('reports a refusal as blocked only where a settings page can remedy it', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const f = setup('en', 'linux')
  f.attention.notify({ kind: 'completed', sessionId: sessionA, title: 'a' })
  native.notices[0]!.emit('failed', {}, 'no service')
  expect(f.attention.blocked).toBe(false)
  expect(f.blockedChanged).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledOnce()
  native.notices[0]!.emit('failed', {}, 'no service')
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
})

it('opens the notification settings page of macOS and Windows only', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await setup('en', 'darwin').attention.openSettings()).toBe(true)
  expect(await setup('en', 'win32').attention.openSettings()).toBe(true)
  expect(native.shell.openExternal.mock.calls).toEqual([
    ['x-apple.systempreferences:com.apple.preference.notifications'], ['ms-settings:notifications'],
  ])
  expect(await setup('en', 'linux').attention.openSettings()).toBe(false)
  expect(native.shell.openExternal).toHaveBeenCalledTimes(2)
  native.shell.openExternal.mockRejectedValueOnce(new Error('no handler'))
  expect(await setup('en', 'darwin').attention.openSettings()).toBe(false)
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
})

it('accepts only well-formed notices from the renderer and bounds the title', () => {
  expect(parseTurnAttentionNotice({ kind: 'failed', sessionId: 'session-a', title: 'x'.repeat(300) }))
    .toEqual({ kind: 'failed', sessionId: 'session-a', title: 'x'.repeat(200) })
  for (const value of [null, 'text', { kind: 'other', sessionId: 's', title: '' }, { kind: 'completed', sessionId: '', title: '' },
    { kind: 'completed', sessionId: 1, title: '' }, { kind: 'approval', sessionId: 's', title: 1 }]) {
    expect(parseTurnAttentionNotice(value)).toBeUndefined()
  }
})
