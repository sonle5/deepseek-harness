// @vitest-environment jsdom
/** The folder-refusal notice renders the latest Host message, and the plugin channel keeps it current. */
import { afterEach, expect, it, vi } from 'vitest'
import { contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
import { cleanup, render } from '@testing-library/react'
import { allowAllAccess, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { FolderFailureNotice, type FolderFailureNoticeInjected } from '../src/client/FolderFailureNotice.tsx'
import { createFolderFailureStore, type FolderFailure } from '../src/client/folder-failure-store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

type NoticeProps = Parameters<typeof FolderFailureNotice>[0]
const unused = (): never => { throw new Error('This isolated notice does not consume framework hooks') }
const standard: GlobalStandardProps = {
  usePanelInfo: unused, useSessions: unused, useSessionStatus: unused, useSessionRetainInfo: unused,
  useWorkspaces: unused, useContextMenu: contextMenuHook(), useResource: unused,
  ...allowAllAccess,
}

/**
 * Mount the notice with the failure already current. React discards a component whose first render fails, so the
 * notice is committed on its first render rather than switched on afterwards.
 * @param failure - current refusal, or null for no notice.
 * @returns the rendered notice and its injected dismissal.
 */
function mount(failure: FolderFailure | null) {
  const dismissing = vi.fn()
  const injected: FolderFailureNoticeInjected = {
    hooks: { failure: { getSnapshot: () => failure, subscribe: () => () => {} } },
    dismiss: dismissing,
  }
  const useFailure = <S,>(selector: (value: FolderFailure | null) => S): S => selector(failure)
  const props: NoticeProps = {
    ...standard, ...injected, sessionId: 's-folder-failure' as SessionId, useFailure, t: makeTranslate(en),
  }
  const view = render(<FolderFailureNotice {...props} />)
  return { view, dismissing }
}

it('renders the current Host refusal as a warning', () => {
  const { view } = mount({ seq: 1, text: 'not a directory' })
  expect(view.getByRole('alert').textContent).toBe('That folder could not be used: not a directory')
})

it('renders nothing without a refusal', () => {
  const { view } = mount(null)
  expect(view.container.childElementCount).toBe(0)
})

it('reports through the plugin channel with a new sequence and clears it', () => {
  const channel = createFolderFailureStore()
  const seen = vi.fn()
  channel.source.subscribe(seen)
  expect(channel.source.getSnapshot()).toBeNull()
  channel.report('first')
  expect(channel.source.getSnapshot()).toEqual({ seq: 1, text: 'first' })
  channel.report('second')
  expect(channel.source.getSnapshot()).toEqual({ seq: 2, text: 'second' })
  channel.clear()
  expect(channel.source.getSnapshot()).toBeNull()
  channel.report('again')
  expect(channel.source.getSnapshot()).toEqual({ seq: 3, text: 'again' })
  expect(seen).toHaveBeenCalledTimes(4)
})
