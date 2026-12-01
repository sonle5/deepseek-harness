/**
 * Carry the commit a build came from, and its build number, into its artifacts.
 *
 * A build that reaches a colleague or a test feed is not reachable from a tag,
 * so the only way back to its sources is what the build recorded about itself.
 * The packaging entry reads the checkout once and passes the result to every
 * child process, which run against a build tree rather than a checkout.
 *
 * The build number is the commit count of the packaged history, so it increases
 * with every commit on one branch and is the same for every platform built from
 * one commit. Counting requires complete history; a shallow checkout fails.
 */

import { execFileSync } from 'node:child_process'

/** Environment variable that carries the packaged commit. */
export const DESKTOP_BUILD_COMMIT_ENV = 'DSH_DESKTOP_BUILD_COMMIT'

/** Environment variable that records whether the packaged checkout had uncommitted changes. */
export const DESKTOP_BUILD_DIRTY_ENV = 'DSH_DESKTOP_BUILD_DIRTY'

/** Environment variable that carries the packaged build number. */
export const DESKTOP_BUILD_NUMBER_ENV = 'DSH_DESKTOP_BUILD_NUMBER'

/**
 * Read the checkout's current commit, its build number, and whether it carries uncommitted changes.
 * @param {string} repositoryRoot - Directory to inspect.
 * @returns {{ commit: string, dirty: boolean, number: number }} The commit being packaged, whether its tree was modified, and its commit count.
 */
export function readDesktopBuildCommit(repositoryRoot) {
  const git = (args) => execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' }).trim()
  if (git(['rev-parse', '--is-shallow-repository']) === 'true') {
    throw new Error('desktop build commit: the build number counts commits, so packaging needs complete history; fetch it with git fetch --unshallow')
  }
  return {
    commit: git(['rev-parse', 'HEAD']),
    dirty: git(['status', '--porcelain', '--untracked-files=normal']) !== '',
    number: Number(git(['rev-list', '--count', 'HEAD'])),
  }
}

/**
 * Resolve the commit a parent packaging process recorded.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {{ commit: string, dirty: boolean, number: number } | undefined} The packaged commit, or undefined outside a packaging run.
 */
export function resolveDesktopBuildCommit(env) {
  const commit = env[DESKTOP_BUILD_COMMIT_ENV]?.trim()
  if (commit === undefined || commit === '') return undefined
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`desktop build commit: ${DESKTOP_BUILD_COMMIT_ENV} must be a commit hash`)
  const dirty = env[DESKTOP_BUILD_DIRTY_ENV]?.trim()
  if (dirty !== undefined && dirty !== '' && dirty !== '0' && dirty !== '1') {
    throw new Error(`desktop build commit: ${DESKTOP_BUILD_DIRTY_ENV} must be 0 or 1`)
  }
  const number = env[DESKTOP_BUILD_NUMBER_ENV]?.trim()
  if (number === undefined || !/^[1-9][0-9]*$/u.test(number)) {
    throw new Error(`desktop build commit: ${DESKTOP_BUILD_NUMBER_ENV} must be a positive integer`)
  }
  return { commit, dirty: dirty === '1', number: Number(number) }
}

/**
 * Describe the packaged commit as the environment variables child processes read.
 * @param {{ commit: string, dirty: boolean, number: number }} packaged - Commit, tree state and build number to pass down.
 * @returns {Record<string, string>} Variables to merge into a child environment.
 */
export function desktopBuildCommitEnvironment(packaged) {
  return {
    [DESKTOP_BUILD_COMMIT_ENV]: packaged.commit,
    [DESKTOP_BUILD_DIRTY_ENV]: packaged.dirty ? '1' : '0',
    [DESKTOP_BUILD_NUMBER_ENV]: String(packaged.number),
  }
}
