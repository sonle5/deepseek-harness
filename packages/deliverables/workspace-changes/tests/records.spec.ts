/** Record files read back from disk are validated before use, and the retention sweep reports what it cannot inspect or remove. */
import * as fs from 'node:fs/promises'
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { GitRunner } from '../src/git.ts'
import { readRecord, sessionDirectory, sweepSessionDirectories } from '../src/records.ts'
import { scratchDir } from './support.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rm: vi.fn(actual.rm), stat: vi.fn(actual.stat) }
})

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

const TREE = 'a'.repeat(40)
const summary = { turn: 1, cwd: '/w', total: 1, added: 1, deleted: 0, files: [{ path: 'a.txt', display: 'a.txt', added: 1, deleted: 0 }] }
const snapshotSides = [{ before: { kind: 'snapshot', tree: TREE, path: 'a.txt' }, after: { kind: 'snapshot', tree: TREE, path: 'a.txt' } }]

async function sessionDir(): Promise<string> {
  const directory = sessionDirectory(await scratchDir('dsh-workspace-changes-records-', cleanups), brandString<SessionId>('s'))
  await mkdir(join(directory, 'records'), { recursive: true })
  return directory
}

describe('readRecord', () => {
  it('answers undefined for a sequence without a file and fails for one it cannot read', async () => {
    const directory = await sessionDir()
    expect(await readRecord(directory, 1)).toBeUndefined()
    await mkdir(join(directory, 'records', '2.json'))
    await expect(readRecord(directory, 2)).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('fails a reviewer whose repository it cannot inspect', async () => {
    const directory = await sessionDir()
    const repository = { root: '/w', gitDir: '/w/.git', alternate: '/w/.git/objects' }
    await writeFile(join(directory, 'records', '3.json'), JSON.stringify({ version: 1, summary, repository, sources: snapshotSides }))
    const loaded = await readRecord(directory, 3)
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    vi.mocked(fs.stat).mockRejectedValueOnce(denied)
    await expect(loaded!.reviewer({} as GitRunner, { maxFileBytes: 1024, diffTimeoutMs: 100 })).rejects.toMatchObject({ code: 'EACCES' })
  })

  it('refuses to resolve snapshot sides without git or without a named repository', async () => {
    const directory = await sessionDir()
    const repository = { root: '/w', gitDir: '/w/.git', alternate: '/w/.git/objects' }
    await writeFile(join(directory, 'records', '1.json'), JSON.stringify({ version: 1, summary, repository, sources: snapshotSides }))
    const named = await readRecord(directory, 1)
    expect(named?.summary).toEqual(summary)
    await expect(named!.materialize(null)).rejects.toThrow('git is unavailable')
    expect((await named!.materialize({} as GitRunner)).sources[0]).toMatchObject({ before: { kind: 'snapshot', tree: TREE, path: 'a.txt' } })
    await writeFile(join(directory, 'records', '2.json'), JSON.stringify({ version: 1, summary, sources: snapshotSides }))
    await expect((await readRecord(directory, 2))!.materialize(null)).rejects.toThrow('names no repository')
  })
})

describe('sweepSessionDirectories', () => {
  it('stays quiet for a missing root and reports a root it cannot list', async () => {
    const parent = await scratchDir('dsh-workspace-changes-sweep-', cleanups)
    const warn = vi.fn()
    await sweepSessionDirectories(join(parent, 'missing'), Date.now(), warn)
    expect(warn).not.toHaveBeenCalled()
    await writeFile(join(parent, 'file'), '')
    await sweepSessionDirectories(join(parent, 'file'), Date.now(), warn)
    expect(warn.mock.calls[0]![0]).toContain('cannot read')
  })

  it('reports an expired directory it cannot remove and keeps sweeping', async () => {
    const root = await scratchDir('dsh-workspace-changes-sweep-', cleanups)
    const [first, second] = ['a', 'b'].map(id => sessionDirectory(root, brandString<SessionId>(id)))
    const old = new Date(Date.now() - 86_400_000)
    for (const directory of [first!, second!]) {
      await mkdir(directory)
      await utimes(directory, old, old)
    }
    vi.mocked(fs.rm).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    const warn = vi.fn()
    await sweepSessionDirectories(root, Date.now(), warn)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('cannot remove expired')
    expect(await readdir(root)).toHaveLength(1)
  })
})
