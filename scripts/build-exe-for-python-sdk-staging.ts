/** Prepare a symlink-free executable runtime payload with shared workspace module instances. */
import { cp, glob, lstat, readFile, readdir, realpath, rm, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { load } from 'js-yaml'

function isHoistedLocations(value: unknown): value is Record<string, string[]> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.values(value).every(paths => Array.isArray(paths)
      && paths.every((path: unknown) => typeof path === 'string'))
}

/**
 * Share root workspace packages with nested consumers of the same pnpm dependency identity.
 * Different peer resolutions and third-party packages keep their installed locations.
 * All metadata paths are checked before deletion; the caller first materializes links.
 * @param staging - Symlink-free deployed payload root.
 * @param metadataRoot - Base for pnpm hoistedLocations: the workspace for legacy deploy, the deployment for default deploy.
 */
export async function deduplicateStagedWorkspacePackages(staging: string, metadataRoot: string): Promise<void> {
  const modules = resolve(staging, 'node_modules')
  const file = join(modules, '.modules.yaml')
  const manifest: unknown = load(await readFile(file, 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || !('hoistedLocations' in manifest)
    || !isHoistedLocations(manifest.hoistedLocations)) {
    throw new Error(`${file}: hoistedLocations must map dependency identities to path lists`)
  }
  const duplicates: string[] = []
  for (const [identity, locations] of Object.entries(manifest.hoistedLocations)) {
    const paths = locations.map((location) => {
      const path = resolve(metadataRoot, location)
      const local = relative(modules, path)
      if (local === '' || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
        throw new Error(`${file}: hoistedLocations path is outside deployed node_modules: ${location}`)
      }
      return { path, parts: local.split(sep) }
    })
    if (!/^(?:@[^/]+\/)?[^@()]+@file:/.test(identity)) continue
    const root = paths.find(({ parts }) => parts.length === (parts[0]?.startsWith('@') === true ? 2 : 1))
    if (root === undefined) continue
    if (!(await lstat(root.path)).isDirectory()) {
      throw new Error(`${file}: hoistedLocations root package is not a directory: ${root.path}`)
    }
    duplicates.push(...paths.filter(({ path }) => path !== root.path).map(({ path }) => path))
  }
  for (const path of duplicates) await rm(path, { recursive: true, force: true })
}

/** Return the first symbolic link below a directory, if one exists. */
async function findSymlink(directory: string): Promise<string | undefined> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const metadata = await lstat(path)
    if (metadata.isSymbolicLink()) return path
    if (metadata.isDirectory()) {
      const nested = await findSymlink(path)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Replace every deploy-time package link below the staged payload with real files.
 *
 * pnpm deploy can link workspace packages into the target's `node_modules`, and
 * those links must survive packaging as files. One link is not a package: when
 * the deploy target sits inside the deployed project, pnpm links that project
 * into its own `node_modules`. Dereferencing it would copy the payload into
 * itself, and the packaged payload never carries the project source, so the
 * entry is dropped instead.
 * @param staging - Deployed payload root whose `node_modules` becomes symlink-free.
 */
export async function materializeStagedLinks(staging: string): Promise<void> {
  const payload = await realpath(staging)
  const nodeModules = join(staging, 'node_modules')
  let remaining = await findSymlink(nodeModules)
  while (remaining !== undefined) {
    const segments = remaining.slice(nodeModules.length + 1).split(sep)
    const binIndex = segments.lastIndexOf('.bin')
    if (binIndex >= 0) {
      const directory = join(nodeModules, ...segments.slice(0, binIndex + 1))
      if ((await lstat(directory)).isSymbolicLink()) await unlink(directory)
      else await rm(directory, { recursive: true, force: true })
      remaining = await findSymlink(nodeModules)
      continue
    }
    const destination = remaining
    const source = await realpath(destination)
    if (payload === source || payload.startsWith(source + sep)) {
      await unlink(destination)
      remaining = await findSymlink(nodeModules)
      continue
    }
    const nestedNodeModules = join(source, 'node_modules')
    await unlink(destination)
    await cp(source, destination, {
      recursive: true,
      dereference: true,
      filter: path => path !== nestedNodeModules && !path.startsWith(nestedNodeModules + sep),
    })
    remaining = await findSymlink(nodeModules)
  }
}

/**
 * Test-suite directories, editor history, and loose test files in third-party packages.
 *
 * No runtime load path reaches any of these, and they otherwise enter the
 * executable through the `node_modules/**` asset globs, which pushes the
 * linux-arm64 wheel past PyPI's 100 MB file limit. First-party `@deepseek-ai`
 * packages keep their declared files.
 */
const THIRD_PARTY_TEST_GLOBS = [
  'node_modules/**/{test,tests,__tests__,system-test,system_tests,.history}',
  'node_modules/**/*.{test,spec}.{js,cjs,mjs,ts,mts,cts}',
]

/**
 * Delete third-party dependency test suites from the staged payload.
 *
 * No runtime load path reaches test suites, editor history, or loose test files,
 * and they otherwise enter the executable through the `node_modules/**` asset
 * globs (6.7 MB raw), which pushes the linux-arm64 wheel past PyPI's 100 MB file
 * limit. First-party `@deepseek-ai` packages keep their declared files.
 * @param staging - Symlink-free deployed payload root.
 * @returns Removed paths, relative to `staging`.
 */
export async function removeStagedTestSuites(staging: string): Promise<string[]> {
  const removed: string[] = []
  for (const pattern of THIRD_PARTY_TEST_GLOBS) {
    for await (const path of glob(pattern, {
      cwd: staging, exclude: ['node_modules/@deepseek-ai/**'],
    })) removed.push(path)
  }
  await Promise.all(removed.map(path => rm(join(staging, path), { recursive: true, force: true })))
  return removed
}
