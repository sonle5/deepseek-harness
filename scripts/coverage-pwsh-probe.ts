/**
 * The pwsh availability probe one coverage run decides with.
 *
 * The probe must ask exactly what the `pwsh-local` suites ask, through the same
 * dependency-free resolver those suites use: on Windows the resolver finds a
 * PowerShell install that is not on `PATH`, so a bare `pwsh` spawn could report
 * "absent" while the real-pwsh cases actually run. A narrower probe would
 * exempt `pwsh-local/src/index.ts` from hosts that execute it.
 *
 * @module
 */
import { spawnSync } from 'node:child_process'
import { resolvePwshPath } from '../packages/shell/pwsh-local/src/resolve.ts'

/** The check the `pwsh-local` suites run before their real-pwsh cases. */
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
  return spawnSync(resolvePwshPath(), [...PWSH_PROBE_ARGV], { encoding: 'utf8' }).status === 0
}
