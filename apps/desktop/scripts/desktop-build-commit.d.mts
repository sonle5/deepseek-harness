/** Commit a build came from, whether its checkout carried uncommitted changes, and its build number. */
export interface DesktopBuildCommit {
  readonly commit: string
  readonly dirty: boolean
  /** Commit count of the packaged history; macOS publishes it as `CFBundleVersion`. */
  readonly number: number
}

/** Environment variable that carries the packaged commit. */
export const DESKTOP_BUILD_COMMIT_ENV: 'DSH_DESKTOP_BUILD_COMMIT'

/** Environment variable that records whether the packaged checkout had uncommitted changes. */
export const DESKTOP_BUILD_DIRTY_ENV: 'DSH_DESKTOP_BUILD_DIRTY'

/** Environment variable that carries the packaged build number. */
export const DESKTOP_BUILD_NUMBER_ENV: 'DSH_DESKTOP_BUILD_NUMBER'

/**
 * Read the checkout's current commit, its build number, and whether it carries uncommitted changes.
 * @param repositoryRoot - Directory to inspect; a shallow clone is rejected.
 * @returns The commit being packaged, whether its tree was modified, and its commit count.
 */
export function readDesktopBuildCommit(repositoryRoot: string): DesktopBuildCommit

/**
 * Resolve the commit a parent packaging process recorded.
 * @param env - Packaging environment.
 * @returns The packaged commit, or undefined outside a packaging run.
 */
export function resolveDesktopBuildCommit(env: NodeJS.ProcessEnv): DesktopBuildCommit | undefined

/**
 * Describe the packaged commit as the environment variables child processes read.
 * @param packaged - Commit, tree state and build number to pass down.
 * @returns Variables to merge into a child environment.
 */
export function desktopBuildCommitEnvironment(packaged: DesktopBuildCommit): Record<string, string>
