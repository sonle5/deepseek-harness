/**
 * The pwsh decision one coverage run makes once, for every host it spans.
 *
 * A run whose suites skip for want of `pwsh` exempts
 * `packages/shell/pwsh-local/src/index.ts` from the per-file 100% bar, because
 * the real-pwsh cases never execute there. The decision belongs to the host
 * that runs the suites: the merged report of a shard run executes on a separate
 * host, in its own Node process with its own PATH, and must apply the shard
 * host's answer instead of deciding again from a different `pwsh`.
 *
 * @module
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PWSH_COVERAGE_EXEMPT_PATHS } from './coverage-pwsh-probe.ts'

/** Coverage excludes one decision removes, as Vitest globs. */
export type PwshCoverageExclusions = readonly string[]

/**
 * Excludes implied by a decision.
 * @param exempt - Whether the deciding host's suites skip for want of `pwsh`.
 * @returns The exempt paths, or none when the real-pwsh cases ran.
 */
export function pwshCoverageExclusions(exempt: boolean): PwshCoverageExclusions {
  return exempt ? PWSH_COVERAGE_EXEMPT_PATHS : []
}

/**
 * Read the `pwshExempt` decision a shard manifest records.
 * @param manifest - Absolute or root-relative path of the shard's `shard.json`.
 * @returns The shard host's decision.
 * @throws When the manifest is missing, is not JSON, or records no boolean decision.
 */
export function readManifestPwshExempt(manifest: string): boolean {
  const manifestPath = resolve(manifest)
  if (!existsSync(manifestPath)) throw new Error(`coverage-pwsh-gate: no shard manifest at ${manifestPath}`)
  const content: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const recorded = typeof content === 'object' && content !== null
    ? (content as Record<string, unknown>).pwshExempt
    : undefined
  if (typeof recorded !== 'boolean') {
    throw new Error(`coverage-pwsh-gate: ${manifestPath} records no boolean pwshExempt decision`)
  }
  return recorded
}
