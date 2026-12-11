import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The probe's spawn result, replaced per case. */
const spawned = vi.hoisted(() => ({ status: 0 as number | null }))

vi.mock('node:child_process', () => ({
  spawnSync: () => ({ status: spawned.status }),
}))

const { pwshCoverageExempt } = await import('./coverage-pwsh-probe.ts')
const { pwshCoverageExclusions } = await import('./coverage-pwsh-gate.ts')

beforeEach(() => { spawned.status = 0 })

describe('pwshCoverageExempt', () => {
  it('is the exemption: a host whose suites skip exempts the files', () => {
    // The suites' readiness check fails here, so their real-pwsh cases skip.
    spawned.status = 1

    expect(pwshCoverageExempt()).toBe(true)
    expect(pwshCoverageExclusions(pwshCoverageExempt())).toContain('packages/shell/pwsh-local/src/index.ts')
  })

  it('leaves the files in the gate on a host that runs the cases', () => {
    spawned.status = 0

    expect(pwshCoverageExempt()).toBe(false)
    expect(pwshCoverageExclusions(pwshCoverageExempt())).toEqual([])
  })

  it('treats a probe that cannot spawn at all as a skip', () => {
    spawned.status = null

    expect(pwshCoverageExempt()).toBe(true)
  })
})
