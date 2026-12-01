import { expect, it } from 'vitest'
import { appWindowArguments, readAppWindowArguments } from '../src/app-window-arguments.ts'
import { desktopBuild, formatDesktopBuild } from '../src/build-identity.ts'

const COMMIT = '0123abcdef0123456789abcdef0123456789abcd'

it.each([
  [{ build: undefined, updateChannels: false }, []],
  [{ build: { number: 29032, commit: '0123abc' }, updateChannels: false }, ['--dsh-desktop-build=29032:0123abc']],
  [{ build: { number: 7, commit: '0123abc-dirty' }, updateChannels: true },
    ['--dsh-desktop-build=7:0123abc-dirty', '--dsh-desktop-update-channels']],
])('passes %j to the preload through renderer arguments', (facts, argv) => {
  expect(appWindowArguments(facts)).toEqual(argv)
  expect(readAppWindowArguments(['electron', '--type=renderer', ...argv])).toEqual(facts)
})

it.each(['--dsh-desktop-build=29032', '--dsh-desktop-build=0:0123abc', '--dsh-desktop-build=12:0123ABC',
  '--dsh-desktop-build=12:0123abc-modified'])('rejects the malformed renderer argument %s', (argument) => {
  expect(() => readAppWindowArguments([argument])).toThrow(/malformed build argument/u)
})

it('reads the packaged build number and short commit from the application manifest', () => {
  expect(desktopBuild({ dshBuildNumber: 29032, dshBuildCommit: COMMIT, dshBuildDirty: false }))
    .toEqual({ number: 29032, commit: '0123abc' })
  const dirty = desktopBuild({ dshBuildNumber: 3, dshBuildCommit: COMMIT, dshBuildDirty: true })!
  expect(dirty).toEqual({ number: 3, commit: '0123abc-dirty' })
  expect(formatDesktopBuild(dirty)).toBe('3 · 0123abc-dirty')
})

it('reports no build for a development launch or a package that records none', () => {
  expect(desktopBuild({ dshDesktopAppId: 'com.example', dshBuildCommit: COMMIT, dshBuildDirty: false })).toBeUndefined()
})

it.each([
  [null, /invalid application manifest/u],
  [{ dshBuildNumber: 0, dshBuildCommit: COMMIT, dshBuildDirty: false }, /invalid packaged build number/u],
  [{ dshBuildNumber: '12', dshBuildCommit: COMMIT, dshBuildDirty: false }, /invalid packaged build number/u],
  [{ dshBuildNumber: 12, dshBuildDirty: false }, /invalid packaged commit/u],
  [{ dshBuildNumber: 12, dshBuildCommit: '0123abc', dshBuildDirty: false }, /invalid packaged commit/u],
  [{ dshBuildNumber: 12, dshBuildCommit: COMMIT }, /invalid packaged commit/u],
])('rejects the manifest %j instead of displaying it', (manifest, error) => {
  expect(() => desktopBuild(manifest)).toThrow(error)
})
