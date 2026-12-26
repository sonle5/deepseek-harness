/** Review actions revert, stage, unstage, and commit a recorded turn's files in a real temporary git repository. */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { SessionId, Session } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as WorkspaceChanges from '../src/index.ts'
import { changes, endTurn, git, mutate, scratchDir, settle, startTurn, toolCall } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

const signal = new AbortController().signal
const LINES = Array.from({ length: 20 }, (_, at) => `l${at + 1}`).join('\n') + '\n'
/** The turn-end content of a.txt: two changed hunks. */
const EDITED_LINES = LINES.replace('l2\n', 'l2 model\n').replace('l19\n', 'l19 model\n')

/** Boot the plugin; a given `dshHome` reopens the records an earlier boot wrote. */
async function boot(config: Partial<WorkspaceChanges.Config> = {}) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem)
  const dshHome = config.dshHome ?? await scratchDir('dsh-workspace-changes-review-home-', cleanups)
  await ctx.plugin(WorkspaceChanges, { ...config, dshHome } as WorkspaceChanges.Config)
  return { ctx, dshHome }
}

/** A committed repository whose own configuration carries the identity commits use. */
async function repository(): Promise<string> {
  const cwd = await scratchDir('dsh-workspace-changes-review-', cleanups)
  git(cwd, 'init', '-q', '-b', 'main')
  git(cwd, 'config', 'user.email', 'review@example.com')
  git(cwd, 'config', 'user.name', 'review')
  git(cwd, 'config', 'commit.gpgsign', 'false')
  // Work-tree bytes match the committed blobs on every runner, whatever its global line-ending conversion.
  git(cwd, 'config', 'core.autocrlf', 'false')
  await writeFile(join(cwd, 'a.txt'), LINES)
  await writeFile(join(cwd, 'old.txt'), 'old\n')
  await writeFile(join(cwd, 'gone.txt'), 'gone\n')
  await writeFile(join(cwd, 'bin.dat'), Uint8Array.of(0, 1, 2))
  await writeFile(join(cwd, '.gitignore'), '.env\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'init')
  return cwd
}

/** Wait for the latest announcement for one session and return its sequence. */
async function announcedSeq(session: Session): Promise<number> {
  let seq: number | undefined
  await vi.waitFor(() => {
    const event = session.snapshotEvents().filter(event => event.type === 'workspace/changes').at(-1)
    if (event === undefined) throw new Error('no workspace/changes announcement')
    seq = event.seq
  }, { timeout: 10_000, interval: 25 })
  if (seq === undefined) throw new Error('no workspace/changes announcement')
  return seq
}

/** Record a turn that edits two hunks of a.txt, creates new.txt, deletes gone.txt, renames old.txt, and edits bin.dat and .env. */
async function recordedTurn(ctx: Context, cwd: string, id = 'review') {
  const session = await createLiveSession(ctx, { id: brandString<SessionId>(id), meta: { cwd } })
  startTurn(session, 1)
  await settle(ctx, session)
  await writeFile(join(cwd, 'a.txt'), EDITED_LINES)
  await writeFile(join(cwd, 'new.txt'), 'new\n')
  await rm(join(cwd, 'gone.txt'))
  await rename(join(cwd, 'old.txt'), join(cwd, 'renamed.txt'))
  await writeFile(join(cwd, 'bin.dat'), Uint8Array.of(0, 9, 9))
  toolCall(session, 1, 'bash', { command: 'edit' })
  await mutate(ctx, session, 1, 'write', { file_path: '.env', content: 'A=2\n' }, '.env', () => writeFile(join(cwd, '.env'), 'A=2\n'))
  endTurn(session, 1)
  await settle(ctx, session)
  const seq = await announcedSeq(session)
  const [summary] = await changes(ctx, session)
  const at = (path: string): number => summary!.files.findIndex(file => file.path === path)
  return { session, seq, at }
}

describe('review actions in a repository', () => {
  it('reports each listed file’s staging and revert state', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const state = await ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state).toMatchObject({ git: true, hasStaged: false })
    if (state?.git !== true) throw new Error('expected a repository')
    const file = (path: string) => state.files[at(path)]
    expect(file('a.txt')).toEqual({ stageable: true, staged: false, revertible: true, reverted: false, revertedHunks: [] })
    // A file captured around a file-tool edit in an ignored path is revertible but not stageable.
    expect(file('.env')).toEqual({ stageable: false, staged: false, revertible: true, reverted: false, revertedHunks: [] })
    expect(await ctx.workspaceChanges.reviewState(session.id, seq + 1000, signal)).toBeUndefined()
    // A Session the plugin never recorded has no record file, so its review reads and actions report nothing.
    const other = brandString<SessionId>('other')
    expect(await ctx.workspaceChanges.reviewState(other, seq, signal)).toBeUndefined()
    expect(await ctx.workspaceChanges.revert(other, seq, 0, undefined, signal)).toMatchObject({ ok: false, reason: 'failed' })
    expect(await ctx.workspaceChanges.stage(other, seq, 0, true, signal)).toMatchObject({ ok: false, reason: 'failed' })
    expect(await ctx.workspaceChanges.commit(other, seq, 'x', signal)).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('reverts one hunk in the working tree, leaving the index and the other hunk alone', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const index = at('a.txt')
    // A later edit elsewhere in the file still lets the hunk apply at its shifted position.
    await writeFile(join(cwd, 'a.txt'), `top\n${await readFile(join(cwd, 'a.txt'), 'utf8')}`)
    expect(await ctx.workspaceChanges.revert(session.id, seq, index, 1, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(`top\n${LINES.replace('l2\n', 'l2 model\n')}`)
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('')
    const state = await ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state?.git === true && state.files[index]).toMatchObject({ reverted: false, revertedHunks: [1] })
    // The same hunk no longer matches the file once reverted.
    expect(await ctx.workspaceChanges.revert(session.id, seq, index, 1, signal)).toEqual({ ok: false, reason: 'conflict' })
    expect(await ctx.workspaceChanges.revert(session.id, seq, index, 7, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('keeps a file’s missing final newline when reverting a hunk, and refuses a deleted file', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('eol'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await writeFile(join(cwd, 'a.txt'), LINES.replace('l2\n', 'l2 model\n').slice(0, -1))
    toolCall(session, 1, 'bash', { command: 'edit' })
    endTurn(session, 1)
    await settle(ctx, session)
    const seq = await announcedSeq(session)
    // The comparison terminates both sides, so its one hunk covers only l2.
    expect(await ctx.workspaceChanges.revert(session.id, seq, 0, 0, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(LINES.slice(0, -1))
    await rm(join(cwd, 'a.txt'))
    expect(await ctx.workspaceChanges.revert(session.id, seq, 0, 0, signal)).toEqual({ ok: false, reason: 'conflict' })
    // Any other read failure is reported as a git-side failure with its message.
    await mkdir(join(cwd, 'a.txt'))
    expect(await ctx.workspaceChanges.revert(session.id, seq, 0, 0, signal)).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('refuses a hunk revert for a file grown past the byte cap or not a text comparison', async () => {
    const cwd = await repository()
    // Both recorded versions of a.txt fit the cap; only the file's current content exceeds it.
    const { ctx } = await boot({ maxFileBytes: 100 })
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    await writeFile(join(cwd, 'a.txt'), 'x'.repeat(101))
    expect(await ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), 0, signal)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await ctx.workspaceChanges.revert(session.id, seq, at('bin.dat'), 0, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('reverts whole files from the snapshot, the capture, or by deleting a created file', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const objects = git(cwd, 'count-objects')
    const revert = (path: string) => ctx.workspaceChanges.revert(session.id, seq, at(path), undefined, signal)
    expect(await revert('a.txt')).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(LINES)
    expect(await revert('bin.dat')).toEqual({ ok: true })
    expect([...await readFile(join(cwd, 'bin.dat'))]).toEqual([0, 1, 2])
    expect(await revert('new.txt')).toEqual({ ok: true })
    await expect(stat(join(cwd, 'new.txt'))).rejects.toThrow()
    expect(await revert('gone.txt')).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'gone.txt'), 'utf8')).toBe('gone\n')
    // A rename restores its old path and removes its new one.
    expect(await revert('renamed.txt')).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'old.txt'), 'utf8')).toBe('old\n')
    await expect(stat(join(cwd, 'renamed.txt'))).rejects.toThrow()
    expect(await revert('.env')).toEqual({ ok: true })
    await expect(stat(join(cwd, '.env'))).rejects.toThrow()
    // Reverting writes only the work tree: the repository's index, refs, and object store are unchanged.
    expect(git(cwd, 'status', '--porcelain')).toBe('')
    expect(git(cwd, 'count-objects')).toBe(objects)
    const state = await ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state?.git === true && state.files.every(file => file.reverted)).toBe(true)
    expect(await ctx.workspaceChanges.revert(session.id, seq, 99, undefined, signal)).toBeUndefined()
  })

  it('reverts a snapshotted file to its checkout form under line-ending conversion', async () => {
    const cwd = await repository()
    git(cwd, 'config', 'core.autocrlf', 'true')
    // Check a.txt out again so the work tree holds the converted form, as a clone under this setting does.
    await rm(join(cwd, 'a.txt'))
    git(cwd, 'checkout', '--', 'a.txt')
    const start = LINES.replaceAll('\n', '\r\n')
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(start)
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    expect(await ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), undefined, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(start)
    expect(git(cwd, 'status', '--porcelain', '--', 'a.txt')).toBe('')
  })

  it('restores a captured file’s content and recreates its directory', async () => {
    const cwd = await repository()
    await mkdir(join(cwd, 'conf'))
    await writeFile(join(cwd, 'conf', '.env'), 'A=1\n')
    const { ctx } = await boot()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('captured'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: 'conf/.env', content: 'A=2\n' }, 'conf/.env', () => writeFile(join(cwd, 'conf', '.env'), 'A=2\n'))
    endTurn(session, 1)
    await settle(ctx, session)
    await rm(join(cwd, 'conf'), { recursive: true })
    expect(await ctx.workspaceChanges.revert(session.id, await announcedSeq(session), 0, undefined, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'conf', '.env'), 'utf8')).toBe('A=1\n')
  })

  it('refuses a whole-file revert of a file captured over the byte cap', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.env'), 'x'.repeat(40))
    const { ctx } = await boot({ maxFileBytes: 16 })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('cap'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: '.env', content: 'y' }, '.env', () => writeFile(join(cwd, '.env'), 'y'))
    endTurn(session, 1)
    await settle(ctx, session)
    const seq = await announcedSeq(session)
    const state = await ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state?.git === true && state.files[0]?.revertible).toBe(false)
    expect(await ctx.workspaceChanges.revert(session.id, seq, 0, undefined, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('stages and unstages files in the repository’s own index, then commits them with a message', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const stage = (path: string, staged: boolean) => ctx.workspaceChanges.stage(session.id, seq, at(path), staged, signal)
    expect(await stage('a.txt', true)).toEqual({ ok: true })
    expect(await stage('gone.txt', true)).toEqual({ ok: true })
    expect(await stage('renamed.txt', true)).toEqual({ ok: true })
    expect(await stage('new.txt', true)).toEqual({ ok: true })
    expect(git(cwd, 'diff', '--cached', '--name-status', '--no-renames').trim().split('\n').sort()).toEqual([
      'A\tnew.txt', 'A\trenamed.txt', 'D\tgone.txt', 'D\told.txt', 'M\ta.txt',
    ])
    expect(await stage('new.txt', false)).toEqual({ ok: true })
    const state = await ctx.workspaceChanges.reviewState(session.id, seq, signal)
    if (state?.git !== true) throw new Error('expected a repository')
    expect(state.hasStaged).toBe(true)
    expect(state.files[at('a.txt')]?.staged).toBe(true)
    expect(state.files[at('renamed.txt')]?.staged).toBe(true)
    expect(state.files[at('new.txt')]?.staged).toBe(false)
    expect(await stage('.env', true)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await ctx.workspaceChanges.stage(session.id, seq, 99, true, signal)).toBeUndefined()

    expect(await ctx.workspaceChanges.commit(session.id, seq, '  ', signal)).toEqual({ ok: false, reason: 'empty' })
    const result = await ctx.workspaceChanges.commit(session.id, seq, 'Apply the turn’s edits\n\nBody line', signal)
    expect(result).toEqual({ ok: true, commit: git(cwd, 'rev-parse', '--short', 'HEAD').trim() })
    expect(git(cwd, 'log', '-1', '--format=%an <%ae>%n%B').trim()).toBe('review <review@example.com>\nApply the turn’s edits\n\nBody line')
    expect(git(cwd, 'status', '--porcelain', '--', 'a.txt', 'gone.txt', 'old.txt', 'renamed.txt')).toBe('')
    // Nothing staged is refused before git runs.
    expect(await ctx.workspaceChanges.commit(session.id, seq, 'again', signal)).toEqual({ ok: false, reason: 'empty' })
    expect(await ctx.workspaceChanges.commit(session.id, seq + 1000, 'x', signal)).toBeUndefined()
  })

  it('stages on an unborn branch and reports a refusing hook as a git failure', async () => {
    const cwd = await scratchDir('dsh-workspace-changes-unborn-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    git(cwd, 'config', 'user.email', 'review@example.com')
    git(cwd, 'config', 'user.name', 'review')
    const { ctx } = await boot()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('unborn'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await writeFile(join(cwd, 'first.txt'), 'first\n')
    toolCall(session, 1, 'bash', { command: 'x' })
    endTurn(session, 1)
    await settle(ctx, session)
    const seq = await announcedSeq(session)
    expect(await ctx.workspaceChanges.stage(session.id, seq, 0, true, signal)).toEqual({ ok: true })
    expect(await ctx.workspaceChanges.stage(session.id, seq, 0, false, signal)).toEqual({ ok: true })
    expect(await ctx.workspaceChanges.stage(session.id, seq, 0, true, signal)).toEqual({ ok: true })
    await writeFile(join(cwd, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho rejected by hook >&2\nexit 1\n', { mode: 0o755 })
    const result = await ctx.workspaceChanges.commit(session.id, seq, 'first', signal)
    expect(result).toMatchObject({ ok: false, reason: 'failed' })
    expect(result?.ok === false && result.detail).toContain('rejected by hook')
  })

  it('runs actions one at a time and settles a cancelled action by throwing', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const [first, second] = await Promise.all([
      ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal),
      ctx.workspaceChanges.stage(session.id, seq, at('new.txt'), true, signal),
    ])
    expect([first, second]).toEqual([{ ok: true }, { ok: true }])
    const aborted = new AbortController()
    aborted.abort(new Error('cancelled'))
    await expect(ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), false, aborted.signal)).rejects.toThrow('cancelled')
    // A failed action does not stop later ones.
    expect(await ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), false, signal)).toEqual({ ok: true })
  })

  it('settles a queued action as undefined once the Session is disposed', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const pending = ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal)
    ctx.emit('session/disposed', session)
    expect(await pending).toBeUndefined()
    expect(await ctx.workspaceChanges.commit(session.id, seq, 'x', signal)).toBeUndefined()
    // The record file still serves the summary, read-only.
    expect((await ctx.workspaceChanges.summary(session.id, seq))?.turn).toBe(1)
    expect(await ctx.workspaceChanges.reviewState(session.id, seq, signal)).toBeUndefined()
  })

  it('settles an action as undefined when the Session is disposed as its git command starts', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
    const spied = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
      if (spec.argv.includes('update-index')) ctx.emit('session/disposed', session)
      return spawn(spec)
    })
    // The action started before the disposal, so it settles as undefined and writes nothing.
    expect(await ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal)).toBeUndefined()
    expect(spied.mock.calls.some(([spec]) => spec.argv.includes('update-index'))).toBe(true)
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('')
  })

  it.skipIf(process.platform === 'win32')('settles a running action as undefined when the Session is disposed', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    expect(await ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal)).toEqual({ ok: true })
    // The hook holds the commit open until the test releases it, so disposal lands while git runs.
    const started = join(cwd, 'started')
    const release = join(cwd, 'release')
    await writeFile(join(cwd, '.git', 'hooks', 'pre-commit'),
      `#!/bin/sh
touch '${started}'
while [ ! -e '${release}' ]; do sleep 0.05; done
`, { mode: 0o755 })
    const pending = ctx.workspaceChanges.commit(session.id, seq, 'held', signal)
    await vi.waitFor(() => stat(started), { timeout: 30_000, interval: 50 })
    ctx.emit('session/disposed', session)
    await writeFile(release, '')
    expect(await pending).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')('fails a commit whose hook outlasts timeoutMs without creating it', async () => {
    const cwd = await repository()
    const { ctx } = await boot({ timeoutMs: 1_000 })
    const { session, seq, at } = await recordedTurn(ctx, cwd)
    expect(await ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal)).toEqual({ ok: true })
    const head = git(cwd, 'rev-parse', 'HEAD')
    // The hook waits for a file nobody writes, so only the timeout ends it.
    const never = join(cwd, 'never')
    await writeFile(join(cwd, '.git', 'hooks', 'pre-commit'),
      `#!/bin/sh
while [ ! -e '${never}' ]; do sleep 0.05; done
`, { mode: 0o755 })
    const result = await ctx.workspaceChanges.commit(session.id, seq, 'slow hook', signal)
    expect(result).toMatchObject({ ok: false, reason: 'failed' })
    expect(result?.ok === false && result.detail).toContain('timed out after 1000ms')
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('reviews a recorded turn from its record file after the Host restarts', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    const before = await first.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(before?.git === true && before.files[at('.env')]).toEqual({ stageable: false, staged: false, revertible: true, reverted: false, revertedHunks: [] })
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    // The record file reports every listed file as revertible, with nothing staged or reverted yet.
    const reread = await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    if (reread?.git !== true) throw new Error('expected a repository')
    expect(reread.hasStaged).toBe(false)
    expect(reread.files.map(file => file.revertible)).toEqual(reread.files.map(() => true))
    expect(reread.files.map(file => file.staged)).toEqual(reread.files.map(() => false))
    expect(reread.files.map(file => file.reverted)).toEqual(reread.files.map(() => false))
    expect(await second.ctx.workspaceChanges.reviewState(session.id, seq + 1000, signal)).toBeUndefined()
    // A review reads the repository itself, so the tests below start from the turn-end content.
    await writeFile(join(cwd, 'a.txt'), 'later\n')
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal)).toEqual({ ok: true })
    expect(git(cwd, 'diff', '--cached', '--name-only').trim()).toBe('a.txt')
    // A rename stages its new path and the removal of its old one, and a whole-file revert restores its old path.
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, at('renamed.txt'), true, signal)).toEqual({ ok: true })
    expect(git(cwd, 'diff', '--cached', '--name-status', '--no-renames').trim().split('\n').sort()).toEqual(['A\trenamed.txt', 'D\told.txt', 'M\ta.txt'])
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('renamed.txt'), undefined, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'old.txt'), 'utf8')).toBe('old\n')
    await expect(stat(join(cwd, 'renamed.txt'))).rejects.toThrow()
    // A created file is deleted and a deleted one restored.
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('new.txt'), undefined, signal)).toEqual({ ok: true })
    await expect(stat(join(cwd, 'new.txt'))).rejects.toThrow()
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('gone.txt'), undefined, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'gone.txt'), 'utf8')).toBe('gone\n')
    // Reverts on a record read back stay in the process that made them, and the review reports them from then on.
    const restored = await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    if (restored?.git !== true) throw new Error('expected a repository')
    expect(new Set(restored.files.flatMap((file, index) => file.reverted ? [index] : [])))
      .toEqual(new Set([at('renamed.txt'), at('new.txt'), at('gone.txt')]))
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, 99, undefined, signal)).toBeUndefined()
    // A binary comparison keeps both snapshot sides: its file still stages, reverts and serves no hunks.
    expect(restored.files[at('bin.dat')]).toMatchObject({ stageable: true, revertible: true })
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, at('bin.dat'), true, signal)).toEqual({ ok: true })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('bin.dat'), undefined, signal)).toEqual({ ok: true })
    expect([...await readFile(join(cwd, 'bin.dat'))]).toEqual([0, 1, 2])
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('bin.dat'), 0, signal)).toEqual({ ok: false, reason: 'unavailable' })
    // Committing writes the repository's own index and refs.
    expect(await second.ctx.workspaceChanges.commit(session.id, seq, '  ', signal)).toEqual({ ok: false, reason: 'empty' })
    expect(await second.ctx.workspaceChanges.commit(session.id, seq, 'Apply the turn’s edits', signal))
      .toEqual({ ok: true, commit: git(cwd, 'rev-parse', '--short', 'HEAD').trim() })
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('Apply the turn’s edits\n')
    expect(await second.ctx.workspaceChanges.commit(session.id, seq, 'again', signal)).toEqual({ ok: false, reason: 'empty' })
  })

  it('reverts one hunk of a tracked file from the record file, leaving its other hunk alone', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()
    const second = await boot({ dshHome: first.dshHome })
    // The comparison reads both snapshot trees through the record's repository.
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), 1, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(LINES.replace('l2\n', 'l2 model\n'))
    const state = await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state?.git === true && state.files[at('a.txt')]).toMatchObject({ reverted: false, revertedHunks: [1] })
    // The same hunk no longer matches the file once reverted.
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), 1, signal)).toEqual({ ok: false, reason: 'conflict' })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), 7, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('refuses a hunk revert when a snapshot side exceeds the byte cap', async () => {
    const cwd = await repository()
    const first = await boot({ maxFileBytes: 16 })
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome, maxFileBytes: 16 })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), 0, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('refuses a hunk revert when the current file exceeds the byte cap', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()
    // Both recorded sides stay under the cap; only the file's current content grows past it.
    await writeFile(join(cwd, 'a.txt'), 'x'.repeat(101))

    const second = await boot({ dshHome: first.dshHome, maxFileBytes: 100 })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), 0, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('restores a captured ignored file at the path its summary lists', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.env'), 'A=1\n')
    const first = await boot()
    const session = await createLiveSession(first.ctx, { id: brandString<SessionId>('captured-restart'), meta: { cwd } })
    startTurn(session, 1)
    await settle(first.ctx, session)
    await mutate(first.ctx, session, 1, 'write', { file_path: '.env', content: 'A=2\n' }, '.env', () => writeFile(join(cwd, '.env'), 'A=2\n'))
    endTurn(session, 1)
    await settle(first.ctx, session)
    const seq = await announcedSeq(session)
    const listing = git(cwd, 'status', '--porcelain', '--untracked-files=all')
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    // A turn whose listed files are all captured still names its repository, so its review is served.
    expect(await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)).toMatchObject({ git: true })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, 0, undefined, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('A=1\n')
    // The turn-start content comes back to the listed file, not to a copy under `captures`.
    expect(git(cwd, 'status', '--porcelain', '--untracked-files=all')).toBe(listing)
  })

  it('restores a captured binary file whose record kept both sides', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.bin'), Uint8Array.of(0, 1, 2))
    const first = await boot()
    const session = await createLiveSession(first.ctx, { id: brandString<SessionId>('captured-binary-restart'), meta: { cwd } })
    startTurn(session, 1)
    await settle(first.ctx, session)
    await mutate(first.ctx, session, 1, 'write', { file_path: '.bin', content: 'binary' }, '.bin', () => writeFile(join(cwd, '.bin'), Uint8Array.of(0, 9, 9)))
    endTurn(session, 1)
    await settle(first.ctx, session)
    const seq = await announcedSeq(session)
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, 0, undefined, signal)).toEqual({ ok: true })
    expect([...await readFile(join(cwd, '.bin'))]).toEqual([0, 1, 2])
  })

  it('serves a record written before binary comparisons kept their sides', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()
    // Older Hosts stored the refusal alone; the summary and comparison must keep serving, read-only.
    const [directory] = await readdir(join(first.dshHome, 'state', 'workspace-changes'))
    const file = join(first.dshHome, 'state', 'workspace-changes', directory!, 'records', `${seq}.json`)
    const record = JSON.parse(await readFile(file, 'utf8')) as { sources: Array<Record<string, unknown>> }
    record.sources[at('bin.dat')] = { refusal: 'binary' }
    await writeFile(file, JSON.stringify(record))

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.summary(session.id, seq)).toMatchObject({ turn: 1 })
    const state = await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state?.git === true && state.files[at('bin.dat')]).toMatchObject({ revertible: false })
    expect(await second.ctx.workspaceChanges.diff(session.id, seq, at('bin.dat'), signal)).toMatchObject({ kind: 'binary' })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('bin.dat'), undefined, signal)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('reports a review with every file unavailable once the repository is gone', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()
    await rm(join(cwd, '.git'), { recursive: true, force: true })

    const second = await boot({ dshHome: first.dshHome })
    const warn = vi.spyOn(second.ctx.logger, 'warn').mockImplementation(() => undefined)
    const state = await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    if (state?.git !== true) throw new Error('expected a review state')
    expect(state.hasStaged).toBe(false)
    expect(state.files.length).toBeGreaterThan(0)
    expect(state.files.every(file =>
      !file.stageable && !file.staged && !file.revertible && !file.reverted && file.revertedHunks.length === 0)).toBe(true)
    expect(warn.mock.calls.some(([message]) => String(message).includes('unreadable record'))).toBe(false)
  })

  it('settles actions as failed once the repository is gone', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()
    await rm(join(cwd, '.git'), { recursive: true, force: true })

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('a.txt'), undefined, signal)).toMatchObject({ ok: false, reason: 'failed' })
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, at('a.txt'), true, signal)).toMatchObject({ ok: false, reason: 'failed' })
    expect(await second.ctx.workspaceChanges.commit(session.id, seq, 'x', signal)).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('reverts one hunk of a captured text file from the record file', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.env'), 'A=1\nB=2\n')
    const first = await boot()
    const session = await createLiveSession(first.ctx, { id: brandString<SessionId>('captured-hunk'), meta: { cwd } })
    startTurn(session, 1)
    await settle(first.ctx, session)
    await mutate(first.ctx, session, 1, 'write', { file_path: '.env', content: 'A=1\nB=3\n' }, '.env', () => writeFile(join(cwd, '.env'), 'A=1\nB=3\n'))
    endTurn(session, 1)
    await settle(first.ctx, session)
    const seq = await announcedSeq(session)
    const [summary] = await changes(first.ctx, session)
    const at = (path: string): number => summary!.files.findIndex(file => file.path === path)
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('.env'), 0, signal)).toEqual({ ok: true })
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('A=1\nB=2\n')
    const state = await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)
    expect(state?.git === true && state.files[at('.env')]?.revertedHunks).toEqual([0])
  })

  it('deletes a captured file the turn created', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.revert(session.id, seq, at('.env'), undefined, signal)).toEqual({ ok: true })
    await expect(stat(join(cwd, '.env'))).rejects.toThrow()
  })

  it('refuses to stage a captured file or an unknown index from a record', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq, at } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, at('.env'), true, signal)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, 99, true, signal)).toBeUndefined()
  })

  it('reports an unreadable record file as no review and settles its actions as failed', async () => {
    const cwd = await repository()
    const first = await boot()
    const { session, seq } = await recordedTurn(first.ctx, cwd)
    await first.ctx.fiber.dispose()
    const [directory] = await readdir(join(first.dshHome, 'state', 'workspace-changes'))
    await writeFile(join(first.dshHome, 'state', 'workspace-changes', directory!, 'records', `${seq}.json`), '{}')
    const second = await boot({ dshHome: first.dshHome })
    const warn = vi.spyOn(second.ctx.logger, 'warn').mockImplementation(() => undefined)
    expect(await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)).toBeUndefined()
    expect(warn.mock.calls[0]![0]).toContain(`unreadable record ${seq}`)
    expect(await second.ctx.workspaceChanges.stage(session.id, seq, 0, true, signal)).toMatchObject({ ok: false, reason: 'failed' })
  })
})

describe('review actions without a repository', () => {
  it('reports the summary as read-only and refuses every action', async () => {
    const cwd = await scratchDir('dsh-workspace-changes-review-plain-', cleanups)
    await writeFile(join(cwd, 'file.txt'), 'before\n')
    const { ctx } = await boot()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('plain'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: 'file.txt', content: 'after\n' }, 'file.txt', () => writeFile(join(cwd, 'file.txt'), 'after\n'))
    endTurn(session, 1)
    await settle(ctx, session)
    const seq = await announcedSeq(session)
    expect(await ctx.workspaceChanges.reviewState(session.id, seq, signal)).toEqual({ git: false })
    expect(await ctx.workspaceChanges.revert(session.id, seq, 0, undefined, signal)).toEqual({ ok: false, reason: 'not-git' })
    expect(await ctx.workspaceChanges.revert(session.id, seq, 0, 0, signal)).toEqual({ ok: false, reason: 'not-git' })
    expect(await ctx.workspaceChanges.stage(session.id, seq, 0, true, signal)).toEqual({ ok: false, reason: 'not-git' })
    expect(await ctx.workspaceChanges.commit(session.id, seq, 'x', signal)).toEqual({ ok: false, reason: 'not-git' })
    expect(await readFile(join(cwd, 'file.txt'), 'utf8')).toBe('after\n')
  })

  it('serves a record read back after a restart as read-only', async () => {
    const cwd = await scratchDir('dsh-workspace-changes-review-plain-', cleanups)
    await writeFile(join(cwd, 'file.txt'), 'before\n')
    const first = await boot()
    const session = await createLiveSession(first.ctx, { id: brandString<SessionId>('plain-restart'), meta: { cwd } })
    startTurn(session, 1)
    await settle(first.ctx, session)
    await mutate(first.ctx, session, 1, 'write', { file_path: 'file.txt', content: 'after\n' }, 'file.txt', () => writeFile(join(cwd, 'file.txt'), 'after\n'))
    endTurn(session, 1)
    await settle(first.ctx, session)
    const seq = await announcedSeq(session)
    await first.ctx.fiber.dispose()

    const second = await boot({ dshHome: first.dshHome })
    expect(await second.ctx.workspaceChanges.reviewState(session.id, seq, signal)).toEqual({ git: false })
  })
})
