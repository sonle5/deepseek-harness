/** Read the build number and commit that packaging records in the application manifest. */
import type { DesktopBuild } from '@deepseek-ai/dsh-client-ui-settings-general/types'

/**
 * Read the packaged build identity; development launches and older packages record none.
 * @param manifest - Parsed application manifest.
 * @returns The build number and short commit, with `-dirty` when the packaged checkout was modified, or undefined when absent.
 * @throws Error when the manifest records an invalid build number or commit, instead of displaying it.
 */
export function desktopBuild(manifest: unknown): DesktopBuild | undefined {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop build: invalid application manifest')
  if (!('dshBuildNumber' in manifest)) return undefined
  const { dshBuildNumber: number } = manifest
  const commit = 'dshBuildCommit' in manifest ? manifest.dshBuildCommit : undefined
  const dirty = 'dshBuildDirty' in manifest ? manifest.dshBuildDirty : undefined
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    throw new Error('desktop build: invalid packaged build number')
  }
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit) || typeof dirty !== 'boolean') {
    throw new Error('desktop build: invalid packaged commit')
  }
  return { number, commit: `${commit.slice(0, 7)}${dirty ? '-dirty' : ''}` }
}

/**
 * Format a build for the native About window.
 * @param build - Packaged build identity.
 * @returns Language-neutral build number and commit, such as `29032 · 0123abc`.
 */
export function formatDesktopBuild(build: DesktopBuild): string {
  return `${build.number} · ${build.commit}`
}
