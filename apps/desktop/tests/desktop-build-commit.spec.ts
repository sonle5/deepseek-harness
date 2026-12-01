import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_BUILD_COMMIT_ENV,
  DESKTOP_BUILD_DIRTY_ENV,
  DESKTOP_BUILD_NUMBER_ENV,
  desktopBuildCommitEnvironment,
  readDesktopBuildCommit,
  resolveDesktopBuildCommit,
} from '../scripts/desktop-build-commit.mjs'
import { probeDesktopToolchain } from '../scripts/desktop-toolchain-preflight.ts'

const COMMIT = '0123456789abcdef0123456789abcdef01234567'
const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

describe('desktop build commit', () => {
  it('reads nothing outside a packaging run', () => {
    expect(resolveDesktopBuildCommit({})).toBeUndefined()
    expect(resolveDesktopBuildCommit({ [DESKTOP_BUILD_COMMIT_ENV]: '  ' })).toBeUndefined()
  })

  it('round-trips a commit, its tree state and build number through a child environment', () => {
    for (const dirty of [true, false]) {
      expect(resolveDesktopBuildCommit(desktopBuildCommitEnvironment({ commit: COMMIT, dirty, number: 29032 })))
        .toEqual({ commit: COMMIT, dirty, number: 29032 })
    }
  })

  it.each([undefined, '0', '-1', '1.5', '12a'])('rejects build number %j, which is not a positive integer', (number) => {
    expect(() => resolveDesktopBuildCommit({ [DESKTOP_BUILD_COMMIT_ENV]: COMMIT, [DESKTOP_BUILD_DIRTY_ENV]: '0',
      ...number === undefined ? {} : { [DESKTOP_BUILD_NUMBER_ENV]: number } })).toThrow(/must be a positive integer/u)
  })

  it.each(['abc', `${COMMIT}0`, 'Z'.repeat(40)])('rejects %j, which is not a commit hash', (commit) => {
    expect(() => resolveDesktopBuildCommit({ [DESKTOP_BUILD_COMMIT_ENV]: commit })).toThrow(/must be a commit hash/u)
  })

  it('rejects a tree state that is neither 0 nor 1', () => {
    expect(() => resolveDesktopBuildCommit({ [DESKTOP_BUILD_COMMIT_ENV]: COMMIT, [DESKTOP_BUILD_DIRTY_ENV]: 'yes' }))
      .toThrow(/must be 0 or 1/u)
  })

  it('reads the checkout this repository is in, or refuses it when CI cloned it shallow', () => {
    const repository = join(import.meta.dirname, '..', '..', '..')
    // CI test jobs clone at depth 1; packaging workflows fetch complete history.
    if (execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: repository, encoding: 'utf8' }).trim() === 'true') {
      expect(() => readDesktopBuildCommit(repository)).toThrow(/complete history/u)
      return
    }
    const packaged = readDesktopBuildCommit(repository)
    expect(packaged.commit).toMatch(/^[0-9a-f]{40}$/u)
    expect(typeof packaged.dirty).toBe('boolean')
    expect(Number.isSafeInteger(packaged.number) && packaged.number > 0).toBe(true)
  })

  it('numbers each commit one higher than its parent and refuses a shallow clone', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-build-number-'))
    directories.push(directory)
    const origin = join(directory, 'origin')
    const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' } })
    execFileSync('git', ['init', '-q', origin])
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'first')
    expect(readDesktopBuildCommit(origin).number).toBe(1)
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'second')
    expect(readDesktopBuildCommit(origin)).toMatchObject({ number: 2, dirty: false })
    const shallow = join(directory, 'shallow')
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${origin}`, shallow])
    expect(() => readDesktopBuildCommit(shallow)).toThrow(/complete history/u)
  })
})

describe('desktop toolchain preflight', () => {
  it('passes on a host that can read archives', async () => {
    expect(await probeDesktopToolchain('darwin', {})).toEqual([])
  })

  it('reports the archive reader when it cannot run', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'dsh-no-tools-'))
    directories.push(empty)
    const saved = { PATH: process.env.PATH, Path: process.env.Path }
    try {
      Object.assign(process.env, { PATH: empty, Path: empty })
      const failures = await probeDesktopToolchain('darwin', {})
      expect(failures.map(failure => failure.tool)).toEqual(['tar'])
      expect(failures[0]?.detail).not.toBe('')
    }
    finally {
      Object.assign(process.env, saved)
    }
  })

  it('reports the Windows installer compiler when the host cannot locate Visual Studio', async () => {
    const failures = await probeDesktopToolchain('win32', {})
    expect(failures.map(failure => failure.tool)).toContain('vswhere')
    expect(failures.find(failure => failure.tool === 'vswhere')?.detail).toContain('ProgramFiles(x86)')
  })

  it('reports missing PowerShell before Windows packaging', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'dsh-no-pwsh-'))
    directories.push(empty)
    const failures = await probeDesktopToolchain('win32', { PATH: empty })
    expect(failures.find(failure => failure.tool === 'pwsh')?.detail).toContain('PowerShell 7')
  })

  it.skipIf(process.platform !== 'win32')('accepts the Windows Authenticode toolchain', async () => {
    const failures = await probeDesktopToolchain('win32', process.env)
    expect(failures.filter(failure => failure.tool === 'pwsh')).toEqual([])
  })

  it('writes nothing into the working directory while probing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-probe-cwd-'))
    directories.push(directory)
    await writeFile(join(directory, 'sentinel'), '')
    await probeDesktopToolchain('darwin', {})
    expect(await import('node:fs/promises').then(async fs => fs.readdir(directory))).toEqual(['sentinel'])
  })
})
