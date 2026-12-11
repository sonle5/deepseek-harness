/**
 * The pwsh decision one coverage run makes once, for every host it spans.
 *
 * `pwsh-local`'s run/start/lifecycle suites self-skip without a usable `pwsh`,
 * leaving `packages/shell/pwsh-local/src/index.ts` far below the per-file 100%
 * bar, so `vitest.config.ts` exempts that file whenever the suites skip. The
 * probe's answer belongs to the host that runs the suites: a shard host that
 * skips must exempt the file, and the merged report — which runs on a separate
 * host, in its own Node process, with its own PATH — must not re-decide it. A
 * re-decision there can read a different `pwsh` and enforce 100% over branches
 * the shard host deliberately did not execute.
 *
 * @module
 */
import { spawnSync } from 'node:child_process'

/**
 * The check the `pwsh-local` suites run before their real-pwsh cases, against
 * the same dependency-free resolver (`resolvePwshPath`) they use. Keeping the
 * argv here in one place is what ties the exemption to the skip.
 */
export const PWSH_PROBE_ARGV: readonly string[] = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$true']

/** Coverage excludes the exemption removes, read as Vitest globs. */
export const PWSH_COVERAGE_EXEMPT_PATHS: readonly string[] = [
  'packages/shell/pwsh-local/src/index.ts',
  'packages/shell/pwsh-sandbox/src/**/*.ts',
]

/**
 * Probe this host for a usable `pwsh`, exactly as the suites do.
 * @returns True when the real-pwsh cases run here; false when they skip.
 */
export function probePwshCoverage(): boolean {
  return spawnSync('pwsh', [...PWSH_PROBE_ARGV], { encoding: 'utf8' }).status === 0
}
