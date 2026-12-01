// @vitest-environment jsdom
/** The review controller: review-state reads, action requests with their phase, rereads after each action, resets and disposal. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { changesReviewUrl } from '../src/changes.ts'
import { ChangesReviewController } from '../src/client/changes-review.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

afterEach(() => { vi.unstubAllGlobals() })

const SESSION = brandString<SessionId>('viewed')
const KEY = changesReviewUrl(SESSION, 5)
const state = {
  git: true, hasStaged: true, files: [{ stageable: true, staged: true, revertible: true, reverted: false, revertedHunks: [] }],
}

function stubFetch() {
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('ChangesReviewController', () => {
  it('reads review states, sharing a running read, and reports missing and failed reads', async () => {
    const fetcher = stubFetch()
    const review = new ChangesReviewController()
    fetcher.mockResolvedValueOnce(Response.json(state))
    await Promise.all([review.load(SESSION, 5), review.load(SESSION, 5)])
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(review.state.getSnapshot()[KEY]).toEqual(state)
    fetcher.mockResolvedValueOnce(new Response('gone', { status: 404 }))
    await review.load(SESSION, 5)
    expect(review.state.getSnapshot()[KEY]).toBe('missing')
    fetcher.mockResolvedValueOnce(new Response('boom', { status: 500 }))
    await review.load(SESSION, 5)
    expect(review.state.getSnapshot()[KEY]).toBe('error')
    fetcher.mockResolvedValueOnce(Response.json({ git: 'maybe' }))
    await review.load(SESSION, 5)
    expect(review.state.getSnapshot()[KEY]).toBe('error')
    fetcher.mockRejectedValueOnce(new Error('offline'))
    await review.load(SESSION, 5)
    expect(review.state.getSnapshot()[KEY]).toBe('error')
  })

  it('posts each action, publishes its phase, and rereads the review state after it settles', async () => {
    const fetcher = stubFetch()
    const review = new ChangesReviewController()
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method !== 'POST') return Response.json(state)
      if (url.startsWith('api/changes.commit')) return Response.json({ ok: true, commit: 'abc1234' })
      if (url.includes('hunk=')) return Response.json({ ok: false, reason: 'conflict' })
      if (url.includes('staged=0')) return Response.json({ ok: false, reason: 'failed', detail: 'locked' })
      return Response.json({ ok: true })
    })
    let running: Promise<boolean> = review.stage(SESSION, 5, 0, true)
    expect(review.actions.getSnapshot()[KEY]).toEqual({ kind: 'running', action: 'stage' })
    // A second action while one runs is dropped.
    expect(await review.revert(SESSION, 5, 0)).toBe(false)
    expect(await running).toBe(true)
    expect(fetcher).toHaveBeenNthCalledWith(1, 'api/changes.stage?sessionId=viewed&seq=5&index=0&staged=1', expect.objectContaining({ method: 'POST' }))
    expect(fetcher).toHaveBeenLastCalledWith(KEY, expect.anything())
    expect(review.actions.getSnapshot()[KEY]).toBeUndefined()
    expect(review.state.getSnapshot()[KEY]).toEqual(state)

    expect(await review.revert(SESSION, 5, 0, 1)).toBe(false)
    expect(review.actions.getSnapshot()[KEY]).toEqual({ kind: 'failed', action: 'revert', reason: 'conflict' })
    expect(await review.stage(SESSION, 5, 0, false)).toBe(false)
    expect(review.actions.getSnapshot()[KEY]).toEqual({ kind: 'failed', action: 'unstage', reason: 'failed', detail: 'locked' })
    expect(await review.revert(SESSION, 5, 0)).toBe(true)

    running = review.commit(SESSION, 5, 'Ship it')
    expect(await running).toBe(true)
    const commit = fetcher.mock.calls.find(([url]) => url.startsWith('api/changes.commit'))
    expect(commit?.[1]).toMatchObject({ method: 'POST', body: '{"message":"Ship it"}', headers: { 'content-type': 'application/json' } })
    expect(review.actions.getSnapshot()[KEY]).toEqual({ kind: 'committed', commit: 'abc1234' })
  })

  it('reports refused, malformed, and failed requests as request errors', async () => {
    const fetcher = stubFetch()
    const review = new ChangesReviewController()
    for (const answer of [
      () => Promise.resolve(new Response('no', { status: 500 })),
      () => Promise.resolve(Response.json({ ok: 'maybe' })),
      () => Promise.reject(new Error('offline')),
    ]) {
      fetcher.mockImplementationOnce(answer).mockResolvedValueOnce(Response.json(state))
      expect(await review.stage(SESSION, 5, 0, true)).toBe(false)
      expect(review.actions.getSnapshot()[KEY]).toEqual({ kind: 'failed', action: 'stage', reason: 'error' })
    }
  })

  it('forgets states and phases on reset, and publishes nothing from requests a reset or disposal abandoned', async () => {
    const fetcher = stubFetch()
    const review = new ChangesReviewController()
    let settle!: (response: Response) => void
    fetcher.mockReturnValueOnce(new Promise<Response>((resolve) => { settle = resolve }))
    const read = review.load(SESSION, 5)
    review.reset()
    settle(Response.json(state))
    await read
    expect(review.state.getSnapshot()).toEqual({})

    fetcher.mockReturnValueOnce(new Promise<Response>((resolve) => { settle = resolve }))
    const action = review.stage(SESSION, 5, 0, true)
    review.reset()
    expect(review.actions.getSnapshot()).toEqual({})
    settle(Response.json({ ok: true }))
    expect(await action).toBe(false)
    expect(review.actions.getSnapshot()).toEqual({})

    fetcher.mockReturnValueOnce(new Promise<Response>((resolve) => { settle = resolve }))
    const late = review.load(SESSION, 5)
    const disposal = review.dispose()
    settle(Response.json(state))
    await Promise.all([late, disposal])
    expect(review.state.getSnapshot()).toEqual({})
    await review.load(SESSION, 5)
    expect(await review.commit(SESSION, 5, 'x')).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
