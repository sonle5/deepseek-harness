import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

interface Step {
  id?: string
  name?: string
  if?: string
  uses?: string
  run?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}

const workflow = yaml.load(readFileSync(resolve(import.meta.dirname, '../.github/workflows/macos-release.yml'), 'utf8')) as {
  on: Record<string, unknown>
  permissions: Record<string, string>
  jobs: Record<string, { 'runs-on': string; steps: Step[] }>
}
const steps = workflow.jobs.package!.steps
const step = (name: string): Step => {
  const found = steps.find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`missing step ${name}`)
  return found
}
const SECRETS = Object.keys(step('Select signing mode').env ?? {})

interface ModeSelection {
  status: number | null
  output: string
  summary: string
  stdout: string
}

/** Run the mode selection script with the given secret values and capture its outputs. */
function selectMode(values: Record<string, string>): ModeSelection {
  const directory = mkdtempSync(join(tmpdir(), 'macos-release-mode-'))
  try {
    const output = join(directory, 'output')
    const summary = join(directory, 'summary')
    writeFileSync(output, '')
    writeFileSync(summary, '')
    const env = { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
      ...Object.fromEntries(SECRETS.map(name => [name, values[name] ?? ''])) }
    const result = spawnSync('bash', ['-e', '-c', step('Select signing mode').run!], { env, encoding: 'utf8' })
    return { status: result.status, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8'), stdout: result.stdout }
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

describe('macOS hosted release workflow', () => {
  it('runs on a hosted Apple Silicon Mac for manual and tag releases with read-only permissions', () => {
    expect(workflow.on).toEqual({ workflow_dispatch: null, push: { tags: ['dsh-v*'] } })
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.jobs.package!['runs-on']).toBe('macos-latest')
    expect(step('Select signing mode').env).toEqual(Object.fromEntries(SECRETS.map(name => [name, `\${{ secrets.${name} }}`])))
    expect(SECRETS).toEqual(['MACOS_CERTIFICATE_P12_BASE64', 'MACOS_CERTIFICATE_PASSWORD', 'MACOS_SIGNING_IDENTITY', 'MACOS_TEAM_ID',
      'APPLE_API_KEY_P8_BASE64', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'])
  })

  it.skipIf(process.platform === 'win32')('builds unsigned and says so when no signing secret is configured', () => {
    const result = selectMode({})
    expect(result.status).toBe(0)
    expect(result.output).toBe('mode=unsigned\n')
    expect(result.summary).toContain('UNSIGNED')
    expect(result.stdout).toContain('::warning::')
  })

  it.skipIf(process.platform === 'win32')('signs when every signing secret is configured', () => {
    const result = selectMode(Object.fromEntries(SECRETS.map(name => [name, 'configured'])))
    expect(result.status).toBe(0)
    expect(result.output).toBe('mode=signed\n')
    expect(result.summary).toContain('signed and notarized')
  })

  it.skipIf(process.platform === 'win32')('fails and names the missing secrets when only some are configured', () => {
    const result = selectMode({ MACOS_CERTIFICATE_P12_BASE64: 'configured', MACOS_TEAM_ID: 'configured' })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe('')
    expect(result.stdout).toContain('::error::')
    expect(result.stdout).toContain('APPLE_API_ISSUER')
    expect(result.stdout).not.toContain('MACOS_TEAM_ID MACOS')
  })

  it('gates every signing step on the signed mode and packages through the existing commands', () => {
    for (const name of ['Write signing configuration', 'Check signing configuration', 'Build and stage notarized Computer Use helpers']) {
      expect(step(name).if).toBe("steps.mode.outputs.mode == 'signed'")
    }
    const build = step('Build installer').run!
    expect(build).toContain('pnpm run package:desktop:mac:arm64\n')
    expect(build).toContain('pnpm run package:desktop:mac:arm64:unsigned')
    expect(step('Check signing configuration').run).toBe('pnpm run package:desktop:mac:arm64 --check')
    for (const candidate of steps) expect(candidate.run ?? '').not.toContain('${{')
  })

  it('records Gatekeeper evidence and fails a signed build that Gatekeeper rejects', () => {
    const assess = step('Record Gatekeeper assessment').run!
    expect(assess).toContain('spctl -a -vv "$app" 2>&1 || true')
    expect(assess).toContain('codesign -dv "$app"')
    expect(assess).toMatch(/if \[\[ "\$MODE" = signed \]\]; then\n\s+spctl -a -vv "\$app"\n\s+xcrun stapler validate/u)
  })

  it('keeps decoded credentials outside the checkout and removes them afterwards', () => {
    const write = step('Write signing configuration').run!
    expect(write).toContain('export SIGNING_DIR="$RUNNER_TEMP/macos-signing"')
    expect(write).toContain('umask 077')
    expect(step('Remove signing material')).toMatchObject({ if: 'always()', run: 'rm -rf "$RUNNER_TEMP/macos-signing" apps/desktop/.env.macos' })
    expect(steps.find(candidate => candidate.uses?.startsWith('actions/checkout@'))?.with).toEqual({ 'persist-credentials': false })
  })
})
