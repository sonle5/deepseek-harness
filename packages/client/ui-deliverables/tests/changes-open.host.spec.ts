/** The change summary route and the changed-file and common-folder native opens over the Host-served summaries. */
import { mkdtemp, rm, writeFile, mkdir, realpath, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { WorkspaceFiles } from '@deepseek-ai/dsh-api-workspace-files'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import type { SessionEventReadRequest } from '@deepseek-ai/dsh-session-query'
import type {
  WorkspaceActionResult, WorkspaceChangedFile, WorkspaceChangesSummary, WorkspaceFileDiff, WorkspaceReviewState,
} from '@deepseek-ai/dsh-workspace-changes/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as deliverables from '../src/index.ts'
import {
  changedFileUrl, changesCommitUrl, changesDiffUrl, changesReviewUrl, changesRevertUrl, changesStageUrl, changesSummaryUrl,
  CHANGES_DIFF_PATH, CHANGES_OPEN_PATH, CHANGED_FILES_PATH, isChangedFile, isChangesActionResult, isChangesDiff,
  isChangesEvent, isChangesReviewState, isChangesSummary,
} from '../src/changes.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

const changed = (path: string, display = path): WorkspaceChangedFile => ({ path, display, added: 1, deleted: 0 })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-changes-open-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'workspace')
  await mkdir(join(cwd, 'src', 'lib'), { recursive: true })
  await writeFile(join(cwd, 'src', 'lib', 'a.ts'), 'a')
  await writeFile(join(cwd, 'src', 'b.ts'), 'b')
  const outside = join(root, 'outside.txt')
  await writeFile(outside, 'outside')
  const data: WorkspaceChangesSummary = {
    turn: 1, cwd, total: 3, added: 3, deleted: 0, snapshot: { before: 'a'.repeat(40), after: 'b'.repeat(40) },
    files: [changed('src/lib/a.ts'), changed('src/b.ts'), changed(outside, '~/outside.txt')],
  }
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalFileSystem, { cwd })
  ctx.provide('sandboxPolicy', { workspaceRoot: cwd } as never)
  await ctx.plugin({
    inject: ['fs', 'sandboxPolicy'],
    apply: (scope) => {
      new WorkspaceFiles(scope, {
        maxBytes: 1024,
        maxFileBytes: 1024,
        maxLines: 100,
        maxEntries: 100,
        search: { maxResults: 100, maxEntries: 1000, graceMs: 3000, timeoutMs: 30000, stderrMaxBytes: 65536 },
      })
    },
  })
  const readEvent = vi.fn(async (_request: SessionEventReadRequest) => {
    throw new SessionQueryError('missing', 'SESSION_QUERY_EVENT_NOT_FOUND')
  })
  ctx.provide('sessionQuery', { readEvent } as never)
  const summary = vi.fn(async (sessionId: SessionId, seq: number) => sessionId === 'owner' && seq === 9 ? data : undefined)
  const comparison: WorkspaceFileDiff = {
    kind: 'text', path: 'src/lib/a.ts', display: 'src/lib/a.ts', before: true, after: true, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
  }
  const diff = vi.fn(async (sessionId: SessionId, seq: number, index: number, _signal: AbortSignal) =>
    sessionId === 'owner' && seq === 9 && index === 0 ? comparison : undefined)
  const owned = (sessionId: SessionId, seq: number): boolean => sessionId === 'owner' && seq === 9
  const review: WorkspaceReviewState = {
    git: true, hasStaged: false, files: [{ stageable: true, staged: false, revertible: true, reverted: false, revertedHunks: [] }],
  }
  const reviewState = vi.fn(async (sessionId: SessionId, seq: number, _signal: AbortSignal) => owned(sessionId, seq) ? review : undefined)
  const done: WorkspaceActionResult = { ok: true }
  const revert = vi.fn(async (sessionId: SessionId, seq: number, index: number, _hunk: number | undefined, _signal: AbortSignal) =>
    owned(sessionId, seq) && index === 0 ? done : undefined)
  const stage = vi.fn(async (sessionId: SessionId, seq: number, index: number, _staged: boolean, _signal: AbortSignal) =>
    owned(sessionId, seq) && index === 0 ? done : undefined)
  const commit = vi.fn(async (
    sessionId: SessionId, seq: number, _message: string, _signal: AbortSignal,
  ): Promise<WorkspaceActionResult | undefined> =>
    owned(sessionId, seq) ? { ok: true, commit: 'abc1234' } : undefined)
  ctx.provide('workspaceChanges', { summary, diff, reviewState, revert, stage, commit })
  const opener = vi.fn(async (_request: { path: string; action?: 'reveal' }, _signal: AbortSignal) => ({ opened: true as const }))
  const applications = vi.fn(async () => [{ id: 'player', name: 'Player', default: true, icon: null }])
  ctx.provide('sessionController', { workspacePathApplications: applications, openWorkspacePath: opener, workspaceDesktop: () => ({ name: 'desktop', available: true, fileManager: 'finder' }) } as never)
  new ConnectionAuthentication(ctx)
  const connection = new HostConnectionService(ctx, [])
  await ctx.plugin(deliverables)
  const handler = connection.createSharedFetchHandler('/api')
  const open = (query = '?sessionId=owner&seq=9&index=0') => handler.fetch(new Request(`http://localhost${CHANGES_OPEN_PATH}${query}`, { method: 'POST' }), connection.browserPeer)
  const read = (query = '?sessionId=owner&seq=9') => handler.fetch(new Request(`http://localhost${CHANGED_FILES_PATH}${query}`), connection.browserPeer)
  const compare = (query = '?sessionId=owner&seq=9&index=0') => handler.fetch(new Request(`http://localhost${CHANGES_DIFF_PATH}${query}`), connection.browserPeer)
  const post = (url: string, body?: string) => handler.fetch(new Request(`http://localhost/${url}`, {
    method: 'POST', ...body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } },
  }), connection.browserPeer)
  return {
    browserPeer: connection.browserPeer, handler, applications, root, cwd, ctx, data, readEvent, open, read, compare, comparison, diff,
    opener, outside, summary, review, reviewState, revert, stage, commit, post,
  }
}

describe('change summary route', () => {
  it('serves the Host-held summary with the directory its paths are relative to, and 404 once it is gone', async () => {
    const { read, data, summary, cwd } = await fixture()
    expect(changesSummaryUrl(brandString<SessionId>('owner'), 9)).toBe('api/changes.summary?sessionId=owner&seq=9')
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    // The snapshot ids stay on the Host.
    expect(await response.json()).toEqual({ turn: 1, cwd, total: 3, added: 3, deleted: 0, files: data.files })
    expect((await read('?sessionId=owner&seq=8')).status).toBe(404)
    expect((await read('?sessionId=other&seq=9')).status).toBe(404)
    for (const bad of ['', '?seq=9', '?sessionId=owner', '?sessionId=owner&seq=x', '?sessionId=owner&seq=1.5']) {
      expect((await read(bad)).status).toBe(400)
    }
    expect(summary).toHaveBeenCalledTimes(3)
  })
})

describe('change comparison route', () => {
  it('serves the Host-computed comparison, 404 once it is gone, and 500 when the read fails', async () => {
    const { compare, comparison, diff } = await fixture()
    expect(changesDiffUrl(brandString<SessionId>('owner'), 9, 0)).toBe('api/changes.diff?sessionId=owner&seq=9&index=0')
    const response = await compare()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(comparison)
    expect(diff).toHaveBeenLastCalledWith('owner', 9, 0, expect.any(AbortSignal))
    expect((await compare('?sessionId=owner&seq=9&index=1')).status).toBe(404)
    expect((await compare('?sessionId=owner&seq=8&index=0')).status).toBe(404)
    expect((await compare('?sessionId=other&seq=9&index=0')).status).toBe(404)
    for (const bad of ['', '?seq=9&index=0', '?sessionId=owner&seq=9', '?sessionId=owner&seq=9&index=-1', '?sessionId=owner&seq=x&index=0']) {
      expect((await compare(bad)).status).toBe(400)
    }
    diff.mockRejectedValueOnce(new Error('/private/objects'))
    const failed = await compare()
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain('/private/objects')
  })

  it('validates served comparisons', () => {
    const text = { kind: 'text', path: 'a', display: 'a', before: true, after: false, coarse: true, hunks: [] }
    expect(isChangesDiff(text)).toBe(true)
    expect(isChangesDiff({ ...text, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: ['-x', ' y', '+z'] }] })).toBe(true)
    expect(isChangesDiff({ kind: 'binary', path: 'a', display: 'a' })).toBe(true)
    expect(isChangesDiff({ kind: 'oversized', path: 'a', display: 'a' })).toBe(true)
    expect(isChangesDiff({ kind: 'other', path: 'a', display: 'a' })).toBe(false)
    expect(isChangesDiff({ kind: 'binary', path: '', display: 'a' })).toBe(false)
    expect(isChangesDiff({ ...text, before: 'yes' })).toBe(false)
    expect(isChangesDiff({ ...text, hunks: [{ oldStart: -1, oldLines: 1, newStart: 1, newLines: 0, lines: [] }] })).toBe(false)
    expect(isChangesDiff({ ...text, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: ['x'] }] })).toBe(false)
    expect(isChangesDiff({ ...text, hunks: [null] })).toBe(false)
    expect(isChangesDiff(null)).toBe(false)
  })
})

describe('review routes', () => {
  const owner = brandString<SessionId>('owner')

  it('serves the review state, 404 once the summary is gone, and 500 when git fails', async () => {
    const { handler, browserPeer, review, reviewState } = await fixture()
    const get = (url: string) => handler.fetch(new Request(`http://localhost/${url}`), browserPeer)
    expect(changesReviewUrl(owner, 9)).toBe('api/changes.review?sessionId=owner&seq=9')
    const response = await get(changesReviewUrl(owner, 9))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(review)
    expect((await get(changesReviewUrl(owner, 8))).status).toBe(404)
    expect((await get('api/changes.review?sessionId=owner')).status).toBe(400)
    reviewState.mockRejectedValueOnce(new Error('git diff --cached failed: /private'))
    const failed = await get(changesReviewUrl(owner, 9))
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain('/private')
  })

  it('reverts, stages, and commits through the service with validated coordinates', async () => {
    const { post, revert, stage, commit } = await fixture()
    expect(changesRevertUrl(owner, 9, 0)).toBe('api/changes.revert?sessionId=owner&seq=9&index=0')
    expect(changesRevertUrl(owner, 9, 0, 2)).toBe('api/changes.revert?sessionId=owner&seq=9&index=0&hunk=2')
    expect(await (await post(changesRevertUrl(owner, 9, 0))).json()).toEqual({ ok: true })
    expect(revert).toHaveBeenLastCalledWith('owner', 9, 0, undefined, expect.any(AbortSignal))
    expect(await (await post(changesRevertUrl(owner, 9, 0, 2))).json()).toEqual({ ok: true })
    expect(revert).toHaveBeenLastCalledWith('owner', 9, 0, 2, expect.any(AbortSignal))
    expect((await post('api/changes.revert?sessionId=owner&seq=9&index=0&hunk=x')).status).toBe(400)
    expect((await post('api/changes.revert?sessionId=owner&seq=9')).status).toBe(400)
    expect((await post(changesRevertUrl(owner, 9, 1))).status).toBe(404)

    expect(changesStageUrl(owner, 9, 0, false)).toBe('api/changes.stage?sessionId=owner&seq=9&index=0&staged=0')
    expect(await (await post(changesStageUrl(owner, 9, 0, true))).json()).toEqual({ ok: true })
    expect(stage).toHaveBeenLastCalledWith('owner', 9, 0, true, expect.any(AbortSignal))
    await post(changesStageUrl(owner, 9, 0, false))
    expect(stage).toHaveBeenLastCalledWith('owner', 9, 0, false, expect.any(AbortSignal))
    expect((await post('api/changes.stage?sessionId=owner&seq=9&index=0')).status).toBe(400)
    expect((await post('api/changes.stage?sessionId=owner&index=0&staged=1')).status).toBe(400)

    expect(changesCommitUrl(owner, 9)).toBe('api/changes.commit?sessionId=owner&seq=9')
    const committed = await post(changesCommitUrl(owner, 9), JSON.stringify({ message: 'Ship it' }))
    expect(committed.headers.get('cache-control')).toBe('no-store')
    expect(await committed.json()).toEqual({ ok: true, commit: 'abc1234' })
    expect(commit).toHaveBeenLastCalledWith('owner', 9, 'Ship it', expect.any(AbortSignal))
    for (const body of [undefined, 'not json', 'null', '{}', '{"message":1}']) {
      expect((await post(changesCommitUrl(owner, 9), body)).status).toBe(400)
    }
    expect((await post('api/changes.commit?seq=9', '{"message":"x"}')).status).toBe(400)
    expect((await post(changesCommitUrl(owner, 8), '{"message":"x"}')).status).toBe(404)
    commit.mockRejectedValueOnce(new Error('boom'))
    expect((await post(changesCommitUrl(owner, 9), '{"message":"x"}')).status).toBe(500)
  })

  it('validates served review states and action results', () => {
    const file = { stageable: true, staged: false, revertible: true, reverted: false, revertedHunks: [0, 2] }
    expect(isChangesReviewState({ git: false })).toBe(true)
    expect(isChangesReviewState({ git: true, hasStaged: true, files: [file] })).toBe(true)
    expect(isChangesReviewState({ git: true, hasStaged: 'no', files: [] })).toBe(false)
    expect(isChangesReviewState({ git: true, hasStaged: true, files: [{ ...file, staged: 1 }] })).toBe(false)
    expect(isChangesReviewState({ git: true, hasStaged: true, files: [{ ...file, revertedHunks: [-1] }] })).toBe(false)
    expect(isChangesReviewState({ git: true, hasStaged: true, files: [{ ...file, revertedHunks: 'x' }] })).toBe(false)
    expect(isChangesReviewState({ git: true, hasStaged: true, files: [null] })).toBe(false)
    expect(isChangesReviewState({ git: 'yes' })).toBe(false)
    expect(isChangesReviewState(null)).toBe(false)
    expect(isChangesActionResult({ ok: true })).toBe(true)
    expect(isChangesActionResult({ ok: true, commit: 'abc' })).toBe(true)
    expect(isChangesActionResult({ ok: true, commit: 1 })).toBe(false)
    expect(isChangesActionResult({ ok: false, reason: 'conflict' })).toBe(true)
    expect(isChangesActionResult({ ok: false, reason: 'failed', detail: 'x' })).toBe(true)
    expect(isChangesActionResult({ ok: false, reason: 'failed', detail: 1 })).toBe(false)
    expect(isChangesActionResult({ ok: false, reason: 'other' })).toBe(false)
    expect(isChangesActionResult({ ok: 'maybe' })).toBe(false)
    expect(isChangesActionResult(null)).toBe(false)
  })
})

describe('changed files native open route', () => {
  it('opens a listed file inside or outside the workspace with its verified Host path', async () => {
    const { cwd, open, opener, outside } = await fixture()
    expect(changedFileUrl(brandString<SessionId>('owner'), 9, 0)).toBe('api/changes.open?sessionId=owner&seq=9&index=0')
    const response = await open()
    expect(response.status).toBe(204)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(opener).toHaveBeenLastCalledWith({ path: await realpath(join(cwd, 'src', 'lib', 'a.ts')) }, expect.any(AbortSignal))
    expect((await open('?sessionId=owner&seq=9&index=2')).status).toBe(204)
    expect(opener.mock.lastCall?.[0].path).toBe(await realpath(outside))
  })

  it.each(['', '?seq=9', '?sessionId=owner', '?sessionId=owner&seq=9', '?sessionId=owner&seq=9&index=-1', '?sessionId=owner&seq=9&index=1.5', '?sessionId=owner&seq=x'])(
    'rejects invalid coordinates before reading: %s', async (query) => {
      const { open, readEvent } = await fixture()
      expect((await open(query)).status).toBe(400)
      expect(readEvent).not.toHaveBeenCalled()
    })

  it('refuses unrelated Sessions, forgotten summaries, unknown indices, and missing files', async () => {
    const { open, readEvent, opener, cwd } = await fixture()
    expect((await open('?sessionId=other&seq=9&index=0')).status).toBe(404)
    expect((await open('?sessionId=owner&seq=8&index=0')).status).toBe(404)
    expect((await open('?sessionId=owner&seq=9&index=5')).status).toBe(404)
    expect(readEvent).not.toHaveBeenCalled()
    await unlink(join(cwd, 'src', 'lib', 'a.ts'))
    expect((await open()).status).toBe(404)
    expect(opener).not.toHaveBeenCalled()
  })

  it('refuses opening without a desktop or a verified Host mapping and reports launcher failures', async () => {
    const { ctx, open, opener } = await fixture()
    const desktop = vi.spyOn(ctx.sessionController, 'workspaceDesktop').mockReturnValue({ name: 'desktop', available: false, fileManager: null })
    expect((await open()).status).toBe(409)
    desktop.mockRestore()
    const mapping = vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
    expect((await open()).status).toBe(422)
    mapping.mockRestore()
    opener.mockRejectedValueOnce(new Error('/private/host/path'))
    const failed = await open()
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain('/private/host/path')
    expect((await open()).status).toBe(204)
  })

  it('validates served summaries and logged announcements', () => {
    expect(isChangedFile({ path: 'a', display: 'a', added: 1, deleted: 2, binary: true })).toBe(true)
    expect(isChangedFile({ path: 'a', display: 'a', added: 1, deleted: 2, binary: false })).toBe(false)
    expect(isChangedFile({ path: 'a', display: 'a', added: 0, deleted: 0, oversized: true })).toBe(true)
    expect(isChangedFile({ path: 'a', display: 'a', added: 0, deleted: 0, oversized: 1 })).toBe(false)
    expect(isChangedFile({ path: '', display: 'a', added: 1, deleted: 2 })).toBe(false)
    expect(isChangedFile({ path: 'a', display: '', added: 1, deleted: 2 })).toBe(false)
    expect(isChangedFile({ path: 'a', display: 'a', added: 1.5, deleted: 2 })).toBe(false)
    expect(isChangedFile([])).toBe(false)
    expect(isChangesSummary({ turn: 1, cwd: '/w', total: 0, added: 0, deleted: 0, files: [] })).toBe(true)
    expect(isChangesSummary({ turn: 1, cwd: '/w', total: 1, added: 1, deleted: 0, files: [{ path: 'a', display: 'a', added: 1, deleted: 0 }] })).toBe(true)
    expect(isChangesSummary({ turn: '1', cwd: '/w', total: 0, added: 0, deleted: 0, files: [] })).toBe(false)
    expect(isChangesSummary({ turn: 0, cwd: '/w', total: 0, added: 0, deleted: 0, files: [] })).toBe(false)
    expect(isChangesSummary({ turn: 1, cwd: '/w', total: 1.5, added: 0, deleted: 0, files: [] })).toBe(false)
    expect(isChangesSummary({ turn: 1, cwd: '/w', total: 0, files: [] })).toBe(false)
    expect(isChangesSummary({ turn: 1, cwd: '/w', total: 0, added: 0, deleted: 'x', files: [] })).toBe(false)
    expect(isChangesSummary({ turn: 1, cwd: '/w', total: 1, added: 1, deleted: 0, files: [{ path: 'a' }] })).toBe(false)
    expect(isChangesSummary({ turn: 1, total: 0, added: 0, deleted: 0, files: [] })).toBe(false)
    expect(isChangesSummary([])).toBe(false)
    expect(isChangesEvent({ turn: 1 })).toBe(true)
    expect(isChangesEvent({ turn: 1, extra: true })).toBe(true)
    expect(isChangesEvent({ turn: 0 })).toBe(false)
    expect(isChangesEvent({ turn: '1' })).toBe(false)
    expect(isChangesEvent(null)).toBe(false)
  })
})


it('queries handlers only after file authorization and forwards explicit application choices', async () => {
  const { browserPeer, handler, applications, opener, open, ctx } = await fixture()
  const url = 'http://localhost/api/changes.open?sessionId=owner&seq=9&index=0'
  const response = await handler.fetch(new Request(url), browserPeer)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([{ id: 'player', name: 'Player', default: true, icon: null }])
  expect(opener).not.toHaveBeenCalled()
  expect((await open('?sessionId=owner&seq=9&index=0&application=player')).status).toBe(204)
  expect(opener.mock.lastCall?.[0]).toMatchObject({ application: 'player' })
  expect((await handler.fetch(new Request(url.replace('index=0', 'index=999')), browserPeer)).status).toBe(404)
  vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  expect((await handler.fetch(new Request(url), browserPeer)).status).toBe(422)
  expect(applications).toHaveBeenCalledOnce()
})


it('rejects an unsupported changed-file action before invoking the desktop', async () => {
  const { open, opener } = await fixture()
  expect((await open('?sessionId=owner&seq=9&index=0&action=remove')).status).toBe(400)
  expect(opener).not.toHaveBeenCalled()
})
