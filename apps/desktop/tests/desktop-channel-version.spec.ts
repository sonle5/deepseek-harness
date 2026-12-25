import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { desktopCiVersion } from '../scripts/desktop-ci-version.mjs'
import { desktopBuildVersionPrefix } from '../scripts/desktop-build-version.mjs'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

it.each(['nightly', 'stable', 'develop'] as const)('resolves every CI version mode independently of %s', (channel) => {
  const now = new Date('2026-11-03T00:00:00Z')
  for (const version of ['1.2.3', '1.2.3-alpha.1', '1.2.3-rc.1']) {
    const env = { DSH_DESKTOP_UPDATE_CHANNEL: channel, GITHUB_RUN_NUMBER: '7', GITHUB_RUN_ATTEMPT: '2' }
    const generated = `${desktopBuildVersionPrefix(version)}20261103.7.2`
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'follow-dsh' }, version, now)).toBe(version)
    for (const preset of ['test', 'production']) {
      expect(desktopCiVersion({ ...env, DSH_PACKAGING_PRESET: preset, PACKAGE_VERSION_MODE: 'build-number' }, version, now)).toBe(generated)
    }
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'product' }, version, now)).toBe(version)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'auto' }, version, now)).toBe(generated)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: generated }, version, now)).toBe(generated)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'production' }, version, now)).toBe(version)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'test' }, version, now)).toBe(generated)
    expect(() => desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: 'invalid' }, version, now)).toThrow('Invalid build version')
  }
})

it.each([['stable', 'arm64'], ['stable', 'x64'], ['develop', 'arm64'], ['develop', 'x64'], ['nightly', 'arm64'], ['nightly', 'x64']] as const)('embeds disabled-updater fallback metadata for %s in a prerelease macOS %s package', (channel, arch) => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: channel,
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
    DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
    APPLE_KEYCHAIN_PROFILE: 'channel-test',
  }, 'darwin', arch)
  expect(config.extraMetadata).toMatchObject({ version, dshDesktopUpdateChannel: channel })
  expect(config.publish).toBeNull()
})

it.each(['stable', 'develop', 'nightly'] as const)('accepts a %s prerelease in an unsigned Windows x64 configuration', (channel) => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: channel,
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_UNSIGNED: '1',
  }, 'win32', 'x64')
  expect(config.extraMetadata).toMatchObject({ version })
  expect(config.publish).toBeNull()
})

it.each(['darwin', 'win32'] as const)('records the build number and commit in the %s manifest and macOS CFBundleVersion', (platform) => {
  const commit = 'e53724efd6aa3f1a7d0fb1c4b2a8f1d6c9e3b7a2'
  const base = { DSH_DESKTOP_APP_ID: 'com.example.channel-test', DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com' }
  const packaged = createElectronBuilderConfig({ ...base, DSH_DESKTOP_BUILD_COMMIT: commit, DSH_DESKTOP_BUILD_DIRTY: '0',
    DSH_DESKTOP_BUILD_NUMBER: '29032' }, platform, 'x64')
  expect(packaged.extraMetadata).toMatchObject({ dshBuildCommit: commit, dshBuildDirty: false, dshBuildNumber: 29032 })
  expect(packaged.mac.bundleVersion).toBe('29032')
  // Outside a packaging run electron-builder keeps its own default bundle version.
  const unpackaged = createElectronBuilderConfig(base, platform, 'x64')
  expect(unpackaged.extraMetadata).not.toHaveProperty('dshBuildNumber')
  expect(unpackaged.mac).not.toHaveProperty('bundleVersion')
})

it.each([
  [undefined, 'arm64'], ['x64', 'x64'],
] as const)('with target override %s, uses %s for Electron, native files and Office', (override, expected) => {
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test', DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    npm_config_arch: 'arm64', DSH_DESKTOP_TARGET_ARCH: override,
  }, 'win32', 'x64')
  expect(config).toHaveProperty('electronDist', join(import.meta.dirname, '..', '.desktop-build', 'targets', 'win-' + expected, 'electron'))
  expect(config.files).toContain(`lib/native/win32-${expected}/shared-texture-hop.node`)
  expect(config.asarUnpack).toContain(`**/node_modules/@deepseek-ai/libreoffice-kit-win32-${expected}/**/*`)
})
