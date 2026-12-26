// @vitest-environment jsdom
/**
 * MessageFeedbackActions rendering and gestures: the rating buttons reflect the
 * shared view with the filled glyph for a recorded rating, either unrecorded
 * rating opens the Session's dialog, clicking the recorded rating retracts it,
 * the Session's feedback is read on first interaction rather than on mount, and
 * a rejected retraction surfaces inline without losing the authoritative state.
 * A failed load belongs to the row whose own read failed: that row names the
 * reason it published and offers Retry, while every other row stays silent.
 * The notice lives until the Session loads again: Retry keeps it, pending,
 * until its read settles, and a later successful shared load retires it.
 */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  MessageFeedbackItem, MessageFeedbackRating, MessageFeedbackVersion,
} from '@deepseek-ai/dsh-message-feedback/types'
import { MessageFeedbackActions } from '../src/client/MessageFeedbackActions.tsx'
import type { MessageFeedbackActionProps } from '../src/client/slots.ts'
import type {
  MessageFeedbackActionResult, MessageFeedbackView,
} from '../src/client/controller.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const MSG = 'm-1' as MessageId
const t = makeTranslate(zh, commonZh)

function item(overrides: Partial<MessageFeedbackItem> = {}): MessageFeedbackItem {
  return {
    messageId: MSG,
    rating: 'positive',
    version: 'v1' as MessageFeedbackVersion,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

/** The props this file exercises, without the framework seats a direct render never supplies. */
type RowProps = Pick<MessageFeedbackActionProps,
  'messageId' | 'ensure' | 'current' | 'retract' | 'openDialog' | 'useFeedback' | 't'>

/** The view hook over a real store, bound the way the renderer binds it. */
function storeView(store: SnapshotStore<MessageFeedbackView>) {
  const useFeedback = (<T,>(select: (view: MessageFeedbackView) => T): T =>
    useSyncExternalStore(listener => store.subscribe(listener), () => select(store.getSnapshot()))) as never
  return useFeedback
}

/** Hand a typed props subset to the entry, which reads only these members. */
function asMessageFeedbackProps(props: RowProps) {
  return props as MessageFeedbackActionProps
}

/** Render the controls over a fixed view and recording verbs. */
function mount(options: {
  current?: MessageFeedbackItem | undefined
  /** The controller's committed item when it differs from the rendered view (a cold row). */
  committed?: MessageFeedbackItem
  ensureResult?: MessageFeedbackActionResult
  /** Successive load results; a later read keeps the last one. */
  ensureResults?: MessageFeedbackActionResult[]
  retractResult?: MessageFeedbackActionResult
  status?: MessageFeedbackView['status']
  /** The published view reason a failed load settles with. */
  loadError?: string
  /** The Session access answer for recording message feedback; allowed when omitted. */
  allowed?: boolean
} = {}) {
  const view: MessageFeedbackView = {
    status: options.status ?? 'ready',
    items: new Map(options.current === undefined ? [] : [[MSG, options.current]]),
    error: options.loadError ?? null,
  }
  // `publish` is how the Session's controller publishes a later view.
  let rerender = () => {}
  const publish = (next: Partial<MessageFeedbackView>) => { Object.assign(view, next); rerender() }
  const results = options.ensureResults === undefined ? null : [...options.ensureResults]
  // A read publishes the controller's `loading` view before it settles, as
  // `refresh()` does; `settleView` publishes the outcome the way `load()` does.
  const settleView = (result: MessageFeedbackActionResult) => {
    publish(result.ok ? { status: 'ready', error: null } : { status: 'error', error: result.view?.error ?? null })
    return result
  }
  const ensure = vi.fn(() => {
    let result: MessageFeedbackActionResult
    if (results === null) result = options.ensureResult ?? { ok: true }
    else if (results.length > 1) result = results.shift()!
    else result = results[0]!
    publish({ status: 'loading', error: null })
    return Promise.resolve().then(() => settleView(result))
  })
  const retract = vi.fn((_id: MessageId, _rating: MessageFeedbackRating) =>
    Promise.resolve<MessageFeedbackActionResult>(options.retractResult ?? { ok: true }))
  const openDialog = vi.fn((_id: MessageId, _rating: MessageFeedbackRating) => {})
  const current = vi.fn((_id: MessageId) => options.committed ?? options.current)
  const listeners = new Set<() => void>()
  const useFeedback = (<T,>(select: (v: MessageFeedbackView) => T): T =>
    useSyncExternalStore(
      (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      () => select(view),
    )) as never
  const useAccess = vi.fn((_action: string) => options.allowed ?? true)
  const props = { messageId: MSG, ensure, current, retract, openDialog, useFeedback, t } as unknown as
    Parameters<typeof MessageFeedbackActions>[0]
  const ui = render(<MessageFeedbackActions {...props} useAccess={useAccess} />)
  rerender = () => { for (const listener of listeners) listener() }
  return { ...ui, ensure, retract, openDialog, useAccess, publish }
}

describe('MessageFeedbackActions', () => {
  it('renders nothing and reads nothing while the current Peer may not record message feedback in this Session', () => {
    const ui = mount({ allowed: false })

    expect(ui.useAccess).toHaveBeenCalledWith('messageFeedback/put')
    expect(ui.queryByLabelText(zh['action.like'])).toBeNull()
    expect(ui.queryByLabelText(zh['action.dislike'])).toBeNull()
    expect(ui.ensure).not.toHaveBeenCalled()
  })

  it('renders both rating buttons unpressed with no recorded feedback', () => {
    const ui = mount()

    expect(ui.getByLabelText(zh['action.like']).getAttribute('aria-pressed')).toBe('false')
    expect(ui.getByLabelText(zh['action.dislike']).getAttribute('aria-pressed')).toBe('false')
  })

  it('marks the recorded rating pressed, fills its glyph, and offers to retract it', () => {
    const ui = mount({ current: item({ rating: 'negative' }) })

    const dislike = ui.getByLabelText(zh['action.dislikeActive'])
    expect(dislike.getAttribute('aria-pressed')).toBe('true')
    expect(dislike.hasAttribute('data-active')).toBe(true)
    expect(ui.getByLabelText(zh['action.like']).getAttribute('aria-pressed')).toBe('false')
    expect(ui.getByLabelText(zh['action.like']).hasAttribute('data-active')).toBe(false)
  })

  it('reads the Session feedback on first interaction, once', () => {
    const ui = mount()
    const like = ui.getByLabelText(zh['action.like'])

    fireEvent.pointerEnter(like)
    fireEvent.pointerEnter(like)
    fireEvent.focus(ui.getByLabelText(zh['action.dislike']))

    expect(ui.ensure).toHaveBeenCalledTimes(1)
  })

  it('does not read the Session feedback on mount', () => {
    const ui = mount()

    expect(ui.ensure).not.toHaveBeenCalled()
  })

  it('opens the dialog for a Like instead of recording it', async () => {
    const ui = mount()

    fireEvent.click(ui.getByLabelText(zh['action.like']))

    await waitFor(() => { expect(ui.openDialog).toHaveBeenCalledWith(MSG, 'positive') })
    expect(ui.retract).not.toHaveBeenCalled()
  })

  it('opens the dialog for a Like that replaces a recorded Dislike', async () => {
    const ui = mount({ current: item({ rating: 'negative' }) })

    fireEvent.click(ui.getByLabelText(zh['action.like']))

    await waitFor(() => { expect(ui.openDialog).toHaveBeenCalledWith(MSG, 'positive') })
    expect(ui.retract).not.toHaveBeenCalled()
  })

  it('retracts a recorded Like on click without the dialog', async () => {
    const ui = mount({ current: item({ rating: 'positive' }) })

    fireEvent.click(ui.getByLabelText(zh['action.likeActive']))

    await waitFor(() => { expect(ui.retract).toHaveBeenCalledWith(MSG, 'positive') })
    await waitFor(() => { expect(ui.getByLabelText(zh['action.likeActive']).hasAttribute('disabled')).toBe(false) })
    expect(ui.openDialog).not.toHaveBeenCalled()
  })

  it('opens the dialog for a Dislike instead of recording it', async () => {
    const ui = mount()

    fireEvent.click(ui.getByLabelText(zh['action.dislike']))

    await waitFor(() => { expect(ui.openDialog).toHaveBeenCalledWith(MSG, 'negative') })
    expect(ui.retract).not.toHaveBeenCalled()
  })

  it('opens the dialog for a Dislike that replaces a recorded Like', async () => {
    const ui = mount({ current: item({ rating: 'positive' }) })

    fireEvent.click(ui.getByLabelText(zh['action.dislike']))

    await waitFor(() => { expect(ui.openDialog).toHaveBeenCalledWith(MSG, 'negative') })
    expect(ui.retract).not.toHaveBeenCalled()
  })

  it('opens the dialog for a Dislike when the seeding read fails, leaving the put to decide', async () => {
    const ui = mount({
      status: 'error',
      loadError: 'this session is no longer persisted',
      ensureResults: [failedLoad(failedView('this session is no longer persisted'))],
    })

    fireEvent.click(ui.getByLabelText(zh['action.dislike']))

    await waitFor(() => { expect(ui.openDialog).toHaveBeenCalledWith(MSG, 'negative') })
    expect(ui.getByRole('button', { name: zh['error.retry'] })).toBeTruthy()
    expect(ui.retract).not.toHaveBeenCalled()
  })

  it('decides a Dislike from the committed item, so a cold row retracts a stored Dislike', async () => {
    const ui = mount({ committed: item({ rating: 'negative' }) })

    fireEvent.click(ui.getByLabelText(zh['action.dislike']))

    await waitFor(() => { expect(ui.retract).toHaveBeenCalledWith(MSG, 'negative') })
    expect(ui.openDialog).not.toHaveBeenCalled()
  })

  it('retracts a recorded Dislike on click without the dialog', async () => {
    const ui = mount({ current: item({ rating: 'negative' }) })

    fireEvent.click(ui.getByLabelText(zh['action.dislikeActive']))

    await waitFor(() => { expect(ui.retract).toHaveBeenCalledWith(MSG, 'negative') })
    expect(ui.openDialog).not.toHaveBeenCalled()
  })

  it('reports a lost retraction race with the conflict copy', async () => {
    const ui = mount({
      current: item({ rating: 'positive' }),
      retractResult: { ok: false, error: { code: 'version-conflict', message: 'feedback changed elsewhere' } },
    })

    fireEvent.click(ui.getByLabelText(zh['action.likeActive']))

    await waitFor(() => { expect(ui.getByText(zh['error.conflict'])).toBeTruthy() })
  })

  it('reports any other retraction failure with the generic copy', async () => {
    const ui = mount({
      current: item({ rating: 'positive' }),
      retractResult: { ok: false, error: { code: 'target-not-found', message: 'no such message' } },
    })

    fireEvent.click(ui.getByLabelText(zh['action.likeActive']))

    await waitFor(() => { expect(ui.getByText(zh['error.generic'])).toBeTruthy() })
  })

  it('reports a failed retraction of a recorded Dislike', async () => {
    const ui = mount({
      current: item({ rating: 'negative' }),
      retractResult: { ok: false, error: { code: 'version-conflict', message: 'feedback changed elsewhere' } },
    })

    fireEvent.click(ui.getByLabelText(zh['action.dislikeActive']))

    await waitFor(() => { expect(ui.getByText(zh['error.conflict'])).toBeTruthy() })
  })

  it('publishes no state after the row unmounts mid-flight', async () => {
    let release = (): void => {}
    const gate = new Promise<MessageFeedbackActionResult>((resolve) => {
      release = () => { resolve({ ok: false, error: { code: 'target-not-found', message: 'gone' } }) }
    })
    const recorded = item({ rating: 'positive' })
    const view: MessageFeedbackView = { status: 'ready', items: new Map([[MSG, recorded]]), error: null }
    const useFeedback = (<T,>(select: (v: MessageFeedbackView) => T): T =>
      useSyncExternalStore(() => () => {}, () => select(view))) as never
    const props = {
      messageId: MSG,
      ensure: vi.fn(() => Promise.resolve<MessageFeedbackActionResult>({ ok: true })),
      current: () => recorded,
      retract: vi.fn(() => gate),
      openDialog: vi.fn(),
      useFeedback,
      t,
    } as unknown as Parameters<typeof MessageFeedbackActions>[0]
    const ui = render(<MessageFeedbackActions {...props} useAccess={() => true} />)
    const errors: unknown[] = []
    const onError = (event: ErrorEvent): void => { errors.push(event.error) }
    window.addEventListener('error', onError)

    fireEvent.click(ui.getByLabelText(zh['action.likeActive']))
    ui.unmount()
    release()
    await gate

    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
  })

  it('publishes no state after the row unmounts before the seeding read settles', async () => {
    let release = (): void => {}
    const gate = new Promise<MessageFeedbackActionResult>((resolve) => { release = () => { resolve({ ok: true }) } })
    const view: MessageFeedbackView = { status: 'cold', items: new Map(), error: null }
    const useFeedback = (<T,>(select: (v: MessageFeedbackView) => T): T =>
      useSyncExternalStore(() => () => {}, () => select(view))) as never
    const openDialog = vi.fn()
    const props = {
      messageId: MSG,
      ensure: vi.fn(() => gate),
      current: () => undefined,
      retract: vi.fn(),
      openDialog,
      useFeedback,
      t,
    } as unknown as Parameters<typeof MessageFeedbackActions>[0]
    const ui = render(<MessageFeedbackActions {...props} useAccess={() => true} />)
    const errors: unknown[] = []
    const onError = (event: ErrorEvent): void => { errors.push(event.error) }
    window.addEventListener('error', onError)

    fireEvent.click(ui.getByLabelText(zh['action.dislike']))
    ui.unmount()
    release()
    await gate

    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
    expect(openDialog).not.toHaveBeenCalled()
  })

  it('publishes no state after the row unmounts mid-retraction', async () => {
    let release = (): void => {}
    const gate = new Promise<MessageFeedbackActionResult>((resolve) => {
      release = () => { resolve({ ok: false, error: { code: 'target-not-found', message: 'gone' } }) }
    })
    const view: MessageFeedbackView = {
      status: 'ready', items: new Map([[MSG, item({ rating: 'negative' })]]), error: null,
    }
    const useFeedback = (<T,>(select: (v: MessageFeedbackView) => T): T =>
      useSyncExternalStore(() => () => {}, () => select(view))) as never
    const props = {
      messageId: MSG,
      ensure: vi.fn(() => Promise.resolve<MessageFeedbackActionResult>({ ok: true })),
      current: () => item({ rating: 'negative' }),
      retract: vi.fn(() => gate),
      openDialog: vi.fn(),
      useFeedback,
      t,
    } as unknown as Parameters<typeof MessageFeedbackActions>[0]
    const ui = render(<MessageFeedbackActions {...props} useAccess={() => true} />)
    const errors: unknown[] = []
    const onError = (event: ErrorEvent): void => { errors.push(event.error) }
    window.addEventListener('error', onError)

    fireEvent.click(ui.getByLabelText(zh['action.dislikeActive']))
    // The retraction starts only after the seeding read settles; unmount
    // while that retraction is in flight.
    await waitFor(() => { expect(props.retract).toHaveBeenCalledWith(MSG, 'negative') })
    ui.unmount()
    release()
    await gate

    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
  })

  it('paints nothing for a failed Session load no one in this row asked for', () => {
    const ui = mount({ status: 'error', loadError: 'socket closed' })

    expect(ui.queryByText(zh['error.load'])).toBeNull()
    expect(ui.queryByText(zh['error.loadReason'].replace('{reason}', 'socket closed'))).toBeNull()
    expect(ui.queryByRole('button', { name: zh['error.retry'] })).toBeNull()
  })

  it('surfaces a failed load this row triggered, with the reason it published', async () => {
    const ui = mount({ status: 'error', ensureResults: [failedLoad(failedView('socket closed'))] })

    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))

    await waitFor(() => {
      expect(ui.getByText(zh['error.loadReason'].replace('{reason}', 'socket closed'))).toBeTruthy()
    })
  })

  it('paints no notice when the first read fails without carrying a view', async () => {
    // A rejected result may omit the published view; the row then has no
    // failed view to report, so neither the notice nor Retry is painted.
    const ui = mount({ ensureResults: [{ ok: false, error: { code: 'gateway/internal', message: 'socket closed' } }] })

    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))

    await waitFor(() => { expect(ui.ensure).toHaveBeenCalledTimes(1) })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(ui.queryByText(zh['error.load'])).toBeNull()
    expect(ui.queryByRole('button', { name: zh['error.retry'] })).toBeNull()
  })

  it('falls back to the plain load copy when the failed load published no reason', async () => {
    const ui = mount({ status: 'error', ensureResults: [failedLoad(failedView(''))] })

    fireEvent.focus(ui.getByLabelText(zh['action.dislike']))

    await waitFor(() => { expect(ui.getByText(zh['error.load'])).toBeTruthy() })
  })

  it('drops the notice when a retry fails without carrying a view', async () => {
    // The first read fails with a view, so Retry appears; the retry's rejection
    // omits the view, so there is no failed view left to report.
    const ui = mount({
      status: 'error',
      ensureResults: [
        failedLoad(failedView('socket closed')),
        { ok: false, error: { code: 'gateway/internal', message: 'socket closed' } },
      ],
    })
    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))
    await waitFor(() => { expect(ui.getByRole('button', { name: zh['error.retry'] })).toBeTruthy() })

    fireEvent.click(ui.getByRole('button', { name: zh['error.retry'] }))

    await waitFor(() => { expect(ui.ensure).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(ui.queryByRole('button', { name: zh['error.retry'] })).toBeNull() })
    expect(ui.queryByText(zh['error.loadReason'].replace('{reason}', 'socket closed'))).toBeNull()
  })

  it('keeps the notice and its focused Retry through the loading view until the read settles, then clears it', async () => {
    // The controller's refresh() publishes `loading` before the read, so the
    // notice must survive that view, not only the failure that precedes and
    // follows it. The view here is a real store, as the controller's is.
    const store = createSnapshotStore<MessageFeedbackView>({
      status: 'cold', items: new Map(), error: null,
    })
    const reason = zh['error.loadReason'].replace('{reason}', 'socket closed')
    let releaseRetry = (): void => {}
    const retryGate = new Promise<MessageFeedbackActionResult>((resolve) => { releaseRetry = () => { resolve({ ok: true }) } })
    // The read publishes `loading` before it settles, then the outcome: the
    // first read fails, and the Retry it enables follows `retryGate`.
    let reads = 0
    const read = () => {
      store.set({ status: 'loading', items: new Map(), error: null })
      reads += 1
      if (reads === 1) {
        store.set({ status: 'error', items: new Map(), error: 'socket closed' })
        return Promise.resolve(failedLoad(failedView('socket closed')))
      }
      return retryGate.then((result) => {
        store.set({ status: 'ready', items: new Map(), error: null })
        return result
      })
    }
    const useFeedback = storeView(store)
    const props = asMessageFeedbackProps({
      messageId: MSG,
      ensure: vi.fn(() => read()),
      current: () => undefined,
      retract: vi.fn(),
      openDialog: vi.fn(),
      useFeedback,
      t,
    } satisfies RowProps)
    const ui = render(<MessageFeedbackActions {...props} useAccess={() => true} />)
    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))
    await waitFor(() => { expect(ui.getByText(reason)).toBeTruthy() })

    const retry = ui.getByRole('button', { name: zh['error.retry'] })
    act(() => { retry.focus() })
    act(() => { fireEvent.click(retry) })

    // refresh() published `loading`: the notice and the control that started
    // it stay mounted, disabled and focused, instead of unmounting.
    const pending = ui.getByRole('button', { name: zh['error.retrying'] })
    expect(pending.hasAttribute('disabled')).toBe(true)
    expect(document.activeElement).toBe(pending)
    expect(ui.getByText(reason)).toBeTruthy()

    releaseRetry()
    await waitFor(() => { expect(ui.queryByText(reason)).toBeNull() })
  })

  it('keeps the notice when the retried load fails again', async () => {
    const ui = mount({
      status: 'error',
      ensureResults: [failedLoad(failedView('socket closed')), failedLoad(failedView('offline'))],
    })
    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))
    await waitFor(() => { expect(ui.getByRole('button', { name: zh['error.retry'] })).toBeTruthy() })

    fireEvent.click(ui.getByRole('button', { name: zh['error.retry'] }))

    await waitFor(() => {
      expect(ui.getByText(zh['error.loadReason'].replace('{reason}', 'offline'))).toBeTruthy()
    })
    expect(ui.getByRole('button', { name: zh['error.retry'] }).hasAttribute('disabled')).toBe(false)
  })

  it('retires the notice when a later shared load succeeds', async () => {
    // Another row's retry, a reconnect resync, or the dialog's rate seed
    // publishes a ready view; this row must stop painting its old failure.
    const ui = mount({ status: 'error', ensureResults: [failedLoad(failedView('socket closed'))] })
    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))
    await waitFor(() => { expect(ui.getByRole('button', { name: zh['error.retry'] })).toBeTruthy() })

    act(() => {
      ui.publish({ status: 'ready', items: new Map([[MSG, item({ rating: 'positive' })]]), error: null })
    })

    expect(ui.queryByText(zh['error.loadReason'].replace('{reason}', 'socket closed'))).toBeNull()
    expect(ui.queryByRole('button', { name: zh['error.retry'] })).toBeNull()
    expect(ui.getByLabelText(zh['action.likeActive']).getAttribute('aria-pressed')).toBe('true')
  })

  it('bounds a long published reason to one short line', async () => {
    const long = `socket closed ${'x'.repeat(400)}\nsecond line`
    const ui = mount({ status: 'error', ensureResults: [failedLoad(failedView(long))] })
    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))

    const reason = await waitFor(() => {
      const node = ui.getByRole('status')
      expect(node.textContent).toContain('…')
      return node.textContent ?? ''
    })
    expect(reason.length).toBeLessThan(160)
    expect(reason).not.toContain('\n')
    expect(reason.endsWith('…')).toBe(true)
  })

  it('keeps the notice when the retry settles after the row unmounts', async () => {
    let releaseRetry = (): void => {}
    const retryGate = new Promise<MessageFeedbackActionResult>((resolve) => {
      releaseRetry = () => { resolve(failedLoad(failedView('offline'))) }
    })
    const ensure = vi.fn()
      .mockResolvedValueOnce(failedLoad(failedView('socket closed')))
      .mockReturnValueOnce(retryGate)
    const store = createSnapshotStore<MessageFeedbackView>({
      status: 'error', items: new Map(), error: 'socket closed',
    })
    const useFeedback = storeView(store)
    const props = asMessageFeedbackProps({
      messageId: MSG,
      ensure,
      current: () => undefined,
      retract: vi.fn(),
      openDialog: vi.fn(),
      useFeedback,
      t,
    } satisfies RowProps)
    const ui = render(<MessageFeedbackActions {...props} useAccess={() => true} />)
    const errors: unknown[] = []
    const onError = (event: ErrorEvent): void => { errors.push(event.error) }
    window.addEventListener('error', onError)

    fireEvent.pointerEnter(ui.getByLabelText(zh['action.like']))
    await waitFor(() => { expect(ui.getByRole('button', { name: zh['error.retry'] })).toBeTruthy() })
    fireEvent.click(ui.getByRole('button', { name: zh['error.retry'] }))
    ui.unmount()
    releaseRetry()
    await retryGate

    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
  })

  it('surfaces a rejected retraction even while the read failed', async () => {
    const ui = mount({
      current: item({ rating: 'positive' }),
      status: 'error',
      ensureResults: [failedLoad(failedView('socket closed'))],
      retractResult: { ok: false, error: { code: 'target-not-found', message: 'gone' } },
    })
    fireEvent.click(ui.getByLabelText(zh['action.likeActive']))

    await waitFor(() => { expect(ui.getByText(zh['error.generic'])).toBeTruthy() })
    expect(ui.queryByText(zh['error.loadReason'].replace('{reason}', 'socket closed'))).toBeNull()
    expect(ui.queryByRole('button', { name: zh['error.retry'] })).toBeNull()
  })
})

/** A rejected load result carrying the view the controller published. */
function failedView(error: string): MessageFeedbackView {
  return { status: 'error', items: new Map(), error }
}

/** The rejected load branch for one published reason. */
function failedLoad(view: MessageFeedbackView): MessageFeedbackActionResult {
  return { ok: false, error: { code: 'gateway/internal', message: view.error ?? '' }, view }
}
