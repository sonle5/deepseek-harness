import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PWSH_COVERAGE_EXEMPT_PATHS } from './coverage-pwsh-probe.ts'
import { pwshCoverageExclusions, readManifestPwshExempt } from './coverage-pwsh-gate.ts'

/** Write one manifest and return its path. */
async function manifest(content: unknown): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), 'pwsh-gate-')), 'shard.json')
  await writeFile(path, JSON.stringify(content))
  return path
}

describe('pwshCoverageExclusions', () => {
  it('exempts the real-pwsh files exactly when the deciding host skipped them', () => {
    expect(pwshCoverageExclusions(true)).toEqual([...PWSH_COVERAGE_EXEMPT_PATHS])
    expect(pwshCoverageExclusions(false)).toEqual([])
  })
})

describe('readManifestPwshExempt', () => {
  it('reads the deciding host\'s answer', async () => {
    expect(readManifestPwshExempt(await manifest({ shard: '1/2', pwshExempt: true }))).toBe(true)
    expect(readManifestPwshExempt(await manifest({ shard: '2/2', pwshExempt: false }))).toBe(false)
  })

  it('refuses a manifest that records no boolean answer', async () => {
    const first = await manifest({ shard: '1/2' })
    const second = await manifest({ pwshExempt: 'yes' })
    expect(() => readManifestPwshExempt(first)).toThrow(/no boolean pwshExempt/)
    expect(() => readManifestPwshExempt(second)).toThrow(/no boolean pwshExempt/)
  })

  it('refuses a missing manifest instead of probing this host', async () => {
    const missing = join(await mkdtemp(join(tmpdir(), 'pwsh-gate-')), 'shard.json')
    expect(() => readManifestPwshExempt(missing)).toThrow(/no shard manifest/)
  })
})
