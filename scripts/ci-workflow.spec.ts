import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

function evaluateRunsOn(selector: unknown, context: Record<string, unknown>): unknown {
  if (typeof selector !== 'string') throw new TypeError('Runner selector must be a string')
  return runInNewContext(selector.trim().slice(3, -2), context, { timeout: 1000 })
}

const root = resolve(import.meta.dirname, '..')
const masterPush = "(github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop')"
const runnerPrivatePnpmDestination = /^\$\{\{ runner\.temp \}\}\/setup-pnpm-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}$/
const nativeWindowsPnpmDestination = '${{ runner.temp }}/setup-pnpm-js-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.job }}'

/** Assert one coverage shard restores platform-scoped timings and never saves them. */
function expectCoverageShardTimingRestore(lanes: Record<string, unknown>[], prefix: string): string {
  const key = prefix + '${{ github.run_id }}-${{ github.run_attempt }}'
  const restore = lanes.findIndex(step => step.name === 'Restore coverage duration history')
  expect(restore).toBeGreaterThan(lanes.findIndex(step => step.uses === 'actions/checkout@v7.0.1'))
  expect(lanes.findIndex(step => step.run === 'pnpm run check:ci:coverage-shard')).toBeGreaterThan(restore)
  expect(lanes[restore]).toMatchObject({
    uses: 'actions/cache/restore@v6.1.0',
    with: { path: '.coverage-times.json', key, 'restore-keys': `${prefix}\n` },
  })
  expect(lanes.filter(step => isRecord(step.with) && step.with.path === '.coverage-times.json' && step.uses === 'actions/cache/save@v6.1.0')).toEqual([])
  return key
}

describe('CI workflow', () => {
  it('keeps at most twenty-one worker jobs active across PR workflows while Python runtime targets follow the SDK suite', () => {
    const ci = loadWorkflow('.github/workflows/ci.yml')
    const ciWindows = loadWorkflow('.github/workflows/ci-windows.yml')
    const ciPython = loadWorkflow('.github/workflows/ci-python.yml')
    const compatibility = workflowJob(ci, 'node-compat')
    const runtime = workflowJob(ciPython, 'python-runtime')
    if (!isRecord(ci.jobs)
      || !isRecord(ciWindows.jobs)
      || !isRecord(ciPython.jobs)
      || !isRecord(compatibility.strategy)
      || !isRecord(runtime.with)) {
      throw new TypeError('CI, CI Windows, and CI Python must define jobs, compatibility scheduling, and runtime inputs')
    }
    const compatibilityLimit = compatibility.strategy['max-parallel']
    const targets = runtime.with.targets
    if (typeof compatibilityLimit !== 'number' || typeof targets !== 'string') {
      throw new TypeError('CI requires a numeric compatibility limit and explicit runtime targets')
    }
    expect(Number.isInteger(compatibilityLimit)).toBe(true)
    expect(compatibilityLimit).toBeGreaterThan(0)
    expect(compatibilityLimit).toBe(2)
    expect(compatibility.strategy).toMatchObject({
      'fail-fast': false,
      matrix: { include: [{ node: '24.22.3' }, { node: 26 }] },
    })
    const pullRequestTargets = evaluateRunsOn(targets, { github: { event_name: 'pull_request' } })
    if (typeof pullRequestTargets !== 'string') throw new TypeError('CI Python targets must resolve to a string')
    expect(workflowJob(ci, 'all-checks-passed').needs).toContain('node-compat')
    // The web snapshot shards are the only other matrix: one job, one runner per shard.
    const webSnapshot = workflowJob(ci, 'node-24-web-snapshot')
    expect(webSnapshot.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2] } })
    const webSnapshotShards = isRecord(webSnapshot.strategy) && isRecord(webSnapshot.strategy.matrix)
      && Array.isArray(webSnapshot.strategy.matrix.shard) ? webSnapshot.strategy.matrix.shard.length : 0
    // Coverage runs two instrumented file shards as one matrix; its report job
    // starts only after both finish.
    const coverage = workflowJob(ci, 'node-24-coverage')
    expect(coverage.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2] } })
    expect(coverage.name).toBe('node 24 / coverage ${{ matrix.shard }}/2')
    const coverageLanes = isRecord(coverage.strategy) && isRecord(coverage.strategy.matrix)
      && Array.isArray(coverage.strategy.matrix.shard) ? coverage.strategy.matrix.shard.length : 0
    expect(coverageLanes).toBe(2)
    expect(workflowJob(ci, 'node-24-coverage-report').needs).toBe('node-24-coverage')
    // The merge is CPU- and heap-bound; it runs on 8-vCPU pools.
    const reportRunner = String(workflowJob(ci, 'node-24-coverage-report')['runs-on'])
    expect(reportRunner).toContain("'blacksmith-8vcpu-ubuntu-2404'")
    expect(reportRunner).toContain("'dsh-ubuntu-24-04-8core'")
    // Windows coverage has the same two-shard fan-out and merged report.
    const windowsCoverage = workflowJob(ciWindows, 'windows-coverage')
    expect(windowsCoverage.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2] } })
    expect(windowsCoverage.name).toBe('windows node 24 / coverage ${{ matrix.shard }}/2')
    const windowsCoverageLanes = isRecord(windowsCoverage.strategy) && isRecord(windowsCoverage.strategy.matrix)
      && Array.isArray(windowsCoverage.strategy.matrix.shard) ? windowsCoverage.strategy.matrix.shard.length : 0
    expect(windowsCoverageLanes).toBe(2)
    expect(workflowJob(ciWindows, 'windows-coverage-report').needs).toBe('windows-coverage')
    const windowsReportRunner = String(workflowJob(ciWindows, 'windows-coverage-report')['runs-on'])
    expect(windowsReportRunner).toContain("'blacksmith-8vcpu-windows-2025'")
    expect(windowsReportRunner).toContain("'dsh-windows-2025-8core'")
    // The two benchmark phases run as one matrix; their report job renders after them.
    const bench = workflowJob(ci, 'node-24-bench')
    expect(bench.strategy).toEqual({
      'fail-fast': false,
      matrix: { include: [{ shard: 1, phase: 'first' }, { shard: 2, phase: 'last' }] },
    })
    const benchPhases = isRecord(bench.strategy) && isRecord(bench.strategy.matrix)
      && Array.isArray(bench.strategy.matrix.include) ? bench.strategy.matrix.include.length : 0
    expect(workflowJob(ci, 'node-24-bench-report').needs).toBe('node-24-bench')
    const ordinaryJobs = Object.entries(ci.jobs)
      .filter(([name]) => !['node-compat', 'all-checks-passed', 'publisher-isolated', 'node-24-web-snapshot', 'node-24-coverage', 'node-24-coverage-report', 'node-24-bench', 'node-24-bench-report'].includes(name))
    for (const [name, job] of ordinaryJobs) {
      if (!isRecord(job)) throw new TypeError(`${name} must define a job`)
      expect(job).not.toHaveProperty('strategy')
      expect(job).not.toHaveProperty('uses')
    }
    // Publisher smokes, compatibility legs, and the Windows build start
    // independently of one another; the verdicts still require all of them.
    expect(compatibility.needs).toBeUndefined()
    const publisherStrategy = workflowJob(ci, 'publisher-isolated').strategy
    if (!isRecord(publisherStrategy) || !isRecord(publisherStrategy.matrix)
      || !Array.isArray(publisherStrategy.matrix.os) || typeof publisherStrategy['max-parallel'] !== 'number') {
      throw new TypeError('publisher-isolated must define an os matrix and max-parallel')
    }
    const publisherLanes = publisherStrategy.matrix.os.length
    expect(publisherStrategy['max-parallel']).toBe(publisherLanes)
    expect(publisherStrategy.matrix.os).toEqual(['linux', 'macos'])
    expect(workflowJob(ciWindows, 'windows-build').needs).toBeUndefined()
    expect(workflowJob(ciWindows, 'windows-publisher').defaults).toEqual({ run: { shell: 'pwsh' } })
    // Python reports its own required verdict, so neither its jobs nor a
    // reusable workflow caller remain in the Linux or Windows workflow.
    expect(Object.keys(ci.jobs).filter(name => name.startsWith('python'))).toEqual([])
    expect(Object.keys(ciWindows.jobs)).not.toContain('python-runtime')

    const pythonSdk = workflowJob(ciPython, 'python-sdk')
    expect(pythonSdk).not.toHaveProperty('strategy')
    expect(pythonSdk).not.toHaveProperty('uses')
    expect(runtime.needs).toBe('python-sdk')
    expect(runtime.strategy).toBeUndefined()
    expect(evaluateRunsOn(runtime.with.targets, { github: { event_name: 'pull_request' } })).toBe('node24-linux-x64,node24-win-x64')
    expect(runtime.uses).toBe('./.github/workflows/build-exe-for-python-sdk.yml')
    const windowsJobs = Object.entries(ciWindows.jobs)
      .filter(([name]) => !['windows-checks-passed', 'windows-publisher', 'windows-coverage', 'windows-coverage-report'].includes(name))
    for (const [name, job] of windowsJobs) {
      if (!isRecord(job)) throw new TypeError(`${name} must define a job`)
      expect(job).not.toHaveProperty('strategy')
      expect(job).not.toHaveProperty('uses')
    }

    const builder = loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml')
    if (!isRecord(builder.jobs)) throw new TypeError('Python runtime builder must define jobs')
    expect(Object.keys(builder.jobs).sort()).toEqual(['build', 'plan', 'sdk-wheel'])
    const plan = workflowJob(builder, 'plan')
    const wheel = workflowJob(builder, 'sdk-wheel')
    const build = workflowJob(builder, 'build')
    expect(plan.needs).toBeUndefined()
    expect(plan.strategy).toBeUndefined()
    expect(plan.uses).toBeUndefined()
    expect(wheel.needs).toBe('plan')
    expect(wheel.strategy).toBeUndefined()
    expect(wheel.uses).toBeUndefined()
    expect(build.needs).toEqual(['plan', 'sdk-wheel'])
    expect(build.uses).toBeUndefined()
    if (!isRecord(build.strategy)) throw new TypeError('Python runtime build must define its target matrix')
    expect(build.strategy.matrix).toEqual({ include: '${{ fromJSON(needs.plan.outputs.matrix) }}' })

    // Python's runtime targets start only after the SDK suite; Windows starts
    // immediately. Plan and wheel stages precede the two-target matrix.
    // Windows coverage counts its two shards, and the publisher smoke now
    // overlaps the build; the report job starts after the shards and is not
    // counted.
    const windowsActive = windowsJobs.length + windowsCoverageLanes + 1
    // The lint lane owns its own runner, so it raises the ceiling by one; the
    // self-hosted failover pool is still admitted only up to its own limit.
    // The build job and the jobs that need it never run together, so the
    // Linux peak is the larger of two phases: the build beside the jobs that
    // do not need it, or its downstream jobs beside them. Coverage counts its
    // two shards and the benchmarks their two phases; the coverage and
    // benchmark report jobs start after them and are not counted.
    const needsBuild = (job: unknown): boolean => isRecord(job) && [job.needs].flat().includes('node-24-build')
    expect(ordinaryJobs.map(([name]) => name)).toContain('node-24-build')
    expect(needsBuild(webSnapshot)).toBe(true)
    expect(needsBuild(bench)).toBe(true)
    expect(needsBuild(coverage)).toBe(false)
    const afterBuild = ordinaryJobs.filter(([, job]) => needsBuild(job)).length
    const besideBuild = ordinaryJobs.length - afterBuild - 1
    const whileBuilding = besideBuild + 1 + coverageLanes + publisherLanes
    const onBuildOutput = besideBuild + afterBuild + webSnapshotShards + coverageLanes + benchPhases + publisherLanes
    const linuxActive = Math.max(whileBuilding, onBuildOutput)
    const beforeSdk = linuxActive + compatibilityLimit + windowsActive + 1
    const afterSdk = linuxActive + compatibilityLimit + windowsActive + Math.max(1, pullRequestTargets.split(',').length)
    expect(beforeSdk).toBeLessThanOrEqual(21)
    expect(afterSdk).toBeLessThanOrEqual(21)
  })

  it('keeps required PR verdicts covering runtime and publisher jobs', () => {
    const verdicts = [
      ['ci.yml', 'all-checks-passed'],
      ['ci-windows.yml', 'windows-checks-passed'],
      ['ci-python.yml', 'python-checks-passed'],
    ] as const
    const blocking: string[] = []
    for (const [file, name] of verdicts) {
      const workflow = loadWorkflow('.github/workflows/' + file)
      const verdict = workflowJob(workflow, name)
      if (!isRecord(workflow.jobs) || !Array.isArray(verdict.needs)) {
        throw new TypeError(`${file} must define jobs and the ${name} verdict needs`)
      }
      const jobs = workflow.jobs
      expect(verdict.needs.every(id => typeof id === 'string' && id in jobs)).toBe(true)
      blocking.push(...(verdict.needs as string[]))
    }
    // A job the verdict does not list must be needed by one it lists: a failed
    // coverage shard skips its report job, and the verdict fails on a skip.
    const ci = loadWorkflow('.github/workflows/ci.yml')
    if (!isRecord(ci.jobs)) throw new TypeError('ci.yml must define jobs')
    const covered = new Set<string>()
    const visit = (id: string): void => {
      if (covered.has(id)) return
      covered.add(id)
      const needs = workflowJob(ci, id).needs
      for (const need of Array.isArray(needs) ? needs : typeof needs === 'string' ? [needs] : []) {
        if (typeof need === 'string') visit(need)
      }
    }
    for (const id of workflowJob(ci, 'all-checks-passed').needs as string[]) visit(id)
    // The benchmark report only renders results; node-24-bench owns the verdict.
    const bookkeeping = ['all-checks-passed', 'node-24-bench-report']
    expect(Object.keys(ci.jobs).filter(id => !bookkeeping.includes(id) && !covered.has(id))).toEqual([])
    expect(blocking).not.toContain('node-24-bench-report')
    expect(blocking).not.toContain('node-24-coverage')
    // Every blocking lane must contribute to a branch-protection verdict.
    expect(blocking.sort()).toEqual([
      'node-24',
      'node-24-bench',
      'node-24-build',
      'node-24-consumers',
      'node-24-coverage-report',
      'node-24-lint',
      'node-24-typecheck-cross-check',
      'node-24-web-snapshot',
      'node-compat',
      'publisher-isolated',
      'python-runtime',
      'python-sdk',
      'windows-build',
      'windows-coverage',
      'windows-coverage-report',
      'windows-native-tests',
      'windows-publisher',
    ])
  })

  it('type-checks pull requests a second time with the other TypeScript major, after the build', () => {
    const ci = loadWorkflow('.github/workflows/ci.yml')
    const crossCheck = workflowJob(ci, 'node-24-typecheck-cross-check')
    const lint = workflowJob(ci, 'node-24-lint')
    if (!Array.isArray(crossCheck.steps) || !Array.isArray(lint.steps)) {
      throw new TypeError('The cross-check and lint jobs must define steps')
    }
    expect(crossCheck.name).toBe('node 24 / typecheck (other TypeScript major)')
    expect(crossCheck.needs).toBe('node-24-build')
    expect(crossCheck['runs-on']).toBe(lint['runs-on'])
    // Serial steps keep the two faces' compilations apart; a required check must not fail intermittently.
    expect(crossCheck.env).toEqual({ DSH_GATE_CONCURRENCY: '1' })
    // It compiles a clean checkout: every step before the type check is a step of the lint lane, and none
    // restores the build output, whose incremental state the other major does not accept.
    expect(crossCheck.steps.slice(0, -1)).toEqual(lint.steps.slice(0, -2))
    expect(crossCheck.steps.at(-1)).toEqual({ name: 'Type-check with the other TypeScript major', run: 'pnpm run typecheck:cross-check' })
    expect(JSON.stringify(crossCheck.steps)).not.toContain('build-output')
    // The job names no compiler: the compiler that builds on the runner decides which one checks.
    expect(JSON.stringify(crossCheck)).not.toMatch(/typescript[67]|tsrs|DSH_TYPESCRIPT_COMPILER/)
    const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(scripts.scripts['typecheck:cross-check']).toBe('tsx scripts/build.ts --scope typecheck --cross-check')
  })

  it('passes the experimental compiler switch to every workflow from one repository variable', () => {
    const files = readdirSync(resolve(root, '.github/workflows')).filter(file => /\.ya?ml$/.test(file))
    expect(files).toEqual(expect.arrayContaining(['ci.yml', 'ci-windows.yml', 'ci-master.yml', 'ci-standby.yml', 'release-publish.yml']))
    for (const file of files) {
      const workflow = loadWorkflow(`.github/workflows/${file}`)
      // Every file carries the line, whether or not its jobs compile: a reusable workflow does not inherit the
      // env of its caller. An unset repository variable expands to the empty string, which leaves the switch off.
      expect(
        isRecord(workflow.env) ? workflow.env.DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER : undefined,
        `${file} must pass the experimental compiler switch in its top-level env`,
      ).toBe('${{ vars.DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER }}')
      // No job or step sets the switch or names a compiler, so the variable alone decides for every workflow.
      expect(JSON.stringify(workflow.jobs), `${file} must not set the switch or name a compiler in a job`)
        .not.toMatch(/DSH_(?:EXPERIMENTAL_)?TYPESCRIPT_COMPILER|\btypescript[67]\b|\btsrs\b/)
    }
  })

  it('retains aggregate diagnostics in required builds and protected publication', () => {
    for (const [file, name, command] of [
      ['ci.yml', 'node-24-build', 'pnpm run check:ci:build'],
      ['ci.yml', 'node-24-consumers', 'pnpm run check:ci:consumers-prebuilt'],
      ['ci.yml', 'node-24-web-snapshot', 'pnpm run check:ci:web-snapshot-prebuilt'],
      ['ci-windows.yml', 'windows-build', 'pnpm run check:ci:windows-blocking'],
    ] as const) {
      const job = workflowJob(loadWorkflow('.github/workflows/' + file), name)
      expect(job.steps).toContainEqual(expect.objectContaining({ run: command }))
    }
    for (const [file, command] of [
      ['release-publish.yml', 'pnpm run build:official --serial'],
      ['release-vendor-publish.yml', 'pnpm run build:lib:host'],
    ] as const) {
      expect(workflowJob(loadWorkflow('.github/workflows/' + file), 'pack').steps)
        .toContainEqual(expect.objectContaining({ name: 'Build', run: command }))
    }
    const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    const hostSteps = scripts.scripts['build:lib:host']!.split(' && ')
    expect(hostSteps[0]).toBe('tsx scripts/compile-referenced-projects.ts host-libraries')
    expect(hostSteps).toContain('tsc-compat -p tsconfig.host.json')
    expect(hostSteps.at(-1)).toBe('pnpm --filter @deepseek-ai/dsh-desktop run bundle')
    expect(scripts.scripts['build:lib:client']).toContain('tsc-compat -b tsconfig.client.json')
    expect(scripts.scripts.typecheck).toBe('tsx scripts/build.ts --scope typecheck')
  })

  it('node-24-web-snapshot installs browsers over HTTPS archives while the build output downloads', () => {
    const jobName = 'node-24-web-snapshot'
    const job = workflowJob(loadWorkflow('.github/workflows/ci.yml'), jobName)
    if (!Array.isArray(job.steps)) throw new TypeError(`${jobName} must define steps`)
    const names = job.steps.map(step => isRecord(step) ? step.name : undefined)
    const order = ['Install dependencies and prepare bubblewrap', 'Use HTTPS for Ubuntu archives',
      'Start Playwright browser install', 'Download build output', 'Unpack build output',
      'Wait for Playwright browsers', 'Run web browser snapshot shard'].map(name => names.indexOf(name))
    expect(order).not.toContain(-1)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(isRecord(job.env) && 'DSH_CI_PLAYWRIGHT_INSTALL' in job.env).toBe(false)
    const start: unknown = job.steps.find(step => isRecord(step) && step.name === 'Start Playwright browser install')
    if (!isRecord(start) || !isRecord(start.env)) throw new TypeError('the Playwright install step must define env')
    expect(String(start.env.PLAYWRIGHT_INSTALL_MODE)).toContain("&& 'browsers' || 'with-deps'")
    expect(String(start.run)).toContain('exec playwright install "${deps[@]}" chromium webkit')
  })

  it('writes the web snapshot shard shares once for every shard', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-24-web-snapshot')
    expect(job.name).toBe('node 24 / web snapshots ${{ matrix.shard }}/2')
    expect(job.env).toMatchObject({ DSH_WEB_SNAPSHOT_SHARD: '${{ matrix.shard }}/2', DSH_WEB_SNAPSHOT_SHARD_SHARES: '0.54,0.46' })
  })

  it('builds the Linux Office runtime beside the consumer gates and fails on its status', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-24-consumers')
    if (!Array.isArray(job.steps)) throw new TypeError('node-24-consumers must define steps')
    const names = job.steps.map(step => isRecord(step) ? step.name : undefined)
    expect(names.slice(-3)).toEqual(['Start the Linux Office runtime build', 'Run compatibility, snapshot, and artifact gates', 'Wait for the Linux Office runtime'])
    expect(job.steps.at(-1)).toMatchObject({ if: "${{ !cancelled() && steps.office-runtime.outcome == 'success' }}" })
    const start: unknown = job.steps.at(-3)
    if (!isRecord(start)) throw new TypeError('the Office runtime step must be a mapping')
    expect(start.id).toBe('office-runtime')
    expect(String(start.run)).toContain('pnpm run prepare:primary-runtime --target linux-x64')
  })

  it('selects artifact builds only for PR release and API rehearsals', () => {
    const official = "${{ github.event_name == 'pull_request' && 'pnpm run build:artifacts --profile official' || 'pnpm run build:official' }}"
    // release:pack refuses to pack the @deepseek-ai/dsh documentation a build did not stage, so the PR lane stages it too.
    const release = "${{ github.event_name == 'pull_request' && 'pnpm run build:artifacts --profile official --stage-dsh-docs' || 'pnpm run build:official' }}"
    const vendor = "${{ github.event_name == 'pull_request' && 'pnpm exec tsx scripts/compile-referenced-projects.ts host-libraries' || 'pnpm run build:lib:host' }}"
    for (const [file, jobName, expected] of [
      ['release.yml', 'pack', release],
      ['release-vendor.yml', 'pack', vendor],
      ['e2e.yml', 'e2e', official],
    ] as const) {
      const job = workflowJob(loadWorkflow('.github/workflows/' + file), jobName)
      if (!Array.isArray(job.steps)) throw new TypeError(`${jobName} must define steps`)
      const step = job.steps.filter(isRecord).find(candidate => typeof candidate.run === 'string'
        && (candidate.run.includes('build:artifacts') || candidate.run.includes('host-libraries')))
      expect(step?.run).toBe(expected)
      for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
        const expression = expected.slice('${{ '.length, -' }}'.length)
        const selected: unknown = runInNewContext(expression, { github: { event_name: event } }, { timeout: 1000 })
        expect(selected).toBe(event === 'pull_request'
          ? file === 'release-vendor.yml'
            ? 'pnpm exec tsx scripts/compile-referenced-projects.ts host-libraries'
            : file === 'release.yml' ? 'pnpm run build:artifacts --profile official --stage-dsh-docs' : 'pnpm run build:artifacts --profile official'
          : file === 'release-vendor.yml' ? 'pnpm run build:lib:host' : 'pnpm run build:official')
      }
    }
  })

  it('uses artifact builds on both shared Python CI targets and full builds elsewhere', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml'), 'build')
    if (!Array.isArray(job.steps)) throw new TypeError('Python runtime builder must define steps')
    const steps = job.steps.filter(isRecord)
    const execute = steps.find(step => step.name === 'Build single-exe')
    expect(steps.some(step => step.run === 'pnpm run build:artifacts')).toBe(false)
    expect(execute).toMatchObject({
      env: { DSH_BUILD_CLIENT_PROFILE: 'official' },
    })
    if (typeof execute?.run !== 'string') throw new TypeError('Python executable builder must define a command')
    const expression = [...execute.run.matchAll(/\$\{\{ ([^{}]+) \}\}/g)]
      .map(match => match[1]).find(value => value?.startsWith('inputs.ci'))
    if (expression === undefined) throw new TypeError('Python executable builder must select its build mode')
    for (const [target, os, ciFlag, fullFlag] of [
      ['node24-linux-x64', 'Linux', '--build-artifacts', '--serial-build'],
      ['node24-win-x64', 'Windows', '--build-artifacts', ''],
      ['node24-linux-arm64', 'Linux', '--serial-build', '--serial-build'],
      ['node24-macos-arm64', 'macOS', '', ''],
      ['node24-macos-x64', 'macOS', '', ''],
    ]) {
      for (const [event, ci, release] of [
        ['push', true, false], ['pull_request', true, false],
        ['workflow_dispatch', false, false], ['workflow_dispatch', false, true],
      ] as const) {
        const context = { inputs: { ci, release }, github: { event_name: event }, runner: { os }, matrix: { target } }
        const selected: unknown = runInNewContext(expression, context, { timeout: 1000 })
        expect(selected, `${target} ${event} release=${release}`).toBe(ci ? ciFlag : fullFlag)
      }
    }
  })

  it('installs the Python 3.10 toolchain with uv in the SDK wheel and executable builder jobs', () => {
    const workflow = loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml')
    const stepsOf = (name: string): Record<string, unknown>[] => {
      const steps = workflowJob(workflow, name).steps
      if (!Array.isArray(steps)) throw new TypeError(`${name} must define steps`)
      return steps.filter(isRecord)
    }
    // setup-python rewrites AGENT_TOOLSDIRECTORY to /Users/runner/hostedtoolcache
    // on macOS, which a self-hosted Mac cannot create, and its installer needs
    // an admin pkg target. The uv toolchain stays under the runner's HOME.
    for (const name of ['sdk-wheel', 'build']) {
      const uses = stepsOf(name).map(step => step.uses)
      expect(uses.filter(value => typeof value === 'string' && value.startsWith('actions/setup-python@')), name).toEqual([])
      expect(uses.filter(value => typeof value === 'string' && value.startsWith('astral-sh/setup-uv@')), name).toHaveLength(1)
      expect(JSON.stringify(workflowJob(workflow, name)), name).not.toContain('uv==')
    }
    const wheel = stepsOf('sdk-wheel')
    // The SDK wheel job builds no artifacts that need its cache, so it
    // restores the managed interpreter alone.
    expect(wheel.find(step => typeof step.uses === 'string' && step.uses.startsWith('astral-sh/setup-uv@')))
      .toMatchObject({ with: { version: '0.11.23', 'python-version': '3.10', 'cache-python': true } })

    // setup-uv exports only UV_PYTHON, so the jobs must also put the managed
    // interpreter first on PATH before any later `python` runs. The build job
    // also covers node24-win-x64, where bash and python.exe apply.
    const installKey = 'setup-python-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.job }}'
    const interpreterDirectory = '${{ runner.temp }}/' + installKey
    for (const name of ['sdk-wheel', 'build']) {
      const setupUv = stepsOf(name).find(step => typeof step.uses === 'string' && step.uses.startsWith('astral-sh/setup-uv@'))
      const install = stepsOf(name).find(step => step.name === 'Install Python 3.10')
      expect(install).toBeDefined()
      // setup-uv caches its own interpreter directory, so the job must make it
      // the one the install step writes for `cache-python` to cover anything.
      expect(setupUv?.env, name).toMatchObject({ UV_PYTHON_INSTALL_DIR: interpreterDirectory })
      expect(install?.shell, name).toBe('bash')
      expect(String(install?.run), name).toContain('uv python install 3.10 --no-bin')
      expect(String(install?.run), name).toContain('$(dirname "$(uv python find 3.10)")')
      // Windows runs the step under bash and its later Python steps under pwsh,
      // which reads GITHUB_PATH entries unchanged, so the entry is the native
      // Windows form; python.exe resolves from the bare name as well.
      expect(String(install?.run), name).toContain('if command -v cygpath >/dev/null 2>&1; then')
      expect(String(install?.run), name).toContain('python_exe="$python_bin/python.exe"')
      expect(String(install?.run), name).toContain('python_bin="$(cygpath -w "$python_bin")"')
      expect(String(install?.run), name).toContain('echo "$python_bin" >> "$GITHUB_PATH"')
      expect(String(install?.run), name).not.toContain('cygpath -u')
      // Later steps read PATH only, so the job proves the `python` they see is
      // the managed 3.10 rather than the image interpreter.
      const verify = stepsOf(name).find(step => step.name === 'Verify python resolves to 3.10')
      expect(verify, name).toMatchObject({ shell: 'bash' })
      expect(String(verify?.run), name).toContain('[ "$version" = 3.10 ]')
      expect(install?.env, name).toBeUndefined()
    }
    const steps = stepsOf('build')
    const setupIndex = steps.findIndex(step => typeof step.uses === 'string' && step.uses.startsWith('astral-sh/setup-uv@'))
    const nodeIndex = steps.findIndex(step => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node@'))
    expect(setupIndex).toBeGreaterThan(nodeIndex)
    // The persistent Mac exports uv to its own tool directories so later runs
    // reuse it instead of sharing one machine-wide binary.
    const toolDirectory = '${{ runner.temp }}/setup-uv-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.job }}'
    expect(steps[setupIndex]).toMatchObject({
      with: {
        version: '0.11.23',
        'python-version': '3.10',
        'tool-dir': `${toolDirectory}/tools`,
        'tool-bin-dir': `${toolDirectory}/bin`,
      },
    })
  })

  it('prepares confinement before Node compatibility smokes', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-compat')
    if (!Array.isArray(job.steps)) throw new TypeError('Node compatibility job must define steps')
    const steps = job.steps.filter(isRecord)
    const preparation = steps.findIndex(step => step.run === 'bash scripts/prepare-ci-bubblewrap.sh')
    const smoke = steps.findIndex(step => step.run === 'pnpm run check:node-compat')
    expect(preparation).toBeGreaterThanOrEqual(0)
    expect(smoke).toBeGreaterThan(preparation)
    expect(steps[preparation]).not.toHaveProperty('continue-on-error', true)
  })

  it('separates publisher legs that never acquired a runner from publisher failures', async () => {
    const ci = loadWorkflow('.github/workflows/ci.yml')
    const compatibility = workflowJob(ci, 'node-compat')
    const verdict = workflowJob(ci, 'all-checks-passed')
    // node-compat runs beside the publisher smoke, so an abandoned publisher leg
    // cannot skip it; all-checks-passed still requires both jobs.
    expect(compatibility.if).toBe("(github.event_name == 'pull_request' && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))")
    expect(verdict.permissions).toEqual({ actions: 'read' })
    if (!Array.isArray(verdict.steps)) throw new TypeError('the verdict must define steps')
    const steps = verdict.steps.filter(isRecord)
    const blanket = steps.find(step => step.name === 'Fail if any needed job did not succeed')
    expect(blanket?.if).not.toContain('abandoned')
    const classify = steps.find(step => step.name === 'Classify abandoned publisher legs')
    expect(classify?.if).toBe("needs.publisher-isolated.result == 'abandoned'")
    expect(classify?.uses).toBe('actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3')
    const script = isRecord(classify?.with) ? classify.with.script : undefined
    if (typeof script !== 'string') throw new TypeError('the publisher classification step must run a script')

    // Job lists follow GET /actions/runs/{id}/attempts/{n}/jobs for a run whose
    // macOS leg GitHub abandoned with no runner and zero steps.
    const classifyJobs = async (jobs: { name: string; conclusion: string; runner_id: number }[]) => {
      const warnings: string[] = []
      const failures: string[] = []
      const requests: unknown[] = []
      const listJobsForWorkflowRunAttempt = Symbol('listJobsForWorkflowRunAttempt')
      await runInNewContext(`(async () => {\n${script}\n})()`, {
        github: {
          rest: { actions: { listJobsForWorkflowRunAttempt } },
          paginate: async (route: unknown, parameters: unknown) => {
            expect(route).toBe(listJobsForWorkflowRunAttempt)
            requests.push(parameters)
            return jobs
          },
        },
        context: { repo: { owner: 'owner', repo: 'repo' }, runId: 7 },
        core: { warning: (message: string) => warnings.push(message), setFailed: (message: string) => failures.push(message) },
        process: { env: { GITHUB_RUN_ATTEMPT: '2' } },
        Number,
      }, { timeout: 1000 })
      expect(requests).toEqual([{ owner: 'owner', repo: 'repo', run_id: 7, attempt_number: 2, per_page: 100 }])
      return { warnings, failures }
    }
    // GitHub names an unnamed matrix leg `<job id> (<matrix value>)`, which the
    // script matches; derive the fixture names from the workflow itself.
    const publisher = workflowJob(ci, 'publisher-isolated')
    expect(publisher).not.toHaveProperty('name')
    const matrix = isRecord(publisher.strategy) && isRecord(publisher.strategy.matrix) ? publisher.strategy.matrix.os : undefined
    if (!Array.isArray(matrix)) throw new TypeError('the publisher matrix must list operating systems')
    const [linuxName, macosName] = matrix.map(os => `publisher-isolated (${String(os)})`)
    if (linuxName === undefined || macosName === undefined) throw new TypeError('the publisher matrix must list two operating systems')
    expect([linuxName, macosName]).toEqual(['publisher-isolated (linux)', 'publisher-isolated (macos)'])
    if (linuxName === undefined || macosName === undefined) throw new TypeError('the publisher matrix must list two operating systems')
    const linux = { name: linuxName, conclusion: 'success', runner_id: 1000001309 }
    const abandonedMacos = { name: macosName, conclusion: 'cancelled', runner_id: 0 }
    const unrelated = { name: 'node 24 / coverage 2/2', conclusion: 'failure', runner_id: 1000001308 }
    const macosWarning = 'publisher-isolated (macos) never acquired a runner; re-run it when one is available'
    expect(await classifyJobs([linux, unrelated, abandonedMacos])).toEqual({ warnings: [macosWarning], failures: [] })
    // A sibling leg that ran and failed stays a failure in the same abandoned matrix.
    expect(await classifyJobs([{ ...linux, conclusion: 'failure' }, abandonedMacos])).toEqual({
      warnings: [macosWarning],
      failures: ['no publisher-isolated leg succeeded in this run attempt', 'publisher-isolated (linux) ran and concluded failure'],
    })
    // Only the scarce macOS leg may go unacquired, and some leg must have run.
    expect(await classifyJobs([{ ...linux, conclusion: 'cancelled', runner_id: 0 }, abandonedMacos])).toEqual({
      warnings: [macosWarning],
      failures: ['no publisher-isolated leg succeeded in this run attempt', 'publisher-isolated (linux) never acquired a runner'],
    })
    expect(await classifyJobs([unrelated])).toEqual({ warnings: [], failures: ['no publisher-isolated leg succeeded in this run attempt'] })
  })

  it.skipIf(process.platform === 'win32')('installs and loads the publisher outside the runner workspace node_modules', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'publisher-isolated')
    if (!Array.isArray(job.steps)) throw new TypeError('the publisher job must define steps')
    const steps = job.steps.filter(isRecord)
    const isolateIndex = steps.findIndex(step => step.id === 'isolate')
    const isolate = steps[isolateIndex]
    const cleanup = steps.find(step => step.name === 'Remove the isolated checkout')
    if (!isolate || typeof isolate.run !== 'string' || !cleanup || typeof cleanup.run !== 'string') throw new TypeError('the publisher job must move and remove its checkout')
    expect(steps.find(step => step.uses === 'actions/checkout@v7.0.1')?.with).toEqual({ 'persist-credentials': false, path: 'publisher-isolated' })
    expect(isolate.env).toEqual({ PUBLISHER_ROOT: '${{ runner.temp }}/publisher-isolated-${{ github.run_id }}-${{ github.run_attempt }}' })
    for (const step of steps.slice(isolateIndex + 1)) {
      if ('working-directory' in step) expect(step['working-directory']).toMatch(/^\$\{\{ env\.PUBLISHER_ROOT \}\}(\/|$)/)
      if (typeof step.uses === 'string' && step.uses.startsWith('pnpm/action-setup@')) {
        expect(step.with).toMatchObject({ package_json_file: '${{ steps.isolate.outputs.package-json }}' })
      }
    }
    expect(steps.at(-1)).toBe(cleanup)
    expect(cleanup.if).toBe("always() && runner.environment == 'self-hosted' && env.PUBLISHER_ROOT != ''")

    // A workspace holding another job's dependencies, as on a self-hosted runner.
    const fixture = mkdtempSync(join(tmpdir(), 'ci-publisher-isolated-'))
    try {
      const workspace = join(fixture, '_work', 'repo', 'repo')
      const runnerTemp = join(fixture, '_work', '_temp')
      const publisherRoot = join(runnerTemp, 'publisher-isolated-7-2')
      mkdirSync(join(workspace, 'node_modules', 'vite'), { recursive: true })
      writeFileSync(join(workspace, 'node_modules', 'vite', 'package.json'), JSON.stringify({ name: 'vite', main: 'index.js' }))
      writeFileSync(join(workspace, 'node_modules', 'vite', 'index.js'), '')
      mkdirSync(join(workspace, 'publisher-isolated'), { recursive: true })
      writeFileSync(join(workspace, 'publisher-isolated', 'package.json'), '{}')
      mkdirSync(runnerTemp, { recursive: true })
      const envFile = join(fixture, 'env')
      const outputFile = join(fixture, 'output')
      const run = (script: string, env: Record<string, string>) => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        cwd: workspace, encoding: 'utf8', timeout: 10_000,
        env: { PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`, GITHUB_WORKSPACE: workspace, GITHUB_ENV: envFile, GITHUB_OUTPUT: outputFile, ...env },
      })
      const resolvesVite = (directory: string) => {
        const child = spawnSync(process.execPath, ['-e', 'require.resolve("vite")'], { cwd: directory, encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH } })
        if (child.status !== 0 && !child.stderr.includes('MODULE_NOT_FOUND')) throw new Error(child.stderr)
        return child.status === 0
      }
      expect(resolvesVite(join(workspace, 'publisher-isolated'))).toBe(true)

      const moved = run(isolate.run, { PUBLISHER_ROOT: publisherRoot })
      expect(moved.status, moved.stderr).toBe(0)
      expect(readFileSync(envFile, 'utf8')).toBe(`PUBLISHER_ROOT=${publisherRoot}\n`)
      const packageJson = /^package-json=(.+)\n$/.exec(readFileSync(outputFile, 'utf8'))?.[1]
      if (packageJson === undefined) throw new TypeError('the move step must output the package.json path')
      expect(resolve(workspace, packageJson)).toBe(join(publisherRoot, 'package.json'))
      expect(existsSync(join(workspace, 'publisher-isolated'))).toBe(false)
      expect(resolvesVite(publisherRoot)).toBe(false)

      const removed = run(cleanup.run, { PUBLISHER_ROOT: publisherRoot })
      expect(removed.status, removed.stderr).toBe(0)
      expect(existsSync(publisherRoot)).toBe(false)
      expect(run(cleanup.run, { PUBLISHER_ROOT: '' }).status).not.toBe(0)
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })


  // Called workflows inherit the caller's name and run ID. These group expressions
  // use only simple property reads, comparisons and short-circuit operators.
  function scheduling(file: string, event: string, ref: string, runId: number, caller?: string) {
    const { name, concurrency } = loadWorkflow('.github/workflows/' + file)
    if (!isRecord(concurrency) || typeof concurrency.group !== 'string') throw new TypeError(`${file} needs a group`)
    const context = {
      github: { workflow: caller ?? name, event_name: event, ref, run_id: String(runId) },
      inputs: { ci: event === 'push' || event === 'pull_request', release: caller === 'Release (Python)' },
    }
    const group = concurrency.group.replace(/\$\{\{[^{}]+\}\}/g, token => String(evaluateRunsOn(token, context)))
    const cancel = concurrency['cancel-in-progress']
    return { group, cancel: typeof cancel === 'string' ? evaluateRunsOn(cancel, context) : cancel }
  }

  it('isolates three consecutive master pushes across callers, platforms and the nested builder', () => {
    const master = 'refs/heads/master'
    const groups = new Set<string>()
    for (const file of ['ci-master.yml', 'ci.yml', 'ci-windows.yml', 'ci-python.yml', 'build-exe-for-python-sdk.yml']) {
      for (const run of [101, 102, 103]) {
        const { group, cancel } = scheduling(file, 'push', master, run, 'CI master')
        expect(cancel, file).toBe(false)
        expect(groups, file).not.toContain(group)
        groups.add(group)
      }
    }
    const manual = scheduling('ci-master.yml', 'workflow_dispatch', master, 104)
    expect(manual.cancel).toBe(true)
    expect(groups).not.toContain(manual.group)
    expect(loadWorkflow('.github/workflows/sandbox.yml').concurrency).toBeUndefined()
  })

  it.each(['release.yml', 'release-vendor.yml', 'node-addon-system.yml'])(
    '%s keeps every master push separate from manual and scheduled runs', (file) => {
      const master = 'refs/heads/master'
      const pushes = [101, 102, 103].map(run => scheduling(file, 'push', master, run))
      const groups = new Set(pushes.map(push => push.group))
      expect(groups.size).toBe(3)
      expect(pushes.every(push => push.cancel === false)).toBe(true)
      expect(groups).not.toContain(scheduling(file, 'workflow_dispatch', master, 104).group)
    },
  )

  it('keeps the latest E2E run per ref', () => {
    for (const [event, ref] of [['schedule', 'refs/heads/develop'], ['workflow_dispatch', 'refs/heads/develop'], ['repository_dispatch', 'refs/heads/develop']] as const) {
      const first = scheduling('e2e.yml', event, ref, 101)
      expect(first.cancel).toBe(true)
      expect(scheduling('e2e.yml', event, ref, 102)).toEqual(first)
    }
  })

  it.each([
    'ci.yml', 'ci-windows.yml', 'ci-python.yml', 'build-exe-for-python-sdk.yml',
    'e2e.yml', 'release.yml', 'release-vendor.yml', 'node-addon-system.yml',
  ])('%s supersedes earlier runs of the same PR only', (file) => {
    const caller = file === 'build-exe-for-python-sdk.yml' ? 'CI Python' : undefined
    const first = scheduling(file, 'pull_request', 'refs/pull/42/merge', 101, caller)
    expect(first.cancel).toBe(true)
    expect(scheduling(file, 'pull_request', 'refs/pull/42/merge', 102, caller)).toEqual(first)
    expect(scheduling(file, 'pull_request', 'refs/pull/43/merge', 103, caller).group).not.toBe(first.group)
  })

  it('keeps release-owned Python builds separate from direct dispatches', () => {
    const file = 'build-exe-for-python-sdk.yml'
    const ref = 'refs/heads/master'
    const release = scheduling(file, 'workflow_dispatch', ref, 101, 'Release (Python)')
    expect(release.cancel).toBe(false)
    expect(scheduling(file, 'workflow_dispatch', ref, 102).group).not.toBe(release.group)
  })

  it('does not cancel protected publication or deployment transactions', () => {
    for (const name of ['release-publish.yml', 'release-vendor-publish.yml']) {
      const publish = workflowJob(loadWorkflow('.github/workflows/' + name), 'publish')
      expect(publish.concurrency).toMatchObject({ 'cancel-in-progress': false })
    }
    for (const name of ['python-release.yml', 'node-addon-system-release.yml', 'docs-pages.yml']) {
      expect(loadWorkflow('.github/workflows/' + name).concurrency).toMatchObject({ 'cancel-in-progress': false })
    }
  })

  it('skips coverage-history uploads on cancellation but retains Wine cleanup', () => {
    const coverage = workflowJob(loadWorkflow('.github/workflows/ci-windows.yml'), 'windows-coverage-report')
    const wine = workflowJob(loadWorkflow('.github/workflows/ci-master.yml'), 'windows')
    expect(coverage.steps).toContainEqual(expect.objectContaining({
      name: 'Save coverage duration history', if: '${{ !cancelled() }}',
    }))
    expect(wine.steps).toContainEqual(expect.objectContaining({ name: 'Shut down wineserver', if: 'always()' }))
  })

  it('restores Linux coverage timings on the shards and saves the merged timings only from the report job', () => {
    const ci = loadWorkflow('.github/workflows/ci.yml')
    const prefix = "coverage-times-Linux-${{ runner.environment }}-${{ vars.DSH_CI_FAILOVER_LINUX || 'enterprise' }}-"
    const stepsOf = (jobName: string): Record<string, unknown>[] => {
      const job = workflowJob(ci, jobName)
      if (!Array.isArray(job.steps)) throw new TypeError(`${jobName} must define steps`)
      return job.steps.filter(isRecord)
    }
    const lanes = stepsOf('node-24-coverage')
    const key = expectCoverageShardTimingRestore(lanes, prefix)
    const report = stepsOf('node-24-coverage-report')
    const merge = report.findIndex(step => step.run === 'pnpm run test:coverage:merge-shards "$RUNNER_TEMP/coverage-shards"')
    expect(report[merge]).toMatchObject({ env: { NODE_OPTIONS: '--max-old-space-size=4096' } })
    expect(lanes.find(step => step.name === 'Upload coverage shard blobs')).toMatchObject({
      with: { name: 'coverage-blobs-linux-${{ matrix.shard }}', overwrite: true },
    })
    expect(report.find(step => step.name === 'Download coverage shard blobs')).toMatchObject({
      with: { pattern: 'coverage-blobs-linux-*', path: '${{ runner.temp }}/coverage-shards' },
    })
    const save = report.findIndex(step => step.name === 'Save coverage duration history')
    expect(merge).toBeGreaterThan(report.findIndex(step => step.uses === 'actions/download-artifact@v8.0.1'))
    expect(save).toBeGreaterThan(merge)
    expect(report[save]).toMatchObject({
      uses: 'actions/cache/save@v6.1.0',
      if: '${{ !cancelled() }}',
      with: { path: '.coverage-times.json', key },
    })
  })

  it('restores Windows coverage timings on the shards and saves the merged timings only from the report job', () => {
    const windows = loadWorkflow('.github/workflows/ci-windows.yml')
    const prefix = "coverage-times-Windows-${{ runner.environment }}-${{ vars.DSH_CI_FAILOVER_WINDOWS || 'enterprise' }}-"
    const stepsOf = (jobName: string): Record<string, unknown>[] => {
      const job = workflowJob(windows, jobName)
      if (!Array.isArray(job.steps)) throw new TypeError(`${jobName} must define steps`)
      return job.steps.filter(isRecord)
    }
    const lanes = stepsOf('windows-coverage')
    const key = expectCoverageShardTimingRestore(lanes, prefix)
    expect(lanes.find(step => step.name === 'Upload coverage shard blobs')).toMatchObject({
      uses: 'actions/upload-artifact@v7.0.1',
      with: {
        name: 'coverage-blobs-windows-${{ matrix.shard }}',
        path: 'coverage/shard/',
        overwrite: true,
      },
    })
    const report = stepsOf('windows-coverage-report')
    expect(report.filter(step => step.name === 'Restore coverage duration history')).toEqual([])
    const download = report.findIndex(step => step.name === 'Download coverage shard blobs')
    expect(report[download]).toMatchObject({
      uses: 'actions/download-artifact@v8.0.1',
      with: { pattern: 'coverage-blobs-windows-*', path: '${{ runner.temp }}/coverage-shards' },
    })
    const merge = report.findIndex(step => step.run === 'pnpm run test:coverage:merge-shards "$env:RUNNER_TEMP/coverage-shards"')
    expect(report[merge]).toMatchObject({
      shell: 'pwsh',
      env: { NODE_OPTIONS: '--max-old-space-size=4096' },
    })
    expect(merge).toBeGreaterThan(download)
    const save = report.findIndex(step => step.name === 'Save coverage duration history')
    expect(save).toBeGreaterThan(merge)
    expect(report[save]).toMatchObject({
      uses: 'actions/cache/save@v6.1.0',
      if: '${{ !cancelled() }}',
      with: { path: '.coverage-times.json', key },
    })
  })

  it('isolates every pnpm action setup destination per runner', () => {
    const files = ['.github/workflows/ci.yml', '.github/workflows/ci-windows.yml', '.github/workflows/ci-master.yml', '.github/workflows/ci-standby.yml']
    const setups: Array<{ jobName: string; step: unknown }> = []
    for (const file of files) {
      const workflow: unknown = yaml.load(readFileSync(resolve(root, file), 'utf8'))
      if (!isRecord(workflow) || !isRecord(workflow.jobs)) throw new TypeError(`${file} must define jobs`)
      for (const [jobName, job] of Object.entries(workflow.jobs)) {
        if (!isRecord(job) || !Array.isArray(job.steps)) continue
        for (const step of job.steps) {
          if (!isRecord(step) || typeof step.uses !== 'string' || !step.uses.startsWith('pnpm/action-setup@')) continue
          setups.push({ jobName, step })
        }
      }
    }

    expect(setups.length).toBeGreaterThan(0)
    for (const { jobName, step } of setups) {
      const stepDest = (step as { with?: { dest?: unknown } }).with?.dest
      if (jobName.startsWith('windows-')) {
        expect(stepDest, `${jobName} must use the native Windows pnpm destination`).toBe(nativeWindowsPnpmDestination)
        expect(step).not.toMatchObject({ with: { standalone: true } })
      } else {
        expect(typeof stepDest, `${jobName} must use a runner-and-run-private pnpm destination`).toBe('string')
        expect(stepDest as string).toMatch(runnerPrivatePnpmDestination)
      }
    }
  })

  it.each(['node-24', 'node-24-coverage', 'node-24-coverage-report', 'node-24-build', 'node-24-typecheck-cross-check', 'node-24-consumers', 'node-24-web-snapshot'])(
    '%s keeps tool and fixture temporary files under runner cleanup',
    (jobName) => {
      const job = workflowJob(loadWorkflow('.github/workflows/ci.yml'), jobName)
      if (!Array.isArray(job.steps)) throw new TypeError(`${jobName} must define steps`)
      expect(job.steps[0]).toEqual({
        name: 'Use runner-owned temporary storage',
        run: [
          'echo "TMPDIR=${{ runner.temp }}" >> "$GITHUB_ENV"',
          ...(jobName === 'node-24-web-snapshot'
            ? ['echo "PLAYWRIGHT_BROWSERS_PATH=${RUNNER_TEMP%/*}/ms-playwright" >> "$GITHUB_ENV"']
            : []),
          '',
        ].join('\n'),
      })
      if (jobName === 'node-24-web-snapshot') {
        const browserCache: unknown = job.steps.find(step => isRecord(step) && isRecord(step.with)
          && step.with.path === '${{ env.PLAYWRIGHT_BROWSERS_PATH }}')
        expect(browserCache).toMatchObject({ uses: 'actions/cache/restore@v6.1.0' })
      }
      const store: unknown = job.steps.find(step => isRecord(step) && step.name === 'Configure pnpm store path')
      expect(store).toMatchObject({
        run: [
          'store_root="$HOME/.local/share/pnpm/store"',
          'echo "PNPM_CONFIG_STORE_DIR=$store_root" >> "$GITHUB_ENV"',
          'store_path=$(PNPM_CONFIG_STORE_DIR="$store_root" pnpm store path --silent)',
          'echo "path=$store_path" >> "$GITHUB_OUTPUT"',
          '',
        ].join('\n'),
      })
      for (const step of job.steps) {
        if (isRecord(step) && isRecord(step.env)) {
          expect(step.env.TMPDIR).toBeUndefined()
          expect(step.env.npm_config_cache).toBeUndefined()
        }
      }
    },
  )

  it('isolates the python SDK exe pnpm setup destination per job', () => {
    const workflow: unknown = yaml.load(readFileSync(resolve(root, '.github/workflows/build-exe-for-python-sdk.yml'), 'utf8'))
    if (!isRecord(workflow) || !isRecord(workflow.jobs)) throw new TypeError('build-exe-for-python-sdk.yml must define jobs')
    const setups: Array<{ step: unknown }> = []
    for (const job of Object.values(workflow.jobs)) {
      if (!isRecord(job) || !Array.isArray(job.steps)) continue
      for (const step of job.steps) {
        if (!isRecord(step) || typeof step.uses !== 'string' || !step.uses.startsWith('pnpm/action-setup@')) continue
        setups.push({ step })
      }
    }
    expect(setups.length).toBeGreaterThan(0)
    for (const { step } of setups) {
      expect(step).toMatchObject({
        with: { dest: nativeWindowsPnpmDestination },
      })
    }
  })

  it('keeps split native Windows PR jobs with failover in their own workflow, plus a master-only standby', () => {
    const workflow = loadWorkflow('.github/workflows/ci.yml')
    const windowsWorkflow = loadWorkflow('.github/workflows/ci-windows.yml')
    const standby = loadWorkflow('.github/workflows/ci-standby.yml')
    if (!isRecord(workflow.jobs)
      || !isRecord(windowsWorkflow.jobs)
      || !isRecord(windowsWorkflow.jobs['windows-build'])
      || !isRecord(windowsWorkflow.jobs['windows-coverage'])
      || !isRecord(windowsWorkflow.jobs['windows-coverage-report'])
      || !isRecord(windowsWorkflow.jobs['windows-native-tests'])
      || !isRecord(windowsWorkflow.jobs['windows-checks-passed'])
      || !isRecord(workflow.jobs['node-24'])
      || !isRecord(workflow.jobs['node-24-coverage'])
      || !isRecord(workflow.jobs['node-24-lint'])
      || !isRecord(workflow.jobs['node-24-bench'])
      || !isRecord(workflow.jobs['node-24-consumers'])
      || !isRecord(workflow.jobs['node-compat'])
      || !isRecord(workflow.jobs['all-checks-passed'])
      || !isRecord(standby.jobs)
      || !isRecord(standby.jobs['serial-windows'])) {
      throw new TypeError('CI workflow must define node-24, node-24-coverage, node-24-lint, node-24-bench, node-24-consumers, node-compat, and all-checks-passed; CI Windows must define windows-build, windows-coverage, windows-coverage-report, windows-native-tests, and windows-checks-passed; ci-standby must define serial-windows')
    }

    const windowsBuild = windowsWorkflow.jobs['windows-build']
    const windowsCoverage = windowsWorkflow.jobs['windows-coverage']
    const windowsCoverageReport = windowsWorkflow.jobs['windows-coverage-report']
    const windowsNativeTests = windowsWorkflow.jobs['windows-native-tests']
    const windowsAggregate = windowsWorkflow.jobs['windows-checks-passed']
    const serialWindows = standby.jobs['serial-windows']
    const node24 = workflow.jobs['node-24']
    const node24Coverage = workflow.jobs['node-24-coverage']
    const node24Bench = workflow.jobs['node-24-bench']
    const node24Consumers = workflow.jobs['node-24-consumers']
    const nodeCompat = workflow.jobs['node-compat']
    const aggregate = workflow.jobs['all-checks-passed']
    if (!Array.isArray(aggregate.needs) || !Array.isArray(windowsAggregate.needs)) {
      throw new TypeError('CI and CI Windows aggregates must define needs')
    }
    expect(Object.keys(workflow.jobs).filter(name => name.startsWith('windows'))).toEqual([])
    // The split native jobs all resolve their pool through the Windows switch.
    for (const [jobName, job, cores, hosted] of [
      ['windows-build', windowsBuild, 16, 'dsh-windows-2025-16core'],
      ['windows-coverage', windowsCoverage, 16, 'dsh-windows-2025-16core'],
      ['windows-coverage-report', windowsCoverageReport, 8, 'dsh-windows-2025-8core'],
      ['windows-native-tests', windowsNativeTests, 2, 'dsh-windows-2025-16core'],
    ] as const) {
      expect(typeof job['runs-on']).toBe('string')
      expect(job['runs-on'], `${jobName} runs-on must use the Windows failover switch`).toContain('DSH_CI_FAILOVER_WINDOWS')
      expect(job['runs-on'], `${jobName} runs-on must not use the Linux failover switch`).not.toContain('DSH_CI_FAILOVER_LINUX')
      expect(job['runs-on']).toContain('self-hosted')
      expect(job['runs-on']).toContain('dsh-win-ci')
      expect(job['runs-on']).toContain(hosted)
      expect(evaluateRunsOn(job['runs-on'], { vars: { DSH_CI_FAILOVER_WINDOWS: 'blacksmith' } }))
        .toBe(`blacksmith-${cores}vcpu-windows-2025`)
      expect(job.if).toBe("(github.event_name == 'pull_request' && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))")
    }

    // windows-build runs the blocking build/site pair.
    expect(windowsBuild.name).toBe('windows node 24 / build & observational')
    const buildSteps = windowsBuild.steps as unknown[]
    const buildCommands = buildSteps.filter((step): step is Record<string, unknown> & { run: string } => (
      isRecord(step) && typeof step.run === 'string'
    ))
    expect(buildCommands.map(step => step.run)).toContain('pnpm run check:ci:windows-blocking')

    // Native Windows installs branch on the workspace filesystem:
    // clone (ReFS block clone) only on ReFS, plain install elsewhere. This
    // keeps the TS6231 store-path leak (see the Windows ReFS store note) out
    // of the self-hosted pool without forcing clone onto hosted NTFS, which
    // rejects copy-on-write. The branch must stay, or a hosted fallback would
    // fail installs with ERR_PNPM_LINKING_FAILED.
    for (const [jobName, job] of [['windows-build', windowsBuild], ['windows-coverage', windowsCoverage], ['windows-coverage-report', windowsCoverageReport], ['windows-native-tests', windowsNativeTests]] as const) {
      const steps = job.steps as unknown[]
      const install = steps.find((step): step is Record<string, unknown> & { run: string } => (
        isRecord(step) && step.name === 'Install (immutable)' && typeof step.run === 'string'
      ))
      expect(install, `${jobName} must define the filesystem-branched install`).toBeDefined()
      expect(install!.run).toContain("$fs -eq 'ReFS'")
      expect(install!.run).toContain('--package-import-method=clone')
      expect(install!.run).toContain('corepack pnpm install')
      // The else branch must keep the plain hosted install as a distinct line
      // (not the corepack clone line, which contains the same substring);
      // dropping it or making both branches clone would force clone onto
      // NTFS, which rejects copy-on-write (ERR_PNPM_LINKING_FAILED). The
      // YAML folded block keeps the first statement on line 1 and folds the
      // rest with leading two-space indents.
      const installLines = install!.run.split('\n').map(line => line.trim())
      expect(installLines).toContain('} else {')
      expect(installLines.some(line => line === 'pnpm install --frozen-lockfile'), `${jobName} else branch must keep the plain hosted install`).toBe(true)
      // The ReFS branch must not use the interpolated empty-flag form, which
      // passes a stray "" positional argument to pnpm.
      expect(install!.run).not.toContain('$cloneFlag')
    }

    expect(windowsCoverage.name).toBe('windows node 24 / coverage ${{ matrix.shard }}/2')
    expect(windowsCoverage.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2] } })
    expect(windowsCoverage.env).toMatchObject({
      DSH_COVERAGE_SHARD: '${{ matrix.shard }}/2',
      DSH_COVERAGE_PARTITIONS: "${{ vars.DSH_CI_FAILOVER_WINDOWS == 'selfhosted' && github.event.pull_request.user.login != 'dependabot[bot]' && '4' || '' }}",
    })
    const coverageSteps = windowsCoverage.steps as unknown[]
    const coverageCommands = coverageSteps.filter((step): step is Record<string, unknown> & { run: string } => (
      isRecord(step) && typeof step.run === 'string'
    ))
    expect(coverageCommands.map(step => step.run)).toContain('pnpm run check:ci:coverage-shard')
    expect(windowsCoverageReport.name).toBe('windows node 24 / coverage report')
    expect(windowsCoverageReport.needs).toBe('windows-coverage')
    expect(windowsCoverageReport['timeout-minutes']).toBe(30)
    const coverageReportSteps = windowsCoverageReport.steps as unknown[]
    const coverageReportCommands = coverageReportSteps.filter((step): step is Record<string, unknown> & { run: string } => (
      isRecord(step) && typeof step.run === 'string'
    ))
    expect(coverageReportCommands.map(step => step.run))
      .toContain('pnpm run test:coverage:merge-shards "$env:RUNNER_TEMP/coverage-shards"')
    // Windows coverage runs zero-build like the Linux lane: workspace imports
    // resolve to src through the tsconfig paths map, and the lib-consuming
    // suites (webworker-packer image-loadable, webworker-runtime
    // transform-corpus, client ui-trajectory client-bundle) self-skip on
    // unbuilt checkouts. The regex catches a regression spelled as
    // 'corepack pnpm run build' or folded into a multi-line run block, which
    // an exact string match would miss.
    for (const commands of [coverageCommands, coverageReportCommands]) {
      expect(commands.every(step => !/\bpnpm\s+run\s+build(?:\s|$)/.test(step.run))).toBe(true)
    }

    // windows-native-tests runs the Windows-specific specs.
    expect(windowsNativeTests.name).toBe('windows node 24 / native tests')
    const nativeTestSteps = windowsNativeTests.steps as unknown[]
    const nativeTestCommands = nativeTestSteps.filter((step): step is Record<string, unknown> & { run: string } => (
      isRecord(step) && typeof step.run === 'string'
    ))
    const nativeTestCommand = nativeTestCommands.map(step => step.run).join('\n')
    expect(nativeTestCommand).toContain('--no-file-parallelism')
    expect(nativeTestCommand).toContain('--testTimeout 90000')
    expect(nativeTestCommand).toContain('tool-pwsh/tests/loader.spec.ts')
    expect(nativeTestCommand).toContain('subprocess-local/tests/process-exit.spec.ts')

    expect(windowsWorkflow.jobs['windows-observational']).toBeUndefined()
    expect(windowsBuild['continue-on-error']).not.toBe(true)
    const channelCheck = buildCommands.find(step => step.name === 'Verify Desktop updater dependency versions')
    expect(channelCheck).toMatchObject({ shell: 'pwsh' })
    expect(channelCheck?.['continue-on-error']).not.toBe(true)
    expect(channelCheck?.run).toContain('node apps/desktop/tests/updates/electron-updater/check-versions.mjs')
    expect(buildCommands.indexOf(channelCheck!))
      .toBeGreaterThan(buildCommands.findIndex(step => step.run === 'pnpm run check:ci:windows-blocking'))
    const observational = buildCommands.find(step => step.id === 'observational')
    expect(observational).toMatchObject({
      run: 'pnpm run check:ci:windows-observational-ready',
      shell: 'pwsh',
      'continue-on-error': true,
      'timeout-minutes': 15,
      env: {
        DSH_GATE_FAIL_FAST: '',
        DSH_PUBLINT_CONCURRENCY: "${{ vars.DSH_CI_FAILOVER_WINDOWS == 'selfhosted' && github.event.pull_request.user.login != 'dependabot[bot]' && '8' || '' }}",
      },
    })
    expect(observational?.if).toBeUndefined()
    expect(buildCommands.findIndex(step => step.id === 'observational'))
      .toBeGreaterThan(buildCommands.findIndex(step => step.run === 'pnpm run check:ci:windows-blocking'))
    const report = buildCommands.find(step => step.name === 'Report Windows observational failures')
    expect(report).toMatchObject({
      'continue-on-error': true,
      if: "steps.observational.outcome == 'failure'",
      shell: 'pwsh',
    })
    expect(report?.run).toContain('::warning::')
    expect(report?.run).toContain('Out-File -FilePath $env:GITHUB_STEP_SUMMARY -Encoding utf8 -Append')

    expect(serialWindows.if).toBe("github.ref == 'refs/heads/master'")
    expect(serialWindows['runs-on']).toEqual(['self-hosted', 'dsh-win-ci', 'windows'])
    expect(serialWindows.name).toBe('serial / windows (self-hosted standby)')
    // Its store must share the ReFS workspace volume for clone; the install
    // must carry the same filesystem branch as the PR jobs.
    const serialSteps = serialWindows.steps as unknown[]
    const serialStore = serialSteps.find((step): step is Record<string, unknown> & { run: string } => (
      isRecord(step) && step.name === 'Configure persistent pnpm store' && typeof step.run === 'string'
    ))
    expect(serialStore).toBeDefined()
    expect(serialStore!.run).toContain('[IO.Path]::GetPathRoot($env:GITHUB_WORKSPACE)')
    expect(serialStore!.run).toContain("'.pnpm-store'")
    const serialInstall = serialSteps.find((step): step is Record<string, unknown> & { run: string } => (
      isRecord(step) && step.name === 'Install (immutable)' && typeof step.run === 'string'
    ))
    expect(serialInstall).toBeDefined()
    expect(serialInstall!.run).toContain("$fs -eq 'ReFS'")
    expect(serialInstall!.run).toContain('--package-import-method=clone')
    expect(serialInstall!.run).toContain('corepack pnpm install')
    // Distinct else-branch line, as for the PR jobs: the corepack clone line
    // contains the plain-install substring too.
    expect(serialInstall!.run.split('\n').map(line => line.trim())).toContain('} else {')
    expect(serialInstall!.run.split('\n').map(line => line.trim())).toContain('pnpm install --frozen-lockfile')
    expect(serialInstall!.run).not.toContain('$cloneFlag')
    // The unsharded reference runs the whole coverage inventory at the same
    // per-test budget the PR coverage lane grants; the default 5000ms times
    // out load-sensitive store scans (e.g. gen-third-party-notices).
    const serialGate = serialSteps.find((step): step is Record<string, unknown> & { env?: Record<string, unknown> } => (
      isRecord(step) && step.name === 'Run complete unsharded Windows gate inventory serially'
    ))
    expect(serialGate).toBeDefined()
    expect(serialGate!.env).toMatchObject({ DSH_COVERAGE_TEST_TIMEOUT_MS: '90000' })

    expect(aggregate.needs).not.toContain('windows')
    expect(windowsAggregate.needs).toEqual(['windows-publisher', 'windows-build', 'windows-coverage', 'windows-coverage-report', 'windows-native-tests'])
    expect(windowsAggregate.name).toBe('windows checks passed')
    expect(windowsAggregate['runs-on']).toBe(aggregate['runs-on'])
    expect(windowsAggregate.if).toBe(aggregate.if)
    // The benchmark lane is a required verdict input and runs alone so its
    // wall-clock budgets never share a runner with a concurrent aggregate.
    expect(aggregate.needs).toContain('node-24-bench')
    expect(node24Bench.name).toBe('node 24 / benchmarks ${{ matrix.shard }}/2')
    expect(node24Bench.env).toEqual({ DSH_BENCH_PHASE: '${{ matrix.phase }}' })
    // Browser cases are serial files of phase `last`, so the CPU phase runner
    // skips the install; the browser phase rewrites APT to HTTPS first.
    expect(node24Bench.steps).toContainEqual({
      name: 'Use HTTPS for Ubuntu archives',
      if: "matrix.phase == 'last'",
      run: 'bash scripts/prepare-ci-apt-https.sh',
    })
    expect(node24Bench.steps).toContainEqual({
      name: 'Install benchmark browser and hosted dependencies',
      if: "matrix.phase == 'last'",
      run: 'pnpm --filter @deepseek-ai/dsh-benchmarks exec playwright install --with-deps chromium',
    })
    expect(JSON.stringify(node24Bench.steps)).not.toContain('DSH_CI_FAILOVER_LINUX')
    expect(node24Bench.steps).toContainEqual({
      name: 'Run performance benchmarks',
      env: { DSH_GATE_VERBOSE: '1' },
      run: 'pnpm run check:ci:bench-prebuilt',
    })
    expect(windowsAggregate.needs).not.toContain('serial-windows')

    // Linux failover is a separate switch: the three enterprise Linux workers
    // and the verdict job resolve their pool through DSH_CI_FAILOVER_LINUX,
    // never the Windows switch.
    for (const [jobName, job] of [['node-24', node24], ['node-24-coverage', node24Coverage], ['node-24-consumers', node24Consumers]] as const) {
      expect(typeof job['runs-on']).toBe('string')
      expect(job['runs-on'], `${jobName} runs-on must use the Linux failover switch`).toContain('DSH_CI_FAILOVER_LINUX')
      expect(job['runs-on'], `${jobName} runs-on must not use the Windows failover switch`).not.toContain('DSH_CI_FAILOVER_WINDOWS')
      expect(job['runs-on']).toContain('vm-backup')
      expect(evaluateRunsOn(job['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: 'blacksmith' } }))
        .toBe(`blacksmith-${jobName === 'node-24' ? 8 : 16}vcpu-ubuntu-2404`)
    }
    expect(aggregate['runs-on']).toContain('DSH_CI_FAILOVER_LINUX')
    expect(aggregate['runs-on']).not.toContain('DSH_CI_FAILOVER_WINDOWS')
    expect(aggregate['runs-on']).toContain('vm-backup')
    expect(aggregate['runs-on']).toContain('blacksmith-4vcpu-ubuntu-2404')

    // Evaluating the full selector, not just substring containment, proves the
    // blacksmith branch is standalone: it must not fall through to the
    // self-hosted pool when the two values are mutually exclusive.
    const selectors = {
      linux: node24['runs-on'] as string,
      linuxAggregate: aggregate['runs-on'] as string,
      windows: windowsBuild['runs-on'] as string,
      windowsCoverageReport: windowsCoverageReport['runs-on'] as string,
    }
    // Two distinct facts decide the pool, and conflating them is the bug this
    // guards: `repository.fork` says whether *this* repository has to borrow
    // runners, while `pull_request.head.repo.fork` only says the branch came
    // from a fork. Upstream receives many contributor PRs whose head is a
    // fork — those still run on the upstream enterprise pools.
    const evaluate = (expression: string, vars: Record<string, string>,
      options: { login?: string; baseFork?: boolean; headFork?: boolean } = {}): unknown => {
      const { login = 'maintainer', baseFork = false, headFork = false } = options
      return evaluateRunsOn(expression, {
        vars,
        fromJSON: JSON.parse,
        github: { event: { repository: { fork: baseFork }, pull_request: { user: { login }, head: { repo: { fork: headFork } } } } },
      })
    }
    for (const [name, selector, variable, pool, hosted, forkRunner] of [
      ['linux gates', selectors.linux, 'DSH_CI_FAILOVER_LINUX', ['self-hosted', 'linux', 'x64', 'vm-backup'], 'dsh-ubuntu-24-04-16core', 'ubuntu-latest'],
      ['linux aggregate', selectors.linuxAggregate, 'DSH_CI_FAILOVER_LINUX', ['self-hosted', 'linux', 'x64', 'vm-backup'], 'ubuntu-latest', 'ubuntu-latest'],
      ['windows lanes', selectors.windows, 'DSH_CI_FAILOVER_WINDOWS', ['self-hosted', 'dsh-win-ci', 'windows'], 'dsh-windows-2025-16core', 'windows-latest'],
      ['windows coverage report', selectors.windowsCoverageReport, 'DSH_CI_FAILOVER_WINDOWS', ['self-hosted', 'dsh-win-ci', 'windows'], 'dsh-windows-2025-8core', 'windows-latest'],
    ] as const) {
      expect(evaluate(selector, { [variable]: 'blacksmith' }), `${name} blacksmith value`).toMatch(/^blacksmith-/)
      expect(evaluate(selector, { [variable]: 'selfhosted' }), `${name} selfhosted value`).toEqual(pool)
      // The blacksmith branch must not capture the selfhosted pool, and the
      // dependabot exclusion applies to the pool, not to the blacksmith tier.
      expect(evaluate(selector, { [variable]: 'selfhosted' }, { login: 'dependabot[bot]' }), `${name} dependabot on selfhosted`).toBe(hosted)
      for (const mode of ['', 'hosted', 'unexpected']) {
        expect(evaluate(selector, { [variable]: mode }), `${name} default on ${mode}`).toBe(hosted)
      }
      // A repository that is itself a fork owns no in-house runners, so the
      // unset default must land on a hosted image instead of queueing forever
      // against a label nobody serves.
      expect(evaluate(selector, {}, { baseFork: true }), `${name} default on a fork repository`).toBe(forkRunner)
      expect(evaluate(selector, {}, { baseFork: true, headFork: true }), `${name} default on a fork repository, fork head`).toBe(forkRunner)
      // The case that must NOT change: upstream, contributor PR from a fork.
      // The base repository is not a fork and has the enterprise pools, so the
      // head being a fork is irrelevant to where it runs.
      expect(evaluate(selector, {}, { baseFork: false, headFork: true }), `${name} upstream with a fork head`).toBe(hosted)
      // An explicit blacksmith or selfhosted switch still wins on a fork: the
      // operator named a pool, and the fork guard is a default, not an override.
      expect(evaluate(selector, { [variable]: 'blacksmith' }, { baseFork: true }), `${name} blacksmith on a fork`).toMatch(/^blacksmith-/)
      expect(evaluate(selector, { [variable]: 'selfhosted' }, { baseFork: true }), `${name} selfhosted on a fork`).toEqual(pool)
    }

    // The run-gates aggregate lanes stop at the first blocking gate failure so
    // a red aggregate does not keep burning runner time on the remaining
    // gates. Removing the flag silently reverts to running every independent
    // gate to completion.
    for (const [jobName, job] of [['node-24', node24], ['node-24-coverage', node24Coverage], ['node-24-consumers', node24Consumers], ['node-compat', nodeCompat]] as const) {
      expect(job.env, `${jobName} must enable fail-fast`).toMatchObject({ DSH_GATE_FAIL_FAST: '1' })
    }

    // The native Windows lanes with run-gates aggregates fail fast for the
    // same reason: a failing gate aborts the sibling gate instead of waiting
    // out the multi-minute instrumented coverage run.
    expect(windowsBuild.env, 'windows-build must enable fail-fast').toMatchObject({ DSH_GATE_FAIL_FAST: '1' })
    expect(windowsCoverage.env, 'windows-coverage must enable fail-fast').toMatchObject({ DSH_GATE_FAIL_FAST: '1' })

    // The observational lane stays complete: it is continue-on-error by design
    // and exists to collect as much Windows-native evidence per run as
    // possible, so the first failure must not truncate the rest.
    expect(observational?.env).toMatchObject({ DSH_GATE_FAIL_FAST: '' })
  })

  it('runs the darwin unit parity inventory at the coverage lanes\' test budget', () => {
    const coverage = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-24-coverage')
    if (!isRecord(coverage.env) || typeof coverage.env.DSH_COVERAGE_TEST_TIMEOUT_MS !== 'string') {
      throw new TypeError('node-24-coverage must grant DSH_COVERAGE_TEST_TIMEOUT_MS')
    }
    const unitDarwin = workflowJob(loadWorkflow('.github/workflows/sandbox.yml'), 'unit-darwin')
    if (!Array.isArray(unitDarwin.steps)) throw new TypeError('unit-darwin job must define steps')
    const unit = unitDarwin.steps.filter(isRecord).find(step => step.name === 'Unit tests (darwin parity)')
    // The whole unit inventory on a shared macos-latest runner pays the same
    // scheduling delay the coverage lanes absorb; the ci-unit aggregate is the
    // `pnpm run test` path that consumes the variable, and the value is the
    // coverage lane's so the two budget classes cannot drift apart.
    expect(unit).toMatchObject({
      run: 'pnpm run check:ci:unit',
      env: { DSH_COVERAGE_TEST_TIMEOUT_MS: coverage.env.DSH_COVERAGE_TEST_TIMEOUT_MS },
    })
  })

  it('routes macOS CI jobs to the self-hosted Mac only under DSH_CI_MACOS and trusted events', () => {
    const mac = ['self-hosted', 'macOS', 'ARM64']
    const repository = 'owner/repo'
    const pullRequest = (login: string, head: string) => ({ user: { login }, head: { repo: { full_name: head, fork: true } } })
    // Each selector is evaluated against the matrix keys it reads: the
    // publisher leg switches on matrix.os, the sandbox-e2e legs on matrix.runner.
    // A null value is the native matrix's macOS ARM64 slot.
    const route = (selector: unknown, value: string, github: Record<string, unknown>, matrix: Record<string, string | null> = { os: 'macos' }) => evaluateRunsOn(selector, {
      fromJSON: JSON.parse, matrix, vars: { DSH_CI_MACOS: value, DSH_CI_FAILOVER_LINUX: '' },
      github: { repository, actor: 'maintainer', ...github },
    })
    // A fork repository reports head.repo.fork for its own branches, so the
    // same-repository head is what admits a PR.
    const trustedPr = { event_name: 'pull_request', event: { pull_request: pullRequest('maintainer', repository) } }
    const publisher = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'publisher-isolated')['runs-on']
    expect(route(publisher, 'selfhosted', trustedPr)).toEqual(mac)
    for (const value of ['', 'hosted', 'true']) expect(route(publisher, value, trustedPr)).toBe('macos-latest')
    for (const github of [
      { event_name: 'pull_request', event: { pull_request: pullRequest('outsider', 'outsider/repo') } },
      { event_name: 'pull_request', event: { pull_request: pullRequest('dependabot[bot]', repository) } },
      { ...trustedPr, actor: 'dependabot[bot]' },
    ]) expect(route(publisher, 'selfhosted', github)).toBe('macos-latest')
    expect(evaluateRunsOn(publisher, {
      fromJSON: JSON.parse, matrix: { os: 'linux' }, vars: { DSH_CI_MACOS: 'selfhosted', DSH_CI_FAILOVER_LINUX: '' },
      github: { repository, actor: 'maintainer', ...trustedPr },
    })).toBe('ubuntu-latest')

    const sandboxE2e = workflowJob(loadWorkflow('.github/workflows/sandbox.yml'), 'sandbox-e2e')
    const pushJobs: Array<[unknown, Record<string, string>]> = [
      [workflowJob(loadWorkflow('.github/workflows/sandbox.yml'), 'unit-darwin')['runs-on'], {}],
      [sandboxE2e['runs-on'], { os: 'macos-latest', runner: 'seatbelt' }],
      [workflowJob(loadWorkflow('.github/workflows/ci-master.yml'), 'serial-macos')['runs-on'], {}],
    ]
    for (const [selector, matrix] of pushJobs) {
      expect(route(selector, 'selfhosted', { event_name: 'push', event: {} }, matrix)).toEqual(mac)
      expect(route(selector, 'selfhosted', { event_name: 'repository_dispatch', event: {} }, matrix)).toEqual(mac)
      expect(route(selector, 'selfhosted', { event_name: 'workflow_dispatch', event: {} }, matrix)).toEqual(mac)
      for (const value of ['', 'hosted', 'true']) {
        expect(route(selector, value, { event_name: 'push', event: {} }, matrix)).toBe('macos-latest')
      }
      expect(route(selector, 'selfhosted', { event_name: 'push', event: {}, actor: 'dependabot[bot]' }, matrix)).toBe('macos-latest')
    }
    // sandbox.yml has no pull-request trigger, and the seatbelt leg names the
    // events itself rather than inheriting unit-darwin's position in a
    // push-only workflow.
    expect(route(sandboxE2e['runs-on'], 'selfhosted', trustedPr, { os: 'macos-latest', runner: 'seatbelt' })).toBe('macos-latest')
    // The Linux legs of the same matrix keep their images under the macOS
    // switch; only the bwrap leg follows the Linux failover variable.
    for (const value of ['', 'selfhosted']) {
      for (const os of ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-24.04-arm']) {
        expect(route(sandboxE2e['runs-on'], value, { event_name: 'push', event: {} }, { os, runner: 'landlock' })).toBe(os)
      }
    }

    // The Python runtime builder resolves the runner per matrix target: its
    // reusable inputs reach the selector through `inputs`.
    const builder = workflowJob(loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml'), 'build')['runs-on']
    interface BuilderRoute {
      target: string
      value: string
      github: Record<string, unknown>
      inputs: Record<string, unknown>
    }
    const builderRoute = ({ target, value, github, inputs }: BuilderRoute) => evaluateRunsOn(builder, {
      fromJSON: JSON.parse,
      matrix: { target, runner: 'macos-latest' },
      vars: { DSH_CI_MACOS: value, DSH_CI_FAILOVER_LINUX: '', DSH_CI_FAILOVER_WINDOWS: '' },
      github: { repository, actor: 'maintainer', ...github },
      inputs,
    })
    for (const event_name of ['push', 'repository_dispatch']) {
      const github = { event_name, event: {} }
      const ci = { ci: true, release: false }
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github, inputs: ci })).toEqual(mac)
      expect(builderRoute({ target: 'node24-macos-arm64', value: '', github, inputs: ci })).toBe('macos-latest')
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github: { ...github, actor: 'dependabot[bot]' }, inputs: ci }))
        .toBe('macos-latest')
      // The x64 target stays on the hosted Intel image: the self-hosted Mac is ARM64.
      expect(builderRoute({ target: 'node24-macos-x64', value: 'selfhosted', github, inputs: ci })).toBe('macos-latest')
      // Release builds keep the larger hosted images whatever the switch says.
      const release = { ci: true, release: true }
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github, inputs: release })).toBe('macos-15-xlarge')
      expect(builderRoute({ target: 'node24-macos-x64', value: 'selfhosted', github, inputs: release })).toBe('macos-15-large')
    }
    // A manual dispatch reaches the Mac only as a CI dispatch; a direct
    // builder dispatch keeps the matrix's hosted target.
    {
      const github = { event_name: 'workflow_dispatch', event: {} }
      const ci = { ci: true, release: false }
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github, inputs: ci })).toEqual(mac)
      for (const value of ['', 'hosted', 'true']) {
        expect(builderRoute({ target: 'node24-macos-arm64', value, github, inputs: ci })).toBe('macos-latest')
      }
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github: { ...github, actor: 'dependabot[bot]' }, inputs: ci }))
        .toBe('macos-latest')
      expect(builderRoute({ target: 'node24-macos-x64', value: 'selfhosted', github, inputs: ci })).toBe('macos-latest')
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github, inputs: { ci: true, release: true } }))
        .toBe('macos-15-xlarge')
      expect(builderRoute({ target: 'node24-macos-arm64', value: 'selfhosted', github, inputs: {} })).toBe('macos-latest')
    }

    // The native matrix owns three runners and leaves darwin-arm64 null for
    // the workflow to resolve.
    const nativeMatrix = (target: string) => {
      const result = spawnSync(process.execPath, ['./scripts/github-matrix.mjs', target], {
        cwd: join(root, 'native/system'), encoding: 'utf8', timeout: 120_000,
      })
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      return (JSON.parse(result.stdout) as { include: Array<Record<string, unknown>> }).include
    }
    const platformRunners = { 'linux-x64': 'ubuntu-24.04', 'linux-arm64': 'ubuntu-24.04-arm', 'darwin-x64': 'macos-15-intel' }
    expect(nativeMatrix('ci')).toEqual([
      { platform: 'darwin-arm64', runner: null },
      ...Object.entries(platformRunners).map(([platform, runner]) => ({ platform, runner })),
    ].sort((a, b) => a.platform.localeCompare(b.platform)))
    for (const platform of ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64']) {
      const expected = platformRunners[platform as keyof typeof platformRunners] ?? null
      expect(nativeMatrix('release-prebuild').filter(row => row.platform === platform).map(row => row.runner)).toEqual([expected])
    }

    const native = workflowJob(loadWorkflow('.github/workflows/node-addon-system.yml'), 'native')['runs-on']
    const nativeArm = (value: string, github: Record<string, unknown>) => route(native, value, github, { platform: 'darwin-arm64', runner: null })
    expect(nativeArm('selfhosted', trustedPr)).toEqual(mac)
    for (const value of ['', 'hosted', 'true']) expect(nativeArm(value, trustedPr)).toBe('macos-latest')
    for (const github of [
      { event_name: 'pull_request', event: { pull_request: pullRequest('outsider', 'outsider/repo') } },
      { event_name: 'pull_request', event: { pull_request: pullRequest('dependabot[bot]', repository) } },
      { ...trustedPr, actor: 'dependabot[bot]' },
      { event_name: 'push', event: {} },
      { event_name: 'workflow_dispatch', event: {} },
    ]) expect(nativeArm('selfhosted', github)).toBe('macos-latest')
    for (const [platform, runner] of Object.entries(platformRunners)) {
      expect(route(native, 'selfhosted', trustedPr, { platform, runner })).toBe(runner)
    }

    // A release binary never comes from the persistent Mac.
    const release = workflowJob(loadWorkflow('.github/workflows/node-addon-system-release.yml'), 'build-prebuilds')['runs-on']
    for (const value of ['', 'selfhosted']) {
      expect(route(release, value, { event_name: 'workflow_dispatch', event: {} }, { platform: 'darwin-arm64', runner: null }))
        .toBe('macos-latest')
      for (const [platform, runner] of Object.entries(platformRunners)) {
        expect(route(release, value, { event_name: 'workflow_dispatch', event: {} }, { platform, runner })).toBe(runner)
      }
    }
  })

  it('runs the Python runtime carriers from a manual python-runtime suite dispatch on any ref', () => {
    const master = loadWorkflow('.github/workflows/ci-master.yml')
    const runtime = workflowJob(master, 'python-runtime')
    const aggregate = loadWorkflow('.github/workflows/ci-python.yml')
    if (typeof runtime.if !== 'string') throw new TypeError('Python runtime carrier must define its trigger condition')
    for (const [event, ref, suite, expected] of [
      // Post-merge pushes run the full five-target matrix through CI Python.
      ['push', 'refs/heads/master', '', false],
      ['push', 'refs/heads/develop', '', false],
      ['push', 'refs/heads/topic', '', false],
      ['repository_dispatch', 'refs/heads/develop', '', false],
      ['repository_dispatch', 'refs/heads/topic', '', false],
      // The explicit suite dispatch runs the native carriers on any ref.
      ['workflow_dispatch', 'refs/heads/develop', '', false],
      ['workflow_dispatch', 'refs/heads/topic', 'python-runtime', true],
      ['workflow_dispatch', 'refs/heads/topic', 'wine', false],
      ['workflow_dispatch', 'refs/heads/topic', 'ssh-helper', false],
      ['pull_request', 'refs/pull/42/merge', 'python-runtime', false],
    ] as const) {
      expect(runInNewContext(runtime.if, { github: { event_name: event, ref }, inputs: { suite } }, { timeout: 1000 }),
        `${event} ${ref} suite=${suite}`).toBe(expected)
    }
    // The dispatch runs the same native carriers and secrets as the post-merge
    // Python lane, which selects them from the pull-request workflow's matrix.
    expect(runtime).toMatchObject({
      uses: './.github/workflows/build-exe-for-python-sdk.yml',
      with: { targets: 'node24-linux-arm64,node24-macos-arm64,node24-macos-x64', ci: true },
      secrets: {
        DEEPSEEK_API_KEY_EXTERNAL: '${{ secrets.DEEPSEEK_API_KEY_EXTERNAL }}',
        DSH_E2E_API_KEY: '${{ secrets.DSH_E2E_API_KEY }}',
      },
    })
    const postMerge = workflowJob(aggregate, 'python-runtime')
    expect(postMerge).toMatchObject({ with: { ci: true }, secrets: runtime.secrets })
    if (!isRecord(postMerge.with)) throw new TypeError('CI Python runtime job must define inputs')
    expect(evaluateRunsOn(postMerge.with.targets, { github: { event_name: 'pull_request' } }))
      .toBe('node24-linux-x64,node24-win-x64')
    expect(evaluateRunsOn(postMerge.with?.targets, { github: { event_name: 'push', ref: 'refs/heads/develop' } }))
      .toBe('node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64')
  })

  it('gates standalone keyless blacksmith jobs and benchmark tiers on the failover variables', () => {
    const expectedFilenames = workflowJob(loadWorkflow('.github/workflows/expected-filenames.yml'), 'expected-filenames')
    const sandbox = workflowJob(loadWorkflow('.github/workflows/sandbox.yml'), 'sandbox-e2e')
    expect(expectedFilenames['runs-on']).toContain('DSH_CI_FAILOVER_LINUX')
    expect(expectedFilenames['runs-on']).toContain("== 'blacksmith'")
    expect(expectedFilenames['runs-on']).toContain('blacksmith-4vcpu-ubuntu-2404')
    expect(expectedFilenames['runs-on']).toContain("'ubuntu-latest'")
    expect(sandbox['runs-on']).toContain("matrix.runner == 'bwrap'")
    expect(sandbox['runs-on']).toContain('DSH_CI_FAILOVER_LINUX')
    expect(sandbox['runs-on']).toContain('blacksmith-4vcpu-ubuntu-2404')
    for (const name of ['larger-runner-benchmark', 'consolidated-runner-benchmark'] as const) {
      const benchmark = workflowJob(loadWorkflow('.github/workflows/ci-master.yml'), name)
      if (!isRecord(benchmark.strategy) || !isRecord(benchmark.strategy.matrix) || !Array.isArray(benchmark.strategy.matrix.include)) {
        throw new TypeError(`${name} must define a matrix include list`)
      }
      expect(benchmark['runs-on']).toContain('matrix.blacksmith')
      expect(benchmark['runs-on']).toContain('DSH_CI_FAILOVER_LINUX')
      expect(benchmark['runs-on']).toContain('DSH_CI_FAILOVER_WINDOWS')
      for (const row of benchmark.strategy.matrix.include as Array<Record<string, string>>) {
        expect(typeof row.blacksmith, `${name} ${row.cores}-core row must declare a blacksmith label`).toBe('string')
        if (row.cores === '64' || row.cores === '96') {
          expect(row.blacksmith, `${name} ${row.cores}-core row has no Blacksmith tier`).toBe('')
        } else {
          expect(row.blacksmith).toContain(`blacksmith-${row.cores}vcpu`)
        }
      }
    }
  })

  it('runs required benchmarks on a four-vCPU Blacksmith runner and falls back to hosted Linux', () => {
    const workflow = loadWorkflow('.github/workflows/ci.yml')
    const benchmark = workflowJob(workflow, 'node-24-bench')
    const aggregate = workflowJob(workflow, 'all-checks-passed')

    // The shared self-hosted pool is not an idle runner, so only the
    // Blacksmith leg moves the benchmarks off hosted Linux.
    expect(evaluateRunsOn(benchmark['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: 'blacksmith' } }))
      .toBe('blacksmith-4vcpu-ubuntu-2404')
    for (const mode of ['', 'selfhosted', 'unexpected']) {
      expect(evaluateRunsOn(benchmark['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: mode } })).toBe('ubuntu-24.04')
    }
    expect(JSON.stringify(benchmark.steps)).not.toContain('DSH_CI_FAILOVER_LINUX')
    expect(benchmark.if).toBe("(github.event_name == 'pull_request' && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))")
    expect(benchmark.needs).toBe('node-24-build')
    expect(benchmark['continue-on-error']).toBeUndefined()
    expect(aggregate.needs).toContain('node-24-bench')

    // The report job renders on a small hosted runner and installs nothing.
    const report = workflowJob(workflow, 'node-24-bench-report')
    expect(evaluateRunsOn(report['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: 'blacksmith' } }))
      .toBe('blacksmith-2vcpu-ubuntu-2404')
    for (const mode of ['', 'selfhosted', 'unexpected']) {
      expect(evaluateRunsOn(report['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: mode } })).toBe('ubuntu-latest')
    }
    expect(report.if).toBe(
      "${{ !cancelled() && ((github.event_name == 'pull_request' && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))) }}",
    )
    expect(JSON.stringify(report.steps)).not.toContain('pnpm install')
  })

  it('always restores the hosted benchmark pnpm cache', () => {
    const benchmark = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-24-bench')
    if (!Array.isArray(benchmark.steps)) throw new TypeError('benchmark job must define steps')
    const caches = benchmark.steps.filter(step => isRecord(step) && step.uses === 'actions/cache/restore@v6.1.0')

    expect(caches).toHaveLength(1)
    expect(caches[0]).not.toHaveProperty('if')
    expect(caches[0]).toMatchObject({
      with: {
        path: '${{ steps.pnpm-store.outputs.path }}',
        key: "${{ runner.os }}-node-${{ env.PRIMARY_NODE_VERSION }}-pnpm-${{ hashFiles('pnpm-lock.yaml') }}",
      },
    })
  })

  it('bounds each benchmark phase job to twenty minutes and runs it on the restored shared build', () => {
    const benchmark = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-24-bench')
    if (!Array.isArray(benchmark.steps)) throw new TypeError('benchmark job must define steps')
    const steps = benchmark.steps.filter(isRecord)
    const index = (name: string): number => steps.findIndex(step => step.name === name)

    expect(benchmark['timeout-minutes']).toBe(20)
    expect(benchmark.steps).toContainEqual({
      name: 'Run performance benchmarks',
      env: { DSH_GATE_VERBOSE: '1' },
      run: 'pnpm run check:ci:bench-prebuilt',
    })
    expect(steps[index('Download build output')]).toMatchObject({ uses: 'actions/download-artifact@v8.0.1', with: { name: 'build-output' } })
    expect(index('Download build output')).toBeGreaterThan(index('Install (immutable)'))
    expect(index('Unpack build output')).toBeGreaterThan(index('Download build output'))
    // A restored addon from another runner pool that does not load is rebuilt here.
    const addon = index('Rebuild the native addon if the restored one does not load')
    expect(addon).toBeGreaterThan(index('Unpack build output'))
    expect(index('Run performance benchmarks')).toBeGreaterThan(addon)
    expect(String(steps[addon]?.run)).toContain('process.dlopen({ exports: {} }, process.argv[1])')
    expect(String(steps[addon]?.run)).toContain('pnpm run build:native-system')
    expect(String(steps[index('Unpack build output')]?.run)).toContain('tar -xmf -')
  })

  it('uploads the results of each phase and publishes one scaled report even when a budget fails', () => {
    const workflow = loadWorkflow('.github/workflows/ci.yml')
    const benchmark = workflowJob(workflow, 'node-24-bench')
    const report = workflowJob(workflow, 'node-24-bench-report')
    if (!Array.isArray(benchmark.steps) || !Array.isArray(report.steps)) throw new TypeError('benchmark jobs must define steps')

    expect(benchmark.steps).toContainEqual({
      name: 'Upload benchmark results',
      if: '${{ !cancelled() }}',
      uses: 'actions/upload-artifact@v7.0.1',
      with: {
        name: 'benchmark-results-${{ matrix.shard }}',
        path: 'benchmarks/.dsh-report/',
        'include-hidden-files': true,
        'if-no-files-found': 'warn',
        'retention-days': 7,
        overwrite: true,
      },
    })
    const uploadIndex = benchmark.steps.findIndex(step => isRecord(step) && step.name === 'Upload benchmark results')
    const benchmarkIndex = benchmark.steps.findIndex(step => isRecord(step) && step.name === 'Run performance benchmarks')
    expect(uploadIndex).toBeGreaterThan(benchmarkIndex)

    const steps = report.steps.filter(isRecord)
    const download = steps.findIndex(step => step.name === 'Download benchmark results')
    const render = steps.findIndex(step => step.name === 'Render scaled benchmark report')
    const publish = steps.findIndex(step => step.name === 'Upload scaled benchmark report')
    expect(steps[download]).toMatchObject({ with: { pattern: 'benchmark-results-*' } })
    expect(String(steps[render]?.run)).toContain('node scripts/render-benchmark-report.ts benchmarks/.dsh-report')
    expect(render).toBeGreaterThan(download)
    expect(publish).toBeGreaterThan(render)
    expect(steps[publish]).toEqual({
      name: 'Upload scaled benchmark report',
      if: '${{ !cancelled() }}',
      uses: 'actions/upload-artifact@v7.0.1',
      with: {
        name: 'benchmark-report',
        path: 'benchmarks/.dsh-report/',
        'include-hidden-files': true,
        'if-no-files-found': 'warn',
        'retention-days': 7,
      },
    })
  })

  it('splits both Wine TypeScript faces and retains their aggregate heap budgets', () => {
    const wineGates = readFileSync(resolve(root, 'scripts/wine-windows-gates.sh'), 'utf8')

    const references = wineGates.indexOf(
      'wine_node "$scratch/logs/host-references.log" --import tsx/esm scripts/compile-referenced-projects.ts host',
    )
    const aggregate = wineGates.indexOf(
      'wine_node "$scratch/logs/host-tsc.log" --max-old-space-size=8192 "$tsc_js" -p tsconfig.host.json --pretty false',
    )
    const metadata = wineGates.indexOf('wine_node "$scratch/logs/host-typert.log" --import tsx/esm scripts/generate-typert.ts')
    expect(metadata).toBeGreaterThan(-1)
    expect(references).toBeGreaterThan(metadata)
    expect(aggregate).toBeGreaterThan(references)
    expect(wineGates).not.toContain('-b tsconfig.host.json')
    const clientReferences = wineGates.indexOf('wine_node "$scratch/logs/client-references.log" --import tsx/esm scripts/compile-referenced-projects.ts client')
    const clientAggregate = wineGates.indexOf('wine_node "$scratch/logs/client-tsc.log" --max-old-space-size=8192 "$tsc_js" -p tsconfig.client.json --pretty false')
    expect(clientReferences).toBeGreaterThan(aggregate)
    expect(clientAggregate).toBeGreaterThan(clientReferences)
    expect(wineGates).not.toContain('-b tsconfig.client.json')
    expect(wineGates).toContain('  "$scratch/logs/client-references.log" \\')
  })

  it('compiles the Wine gate with TypeScript 6 whatever compiler the caller selects', () => {
    const wineGates = readFileSync(resolve(root, 'scripts/wine-windows-gates.sh'), 'utf8')
    // The aggregate checks start the TypeScript 6 launcher by path; the package compilations read this variable.
    const selection = wineGates.indexOf('\nexport DSH_TYPESCRIPT_COMPILER=typescript6\n')
    expect(selection).toBeGreaterThan(-1)
    expect(selection).toBeLessThan(wineGates.indexOf('scripts/compile-referenced-projects.ts host'))
  })

  it('runs only Wine for its manual suite and retains master-push scheduling', () => {
    const master = loadWorkflow('.github/workflows/ci-master.yml')
    if (!isRecord(master.on) || !isRecord(master.on.workflow_dispatch)
      || !isRecord(master.on.workflow_dispatch.inputs) || !isRecord(master.on.workflow_dispatch.inputs.suite)
      || !isRecord(master.jobs)) throw new TypeError('CI master must define manual suites and jobs')
    expect(master.on.workflow_dispatch.inputs.suite.options).toEqual([
      'larger-runner-benchmark', 'consolidated-runner-benchmark', 'python-runtime', 'ssh-helper', 'wine',
    ])
    const wine = workflowJob(master, 'windows')
    if (typeof wine.if !== 'string') throw new TypeError('Wine must define a trigger condition')
    for (const [event, ref, suite, expected] of [
      ['push', 'refs/heads/master', '', true],
      ['push', 'refs/heads/develop', '', true],
      ['push', 'refs/heads/topic', '', false],
      ['repository_dispatch', 'refs/heads/develop', '', true],
      ['pull_request', 'refs/pull/42/merge', 'wine', false],
      ['workflow_dispatch', 'refs/heads/topic', 'wine', true],
      ['workflow_dispatch', 'refs/tags/dsh-v0.2.2-alpha.2', 'wine', true],
      ['workflow_dispatch', 'refs/heads/topic', 'ssh-helper', false],
      ['workflow_dispatch', 'refs/heads/topic', 'larger-runner-benchmark', false],
      ['workflow_dispatch', 'refs/heads/topic', 'consolidated-runner-benchmark', false],
      ['workflow_dispatch', 'refs/heads/topic', 'python-runtime', false],
    ] as const) {
      expect(runInNewContext(wine.if, { github: { event_name: event, ref }, inputs: { suite } }, { timeout: 1000 })).toBe(expected)
    }
    const enabled = Object.entries(master.jobs).filter(([, job]) => {
      if (!isRecord(job)) throw new TypeError('CI master jobs must be objects')
      if (typeof job.if === 'boolean') return job.if
      if (typeof job.if !== 'string') throw new TypeError('CI master jobs must define trigger conditions')
      return runInNewContext(job.if, { github: { event_name: 'workflow_dispatch', ref: 'refs/heads/topic' }, inputs: { suite: 'wine' } }, { timeout: 1000 }) === true
    }).map(([name]) => name)
    expect(enabled).toEqual(['windows'])
  })

  it('reuses the three PR workflows on post-merge pushes alongside Wine, runtime, and standby lanes', () => {
    const workflow = loadWorkflow('.github/workflows/ci-master.yml')
    if (!isRecord(workflow.on)) throw new TypeError('CI master must define on')
    expect(workflow.on).toMatchObject({ push: { branches: ['master', 'develop'] } })
    if (!isRecord(workflow.jobs)) throw new TypeError('CI master must define jobs')
    const active = Object.entries(workflow.jobs).filter(([, job]) => {
      if (!isRecord(job)) throw new TypeError('CI master jobs must be objects')
      if (typeof job.if !== 'string') return job.if !== false
      return runInNewContext(job.if, { github: { event_name: 'push', ref: 'refs/heads/master' }, inputs: {} }, { timeout: 1000 }) === true
    })
    expect(active.map(([id]) => id).sort()).toEqual(['linux', 'native-windows', 'python', 'serial-linux-selfhosted', 'serial-windows', 'windows'])
    expect(workflowJob(workflow, 'python')).toEqual({
      if: masterPush,
      uses: './.github/workflows/ci-python.yml',
      secrets: {
        DEEPSEEK_API_KEY_EXTERNAL: '${{ secrets.DEEPSEEK_API_KEY_EXTERNAL }}',
        DSH_E2E_API_KEY: '${{ secrets.DSH_E2E_API_KEY }}',
      },
    })
    const linux = loadWorkflow('.github/workflows/ci.yml')
    for (const [id, file] of [
      ['linux', 'ci.yml'],
      ['native-windows', 'ci-windows.yml'],
      ['python', 'ci-python.yml'],
    ] as const) {
      if (id !== 'python') {
        expect(workflowJob(workflow, id)).toEqual({
          if: masterPush,
          uses: `./.github/workflows/${file}`,
        })
      }
      const child = loadWorkflow('.github/workflows/' + file)
      if (!isRecord(child.on)) throw new TypeError(`${file} must define on`)
      expect(Object.keys(child.on).sort()).toEqual(['pull_request', 'workflow_call'])
      expect(child.permissions).toEqual({ contents: 'read' })
      expect(child.env).toEqual(linux.env)
      if (!isRecord(child.jobs)) throw new TypeError(`${file} must define jobs`)
      for (const [name, job] of Object.entries(child.jobs)) {
        if (name.endsWith('-checks-passed') || name === 'node-24-bench-report') continue
        if (!isRecord(job) || typeof job.if !== 'string') throw new TypeError(`${name} must restrict caller events`)
        for (const [event, ref, draft, expected] of [
          ['pull_request', 'refs/pull/42/merge', false, true],
          ['pull_request', 'refs/pull/42/merge', true, false],
          ['push', 'refs/heads/master', false, true],
          ['push', 'refs/heads/develop', false, true],
          ['push', 'refs/heads/topic', false, false],
          ['repository_dispatch', 'refs/heads/develop', false, true],
          ['workflow_dispatch', 'refs/heads/master', false, false],
        ] as const) {
          const github = { event_name: event, ref, event: { pull_request: { draft } } }
          expect(runInNewContext(job.if, { github }, { timeout: 1000 }), `${name}: ${event} ${ref}`).toBe(expected)
        }
      }
    }
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'repository_dispatch', 'workflow_dispatch'])
    expect(workflow.on.repository_dispatch).toEqual({ types: ['loop-merged'] })
    const windowsWorkflow = loadWorkflow('.github/workflows/ci-windows.yml')
    if (!isRecord(windowsWorkflow.on)) throw new TypeError('CI Windows workflow must define on')
    expect(Object.keys(windowsWorkflow.on).sort()).toEqual(['pull_request', 'workflow_call'])
    // Duplicated env must not drift: a Node bump on one lane only would run
    // Linux and Windows against different versions.
    expect(windowsWorkflow.env).toEqual(linux.env)
    const pythonWorkflow = loadWorkflow('.github/workflows/ci-python.yml')
    expect(pythonWorkflow.on).toMatchObject({
      pull_request: { types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] },
      workflow_call: {
        secrets: {
          DEEPSEEK_API_KEY_EXTERNAL: { required: false },
          DSH_E2E_API_KEY: { required: false },
        },
      },
    })
    expect(pythonWorkflow.env).toEqual(linux.env)

    // Drills live in ci-master on post-merge pushes (gated by the platform
    // switch for develop) and in ci-standby on its twice-daily schedule.
    for (const [name, variable] of [['serial-linux-selfhosted', 'DSH_CI_FAILOVER_LINUX'], ['serial-windows', 'DSH_CI_FAILOVER_WINDOWS']] as const) {
      const job = workflow.jobs[name]
      if (!isRecord(job)) throw new TypeError(`${name} must be defined`)
      expect(job.concurrency).toBeUndefined()
      expectStandbyPushes(job.if, variable)
    }

    // Pin the post-merge inventory: every job except the manual-only suites
    // starts on a master or develop push and on the Parity loop's loop-merged
    // dispatch.
    const MANUAL_ONLY = [
      "github.event_name == 'workflow_dispatch' && inputs.suite == 'larger-runner-benchmark'",
      "github.event_name == 'workflow_dispatch' && inputs.suite == 'consolidated-runner-benchmark'",
      "github.event_name == 'workflow_dispatch' && inputs.suite == 'python-runtime'",
      "github.event_name == 'workflow_dispatch' && inputs.suite == 'ssh-helper'",
    ]
    const jobs: Record<string, unknown> = workflow.jobs
    const reachable = (event: 'push' | 'repository_dispatch') => Object.entries(jobs)
      .filter(([, job]) => {
        if (!isRecord(job)) return false
        if (job.if === undefined) return true // unconditional: runs on every event
        if (job.if === false) return false // `if: false` parses as a boolean
        if (typeof job.if !== 'string') return true // unrecognized shape: surface it
        if (MANUAL_ONLY.includes(job.if.trim())) return false
        return runInNewContext(job.if, {
          github: { event_name: event, ref: 'refs/heads/develop' },
          inputs: { suite: 'larger-runner-benchmark' },
          vars: { DSH_CI_FAILOVER_LINUX: 'selfhosted', DSH_CI_FAILOVER_WINDOWS: 'selfhosted' },
        }, { timeout: 1000 }) === true
      })
      .map(([name]) => name)
      .sort()
    expect(reachable('push')).toEqual(['linux', 'native-windows', 'python', 'serial-linux-selfhosted', 'serial-windows', 'windows'])
    expect(reachable('repository_dispatch')).toEqual(['linux', 'native-windows', 'python', 'serial-linux-selfhosted', 'serial-windows', 'windows'])

    // Manual benchmarks retain their bounded fan-out.
    for (const name of ['larger-runner-benchmark', 'consolidated-runner-benchmark']) {
      const job = workflow.jobs[name]
      if (!isRecord(job) || !isRecord(job.strategy)) {
        throw new TypeError(`${name} must define a matrix strategy`)
      }
      expect(job.strategy['max-parallel']).toBe(12)
      expect(job['timeout-minutes']).toBe(15)
    }
  })

  it('runs full standby inventories only on the twice-daily schedule without joining the push concurrency group', () => {
    const standby = loadWorkflow('.github/workflows/ci-standby.yml')
    expect(standby.on).toEqual({
      schedule: [{ cron: '0 7,19 * * *' }],
    })
    expect(standby.permissions).toEqual({ contents: 'read' })
    expect(standby.concurrency).toEqual({ group: 'ci-standby-${{ github.ref }}', 'cancel-in-progress': false })
    expect(standby.env).toEqual(loadWorkflow('.github/workflows/ci.yml').env)
    if (!isRecord(standby.jobs)) throw new TypeError('Standby must define jobs')
    expect(Object.keys(standby.jobs).sort()).toEqual(['serial-linux-selfhosted', 'serial-windows'])
    for (const [name, pool, command] of [
      ['serial-linux-selfhosted', ['self-hosted', 'linux', 'x64', 'vm-backup'], 'check:ci:linux-primary'],
      ['serial-windows', ['self-hosted', 'dsh-win-ci', 'windows'], 'check:ci:windows-complete'],
    ] as const) {
      const job = workflowJob(standby, name)
      expect(job.if).toBe("github.ref == 'refs/heads/master'")
      expect(job['runs-on']).toEqual(pool)
      expect(job.concurrency).toBeUndefined()
      expect(JSON.stringify(job)).not.toContain('github.event.before')
      if (!Array.isArray(job.steps)) throw new TypeError(`${name} must define steps`)
      const gate = job.steps.filter(isRecord).find(step => step.run === `pnpm run ${command}`)
      expect(gate?.env).toMatchObject({ DSH_COVERAGE_MAX_WORKERS: '6', DSH_COVERAGE_PARTITIONS: '4', DSH_GATE_CONCURRENCY: '1' })
    }
    expect(workflowJob(standby, 'serial-windows')['timeout-minutes']).toBe(120)
  })

  it('redirects the Node compile cache to the data-volume runner temp before the first pnpm call', () => {
    const prWorkflow = loadWorkflow('.github/workflows/ci.yml')
    const standby = loadWorkflow('.github/workflows/ci-standby.yml')
    const redirectLanes = [
      [prWorkflow, 'node-24'],
      [prWorkflow, 'node-24-coverage'],
      [prWorkflow, 'node-24-coverage-report'],
      [prWorkflow, 'node-24-build'],
      [prWorkflow, 'node-24-typecheck-cross-check'],
      [prWorkflow, 'node-24-consumers'],
      [prWorkflow, 'node-24-web-snapshot'],
      [standby, 'serial-linux-selfhosted'],
    ] as const
    for (const [workflow, jobKey] of redirectLanes) {
      const job = workflowJob(workflow, jobKey)
      if (!Array.isArray(job.steps)) throw new TypeError(`${jobKey} must define steps`)
      const redirectStepIndex = job.steps.findIndex((step): step is Record<string, unknown> & { run: string } => (
        isRecord(step) && typeof step.run === 'string'
          && step.run.includes('NODE_COMPILE_CACHE=${{ runner.temp }}/node-compile-cache')
          && step.run.includes('"$GITHUB_ENV"')
      ))
      // Removing this injection would send every pnpm call in the lane (setup,
      // store-path probe, install, and the gate) back to the root partition's
      // /tmp; rationale in
      // .github/workflows/ci.yml.
      expect(redirectStepIndex, `${jobKey} must inject NODE_COMPILE_CACHE into GITHUB_ENV`).toBeGreaterThan(-1)
      const pnpmSetupIndex = job.steps.findIndex((step): step is Record<string, unknown> & { uses: string } => (
        isRecord(step) && typeof step.uses === 'string' && step.uses.includes('pnpm/action-setup')
      ))
      expect(pnpmSetupIndex, `${jobKey} must run pnpm/action-setup`).toBeGreaterThan(-1)
      expect(redirectStepIndex, `${jobKey} must redirect before pnpm/action-setup runs pnpm`).toBeLessThan(pnpmSetupIndex)
    }
  })

  it('keeps supported LSP source under native Windows coverage', () => {
    const config = readFileSync(resolve(root, 'vitest.config.ts'), 'utf8')

    expect(config).not.toContain('packages/lsp/lsp-stdio/src/connection.ts')
    expect(config).not.toContain('packages/lsp/lsp-stdio/src/index.ts')
    expect(config).not.toContain('packages/lsp/lsp-stdio/src/instance.ts')
  })

  it('reuses CI Python for post-merge pushes with the full runtime matrix and its required verdict', () => {
    const workflow = loadWorkflow('.github/workflows/ci-python.yml')
    const pythonRuntime = workflowJob(workflow, 'python-runtime')
    const aggregate = workflowJob(workflow, 'python-checks-passed')
    if (!Array.isArray(aggregate.needs)) {
      throw new TypeError('CI Python aggregate must define required job dependencies')
    }

    expect(pythonRuntime).toMatchObject({
      if: "(github.event_name == 'pull_request' && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))",
      name: 'python runtime / release-shaped matrix',
      uses: './.github/workflows/build-exe-for-python-sdk.yml',
      with: { ci: true },
      secrets: {
        DEEPSEEK_API_KEY_EXTERNAL: '${{ secrets.DEEPSEEK_API_KEY_EXTERNAL }}',
        DSH_E2E_API_KEY: '${{ secrets.DSH_E2E_API_KEY }}',
      },
    })
    if (!isRecord(pythonRuntime.with)) throw new TypeError('CI Python runtime job must define inputs')
    expect(evaluateRunsOn(pythonRuntime.with.targets, { github: { event_name: 'pull_request' } }))
      .toBe('node24-linux-x64,node24-win-x64')
    expect(evaluateRunsOn(pythonRuntime.with.targets, { github: { event_name: 'push', ref: 'refs/heads/master' } }))
      .toBe('node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64')
    expect(evaluateRunsOn(pythonRuntime.with.targets, { github: { event_name: 'push', ref: 'refs/heads/develop' } }))
      .toBe('node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64')
    expect(evaluateRunsOn(pythonRuntime.with.targets, { github: { event_name: 'repository_dispatch', ref: 'refs/heads/develop' } }))
      .toBe('node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64')
    expect(aggregate.needs).toEqual(['python-sdk', 'python-runtime'])
    expect(aggregate.if).toBe(
      "${{ !cancelled() && ((github.event_name == 'pull_request' && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))) }}",
    )
    for (const file of ['ci.yml', 'ci-windows.yml']) {
      const other = loadWorkflow('.github/workflows/' + file)
      if (!isRecord(other.jobs)) throw new TypeError(`${file} must define jobs`)
      expect(other.jobs).not.toHaveProperty('python-runtime')
    }
  })

  it('builds SSH executables only for explicit manual or release requests', () => {
    const ci = loadWorkflow('.github/workflows/ci.yml')
    if (!isRecord(ci.jobs)) throw new Error('PR CI must define jobs')
    expect(Object.values(ci.jobs)).not.toContainEqual(expect.objectContaining({ uses: './.github/workflows/build-exe-for-ssh-helper.yml' }))
    expect(workflowJob(ci, 'all-checks-passed').needs).not.toContain('ssh-helper')
    const master = workflowJob(loadWorkflow('.github/workflows/ci-master.yml'), 'ssh-helper')
    if (typeof master.if !== 'string') throw new Error('SSH manual caller must define its trigger condition')
    for (const [event, suite, expected] of [
      ['push', 'ssh-helper', false], ['pull_request', 'ssh-helper', false],
      ['workflow_dispatch', 'larger-runner-benchmark', false], ['workflow_dispatch', 'ssh-helper', true],
    ] as const) {
      expect(runInNewContext(master.if, { github: { event_name: event, ref: 'refs/heads/master' }, inputs: { suite } }, { timeout: 1000 })).toBe(expected)
    }
    expect(master.with).toEqual({ targets: 'node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64' })
    const workflow = loadWorkflow('.github/workflows/build-exe-for-ssh-helper.yml')
    if (!isRecord(workflow.on)) throw new Error('SSH builder must define triggers')
    expect(Object.keys(workflow.on).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
  })

  it('requires SSH helper acceptance before uploading artifacts or publishing', () => {
    const workflow = loadWorkflow('.github/workflows/build-exe-for-ssh-helper.yml')
    const build = workflowJob(workflow, 'build')
    if (!Array.isArray(build.steps)) throw new Error('SSH build must define its verification steps')
    const steps = build.steps.filter(isRecord)
    const artifact = steps.findIndex(step => String(step.run).includes('scripts/verify-ssh-helper-artifact.ts'))
    const transport = steps.findIndex(step => String(step.run).includes('scripts/verify-ssh-helper-ssh.ts'))
    const landlock = steps.findIndex(step => String(step.run).includes('--backend=landlock-run'))
    const upload = steps.findIndex(step => String(step.uses).startsWith('actions/upload-artifact@'))
    expect(artifact).toBeGreaterThan(-1)
    expect(landlock).toBeGreaterThan(artifact)
    expect(transport).toBeGreaterThan(artifact)
    expect(upload).toBeGreaterThan(transport)
    for (const index of [artifact, transport, landlock, upload]) expect(steps[index]).not.toHaveProperty('continue-on-error', true)
    const publish = loadWorkflow('.github/workflows/publish-ssh-helper.yml')
    expect(publish.permissions).toEqual({ contents: 'read' })
    expect(workflowJob(publish, 'build')).toMatchObject({ needs: 'validate', with: { release: true } })
    const verify = workflowJob(publish, 'verify')
    expect(verify.needs).toEqual(['validate', 'build'])
    expect(verify).not.toHaveProperty('if')
    expect(verify).not.toHaveProperty('permissions')
    if (!Array.isArray(verify.steps)) throw new Error('Release verification must define steps')
    const verification = verify.steps.findIndex(step => isRecord(step) && String(step.run).includes('scripts/ssh-helper/release.ts'))
    const checksums = verify.steps.findIndex(step => isRecord(step) && String(step.uses).startsWith('actions/upload-artifact@'))
    expect(verification).toBeGreaterThan(-1)
    expect(checksums).toBeGreaterThan(verification)
    expect(verify.steps[verification]).not.toHaveProperty('continue-on-error', true)
    const publication = workflowJob(publish, 'publish')
    expect(publication).toMatchObject({ if: 'inputs.publish', needs: ['validate', 'verify'], permissions: { contents: 'write' } })
    for (const requested of [false, true]) {
      expect(runInNewContext(String(publication.if), { inputs: { publish: requested } }, { timeout: 1000 })).toBe(requested)
    }
  })

  it('validates any ref by default but refuses publication without the matching SSH release tag', () => {
    const workflow = loadWorkflow('.github/workflows/publish-ssh-helper.yml')
    if (!isRecord(workflow.on)) throw new Error('SSH release must define triggers')
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
    expect(workflowEvent(workflow, 'workflow_dispatch').inputs).toMatchObject({ publish: { type: 'boolean', default: false } })
    const validate = workflowJob(workflow, 'validate')
    expect(validate.steps).toContainEqual(expect.objectContaining({ id: 'source', env: { PUBLISH: '${{ inputs.publish }}' } }))
    const source = nodeStepSource(validate, 'source')
    const evaluate = (publish: boolean, type: string, name: string): string => {
      let output = ''
      runInNewContext(source, {
        process: { env: { PUBLISH: String(publish), GITHUB_REF_TYPE: type, GITHUB_REF_NAME: name, GITHUB_OUTPUT: 'output' } },
        readFileSync: () => JSON.stringify({ version: '1.2.3' }),
        execFileSync: () => `${'a'.repeat(40)}\n`,
        appendFileSync: (_path: string, text: string) => { output += text },
      }, { timeout: 1000 })
      return output
    }
    const expected = `version=1.2.3\ncommit=${'a'.repeat(40)}\n`
    expect(evaluate(false, 'branch', 'worktree/helper')).toBe(expected)
    expect(evaluate(false, 'tag', 'arbitrary-tag')).toBe(expected)
    expect(evaluate(true, 'tag', 'dsh-v1.2.3')).toBe(expected)
    for (const [type, name] of [['branch', 'dsh-v1.2.3'], ['tag', 'dsh-v1.2.2'], ['tag', 'python-v1.2.3']] as const) {
      expect(() => evaluate(true, type, name)).toThrow('Publication requires the matching dsh-v<version> tag')
    }
  })

  it('validates the SSH native matrix before allocating runners', () => {
    const plan = workflowJob(loadWorkflow('.github/workflows/build-exe-for-ssh-helper.yml'), 'plan')
    const source = nodeStepSource(plan, 'targets')
    const evaluate = (requested: string): unknown => {
      let output = ''
      runInNewContext(source, {
        process: { env: { REQUESTED_TARGETS: requested, GITHUB_OUTPUT: 'output' } },
        appendFileSync: (_path: string, text: string) => { output += text },
      }, { timeout: 1000 })
      return JSON.parse(output.slice('matrix='.length))
    }
    expect(evaluate('')).toHaveLength(4)
    expect(evaluate('node24-linux-arm64')).toEqual([{ target: 'node24-linux-arm64', runner: 'ubuntu-24.04-arm' }])
    for (const invalid of ['node24-linux-arm64,node24-linux-arm64', 'node24-win-x64', 'node24-linux-x64,', ' ']) {
      expect(() => evaluate(invalid)).toThrow('Invalid or duplicate')
    }
  })

  it('keeps every Vitest project process-isolated on native Windows', () => {
    const config = readFileSync(resolve(root, 'vitest.config.ts'), 'utf8')

    expect(config).not.toContain("pool: process.platform === 'win32' ? 'threads' : 'forks'")
    expect(config.match(/pool: 'forks'/g)).toHaveLength(2)
  })

  it('applies the lane test budget inside every Vitest project', () => {
    // Each inline project spreads coverageTestTimeoutOptions, the only route
    // for DSH_COVERAGE_TEST_TIMEOUT_MS into projects; the behavior itself is
    // pinned by scripts/lane-test-budget.spec.ts.
    const config = readFileSync(resolve(root, 'vitest.config.ts'), 'utf8')

    expect(config).toContain('const laneTestBudget = coverageTestTimeoutOptions(process.env[COVERAGE_TEST_TIMEOUT_ENV])')
    expect(config.match(/^ {10}\.\.\.laneTestBudget,$/gm)).toHaveLength(2)
  })
})

describe('Runtime and LLM e2e Blacksmith routing', () => {
  it('routes DeepSeek e2e only through the Linux Blacksmith switch', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/e2e.yml'), 'e2e')
    for (const mode of ['', 'selfhosted', 'unexpected', 'blacksmith']) {
      expect(evaluateRunsOn(job['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: mode, DSH_CI_FAILOVER_WINDOWS: 'blacksmith' } }))
        .toBe(mode === 'blacksmith' ? 'blacksmith-4vcpu-ubuntu-2404' : 'ubuntu-latest')
    }
  })

  it('keeps native release and dispatch builders hosted while routing x64 CI by platform', () => {
    const workflow = loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml')
    const build = workflowJob(workflow, 'build')
    for (const [target, runner, variable, blacksmith, releaseRunner] of [
      ['node24-linux-x64', 'ubuntu-latest', 'DSH_CI_FAILOVER_LINUX', 'blacksmith-2vcpu-ubuntu-2404', 'ubuntu-latest'],
      ['node24-win-x64', 'windows-2025', 'DSH_CI_FAILOVER_WINDOWS', 'blacksmith-2vcpu-windows-2025', 'windows-2025'],
      ['node24-linux-arm64', 'ubuntu-24.04-arm', 'DSH_CI_FAILOVER_LINUX', 'ubuntu-24.04-arm', 'ubuntu-24.04-arm'],
      ['node24-macos-arm64', 'macos-latest', 'DSH_CI_FAILOVER_LINUX', 'macos-latest', 'macos-15-xlarge'],
      ['node24-macos-x64', 'macos-15-intel', 'DSH_CI_FAILOVER_LINUX', 'macos-15-intel', 'macos-15-large'],
    ] as const) {
      for (const ci of [false, true]) {
        for (const release of [false, true]) {
          for (const mode of ['', 'selfhosted', 'unexpected', 'blacksmith']) {
            const vars = { DSH_CI_FAILOVER_LINUX: 'blacksmith', DSH_CI_FAILOVER_WINDOWS: 'blacksmith', [variable]: mode }
            expect(evaluateRunsOn(build['runs-on'], { inputs: { ci, release }, vars, matrix: { target, runner } }), `${target} ci=${ci} release=${release} mode=${mode}`)
              .toBe(release ? releaseRunner : ci && mode === 'blacksmith' ? blacksmith : runner)
          }
        }
      }
    }
  })

  it.each(['plan', 'sdk-wheel'])('routes runtime %s only for non-release CI', (name) => {
    const job = workflowJob(loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml'), name)
    for (const ci of [false, true]) {
      for (const release of [false, true]) {
        for (const mode of ['', 'selfhosted', 'unexpected', 'blacksmith']) {
          expect(evaluateRunsOn(job['runs-on'], { inputs: { ci, release }, vars: { DSH_CI_FAILOVER_LINUX: mode } }))
            .toBe(ci && !release && mode === 'blacksmith' ? 'blacksmith-4vcpu-ubuntu-2404' : 'ubuntu-latest')
        }
      }
    }
  })
})

describe('bubblewrap preparation script', () => {
  it('pins bubblewrap to a recorded Launchpad build and excludes Ubuntu pool downloads', () => {
    const script = readFileSync(resolve(root, 'scripts/prepare-ci-bubblewrap.sh'), 'utf8')
    const url = /^readonly BUBBLEWRAP_URL="([^"]+)"$/mu.exec(script)?.[1]

    expect(url).toMatch(
      /^https:\/\/launchpad\.net\/ubuntu\/\+source\/bubblewrap\/[^/]+\/\+build\/\d+\/\+files\/bubblewrap_[^/]+_amd64\.deb$/u,
    )
    // Ubuntu removes superseded versions from its live package pool.
    expect(script).not.toMatch(/https?:\/\/[^/'"\s]+\/ubuntu(?:-ports)?\/pool\//u)
  })

  it('verifies the archive against the pinned digest', () => {
    const script = readFileSync(resolve(root, 'scripts/prepare-ci-bubblewrap.sh'), 'utf8')

    expect(script).toMatch(/^readonly BUBBLEWRAP_SHA256='[0-9a-f]{64}'$/mu)
    expect(script).toContain('acquire_verified_archive "$BUBBLEWRAP_URL" "$BUBBLEWRAP_SHA256" "$archive"')
  })

  // Ephemeral runners share a `~` layout: GitHub-hosted runners and Blacksmith
  // (whose runners register as self-hosted but keep /home/runner as HOME). The
  // in-house `vm-backup` pool keeps `~/.cache` on a different, persistent
  // layout, so lanes that can select it must not restore or save this cache.
  // Standby drills and manual benchmark matrices can both use persistent runners.
  const hostedOnly = "vars.DSH_CI_FAILOVER_LINUX != 'selfhosted' || github.event.pull_request.user.login == 'dependabot[bot]'"
  const cachedJobs = new Map<string, string | undefined>([
    ['ci.yml:node-24-coverage', hostedOnly],
    ['ci.yml:node-24-consumers', hostedOnly],
    ['ci.yml:node-24-web-snapshot', hostedOnly],
    ['ci.yml:node-compat', hostedOnly],
    ['e2e.yml:e2e', undefined],
  ])

  it.each(['ci.yml', 'ci-master.yml', 'ci-standby.yml', 'e2e.yml'])(
    '%s caches the verified archive only on the lanes that run on ephemeral runners',
    (name) => {
      const script = readFileSync(resolve(root, 'scripts/prepare-ci-bubblewrap.sh'), 'utf8')
      expect(script).toContain('readonly BUBBLEWRAP_CACHE_DIR="${HOME}/.cache/dsh-ci/bubblewrap"')
      const cache = {
        path: '~/.cache/dsh-ci/bubblewrap',
        key: "bubblewrap-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('scripts/prepare-ci-bubblewrap.sh') }}",
      }
      const workflow = loadWorkflow('.github/workflows/' + name)
      if (!isRecord(workflow.jobs)) throw new TypeError(`${name} must define jobs`)

      let preparations = 0
      for (const [jobName, job] of Object.entries(workflow.jobs)) {
        if (!isRecord(job) || !Array.isArray(job.steps)) continue
        const steps = job.steps.filter(isRecord)
        const preparation = steps.findIndex(step =>
          typeof step.run === 'string' && step.run.includes('bash scripts/prepare-ci-bubblewrap.sh'))
        if (preparation < 0) continue
        preparations += 1
        const key = `${name}:${jobName}`
        if (!cachedJobs.has(key)) {
          expect(
            steps.filter(step => typeof step.uses === 'string' && step.uses.startsWith('actions/cache/')),
            key,
          ).toEqual([])
          continue
        }
        const guard = cachedJobs.get(key)
        const cacheHit = "steps.bubblewrap-cache.outputs.cache-hit != 'true'"
        expect(steps[preparation - 1]).toEqual({
          name: 'Restore verified bubblewrap archive',
          id: 'bubblewrap-cache',
          ...(guard === undefined ? {} : { if: guard }),
          uses: 'actions/cache/restore@v6.1.0',
          with: cache,
        })
        expect(steps[preparation + 1]).toEqual({
          name: 'Save verified bubblewrap archive',
          if: guard === undefined ? cacheHit : `(${guard}) && ${cacheHit}`,
          uses: 'actions/cache/save@v6.1.0',
          with: cache,
        })
      }
      expect(preparations).toBeGreaterThan(0)
    },
  )
})

describe('DeepSeek e2e workflow', () => {
  it('prepares bubblewrap from the pinned payload without a package transaction', () => {
    const workflow = loadWorkflow('.github/workflows/e2e.yml')
    const e2e = workflowJob(workflow, 'e2e')
    if (!Array.isArray(e2e.steps)) throw new TypeError('DeepSeek e2e workflow must define steps')

    const steps = e2e.steps.filter(isRecord)
    expect(steps.find(step => step.name === 'Prepare bubblewrap (unrestrict userns)')).toMatchObject({
      run: 'bash scripts/prepare-ci-bubblewrap.sh',
    })
    expect(JSON.stringify(steps)).not.toContain('apt-get')
  })

  it('bounds profile subprocess fan-out to the tested e2e default', () => {
    const workflow = loadWorkflow('.github/workflows/e2e.yml')
    const e2e = workflowJob(workflow, 'e2e')
    if (!Array.isArray(e2e.steps)) throw new TypeError('DeepSeek e2e workflow must define steps')

    const step = e2e.steps.filter(isRecord).find(candidate => candidate.name === 'E2E tests (real DeepSeek API)')
    expect(step).toMatchObject({ env: { DSH_E2E_MAX_WORKERS: 6 } })
  })

  function e2eSteps(): Record<string, unknown>[] {
    const e2e = workflowJob(loadWorkflow('.github/workflows/e2e.yml'), 'e2e')
    if (!Array.isArray(e2e.steps)) throw new TypeError('DeepSeek e2e workflow must define steps')
    return e2e.steps.filter(isRecord)
  }

  function e2eStep(name: string): { id: unknown; env: Record<string, unknown>; run: string } {
    const step = e2eSteps().find(candidate => candidate.name === name)
    if (!isRecord(step) || !isRecord(step.env) || typeof step.run !== 'string') throw new TypeError(`e2e must run ${name} with env`)
    return { id: step.id, env: step.env, run: step.run }
  }

  it('reads the endpoint, model and protocol from repository variables, defaulting to the DeepSeek API', () => {
    const test = e2eStep('E2E tests (real DeepSeek API)')
    expect(test.env).toMatchObject({
      DSH_E2E_API_KEY: '${{ secrets.DSH_E2E_API_KEY || secrets.DEEPSEEK_API_KEY_EXTERNAL }}',
      DSH_E2E_PROTOCOL: "${{ vars.DSH_E2E_PROTOCOL || 'anthropic-messages' }}",
      DSH_E2E_BASE_URL: "${{ vars.DSH_E2E_BASE_URL || ((vars.DSH_E2E_PROTOCOL || 'anthropic-messages') == 'anthropic-messages' && 'https://api.deepseek.com/anthropic' || '') }}",
      DSH_E2E_MODEL: '${{ vars.DSH_E2E_MODEL }}',
    })
    for (const [vars, expected] of [
      [{}, ['anthropic-messages', 'https://api.deepseek.com/anthropic']],
      [{ DSH_E2E_PROTOCOL: 'openai-completions', DSH_E2E_BASE_URL: 'https://catalog.onenexus.cloud/v1' }, ['openai-completions', 'https://catalog.onenexus.cloud/v1']],
      // The DeepSeek Anthropic URL is not a Chat Completions endpoint, so it is no default there.
      [{ DSH_E2E_PROTOCOL: 'openai-completions' }, ['openai-completions', '']],
    ] as const) {
      expect([test.env.DSH_E2E_PROTOCOL, test.env.DSH_E2E_BASE_URL].map(value => evaluateRunsOn(value, { vars }))).toEqual(expected)
    }
    expect(JSON.stringify(e2eSteps())).not.toContain('DEEPSEEK_API_KEY:')
  })

  it('scopes the API key secret to the test step and gives the preflight only its presence', () => {
    const steps = e2eSteps()
    const withSecret = steps.filter(step => JSON.stringify(step).includes('secrets.')).map(step => step.name)
    expect(withSecret).toEqual(['Preflight (real-API key and endpoint)', 'E2E tests (real DeepSeek API)'])
    const preflight = e2eStep('Preflight (real-API key and endpoint)')
    expect(preflight.env.E2E_KEY_PRESENT).toBe("${{ secrets.DSH_E2E_API_KEY != '' || secrets.DEEPSEEK_API_KEY_EXTERNAL != '' }}")
    for (const [secrets, present] of [[{ DSH_E2E_API_KEY: '', DEEPSEEK_API_KEY_EXTERNAL: '' }, false], [{ DSH_E2E_API_KEY: 'k', DEEPSEEK_API_KEY_EXTERNAL: '' }, true], [{ DSH_E2E_API_KEY: '', DEEPSEEK_API_KEY_EXTERNAL: 'k' }, true]] as const) {
      expect(evaluateRunsOn(preflight.env.E2E_KEY_PRESENT, { secrets })).toBe(present)
    }
    const test = e2eStep('E2E tests (real DeepSeek API)')
    for (const [secrets, key] of [[{ DSH_E2E_API_KEY: 'onenexus', DEEPSEEK_API_KEY_EXTERNAL: 'deepseek' }, 'onenexus'], [{ DSH_E2E_API_KEY: '', DEEPSEEK_API_KEY_EXTERNAL: 'deepseek' }, 'deepseek']] as const) {
      expect(evaluateRunsOn(test.env.DSH_E2E_API_KEY, { secrets })).toBe(key)
    }
    const workflow = loadWorkflow('.github/workflows/e2e.yml')
    // This public fork carries an external catalog key, so the real-API workflow
    // subscribes to no push event: a pushed tree never receives the secret.
    expect(Object.keys(workflow.on as Record<string, unknown>).sort()).toEqual(['pull_request', 'repository_dispatch', 'schedule', 'workflow_dispatch'])
    // A fork repository reports head.repo.fork for its own branches, so the
    // same-repository head is what admits a PR.
    const runs = (github: Record<string, unknown>) => evaluateRunsOn(`\${{ ${String(workflowJob(workflow, 'e2e').if)} }}`, { github: { repository: 'owner/repo', ...github } })
    const pullRequest = (login: string, head: string) => ({ event_name: 'pull_request', event: { pull_request: { user: { login }, head: { repo: { full_name: head, fork: true } } } } })
    expect(runs(pullRequest('maintainer', 'owner/repo'))).toBe(true)
    expect(runs(pullRequest('outsider', 'outsider/repo'))).toBe(false)
    expect(runs(pullRequest('dependabot[bot]', 'owner/repo'))).toBe(false)
    for (const event_name of ['schedule', 'workflow_dispatch', 'repository_dispatch']) expect(runs({ event_name })).toBe(true)
  })

  it('skips the build and test steps with a notice and step summary when no key is set', () => {
    const steps = e2eSteps()
    const preflight = steps.findIndex(step => step.name === 'Preflight (real-API key and endpoint)')
    expect(steps[preflight]?.id).toBe('key')
    const gated = steps.slice(preflight + 1)
    expect(gated.map(step => step.name)).toEqual(['Build (lib for the e2e example bins)', 'Prepare Office runtime', 'E2E tests (real DeepSeek API)'])
    for (const step of gated) expect(step.if).toBe("steps.key.outputs.present == 'true'")
    if (process.platform === 'win32') return
    const { run } = e2eStep('Preflight (real-API key and endpoint)')
    const outcome = (env: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), 'dsh-e2e-preflight-'))
      try {
        const output = join(dir, 'output')
        const summary = join(dir, 'summary')
        writeFileSync(output, '')
        writeFileSync(summary, '')
        const child = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', run], {
          env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, DSH_E2E_PROTOCOL: 'anthropic-messages', DSH_E2E_BASE_URL: 'https://api.deepseek.com/anthropic', DSH_E2E_MODEL: '', ...env },
          encoding: 'utf8',
          timeout: 10_000,
        })
        return { status: child.status, stdout: child.stdout, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    const keyless = outcome({ E2E_KEY_PRESENT: 'false' })
    expect(keyless.status).toBe(0)
    expect(keyless.output).toBe('present=false\n')
    expect(keyless.stdout).toContain('::notice title=Real-API e2e skipped::')
    expect(keyless.summary).toContain('Real-API e2e tests did not run')
    const keyed = outcome({ E2E_KEY_PRESENT: 'true', DSH_E2E_PROTOCOL: 'openai-completions', DSH_E2E_BASE_URL: 'https://catalog.onenexus.cloud/v1', DSH_E2E_MODEL: 'dsv41f' })
    expect(keyed.status).toBe(0)
    expect(keyed.output).toBe('present=true\n')
    expect(keyed.summary).toContain('https://catalog.onenexus.cloud/v1 over openai-completions with model dsv41f')
    expect(outcome({ E2E_KEY_PRESENT: 'true', DSH_E2E_PROTOCOL: 'openai-completions', DSH_E2E_BASE_URL: 'https://catalog.onenexus.cloud/v1' }).status).toBe(1)
    const noBaseUrl = outcome({ E2E_KEY_PRESENT: 'true', DSH_E2E_PROTOCOL: 'openai-completions', DSH_E2E_BASE_URL: '', DSH_E2E_MODEL: 'dsv41f' })
    expect(noBaseUrl.status).toBe(1)
    expect(noBaseUrl.stdout).toContain('requires the repository variables DSH_E2E_BASE_URL and DSH_E2E_MODEL')
    expect(outcome({ E2E_KEY_PRESENT: 'true', DSH_E2E_PROTOCOL: 'grpc' }).status).toBe(1)
  })
})

describe('Python release workflows', () => {
  it('keeps complete wheel validation separate from protected public publication', () => {
    const workflow = loadWorkflow('.github/workflows/python-release.yml')
    const dispatch = workflowEvent(workflow, 'workflow_dispatch')
    const build = workflowJob(workflow, 'build')
    const pythonCompat = workflowJob(workflow, 'python-compat')
    const validate = workflowJob(workflow, 'validate')
    const publishRuntime = workflowJob(workflow, 'publish-runtime')
    const publishSdk = workflowJob(workflow, 'publish-sdk')
    if (!isRecord(dispatch.inputs)
      || !isRecord(dispatch.inputs.publish)
      || !Array.isArray(pythonCompat.steps)
      || !Array.isArray(validate.steps)
      || !Array.isArray(publishRuntime.steps)
      || !Array.isArray(publishSdk.steps)) {
      throw new TypeError('Python release workflow must define publish input and release steps')
    }

    expect(dispatch.inputs.publish).toMatchObject({ type: 'boolean', default: false })
    if (!isRecord(workflow.on)) throw new TypeError('python-release workflow must define on')
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
    expect(build).toMatchObject({
      uses: './.github/workflows/build-exe-for-python-sdk.yml',
      with: {
        targets: 'node24-linux-x64,node24-linux-arm64,node24-macos-arm64,node24-macos-x64,node24-win-x64',
        release: true,
      },
    })
    expect(pythonCompat.strategy).toMatchObject({ matrix: { python: ['3.10', '3.14'] } })
    const pythonCompatSteps = JSON.stringify(pythonCompat.steps)
    expect(pythonCompatSteps).toContain('dist/deepseek_harness_sdk-$VERSION-py3-none-any.whl')
    expect(pythonCompatSteps).toContain('dist/deepseek_harness_runtime_bin-$VERSION-py3-none-manylinux_2_28_x86_64.whl')
    expect(pythonCompatSteps).not.toContain('--find-links')
    const validateSteps = JSON.stringify(validate.steps)
    const authorize = validate.steps.filter(isRecord).find(step => step.name === 'Authorize publication request')
    if (!isRecord(authorize) || typeof authorize.run !== 'string') {
      throw new TypeError('Python release validation must authorize publication requests')
    }
    expect(validateSteps).toContain('PUBLIC_PYPI_RELEASE_ENABLED')
    expect(authorize).toMatchObject({
      env: {
        PYPI_PUBLISHER_REPOSITORY: '${{ vars.PYPI_PUBLISHER_REPOSITORY }}',
        REPOSITORY: '${{ github.repository }}',
      },
    })
    expect(authorize.run).toContain('[ "$REPOSITORY" = "$PYPI_PUBLISHER_REPOSITORY" ]')
    expect(authorize.run).toContain('[ "$REF_TYPE" = tag ] && [ "$REF_NAME" = "dsh-v$REPOSITORY_VERSION" ]')
    const checkContents = validate.steps.filter(isRecord).find(step => step.name === 'Check release contents')
    expect(checkContents?.env).toEqual({ VERSION: '${{ steps.version.outputs.version }}' })
    expect(checkContents?.run).toContain('release["verify_release_contents"](Path("dist"), os.environ["VERSION"])')
    expect(publishRuntime).toMatchObject({
      if: "github.event_name == 'workflow_dispatch' && inputs.publish",
      needs: 'validate',
      environment: 'pypi-runtime',
      permissions: { contents: 'read', 'id-token': 'write' },
    })
    expect(publishSdk).toMatchObject({
      if: "github.event_name == 'workflow_dispatch' && inputs.publish",
      needs: ['validate', 'publish-runtime'],
      environment: 'pypi',
      permissions: { contents: 'read', 'id-token': 'write' },
    })
    const runtimeSteps = publishRuntime.steps.filter(isRecord)
    const sdkSteps = publishSdk.steps.filter(isRecord)
    const runtimePublish = runtimeSteps.find(step => step.name === 'Publish runtime wheels')
    const sdkPublish = sdkSteps.find(step => step.name === 'Publish SDK wheel')
    const runtimeHashes = runtimeSteps.find(step => step.name === 'Verify release artifact hashes')
    const sdkHashes = sdkSteps.find(step => step.name === 'Verify release artifact hashes')
    expect([...runtimeSteps, ...sdkSteps].some(
      step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    )).toBe(false)
    expect([...runtimeSteps, ...sdkSteps].filter(
      step => step.uses === 'pypa/gh-action-pypi-publish@release/v1',
    )).toHaveLength(2)
    expect(runtimePublish).toMatchObject({
      with: { 'packages-dir': 'dist/runtime/', attestations: false },
    })
    expect(sdkPublish).toMatchObject({
      with: { 'packages-dir': 'dist/sdk/', attestations: false },
    })
    expect(runtimeHashes).toMatchObject({ run: 'cd dist && sha256sum -c SHA256SUMS' })
    expect(sdkHashes).toMatchObject({ run: 'cd dist && sha256sum -c SHA256SUMS' })
  })

  it('exposes the native wheel builder to the release caller with normalized versions', () => {
    const workflow = loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml')
    expect(Object.keys(workflow.on as Record<string, unknown>).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
    const call = workflowEvent(workflow, 'workflow_call')
    const plan = workflowJob(workflow, 'plan')
    const build = workflowJob(workflow, 'build')
    if (!isRecord(call.inputs) || !isRecord(call.secrets) || !Array.isArray(plan.steps) || !Array.isArray(build.steps)) {
      throw new TypeError('Python wheel builder must define workflow_call inputs and plan steps')
    }

    const buildSteps: unknown[] = build.steps
    const manylinuxAddon = buildSteps.find(step => isRecord(step) && step.name === 'Rebuild Linux node-pty against manylinux 2.28')
    const macosCheck = buildSteps.find(step => isRecord(step) && step.name === 'Check macOS payload architecture and deployment target')
    const manylinuxSmoke = buildSteps.find(step => isRecord(step) && step.name === 'Run wheel in a manylinux 2.28 container')
    const cleanVenvPosix = buildSteps.find(step => isRecord(step) && step.name === 'Install local SDK and runtime wheels into a clean venv (POSIX)')
    const cleanVenvWindows = buildSteps.find(step => isRecord(step) && step.name === 'Install local SDK and runtime wheels into a clean venv (Windows)')
    const installedKeylessPosix = buildSteps.find(step => isRecord(step) && step.name === 'Run installed-wheel keyless black-box tests (POSIX)')
    const installedKeylessWindows = buildSteps.find(step => isRecord(step) && step.name === 'Run installed-wheel keyless black-box tests (Windows)')
    const realApiPreflightPosix = buildSteps.find(step => isRecord(step) && step.name === 'Preflight installed-wheel real API test (POSIX)')
    const realApiPreflightWindows = buildSteps.find(step => isRecord(step) && step.name === 'Preflight installed-wheel real API test (Windows)')
    const installedRealApiPosix = buildSteps.find(step => isRecord(step) && step.name === 'Run installed-wheel real API black-box test (POSIX)')
    const installedRealApiWindows = buildSteps.find(step => isRecord(step) && step.name === 'Run installed-wheel real API black-box test (Windows)')
    if (!isRecord(macosCheck) || typeof macosCheck.run !== 'string'
      || !isRecord(cleanVenvPosix) || !isRecord(cleanVenvWindows)
      || !isRecord(installedKeylessPosix) || !isRecord(installedKeylessWindows)
      || !isRecord(realApiPreflightPosix) || !isRecord(realApiPreflightWindows)
      || !isRecord(installedRealApiPosix) || !isRecord(installedRealApiWindows)) {
      throw new TypeError('Python wheel builder must define native POSIX and Windows installed-wheel steps')
    }
    expect(call.inputs).toHaveProperty('targets')
    expect(call.inputs).toMatchObject({
      ci: { type: 'boolean', default: false },
      release: { type: 'boolean', default: false },
    })
    expect(call.secrets).toMatchObject({
      DEEPSEEK_API_KEY_EXTERNAL: { required: false },
      DSH_E2E_API_KEY: { required: false },
    })
    expect(build.defaults).toBeUndefined()
    expect(plan.if).toContain('inputs.ci')
    expect(plan.if).toContain('inputs.release')
    expect(JSON.stringify(plan.steps)).toContain('pep440_version')
    const workflowJson = JSON.stringify(workflow)
    expect(workflowJson).toContain('macosx_14_0_arm64')
    expect(workflowJson).toContain('macosx_14_0_x86_64')
    expect(workflowJson).toContain('node24-macos-x64')
    expect(workflowJson).toContain('macos-15-intel')
    expect(workflowJson).toContain('win_amd64')
    expect(workflowJson).toContain('node24-win-x64')
    expect(workflowJson).toContain('windows-2025')
    expect(workflowJson).toContain('dist-python/$SDK_WHEEL')
    expect(workflowJson).toContain('dist-python/$RUNTIME_WHEEL')
    expect(workflowJson).toContain('/work/dist-python/$SDK_WHEEL')
    expect(workflowJson).toContain('/work/dist-python/$RUNTIME_WHEEL')
    expect(workflowJson).not.toContain('--find-links dist-python')
    expect(workflowJson).not.toContain('--find-links /work/dist-python')
    // Git for Windows' cygpath converts the interpreter directory; both
    // toolchain steps guard it so hosted Linux and macOS skip the lookup.
    expect(workflowJson.split('command -v cygpath').length - 1).toBe(2)
    expect(manylinuxAddon).toMatchObject({ if: "runner.os == 'Linux'" })
    expect(JSON.stringify(manylinuxAddon)).toContain('manylinux_2_28_x86_64')
    expect(JSON.stringify(manylinuxAddon)).toContain('manylinux_2_28_aarch64')
    expect(JSON.stringify(manylinuxAddon)).toContain('npm_config_build_from_source=true pnpm --config.verifyDepsBeforeRun=false run install')
    expect(JSON.stringify(manylinuxAddon)).toContain('pnpm_setup_root')
    expect(JSON.stringify(manylinuxAddon)).toContain('$pnpm_setup_root:$pnpm_setup_root:ro')
    expect(JSON.stringify(manylinuxAddon)).toContain('node-pty-glibc-versions.txt')
    expect(JSON.stringify(manylinuxAddon)).toContain('le 2.28')
    expect(macosCheck).toMatchObject({ if: "runner.os == 'macOS'" })
    expect(macosCheck.run).toContain('scripts/check-macos-deployment-target.py')
    expect(macosCheck.run).toContain('lipo "$payload" -verify_arch')
    expect(macosCheck.run).toContain('$EXE-rg')
    expect(macosCheck.run).toContain('$EXE-spawn-helper')
    expect(JSON.stringify(installedKeylessPosix)).toContain('--scenario all')
    expect(JSON.stringify(installedKeylessPosix)).toContain('env -u PYTHONPATH')
    expect(JSON.stringify(installedKeylessWindows)).toContain('--scenario all --installed-wheel')
    expect(installedKeylessWindows).toMatchObject({ if: "runner.os == 'Windows'", shell: 'pwsh' })
    expect(cleanVenvWindows).toMatchObject({ if: "runner.os == 'Windows'", shell: 'pwsh' })
    expect(JSON.stringify(cleanVenvWindows)).toContain('Scripts\\\\python.exe')
    for (const preflight of [realApiPreflightPosix, realApiPreflightWindows]) {
      // The preflight sees whether a key exists, never its value.
      expect(preflight).toMatchObject({
        env: {
          E2E_KEY_PRESENT: "${{ secrets.DSH_E2E_API_KEY != '' || secrets.DEEPSEEK_API_KEY_EXTERNAL != '' }}",
          DSH_E2E_PROTOCOL: "${{ vars.DSH_E2E_PROTOCOL || 'anthropic-messages' }}",
        },
      })
      expect(String(preflight.if)).toContain('inputs.ci')
      // A fork repository reports head.repo.fork for its own branches, so the
      // same-repository head is what admits a PR.
      const runs = (github: Record<string, unknown>) => evaluateRunsOn(`\${{ ${String(preflight.if)} }}`, { inputs: { ci: true }, runner: { os: preflight.shell === 'pwsh' ? 'Windows' : 'Linux' }, github: { repository: 'owner/repo', ...github } })
      const pullRequest = (login: string, head: string) => ({ event_name: 'pull_request', event: { pull_request: { user: { login }, head: { repo: { full_name: head, fork: true } } } } })
      expect(runs(pullRequest('maintainer', 'owner/repo'))).toBe(true)
      expect(runs(pullRequest('outsider', 'outsider/repo'))).toBe(false)
      expect(runs(pullRequest('dependabot[bot]', 'owner/repo'))).toBe(false)
      expect(runs({ event_name: 'push' })).toBe(true)
      expect(JSON.stringify(preflight)).toContain('::notice title=Installed-wheel real API test skipped::')
      expect(JSON.stringify(preflight)).toContain('GITHUB_STEP_SUMMARY')
    }
    expect(realApiPreflightPosix.id).toBe('live-preflight-posix')
    expect(realApiPreflightWindows).toMatchObject({ id: 'live-preflight-windows', shell: 'pwsh' })
    expect(installedRealApiPosix.if).toBe("steps.live-preflight-posix.outputs.run == 'true'")
    expect(installedRealApiWindows.if).toBe("steps.live-preflight-windows.outputs.run == 'true'")
    for (const step of [installedRealApiPosix, installedRealApiWindows]) {
      expect(step).toMatchObject({
        env: {
          DEEPSEEK_API_KEY: '${{ secrets.DSH_E2E_API_KEY || secrets.DEEPSEEK_API_KEY_EXTERNAL }}',
          DEEPSEEK_BASE_URL: "${{ vars.DSH_E2E_BASE_URL || 'https://api.deepseek.com/anthropic' }}",
          DSH_E2E_MODEL: '${{ vars.DSH_E2E_MODEL }}',
        },
      })
    }
    expect(buildSteps.filter(step => JSON.stringify(step).includes('secrets.')).map(step => isRecord(step) ? step.name : step)).toEqual([
      'Preflight installed-wheel real API test (POSIX)',
      'Preflight installed-wheel real API test (Windows)',
      'Run installed-wheel real API black-box test (POSIX)',
      'Run installed-wheel real API black-box test (Windows)',
    ])
    expect(JSON.stringify(installedRealApiPosix)).toContain('--scenario sdk-live')
    expect(JSON.stringify(installedRealApiPosix)).toContain('-u DSH_RUNTIME_MODE')
    expect(installedRealApiWindows).toMatchObject({ shell: 'pwsh' })
    expect(JSON.stringify(installedRealApiWindows)).toContain('--scenario sdk-live --installed-wheel')
    expect(manylinuxSmoke).toMatchObject({ if: "runner.os == 'Linux'" })
    expect(JSON.stringify(manylinuxSmoke)).toContain('-e DSH_TELEMETRY_DISABLED')
  })

  it.each([
    ['POSIX', 'posix', "runner.os != 'Windows'"],
    ['Windows', 'windows', "runner.os == 'Windows'"],
  ])('runs native command regressions through the installed %s wheels', (platform, suffix, condition) => {
    const build = workflowJob(loadWorkflow('.github/workflows/build-exe-for-python-sdk.yml'), 'build')
    if (!Array.isArray(build.steps)) throw new TypeError('Python wheel builder must define steps')
    const steps = build.steps.filter(isRecord)
    const installIndex = steps.findIndex(step => step.id === `smoke-venv-${suffix}`)
    const testIndex = steps.findIndex(step => step.name === `Run installed-wheel native command tests (${platform})`)
    expect(installIndex).toBeGreaterThanOrEqual(0)
    expect(testIndex).toBeGreaterThan(installIndex)
    const install = steps[installIndex]
    const test = steps[testIndex]
    expect(install?.run).toContain('pytest>=8.0')
    expect(test).toMatchObject({ if: condition })
    expect(test).not.toHaveProperty('continue-on-error')
    expect(test?.run).toContain(`"\${{ steps.smoke-venv-${suffix}.outputs.python }}" -I`)
    expect(test?.run).toContain('run_installed_commands.py')
    if (platform === 'Windows') {
      expect(test).toHaveProperty('shell', 'pwsh')
      expect(test?.run).toContain('if ($LASTEXITCODE -ne 0) { throw')
    }
  })

  it('uses the shared macOS deployment-target check in GitLab', () => {
    const workflow = loadWorkflow('.gitlab-ci.yml')
    const runtimeWheel = workflow['.runtime-wheel']
    if (!isRecord(runtimeWheel) || !Array.isArray(runtimeWheel.script)) {
      throw new TypeError('GitLab CI must define the runtime wheel script')
    }
    const runtimeScript: unknown[] = runtimeWheel.script
    const macosCheck = runtimeScript.find(
      step => typeof step === 'string' && step.includes('${PLATFORM#macos-}'),
    )
    if (typeof macosCheck !== 'string') {
      throw new TypeError('GitLab CI must check the macOS deployment target')
    }

    expect(macosCheck).toContain('scripts/check-macos-deployment-target.py')
    expect(macosCheck).toContain('lipo "$payload" -verify_arch')
    expect(macosCheck).toContain('"$EXE" "$EXE-rg" "$EXE-spawn-helper"')
  })

  it('builds the macOS x64 wheel on the matching GitLab runner', () => {
    const workflow = loadWorkflow('.gitlab-ci.yml')
    const macosX64 = workflow['runtime-macos-x64']
    const publish = workflow['publish-python']
    if (!isRecord(macosX64) || !isRecord(publish) || !Array.isArray(publish.needs)) {
      throw new TypeError('GitLab CI must define the macOS x64 runtime and publication jobs')
    }

    expect(macosX64.tags).toEqual(['macos-x64'])
    expect(macosX64.variables).toMatchObject({ PKG_TARGET: 'node24-macos-x64', PLATFORM: 'macos-x64' })
    expect(publish.needs).toContainEqual({ job: 'runtime-macos-x64', artifacts: true })
    expect(JSON.stringify(publish.script)).toContain('macosx_14_0_x86_64.whl')
  })

  it('builds and black-box tests the Windows x64 wheel in GitLab', () => {
    const workflow = loadWorkflow('.gitlab-ci.yml')
    const windows = workflow['runtime-windows-x64']
    const publish = workflow['publish-python']
    if (!isRecord(windows) || !Array.isArray(windows.before_script) || !Array.isArray(windows.script)
      || !isRecord(publish) || !Array.isArray(publish.needs)) {
      throw new TypeError('GitLab CI must define the Windows runtime and aggregate publication jobs')
    }

    expect(windows.tags).toEqual(['windows-x64'])
    expect(windows.variables).toMatchObject({ PKG_TARGET: 'node24-win-x64', PLATFORM: 'win-x64' })
    expect(JSON.stringify(windows.before_script)).toContain('.ci-python\\\\Scripts')
    expect(JSON.stringify(windows.before_script)).toContain('[IO.Path]::PathSeparator')
    expect(JSON.stringify(windows.script)).toContain('win_amd64.whl')
    expect(JSON.stringify(windows.script)).toContain('--scenario all --installed-wheel')
    expect(publish.needs).toContainEqual({ job: 'runtime-windows-x64', artifacts: true })
  })
})

const readTokenExpression = '${{ steps.read-token.outputs.token }}'

function expectApprovalReadSetup(steps: Record<string, unknown>[]) {
  const checkout = steps.find(step => step.name === 'Check out trusted approval policy')
  expect(checkout).toMatchObject({
    uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    with: {
      ref: '${{ github.event.repository.default_branch }}',
      token: readTokenExpression,
      'persist-credentials': false,
    },
  })
  const readToken = steps.find(step => step.id === 'read-token')
  expect(readToken).toMatchObject({
    name: 'Create read token',
    'continue-on-error': true,
    uses: 'actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1',
  })
  expect(readToken?.with).toEqual({
    'client-id': '${{ vars.DSH_APPROVAL_APP_CLIENT_ID }}',
    'private-key': '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
    owner: 'deepseek-harness',
    repositories: 'deepseek-harness',
    'permission-contents': 'read',
    'permission-pull-requests': 'read',
  })
  const readGuardIndex = steps.findIndex(step => step.name === 'Require read token')
  expect(readGuardIndex).toBeGreaterThan(steps.indexOf(readToken!))
  expect(readGuardIndex).toBeLessThan(steps.indexOf(checkout!))
  expect(steps[readGuardIndex]).toMatchObject({
    env: { READ_TOKEN: '${{ steps.read-token.outputs.token }}' },
    shell: 'bash',
  })
  expect(String(steps[readGuardIndex]?.run)).toContain('if [ -z "$READ_TOKEN" ]; then')
  expect(String(steps[readGuardIndex]?.run)).toContain('exit 1')
  return { checkout, readToken }
}

// The job token carries no permissions in these workflows. Checkout, setup-node, setup-python, and every
// repository read must use the read token minted before checkout; a missing explicit token would
// let the action fall back to its implicit `github.token` default.
function workflowTokenViolations(workflow: unknown): string[] {
  const violations: string[] = []
  if (!isRecord(workflow)) return ['workflow must be an object']
  if (!isRecord(workflow.permissions) || Object.keys(workflow.permissions).length !== 0) {
    violations.push('workflow permissions must be empty')
  }
  const serialized = JSON.stringify(workflow)
  if (serialized.includes('github.token')) violations.push('workflow must not reference the job token')
  if (serialized.includes('GITHUB_TOKEN')) violations.push('workflow must not pass GITHUB_TOKEN')
  if (!isRecord(workflow.jobs)) return [...violations, 'workflow must define jobs']
  for (const [jobName, job] of Object.entries(workflow.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue
    const steps = job.steps.filter(isRecord)
    const guard = steps.findIndex(step => typeof step.run === 'string'
      && step.run.includes('-z "$READ_TOKEN"') && step.run.includes('exit 1'))
    if (guard === -1) violations.push(`${jobName}: missing read-token guard`)
    for (const [index, step] of steps.entries()) {
      if (typeof step.uses !== 'string'
        || (!step.uses.startsWith('actions/checkout@') && !step.uses.startsWith('actions/setup-python@')
          && !step.uses.startsWith('actions/setup-node@'))) continue
      if (!isRecord(step.with) || step.with.token !== readTokenExpression) {
        violations.push(`${jobName}: ${step.uses} must pass the read token explicitly`)
      }
      if (guard !== -1 && index < guard) violations.push(`${jobName}: ${step.uses} runs before the read-token guard`)
    }
  }
  return violations
}

function workflowStepsForTest(workflow: Record<string, unknown>, jobName: string): Record<string, unknown>[] {
  const job = workflowJob(workflow, jobName)
  if (!Array.isArray(job.steps)) throw new TypeError(`${jobName} must define steps`)
  if (!job.steps.every(isRecord)) throw new TypeError(`${jobName} steps must be records`)
  return job.steps
}

function removeWorkflowStep(steps: Record<string, unknown>[], name: string): void {
  const index = steps.findIndex(step => step.name === name)
  if (index === -1) throw new TypeError(`missing workflow step: ${name}`)
  steps.splice(index, 1)
}

function expectImplicitDefaultDetected(
  workflow: Record<string, unknown>,
  jobName: string,
  mutate: (steps: Record<string, unknown>[]) => void,
  violation: string,
): void {
  const clone = structuredClone(workflow)
  mutate(workflowStepsForTest(clone, jobName))
  expect(workflowTokenViolations(clone)).toContain(violation)
}

describe('Weighted approval workflow', () => {
  it('reconciles delegations from the trusted default branch after pull request and review updates', () => {
    const publisher = loadWorkflow('.github/workflows/weighted-approval.yml')
    const reviewEvent = loadWorkflow('.github/workflows/weighted-approval-review-event.yml')
    const pullRequest = workflowEvent(publisher, 'pull_request_target')
    const workflowRun = workflowEvent(publisher, 'workflow_run')
    const review = workflowEvent(reviewEvent, 'pull_request_review')
    const job = workflowJob(publisher, 'reconcile-delegations')
    const machineJob = workflowJob(publisher, 'evaluate-machine')
    const recordJob = workflowJob(reviewEvent, 'record-review-event')
    if (!isRecord(publisher.on)) throw new TypeError('weighted-approval workflow must define events')
    if (!isRecord(reviewEvent.on)) throw new TypeError('weighted-approval review event workflow must define events')
    if (!Array.isArray(job.steps)) throw new TypeError('weighted-approval job must define steps')
    if (!Array.isArray(recordJob.steps)) throw new TypeError('weighted-approval review event job must define steps')
    const steps = job.steps.filter(isRecord)
    const recordSteps = recordJob.steps.filter(isRecord)
    const record = recordSteps.find(step => step.name === 'Record review event')

    expect(publisher.name).toBe('weighted-approval')
    expect(Object.keys(publisher.on)).toEqual(['pull_request_target', 'issue_comment', 'workflow_run'])
    expect(workflowEvent(publisher, 'issue_comment').types).toEqual(['created', 'edited', 'deleted'])
    expect(pullRequest.types).toEqual(['opened', 'synchronize', 'reopened', 'ready_for_review', 'converted_to_draft', 'edited'])
    expect(workflowRun).toEqual({ workflows: ['weighted-approval-review-event'], types: ['completed'] })
    expect(reviewEvent.name).toBe('weighted-approval-review-event')
    expect(reviewEvent['run-name']).toBe('weighted-approval-review-event:${{ github.event.pull_request.number }}')
    expect(Object.keys(reviewEvent.on)).toEqual(['pull_request_review'])
    // A review body edit changes no approval state; only a submission or dismissal re-evaluates.
    expect(review.types).toEqual(['submitted', 'dismissed'])
    expect(reviewEvent.permissions).toEqual({})
    expect(publisher.permissions).toEqual({})
    expect(publisher.concurrency).toEqual({
      group: "weighted-approval-${{ ((github.event_name == 'pull_request_target' && (github.event.pull_request.state != 'open' || "
        + "(github.event.action == 'edited' && github.event.changes.base.ref == null))) || "
        + "(github.event_name == 'workflow_run' && github.event.workflow_run.conclusion != 'success') || "
        + "(github.event_name == 'issue_comment' && (!github.event.issue.pull_request || github.event.issue.state != 'open' || "
        + 'github.event.comment.user.id == 345756341 || '
        + "(!contains(github.event.comment.body, '/delegate') && !contains(github.event.changes.body.from, '/delegate'))))) && "
        + "format('ignored:{0}', github.run_id) || "
        + "((github.event.pull_request.number || github.event.issue.number) && format('weighted-approval-review-event:{0}', github.event.pull_request.number || github.event.issue.number) || "
        + 'github.event.workflow_run.display_title) }}',
      'cancel-in-progress': false,
    })
    expect(job).toMatchObject({
      if: 'github.event.repository.fork != true && '
        + "(github.event_name != 'pull_request_target' || github.event.pull_request.state == 'open') && "
        + "(github.event_name != 'pull_request_target' || github.event.action != 'edited' || github.event.changes.base.ref != null) && "
        + "(github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success') && "
        + "(github.event_name != 'issue_comment' || (github.event.issue.pull_request && github.event.issue.state == 'open' &&\n"
        + '  github.event.comment.user.id != 345756341 &&\n'
        + "  (contains(github.event.comment.body, '/delegate') || contains(github.event.changes.body.from, '/delegate'))))",
      name: 'weighted approval delegations',
      outputs: { dismissed: '${{ steps.reconcile.outputs.dismissed }}' },
      'runs-on': 'ubuntu-latest',
      'timeout-minutes': 5,
    })
    const { checkout, readToken } = expectApprovalReadSetup(steps)
    const delegationToken = steps.find(step => step.id === 'delegation-token')
    expect(delegationToken).toMatchObject({
      name: 'Create delegation token',
      uses: 'actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1',
    })
    expect(delegationToken?.with).toEqual({
      'client-id': '${{ vars.DSH_APPROVAL_APP_CLIENT_ID }}',
      'private-key': '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
      owner: 'deepseek-harness',
      repositories: 'deepseek-harness',
      'permission-pull-requests': 'write',
    })
    expect(steps.indexOf(delegationToken!)).toBeGreaterThan(steps.indexOf(checkout!))
    expect(steps.filter(step => JSON.stringify(step).includes('DSH_APPROVAL_APP_PRIVATE_KEY'))).toEqual([readToken, delegationToken])
    expect(steps.at(-1)).toEqual({
      id: 'reconcile',
      name: 'Reconcile delegated reviews',
      env: {
        READ_TOKEN: readTokenExpression,
        DELEGATION_TOKEN: '${{ steps.delegation-token.outputs.token }}',
      },
      run: 'node .github/review-ownership/check-approval.mjs',
    })
    expect(job.permissions).toBeUndefined()
    expect(machineJob).toMatchObject({
      needs: 'reconcile-delegations',
      // The called workflow owns the review scope and the event filters.
      if: "always() && needs.reconcile-delegations.outputs.dismissed == 'true'",
      uses: './.github/workflows/weighted-approval-machine.yml',
    })
    expect(machineJob.permissions).toEqual({})
    expect(machineJob.secrets).toEqual({
      DSH_APPROVAL_BOT_TOKEN: '${{ secrets.DSH_APPROVAL_BOT_TOKEN }}',
      DSH_APPROVAL_APP_PRIVATE_KEY: '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
    })
    expect(recordJob).toMatchObject({
      if: "github.event.pull_request.state == 'open'",
      name: 'record weighted approval review event',
      'runs-on': 'ubuntu-latest',
      'timeout-minutes': 2,
    })
    expect(record).toBeDefined()
    expect(record?.run).toBe("echo 'Recorded a weighted approval review event.'")
    expect(recordSteps).toHaveLength(1)
    expect(workflowTokenViolations(publisher)).toEqual([])
    expect(JSON.stringify(publisher)).not.toContain('github.token')
    expect(JSON.stringify(publisher)).not.toContain('GITHUB_TOKEN')
    expect(JSON.stringify(publisher)).not.toContain('github.event.pull_request.head')
    expect([...new Set(JSON.stringify(publisher).match(/secrets\.[A-Za-z0-9_]+/gu))]).toEqual(['secrets.DSH_APPROVAL_APP_PRIVATE_KEY', 'secrets.DSH_APPROVAL_BOT_TOKEN'])
    expect(JSON.stringify(reviewEvent)).not.toContain('github.token')
    expect(JSON.stringify(reviewEvent)).not.toContain('secrets.')
  })

  it('re-evaluates PR updates, title keywords, review requests, delegated comments, and successful signal runs', () => {
    const publisher = loadWorkflow('.github/workflows/weighted-approval.yml')
    const machine = loadWorkflow('.github/workflows/weighted-approval-machine.yml')
    const publishCondition = workflowJob(publisher, 'reconcile-delegations').if
    const machineJob = workflowJob(machine, 'evaluate')
    const reviewJob = workflowJob(machine, 'review_coverage')
    const machineCondition = machineJob.if
    const reviewCondition = reviewJob.if
    if (typeof publishCondition !== 'string' || typeof machineCondition !== 'string' || typeof reviewCondition !== 'string') {
      throw new TypeError('weighted approval jobs must define trigger conditions')
    }
    const format = (template: string, ...values: unknown[]): string =>
      template.replace(/\{(\d+)\}/gu, (_placeholder: string, index: string) => String(values[Number(index)]))
    const contains = (value: unknown, search: unknown): boolean =>
      typeof value === 'string' && typeof search === 'string' && value.toLowerCase().includes(search.toLowerCase())
    const context = (github: Record<string, unknown>): Record<string, unknown> => ({
      github,
      always: () => true,
      cancelled: () => false,
      contains,
      format,
      inputs: {},
      vars: { DSH_APPROVAL_REVIEW_SCOPE: 'all' },
    })
    // issue_comment and workflow_run payloads have no top-level pull_request. The group expression
    // reads its number with GitHub's null-safe access, so the fixtures supply it for the
    // JavaScript evaluation.
    const approvalAppUserId = 345_756_341
    const pullRequest = { number: 42 }
    const pullRequestEvent = (action: string, changes: Record<string, unknown>, title = 'New title', fork = false): Record<string, unknown> => ({
      event_name: 'pull_request_target',
      run_id: '9001',
      event: { action, changes, pull_request: { ...pullRequest, state: 'open', title }, repository: { fork } },
    })
    const titleEdit = (from: string, title: string): Record<string, unknown> =>
      pullRequestEvent('edited', { base: {}, title: { from } }, title)
    const comment = (body: string, previous: string | null = null, userId = 4, fork = false): Record<string, unknown> => ({
      event_name: 'issue_comment',
      run_id: '9001',
      event: {
        issue: { number: 42, pull_request: {}, state: 'open' },
        comment: { body, user: { id: userId } },
        changes: { body: { from: previous } },
        pull_request: pullRequest,
        repository: { fork },
      },
    })
    const appComment = (body: string, previous: string | null = null): Record<string, unknown> =>
      comment(body, previous, approvalAppUserId)
    const workflowRun = (conclusion: string, fork = false): Record<string, unknown> => ({
      event_name: 'workflow_run',
      run_id: '9001',
      event: {
        workflow_run: { conclusion, display_title: 'weighted-approval-review-event:42' },
        pull_request: pullRequest,
        repository: { fork },
      },
    })
    const condition = (value: string, github: Record<string, unknown>): unknown =>
      runInNewContext(value, context(github), { timeout: 1000 })
    const group = (value: unknown, github: Record<string, unknown>): string => {
      if (!isRecord(value) || typeof value.group !== 'string') {
        throw new TypeError('weighted approval jobs must define a concurrency group')
      }
      const match = /\$\{\{([\s\S]+?)\}\}/u.exec(value.group)
      if (match === null) throw new TypeError('weighted approval concurrency group must contain an expression')
      const expression = match[1]
      if (expression === undefined) throw new TypeError('weighted approval concurrency group must contain an expression')
      return value.group.replace(match[0], String(runInNewContext(expression, { github, contains, inputs: {}, format }, { timeout: 1000 })))
    }
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
      ['title edit', titleEdit('Old title', 'New title'), false],
      ['body edit', pullRequestEvent('edited', { base: {}, body: { from: 'Old body' } }), false],
      ['base retarget', pullRequestEvent('edited', { base: { ref: { from: '0' } } }), true],
      ['current /delegate', comment('/delegate @reviewer'), true],
      ['previous /delegate', comment('plain text', '/delegate @reviewer'), true],
      ['human command edited to status marker', comment('<!-- weighted-approval -->\n/delegate @reviewer', '/delegate @reviewer'), true],
      ['human status marker edited to command', comment('/delegate @reviewer', '<!-- weighted-approval -->\nApproval score: 1/2'), true],
      ['app status comment mentioning /delegate', appComment('<!-- weighted-approval -->\nComment /delegate @reviewer to delegate.'), false],
      ['app comment edited from /delegate', appComment('Approval score: 1/2', '/delegate @reviewer'), false],
      ['status comment', comment('<!-- weighted-approval -->\nApproval score: 1/2'), false],
      ['plain chat', comment('plain text'), false],
      ['failed review signal', workflowRun('failure'), false],
      ['successful review signal', workflowRun('success'), true],
    ]
    for (const action of ['opened', 'synchronize', 'reopened', 'ready_for_review', 'converted_to_draft']) {
      cases.push([action, pullRequestEvent(action, {}), true])
    }
    for (const [label, github, scores] of cases) {
      const suffix = scores ? 'weighted-approval-review-event:42' : 'ignored:9001'
      expect(condition(publishCondition, github), label).toBe(scores)
      expect(group(publisher.concurrency, github), label).toBe(`weighted-approval-${suffix}`)
    }
    const forkCases: Array<[string, Record<string, unknown>]> = [
      ['fork pull request', pullRequestEvent('opened', {}, 'New title', true)],
      ['fork delegation comment', comment('/delegate @reviewer', null, 4, true)],
      ['fork review signal', workflowRun('success', true)],
    ]
    for (const [label, github] of forkCases) {
      expect(condition(publishCondition, github), label).toBe(false)
    }
    const forkGuard = 'github.event.repository.fork != true'
    expect(publishCondition).toContain(forkGuard)
    for (const [label, github] of forkCases) {
      expect(condition(publishCondition.replace(forkGuard, 'true'), github), label).toBe(true)
    }
    // Only the machine workflow evaluates title keywords and review requests.
    cases.push(
      ['body edit with a keyword in the title', pullRequestEvent('edited', { base: {}, body: { from: 'Old' } }, '[no-tech-changes] Fix copy'), false],
      ['keyword unchanged', titleEdit('[NO-TECH-CHANGES] Old', 'New [no-tech-changes]'), false],
      ['tech keyword pluralized', titleEdit('[no-tech-change]', '[no-tech-changes]'), false],
      ['product keyword shortened', titleEdit('[no-product-changes]', '[NO-PRODUCT-CHANGE]'), false],
      ['keyword switched', titleEdit('[no-tech-changes] Old', '[no-product-changes] New'), true],
      ['second keyword added', titleEdit('[no-tech-changes] Old', '[no-tech-changes] [no-product-changes] New'), true],
      ['unbracketed text', titleEdit('Old', 'no-product-changes'), false],
      ['near match', titleEdit('Old', '[no-tech-changes-extra]'), false],
      ['singular near match', titleEdit('Old', '[no-product-change-extra]'), false],
      ['ordinary review request', pullRequestEvent('review_requested', {}), false],
      ['unbracketed review request', pullRequestEvent('review_requested', {}, 'no-tech-changes'), false],
      ['near match review request', pullRequestEvent('review_requested', {}, '[no-tech-change-extra]'), false],
    )
    for (const keyword of ['[no-product-change]', '[no-product-changes]', '[no-tech-change]', '[no-tech-changes]']) {
      cases.push(
        [`added ${keyword}`, titleEdit('Old', `New ${keyword.toUpperCase()} text`), true],
        [`removed ${keyword}`, titleEdit(`Old ${keyword}`, 'New'), true],
        [`review requested with ${keyword}`, pullRequestEvent('review_requested', {}, `New ${keyword.toUpperCase()}`), true],
      )
    }
    for (const [label, github, scores] of cases) {
      const suffix = scores ? 'weighted-approval-review-event:42' : 'ignored:9001'
      expect(condition(machineCondition, github), label).toBe(scores)
      expect(condition(reviewCondition, github), label).toBe(scores)
      expect(group(machineJob.concurrency, github), label).toBe(`weighted-approval-machine-${suffix}`)
      expect(group(reviewJob.concurrency, github), label).toBe(`weighted-approval-review-coverage-${suffix}`)
    }
    expect(runInNewContext(machineCondition, {
      ...context(pullRequestEvent('opened', {})),
      cancelled: () => true,
    }, { timeout: 1000 })).toBe(false)
    // Red control: the immutable App author is what keeps the publisher's own comment from scoring
    // when its text mentions /delegate. Removing that guard from the real expression makes the App
    // comment score. The human marker edits above still score because author identity, not content,
    // selects the skip.
    const authorGuard = 'github.event.comment.user.id != 345756341'
    const appCommentMentioningDelegate = appComment('<!-- weighted-approval -->\nComment /delegate @reviewer to delegate.')
    for (const conditionText of [publishCondition, machineCondition, reviewCondition]) {
      const unguarded = conditionText.replaceAll(authorGuard, 'true')
      expect(unguarded).not.toBe(conditionText)
      expect(condition(unguarded, appCommentMentioningDelegate)).toBe(true)
    }
  })
})

describe('Weighted approval machine workflow', () => {
  it('comments and approves from the trusted default branch after pull request and review updates', () => {
    const publisher = loadWorkflow('.github/workflows/weighted-approval-machine.yml')
    const pullRequest = workflowEvent(publisher, 'pull_request_target')
    const workflowRun = workflowEvent(publisher, 'workflow_run')
    const job = workflowJob(publisher, 'evaluate')
    if (!isRecord(publisher.on)) throw new TypeError('weighted-approval workflow must define events')
    if (!Array.isArray(job.steps)) throw new TypeError('weighted-approval job must define steps')
    const steps = job.steps.filter(isRecord)

    expect(publisher.name).toBe('weighted-approval-machine')
    expect(Object.keys(publisher.on)).toEqual(['pull_request_target', 'issue_comment', 'workflow_run', 'workflow_dispatch', 'workflow_call'])
    expect(workflowEvent(publisher, 'workflow_dispatch').inputs).toEqual({
      pull_number: { description: 'Open pull request to re-evaluate', type: 'string', required: true },
    })
    expect(publisher.on.workflow_call).toEqual({
      secrets: {
        DSH_APPROVAL_APP_PRIVATE_KEY: { description: 'Approval App private key for the read and status-comment tokens', required: true },
        DSH_APPROVAL_BOT_TOKEN: { description: "Approval credential supplied by the called job's protected environment", required: true },
      },
    })
    expect(job.environment).toBe('weighted-approval')
    expect(workflowEvent(publisher, 'issue_comment').types).toEqual(['created', 'edited', 'deleted'])
    expect(pullRequest.types).toEqual(['opened', 'synchronize', 'reopened', 'ready_for_review', 'converted_to_draft', 'edited', 'review_requested'])
    expect(workflowRun).toEqual({ workflows: ['weighted-approval-review-event'], types: ['completed'] })
    expect(publisher.permissions).toEqual({})
    expect(job.permissions).toBeUndefined()
    expect(publisher.concurrency).toBeUndefined()
    if (!isRecord(publisher.jobs)) throw new TypeError('weighted approval workflow must define jobs')
    expect(Object.keys(publisher.jobs)).toEqual(['review_coverage', 'evaluate'])
    const previousProduct = "(contains(github.event.changes.title.from, '[no-product-change]') || contains(github.event.changes.title.from, '[no-product-changes]'))"
    const currentProduct = "(contains(github.event.pull_request.title, '[no-product-change]') || contains(github.event.pull_request.title, '[no-product-changes]'))"
    const previousTech = "(contains(github.event.changes.title.from, '[no-tech-change]') || contains(github.event.changes.title.from, '[no-tech-changes]'))"
    const currentTech = "(contains(github.event.pull_request.title, '[no-tech-change]') || contains(github.event.pull_request.title, '[no-tech-changes]'))"
    expect(job.concurrency).toEqual({
      group: "weighted-approval-machine-${{ ((github.event_name == 'pull_request_target' && (github.event.pull_request.state != 'open' || "
        + "(github.event.action == 'edited' && github.event.changes.base.ref == null && (github.event.changes.title == null || "
        + `(${previousProduct} == ${currentProduct} && ${previousTech} == ${currentTech}))) || `
        + `(github.event.action == 'review_requested' && !${currentProduct} && !${currentTech}))) || `
        + "(github.event_name == 'workflow_dispatch' && github.ref != format('refs/heads/{0}', github.event.repository.default_branch)) || "
        + "(github.event_name == 'workflow_run' && github.event.workflow_run.conclusion != 'success') || "
        + "(github.event_name == 'issue_comment' && (!github.event.issue.pull_request || github.event.issue.state != 'open' || "
        + 'github.event.comment.user.id == 345756341 || '
        + "(!contains(github.event.comment.body, '/delegate') && !contains(github.event.changes.body.from, '/delegate'))))) && "
        + "format('ignored:{0}', github.run_id) || "
        + "((inputs.pull_number || github.event.pull_request.number || github.event.issue.number) && format('weighted-approval-review-event:{0}', inputs.pull_number || github.event.pull_request.number || github.event.issue.number) || "
        + 'github.event.workflow_run.display_title) }}',
      'cancel-in-progress': false,
    })
    expect(job).toMatchObject({
      needs: 'review_coverage',
      if: "!cancelled() && (vars.DSH_APPROVAL_REVIEW_SCOPE == 'all' || (vars.DSH_APPROVAL_REVIEW_SCOPE != '' &&\n"
        + "  (github.event_name == 'workflow_run' && github.event.workflow_run.display_title == format('weighted-approval-review-event:{0}', vars.DSH_APPROVAL_REVIEW_SCOPE) ||\n"
        + "  vars.DSH_APPROVAL_REVIEW_SCOPE == format('{0}', inputs.pull_number || github.event.pull_request.number || github.event.issue.number)))) &&\n"
        + "(github.event_name != 'workflow_dispatch' || github.ref == format('refs/heads/{0}', github.event.repository.default_branch)) && "
        + "(github.event_name != 'pull_request_target' || github.event.pull_request.state == 'open') && "
        + "(github.event_name != 'pull_request_target' || github.event.action != 'edited' || github.event.changes.base.ref != null ||\n"
        + '  (github.event.changes.title != null &&\n'
        + `    (${previousProduct} !=\n     ${currentProduct} ||\n`
        + `     ${previousTech} !=\n     ${currentTech}))) &&\n`
        + "(github.event_name != 'pull_request_target' || github.event.action != 'review_requested' ||\n"
        + `  ${currentProduct} ||\n  ${currentTech}) &&\n`
        + "(github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success') && "
        + "(github.event_name != 'issue_comment' || (github.event.issue.pull_request && github.event.issue.state == 'open' &&\n"
        + '  github.event.comment.user.id != 345756341 &&\n'
        + "  (contains(github.event.comment.body, '/delegate') || contains(github.event.changes.body.from, '/delegate'))))",
      name: 'weighted approval review',
      'runs-on': 'ubuntu-latest',
      'timeout-minutes': 5,
    })
    const { checkout, readToken } = expectApprovalReadSetup(steps)
    // The machine workflow mints one repository-scoped App token for the status comment. It carries
    // pull-requests write only, and a failed mint leaves the final step to retract a stale review.
    const token = steps.find(step => step.id === 'comment-token')
    expect(token).toMatchObject({
      name: 'Create comment token',
      'continue-on-error': true,
      uses: 'actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1',
    })
    expect(token?.with).toEqual({
      'client-id': '${{ vars.DSH_APPROVAL_APP_CLIENT_ID }}',
      'private-key': '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
      owner: 'deepseek-harness',
      repositories: 'deepseek-harness',
      'permission-pull-requests': 'write',
    })
    const teamToken = steps.find(step => step.id === 'team-token')
    expect(teamToken).toMatchObject({
      name: 'Create team read token',
      'continue-on-error': true,
      uses: 'actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1',
    })
    expect(teamToken?.if).toBeUndefined()
    expect(teamToken?.with).toEqual({
      'client-id': '${{ vars.DSH_APPROVAL_APP_CLIENT_ID }}',
      'private-key': '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
      owner: 'deepseek-harness',
      repositories: 'deepseek-harness',
      'permission-members': 'read',
    })
    const setupIndex = steps.findIndex(step => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-python@'))
    const tokenIndex = steps.indexOf(token!)
    const teamTokenIndex = steps.indexOf(teamToken!)
    expect(tokenIndex).toBeGreaterThan(steps.indexOf(checkout!))
    expect(tokenIndex).toBeLessThan(setupIndex)
    expect(teamTokenIndex).toBeGreaterThan(steps.indexOf(checkout!))
    expect(teamTokenIndex).toBeLessThan(setupIndex)
    expect(setupIndex).toBeGreaterThan(steps.indexOf(checkout!))
    expect(steps[setupIndex]?.if).toBeUndefined()
    expect(steps[setupIndex]?.uses).toBe('actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1')
    expect(steps[setupIndex]?.with).toMatchObject({ token: readTokenExpression })
    const pythonJob = workflowJob(loadWorkflow('.github/workflows/ci-python.yml'), 'python-sdk')
    expect(pythonJob.steps).toContainEqual({
      name: 'Test production blame scoring',
      run: "uv run --python 3.10 --with-requirements .github/review-ownership/requirements.txt python -m unittest discover -s .github/review-ownership -p 'test_*.py'",
    })
    expect(steps.find(step => step.name === 'Install production lexer')).toMatchObject({
      run: 'python3 -m pip install -r .github/review-ownership/requirements.txt',
    })
    expect(steps.at(-1)).toMatchObject({
      name: 'Evaluate weighted approval',
      run: 'node .github/review-ownership/publish-approval.mjs',
    })
    // The final step receives the configured scope verbatim; an unset variable stays unset. It also
    // receives the read token for repository reads, the PAT for native reviews, and the App token
    // for the status comment; no job token is available to fall back to.
    expect(steps.at(-1)?.env).toEqual({
      READ_TOKEN: '${{ steps.read-token.outputs.token }}',
      TEAM_READ_TOKEN: '${{ steps.team-token.outputs.token }}',
      APPROVAL_TOKEN: '${{ secrets.DSH_APPROVAL_BOT_TOKEN }}',
      COMMENT_TOKEN: '${{ steps.comment-token.outputs.token }}',
      COMMENT_APP_SLUG: '${{ steps.comment-token.outputs.app-slug }}',
      REVIEW_RESULT_JSON: '${{ needs.review_coverage.outputs.review_result }}',
      REVIEW_RESULT_HEAD_SHA: '${{ needs.review_coverage.outputs.head_sha }}',
      DSH_APPROVAL_REVIEW_SCOPE: '${{ vars.DSH_APPROVAL_REVIEW_SCOPE }}',
      DSH_PRODUCT_APPROVAL_TEAM: '${{ vars.DSH_PRODUCT_APPROVAL_TEAM }}',
    })
    expect(steps.at(-1)?.env).not.toHaveProperty('GITHUB_TOKEN')
    expect(steps.filter(step => typeof step.run === 'string' && step.run.startsWith('node .github/review-ownership/publish-approval.mjs'))).toHaveLength(1)
    expect(JSON.stringify(publisher)).not.toContain('GITHUB_RUN_URL')
    expect(JSON.stringify(steps.slice(0, -1))).not.toContain('DSH_APPROVAL_BOT_TOKEN')
    expect(steps.filter(step => JSON.stringify(step).includes('DSH_APPROVAL_APP_PRIVATE_KEY'))).toEqual([readToken, token, teamToken])
    expect(JSON.stringify(steps.slice(0, -1))).not.toContain('COMMENT_TOKEN')
    expect(JSON.stringify(steps.slice(0, -1))).not.toContain('TEAM_READ_TOKEN')
    expect(JSON.stringify(publisher)).not.toContain('permission-issues')
    expect(JSON.stringify(publisher)).not.toContain('github.event.pull_request.head')
    expect(JSON.stringify(publisher)).not.toContain('github.token')
    expect(JSON.stringify(publisher)).not.toContain('GITHUB_TOKEN')
    expect([...new Set(JSON.stringify(publisher).match(/secrets\.[A-Za-z0-9_]+/gu))]).toEqual(['secrets.DSH_APPROVAL_APP_PRIVATE_KEY', 'secrets.DSH_APPROVAL_BOT_TOKEN'])
    expect(workflowTokenViolations(publisher)).toEqual([])
  })

  it('computes advisory review coverage in a read-only job without the PAT', () => {
    const workflow = loadWorkflow('.github/workflows/weighted-approval-machine.yml')
    const evaluateJob = workflowJob(workflow, 'evaluate')
    const job = workflowJob(workflow, 'review_coverage')
    if (!isRecord(job) || !Array.isArray(job.steps) || typeof evaluateJob.if !== 'string' || typeof job.if !== 'string') {
      throw new TypeError('the review coverage job must define steps and a condition')
    }
    const steps = job.steps.filter(isRecord)
    expect(job).toMatchObject({
      name: 'weighted approval review coverage',
      permissions: {},
      'runs-on': 'ubuntu-latest',
      'timeout-minutes': 10,
      outputs: {
        review_result: '${{ steps.review.outputs.review_result }}',
        head_sha: '${{ steps.target.outputs.head_sha }}',
      },
    })
    expect(job.environment).toBeUndefined()
    expect(job.needs).toBeUndefined()
    expect(job.if).toBe(evaluateJob.if.slice('!cancelled() && '.length))
    const readToken = steps.find(step => step.id === 'read-token')
    expect(readToken?.with).toEqual({
      'client-id': '${{ vars.DSH_APPROVAL_APP_CLIENT_ID }}',
      'private-key': '${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}',
      owner: 'deepseek-harness',
      repositories: 'deepseek-harness',
      'permission-contents': 'read',
      'permission-pull-requests': 'read',
    })
    expect(steps.filter(step => JSON.stringify(step).includes('DSH_APPROVAL_APP_PRIVATE_KEY'))).toEqual([readToken])
    expect(JSON.stringify(steps)).not.toContain('DSH_APPROVAL_BOT_TOKEN')
    expect(JSON.stringify(steps)).not.toContain('COMMENT_TOKEN')
    expect(JSON.stringify(steps)).not.toContain('APPROVAL_TOKEN')
    expect(workflowTokenViolations(workflow)).toEqual([])
    expectImplicitDefaultDetected(workflow, 'review_coverage', (steps) => {
      const step = steps.find(value => value.name === 'Check out pull request head')
      if (!isRecord(step) || !isRecord(step.with)) throw new TypeError('review checkout must define with')
      delete step.with.token
    }, 'review_coverage: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 must pass the read token explicitly')
    expectImplicitDefaultDetected(workflow, 'review_coverage', (steps) => {
      removeWorkflowStep(steps, 'Require read token')
    }, 'review_coverage: missing read-token guard')
    expectImplicitDefaultDetected(workflow, 'review_coverage', (steps) => {
      const step = steps.find(value => typeof value.uses === 'string' && value.uses.startsWith('actions/setup-node@'))
      if (!isRecord(step) || !isRecord(step.with)) throw new TypeError('review Node setup must define with')
      delete step.with.token
    }, 'review_coverage: actions/setup-node@v7.0.0 must pass the read token explicitly')

    expect(steps.find(step => step.id === 'target')).toEqual({
      name: 'Resolve review target',
      id: 'target',
      env: { READ_TOKEN: readTokenExpression },
      run: 'node .dsh-policy/.github/review-ownership/resolve-review-target.mjs',
    })
    expect(steps.find(step => step.name === 'Check out trusted approval policy')).toMatchObject({
      uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      with: {
        ref: '${{ github.event.repository.default_branch }}',
        token: readTokenExpression,
        path: '.dsh-policy',
        'persist-credentials': false,
      },
    })
    expect(steps.find(step => step.name === 'Check out pull request head')).toMatchObject({
      if: "steps.target.outputs.found == 'true' && steps.target.outputs.draft == 'false'",
      uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      with: {
        ref: '${{ steps.target.outputs.head_sha }}',
        token: readTokenExpression,
        'fetch-depth': 1,
        filter: 'blob:none',
        'sparse-checkout': 'README.md',
        'sparse-checkout-cone-mode': false,
      },
    })
    expect(steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node@'))).toMatchObject({
      name: 'Set up Node.js',
      if: "steps.target.outputs.found == 'true' && steps.target.outputs.draft == 'false'",
      uses: 'actions/setup-node@v7.0.0',
      with: {
        'node-version': '^24.22.3',
        'package-manager-cache': false,
        token: readTokenExpression,
      },
    })
    expect(steps.find(step => step.id === 'review')).toMatchObject({
      name: 'Evaluate review coverage',
      if: "steps.target.outputs.found == 'true' && steps.target.outputs.draft == 'false'",
      uses: 'deepseek-harness/deepseek-harness-check@master',
      env: { CHECK_MODE: 'report', MERGE_POLICY_LANGUAGE: 'en' },
      with: {
        check: 'review',
        token: readTokenExpression,
        'base-branch': '${{ steps.target.outputs.base_branch }}',
        'head-sha': '${{ steps.target.outputs.head_sha }}',
        'pr-number': '${{ steps.target.outputs.pull_number }}',
        'pr-author': '${{ steps.target.outputs.pr_author }}',
        'publish-check-run': 'false',
      },
    })
    expect(JSON.stringify(job)).not.toMatch(/"(?:permission-)?(?:statuses|checks)":/u)
  })
})

describe('Weighted approval credentials', () => {
  const workflows = [
    ['.github/workflows/weighted-approval.yml', 'reconcile-delegations'],
    ['.github/workflows/weighted-approval-machine.yml', 'evaluate'],
  ] as const

  it.each(workflows)('%s passes every action token explicitly and leaves the job token unset', (file, jobName) => {
    const workflow = loadWorkflow(file)
    expect(workflowTokenViolations(workflow)).toEqual([])
    expect(JSON.stringify(workflow)).not.toContain('github.token')
    expect(JSON.stringify(workflow)).not.toContain('GITHUB_TOKEN')

    // Red controls: deleting an explicit token input must make the checker report the action's
    // implicit `github.token` default, so the assertion above cannot pass after a regression.
    const checkoutViolation = `${jobName}: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 must pass the read token explicitly`
    expectImplicitDefaultDetected(workflow, jobName, (steps) => {
      const step = steps.find(value => value.name === 'Check out trusted approval policy')
      if (!isRecord(step) || !isRecord(step.with)) throw new TypeError('checkout step must define with')
      delete step.with.token
    }, checkoutViolation)
    expectImplicitDefaultDetected(workflow, jobName, (steps) => {
      removeWorkflowStep(steps, 'Require read token')
    }, `${jobName}: missing read-token guard`)
    expectImplicitDefaultDetected(workflow, jobName, (steps) => {
      const last = steps.at(-1)
      if (!isRecord(last) || !isRecord(last.env)) throw new TypeError('publisher step must define env')
      last.env.GITHUB_TOKEN = '${{ github.token }}'
    }, 'workflow must not reference the job token')

    const widened = structuredClone(workflow)
    widened.permissions = { contents: 'read' }
    expect(workflowTokenViolations(widened)).toContain('workflow permissions must be empty')
  })

  it('detects a missing explicit read token on machine workflow Python setup', () => {
    const workflow = loadWorkflow('.github/workflows/weighted-approval-machine.yml')
    const setupViolation = 'evaluate: actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1 must pass the read token explicitly'
    expectImplicitDefaultDetected(workflow, 'evaluate', (steps) => {
      const step = steps.find(value => typeof value.uses === 'string' && value.uses.startsWith('actions/setup-python@'))
      if (!isRecord(step) || !isRecord(step.with)) throw new TypeError('setup-python step must define with')
      delete step.with.token
    }, setupViolation)
  })

  it.each(workflows)('%s requests no check-run or commit-status permissions', (file) => {
    expect(JSON.stringify(loadWorkflow(file))).not.toMatch(/"(?:permission-)?(?:statuses|checks)":/u)
  })
})

describe('Plugin compatibility workflows', () => {
  const CHECK_ACTION = 'deepseek-harness/deepseek-harness-check/plugin-compat@master'
  const NODE_VERSION = '${{ env.PRIMARY_NODE_VERSION }}'
  const ANALYZED_RUN = "github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request' && !contains(fromJSON('[\"skipped\", \"cancelled\", \"action_required\"]'), github.event.workflow_run.conclusion)"

  /** The one step of a plugin-compat job, which calls the check action with a job command. */
  function onlyStep(workflow: Record<string, unknown>, name: string): unknown {
    const steps = workflowJob(workflow, name).steps
    if (!Array.isArray(steps)) throw new TypeError(`plugin-compat job ${name} must define steps`)
    expect(steps, `${name} must be one call of the check action`).toHaveLength(1)
    return steps[0]
  }

  it('emits declarations from the pull request commits and analyzes them with the check action, read-only and without secrets', () => {
    const analysis = loadWorkflow('.github/workflows/plugin-compat.yml')
    if (!isRecord(analysis.on)) throw new TypeError('plugin-compat workflow must define events')
    expect(analysis.name).toBe('plugin-compat')
    expect(analysis['run-name']).toBe('plugin-compat:${{ github.event.pull_request.number }}')
    expect(Object.keys(analysis.on)).toEqual(['pull_request'])
    expect(workflowEvent(analysis, 'pull_request').types).toEqual(['opened', 'synchronize', 'reopened', 'edited', 'ready_for_review'])
    expect(analysis.permissions).toEqual({ contents: 'read' })
    // A no-op edit (title or body) gets a group of its own, so it never cancels a running analysis.
    expect(analysis.concurrency).toEqual({
      'group': "plugin-compat-${{ github.event.pull_request.number }}${{ github.event.action == 'edited' && github.event.changes.base.ref.from == null && format('-edit-{0}', github.run_id) || '' }}",
      'cancel-in-progress': true,
    })
    expect(JSON.stringify(analysis)).not.toContain('secrets.')

    const types = workflowJob(analysis, 'types')
    expect(types).toMatchObject({
      'name': 'declarations',
      'if': "!github.event.pull_request.draft && (github.event.action != 'edited' || github.event.changes.base.ref.from != null) && github.event.repository.fork != true",
      'timeout-minutes': 30,
      'strategy': { 'fail-fast': false, 'matrix': { side: ['before', 'after'] } },
    })
    // The typecheck runs on the 8-vCPU Blacksmith runner or the 16-core hosted runner; the self-hosted pool is never selected.
    for (const [mode, runner] of [['blacksmith', 'blacksmith-8vcpu-ubuntu-2404'], ['selfhosted', 'dsh-ubuntu-24-04-16core'], ['', 'dsh-ubuntu-24-04-16core']] as const) {
      expect(evaluateRunsOn(types['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: mode } }), `types runner for "${mode}"`).toBe(runner)
    }
    expect(onlyStep(analysis, 'types')).toEqual({ uses: CHECK_ACTION, with: { 'command': 'declarations', 'side': '${{ matrix.side }}', 'node-version': NODE_VERSION } })

    const analyze = workflowJob(analysis, 'analyze')
    expect(analyze).toMatchObject({ 'needs': 'types', 'if': "${{ !cancelled() && needs.types.result != 'skipped' }}", 'timeout-minutes': 45 })
    // Each analysis worker needs more heap than the 8 GB hosted runner's default allows.
    for (const [mode, runner] of [['blacksmith', 'blacksmith-4vcpu-ubuntu-2404'], ['selfhosted', 'dsh-ubuntu-24-04-16core'], ['', 'dsh-ubuntu-24-04-16core']] as const) {
      expect(evaluateRunsOn(analyze['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: mode } }), `analyze runner for "${mode}"`).toBe(runner)
    }
    expect(onlyStep(analysis, 'analyze')).toEqual({ uses: CHECK_ACTION, with: { 'command': 'community', 'node-version': NODE_VERSION } })
  })

  it('publishes both reports and prunes previews with the check action after an analysis run completes', () => {
    const publisher = loadWorkflow('.github/workflows/plugin-compat-publish.yml')
    if (!isRecord(publisher.on)) throw new TypeError('plugin-compat-publish workflow must define events')
    expect(publisher.name).toBe('plugin-compat-publish')
    expect(Object.keys(publisher.on)).toEqual(['workflow_run', 'schedule'])
    expect(workflowEvent(publisher, 'workflow_run')).toEqual({ workflows: ['plugin-compat'], types: ['completed'] })
    // Each job declares its own permissions; contents: write creates the preview commits and refs.
    expect(publisher.permissions).toEqual({})
    expect(publisher).not.toHaveProperty('concurrency')
    // The only repository variable is the workflow-level compiler switch every workflow carries; no job reads one.
    expect(JSON.stringify(publisher.jobs)).not.toContain('vars.')

    // Runs that analyzed nothing (skipped, superseded, awaiting approval) leave the comments alone.
    const publish = workflowJob(publisher, 'publish')
    expect(publish).toMatchObject({
      'if': ANALYZED_RUN,
      'permissions': { 'contents': 'write', 'pull-requests': 'write', 'actions': 'read' },
      'concurrency': { 'group': 'plugin-compat-publish-${{ github.event.workflow_run.display_title }}', 'cancel-in-progress': false },
      'runs-on': 'ubuntu-24.04',
      'timeout-minutes': 15,
    })
    expect(onlyStep(publisher, 'publish')).toEqual({ uses: CHECK_ACTION, with: { 'command': 'publish', 'node-version': NODE_VERSION } })

    // The plugin index secrets live in a default-branch-only environment and reach only the internal job's action call.
    const internal = workflowJob(publisher, 'internal')
    expect(internal).toMatchObject({
      'if': `false && ${ANALYZED_RUN}`,
      'environment': 'plugin-compat-internal',
      'permissions': { contents: 'read', actions: 'read' },
      'runs-on': ['self-hosted', 'linux', 'x64', 'vm-backup'],
      'timeout-minutes': 30,
    })
    expect(internal).not.toHaveProperty('concurrency')
    expect(onlyStep(publisher, 'internal')).toEqual({
      uses: CHECK_ACTION,
      with: {
        'command': 'internal',
        'node-version': NODE_VERSION,
        'plugin-index-url': '${{ secrets.PLUGIN_COMPAT_INDEX_URL }}',
        'gitlab-host': '${{ secrets.PLUGIN_COMPAT_GITLAB_HOST }}',
        'gitlab-token': '${{ secrets.PLUGIN_COMPAT_GITLAB_TOKEN }}',
      },
    })
    expect(JSON.stringify(publisher).match(/secrets\./gu)).toHaveLength(3)

    // A failed internal job is still published, so its comment reports the failure; the comment publishes in a group of its own.
    const publishInternal = workflowJob(publisher, 'publish-internal')
    expect(publishInternal).toMatchObject({
      'needs': 'internal',
      'if': "${{ !cancelled() && needs.internal.result != 'skipped' }}",
      'permissions': publish.permissions,
      'concurrency': { 'group': 'plugin-compat-publish-internal-${{ github.event.workflow_run.display_title }}', 'cancel-in-progress': false },
      'runs-on': publish['runs-on'],
      'timeout-minutes': publish['timeout-minutes'],
    })
    expect(publishInternal).not.toHaveProperty('environment')
    expect(onlyStep(publisher, 'publish-internal')).toEqual({
      uses: CHECK_ACTION,
      with: { 'command': 'publish-internal', 'node-version': NODE_VERSION, 'internal-result': '${{ needs.internal.result }}' },
    })

    // The daily run only deletes expired preview refs, with the contents token alone.
    const prune = workflowJob(publisher, 'prune-previews')
    expect(prune).toMatchObject({ if: "github.event_name == 'schedule'", permissions: { contents: 'write' } })
    expect(onlyStep(publisher, 'prune-previews')).toEqual({ uses: CHECK_ACTION, with: { 'command': 'prune', 'node-version': NODE_VERSION } })
  })
})

describe('Issue lifecycle workflow', () => {
  it('allocates lifecycle runners only for events that can change the board', () => {
    const lifecycle = loadWorkflow('.github/workflows/issue-lifecycle.yml')
    const policy = loadWorkflow('.github/workflows/issue-policy.yml')
    const lifecycleJob = workflowJob(lifecycle, 'lifecycle')
    if (!Array.isArray(lifecycleJob.steps)) throw new TypeError('Issue lifecycle job must define steps')

    expect(lifecycle.on).toHaveProperty('pull_request')
    expect(lifecycle.on).toHaveProperty('pull_request_review')
    // The lifecycle writes Project state through the upstream organization's
    // App, which a fork does not have — and unlike issue-policy it mutates the
    // board, so running it against another repository is wrong, not merely
    // useless. A job condition is safe here because this job is not a required
    // check: dropping the condition in a pull request only breaks that pull
    // request's own token mint.
    expect(lifecycleJob.if).toContain("github.repository == 'deepseek-harness/deepseek-harness'")
    expect(lifecycleJob.if).toContain("github.event.review.state == 'changes_requested'")
    expect(lifecycleJob.if).toContain('github.event.changes.body != null')
    // Keep the subscription-type gates: issue-lifecycle does not re-subscribe
    // ready_for_review (issue-policy owns that) and only reacts to submitted
    // review events.
    const lifecyclePullRequest = workflowEvent(lifecycle, 'pull_request')
    const lifecycleReview = workflowEvent(lifecycle, 'pull_request_review')
    expect(lifecyclePullRequest.types).toContain('opened')
    expect(lifecyclePullRequest.types).not.toContain('ready_for_review')
    expect(lifecyclePullRequest.types).toContain('review_requested')
    expect(lifecycleReview.types).toEqual(['submitted'])
    expect(lifecyclePullRequest.types).not.toContain('synchronize')
    expect(lifecyclePullRequest.types).not.toContain('labeled')
    expect(lifecyclePullRequest.types).not.toContain('unlabeled')
    const issueEvents = workflowEvent(lifecycle, 'issues')
    expect(issueEvents.types).not.toContain('assigned')
    expect(issueEvents.types).not.toContain('unassigned')
    expect(issueEvents.types).toContain('typed')
    expect(issueEvents.types).toContain('untyped')
    const steps = lifecycleJob.steps.filter(isRecord)
    const tokenStep = steps.find(s => s.name === 'Create project token')
    const handleStep = steps.find(s => s.name === 'Handle repository event')
    expect(tokenStep?.if).toBeUndefined()
    expect(handleStep?.if).toBeUndefined()

    // issue-policy owns PR validation; it is read-only and a real gate.
    const policyPullRequest = workflowEvent(policy, 'pull_request')
    expect(policyPullRequest.types).toContain('ready_for_review')
  })

  it('mints Project credentials only after preflight and always revalidates current metadata', () => {
    const policy = loadWorkflow('.github/workflows/issue-policy.yml')
    const policyJob = workflowJob(policy, 'policy')
    if (!Array.isArray(policyJob.steps)) throw new TypeError('Issue policy job must define steps')
    const steps = policyJob.steps.filter(isRecord)
    const tokenStep = steps.find(step => step.name === 'Create Project read token')
    const validateStep = steps.find(step => step.name === 'Validate pull request')
    const preflightStep = steps.find(step => step.id === 'preflight')
    expect(preflightStep).toMatchObject({ shell: 'bash' })
    expect(preflightStep?.run).toContain('if [ -f .github/issue-management/selective-preflight.json ]; then')
    expect(preflightStep?.run).toContain('node .github/issue-management/policy.mjs pr-preflight')
    expect(preflightStep?.if).toBeUndefined()
    // The policy is bound to one organization's Project board, so a fork must be
    // exempt — but not through a job condition: a `pull_request` workflow runs
    // the pull request head's copy of the file, while the policy scripts are
    // checked out from the trusted default branch. A condition here would be
    // editable by the author of the pull request it gates. The exemption lives
    // in pull-request.mjs (`policyApplies`) instead.
    expect(policyJob.if).toBeUndefined()
    expect(validateStep?.if).toBe("${{ steps.preflight.outputs.legacy-automated != 'true' }}")

    expect(tokenStep).toMatchObject({
      id: 'app-token',
      if: "${{ steps.preflight.outputs.needs-project == 'true' }}",
      uses: 'actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1',
      with: {
        'client-id': '${{ vars.DSH_ISSUE_APP_CLIENT_ID }}',
        'private-key': '${{ secrets.DSH_ISSUE_APP_PRIVATE_KEY }}',
        owner: 'deepseek-harness',
        repositories: 'deepseek-harness',
        'permission-issues': 'read',
        'permission-organization-projects': 'read',
      },
    })
    expect(validateStep).toMatchObject({
      env: {
        GITHUB_TOKEN: '${{ github.token }}',
        PROJECT_TOKEN: '${{ steps.app-token.outputs.token }}',
      },
    })
  })
})

describe('npm release workflows', () => {
  it('passes the optional vendor channel as a quoted argument while preserving default publication', () => {
    const workflow = loadWorkflow('.github/workflows/release-vendor-publish.yml')
    expect(workflow.on).toMatchObject({
      workflow_dispatch: {
        inputs: {
          'dist-tag': {
            required: false,
            type: 'string',
            default: '',
          },
        },
      },
    })
    const publish = workflowJob(workflow, 'publish')
    expect(publish.steps).toContainEqual({
      name: 'Publish tarballs',
      env: {
        NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}',
        RELEASE_DIST_TAG: '${{ inputs.dist-tag }}',
      },
      run: [
        'args=()',
        'if [[ -n "$RELEASE_DIST_TAG" ]]; then',
        '  args+=(--dist-tag "$RELEASE_DIST_TAG")',
        'fi',
        'pnpm run release:publish --family vendor --from dist/npm-vendor "${args[@]}"',
        '',
      ].join('\n'),
    })
  })

  it('keeps publication dispatch-only and pack in the PR workflow', () => {
    // pack stays in the PR/master release workflows so a PR proves the set packs.
    for (const file of ['release.yml', 'release-vendor.yml']) {
      const workflow = loadWorkflow(`.github/workflows/${file}`)
      if (!isRecord(workflow.jobs)) throw new TypeError(`${file} must define jobs`)
      expect(Object.keys(workflow.jobs).sort()).toEqual(file === 'release.yml' ? ['dependencies', 'pack'] : ['pack'])
    }

    // publication is workflow_dispatch-only (never a PR check) and keeps the
    // npm-publish environment plus the shared dist-tag group.
    for (const file of ['release-publish.yml', 'release-vendor-publish.yml']) {
      const workflow = loadWorkflow(`.github/workflows/${file}`)
      if (!isRecord(workflow.on) || !isRecord(workflow.jobs)) throw new TypeError(`${file} must define on and jobs`)
      expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
      const publish = workflow.jobs.publish
      if (!isRecord(publish)) throw new TypeError(`${file} must define a publish job`)
      expect(publish.environment).toBe('npm-publish')
      expect(publish.concurrency).toMatchObject({ group: 'Release-publish' })
    }
  })

  it('runs dependency policy and npm layout checks in the DSH release workflow', () => {
    const workflow = loadWorkflow('.github/workflows/release.yml')
    const dependencies = workflowJob(workflow, 'dependencies')
    if (!isRecord(workflow.on) || !Array.isArray(dependencies.steps)) {
      throw new TypeError('DSH release workflow must define triggers and dependency steps')
    }
    const commands = dependencies.steps.flatMap(step =>
      isRecord(step) && typeof step.run === 'string' ? [step.run] : [])

    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'repository_dispatch', 'workflow_dispatch'])
    // Both verifications run from one step so the lane pays their longer half.
    const combined = commands.find(command => command.includes('verify-package-dependencies'))
    expect(combined).toContain('verify-npm-install-layout')
    expect(combined).toContain('wait "$dependencies_pid"')
    expect(commands).not.toContain('pnpm run verify-package-dependencies')
    expect(commands).not.toContain('pnpm run verify-npm-install-layout')
    expect(String(dependencies['runs-on'])).toContain('blacksmith-4vcpu-ubuntu-2404')
  })
})

describe('Documentation site publication', () => {
  it('keeps Pages deployment dispatch-only from a dsh-v* tag', () => {
    const workflow = loadWorkflow('.github/workflows/docs-pages.yml')
    const build = workflowJob(workflow, 'build')
    const deploy = workflowJob(workflow, 'deploy')
    if (!isRecord(workflow.on) || !isRecord(workflow.env) || !Array.isArray(build.steps)) {
      throw new TypeError('Documentation deployment must define on, env, and build steps')
    }

    // The site presents a released snapshot: a merge must never publish it, and
    // publication must never appear as a PR check.
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])

    // RELEASE_PUBLISH makes release:verify reject every ref that is not a dsh-v*
    // tag naming this tree's version, so the site and the npm sequence share one
    // definition of a released version.
    const steps = build.steps.filter(isRecord)
    const verify = steps.find(step => step.name === 'Verify release version')
    const checkout = steps.find(
      step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    )
    expect(verify).toMatchObject({
      env: { RELEASE_PUBLISH: 'true' },
      run: 'pnpm run release:verify --family dsh',
    })
    // Complete history: the release scripts read tags.
    expect(checkout).toMatchObject({ with: { 'fetch-depth': 0 } })

    // Projected source links stay on the public repository's master. That
    // repository advances only to each release commit, so its master never
    // carries unreleased work, while it retains only the most recent tags:
    // following the dispatched tag would leave every source link on a deploy
    // from an older tag unresolvable.
    expect(workflow.env.DOCS_REPOSITORY_REF).toBe('master')

    // The environment owns the deployment tag policy and the required reviewers.
    expect(deploy.environment).toMatchObject({ name: 'github-pages' })
  })
})

describe('Git hooks', () => {
  it('leaves frozen Agent Note sidecars to the archive verifier', () => {
    const lefthook = loadWorkflow('lefthook.yml')

    for (const hookName of ['pre-commit', 'pre-merge-commit']) {
      const hook = lefthook[hookName]
      if (!isRecord(hook) || !Array.isArray(hook.jobs)) {
        throw new TypeError(`lefthook must define ${hookName} jobs`)
      }
      const pairing: unknown = hook.jobs.find(
        (job: unknown) => isRecord(job) && job.name === 'translation pairing (staged records)',
      )

      expect(pairing).toMatchObject({ exclude: ['.agents/notes/archived/**'] })
    }
  })

  it('repeats the pre-commit whitespace check in CI over the pull request or post-merge push range, with the history that range needs', () => {
    const preCommit = loadWorkflow('lefthook.yml')['pre-commit']
    if (!isRecord(preCommit) || !Array.isArray(preCommit.jobs)) throw new TypeError('lefthook must define pre-commit jobs')
    expect(preCommit.jobs).toContainEqual({ name: 'whitespace (staged)', run: 'git diff --cached --check' })

    const { steps } = workflowJob(loadWorkflow('.github/workflows/ci.yml'), 'node-24')
    if (!Array.isArray(steps)) throw new TypeError('node-24 must define steps')
    const names = steps.map((step: unknown) => isRecord(step) ? step.name ?? step.uses : undefined)
    const whitespace = names.indexOf('Check whitespace in the change')
    expect(steps[whitespace]).toEqual({
      name: 'Check whitespace in the change',
      if: "github.event_name == 'pull_request' || ((github.event_name == 'push' || github.event_name == 'repository_dispatch') && (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/develop'))",
      env: {
        BASE_SHA: "${{ github.event.pull_request.base.sha || github.event.before || 'HEAD^' }}",
        HEAD_SHA: '${{ github.event.pull_request.head.sha || github.sha }}',
      },
      run: 'git diff --check "$BASE_SHA...$HEAD_SHA"',
    })
    expect(steps[names.indexOf('Run static gates')]).toMatchObject({
      env: { DSH_ARCHIVE_BASE_REF: "${{ github.event.pull_request.base.sha || github.event.before || 'HEAD^' }}" },
    })
    // The merge base can be any number of commits behind either tip, and the check needs no installed dependency.
    expect(names[whitespace - 1]).toMatch(/^actions\/checkout@/)
    expect(steps[whitespace - 1]).toMatchObject({ with: { 'fetch-depth': 0 } })
    expect(whitespace).toBeLessThan(names.indexOf('Install (immutable)'))
  })
})

// A develop push reaches a self-hosted standby only when its failover variable
// selects that pool, so a repository without the pool never queues the drill.
function expectStandbyPushes(condition: unknown, variable: string): void {
  if (typeof condition !== 'string') throw new TypeError('Standby drills must define a trigger condition')
  for (const [event, ref, value, expected] of [
    ['push', 'refs/heads/master', '', true],
    ['push', 'refs/heads/master', 'selfhosted', true],
    ['push', 'refs/heads/develop', '', false],
    ['push', 'refs/heads/develop', 'blacksmith', false],
    ['push', 'refs/heads/develop', 'selfhosted', true],
    ['push', 'refs/heads/topic', 'selfhosted', false],
    ['workflow_dispatch', 'refs/heads/develop', 'selfhosted', false],
  ] as const) {
    expect(runInNewContext(condition, { github: { event_name: event, ref }, vars: { [variable]: value } }, { timeout: 1000 }),
      `${event} ${ref} ${variable}=${value}`).toBe(expected)
  }
}

function loadWorkflow(path: string): Record<string, unknown> {
  const workflow: unknown = yaml.load(readFileSync(resolve(root, path), 'utf8'))
  if (!isRecord(workflow)) throw new TypeError(`${path} must define a workflow`)
  return workflow
}

function nodeStepSource(job: Record<string, unknown>, id: string): string {
  if (!Array.isArray(job.steps)) throw new Error('Node workflow job must define steps')
  const step: unknown = job.steps.find(value => isRecord(value) && value.id === id)
  if (!isRecord(step) || typeof step.run !== 'string') throw new Error(`Missing Node workflow step: ${id}`)
  const source = step.run.split("<<'JS'\n")[1]?.split('\nJS')[0]?.replace(/^import .*;\n/gm, '')
  if (source === undefined) throw new Error(`Workflow step ${id} must contain an executable Node script`)
  return source
}

function workflowEvent(workflow: Record<string, unknown>, event: string): Record<string, unknown> {
  if (!isRecord(workflow.on) || !isRecord(workflow.on[event])) {
    throw new TypeError(`workflow must define the ${event} event`)
  }
  return workflow.on[event]
}

function workflowJob(workflow: Record<string, unknown>, job: string): Record<string, unknown> {
  if (!isRecord(workflow.jobs) || !isRecord(workflow.jobs[job])) {
    throw new TypeError(`workflow must define the ${job} job`)
  }
  return workflow.jobs[job]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

describe('Policy workflow shells', () => {
  it.each(['pr-check-on-head-branch.yml', 'pr-check-after-approve.yml', 'pr-check-on-base-branch.yml'])(
    '%s runs shell blocks that parse',
    (file) => {
      if (process.platform === 'win32') return
      const workflow = loadWorkflow('.github/workflows/' + file)
      if (!isRecord(workflow.jobs)) throw new TypeError(`${file} must define jobs`)
      for (const job of Object.values(workflow.jobs)) {
        if (!isRecord(job) || !Array.isArray(job.steps)) continue
        for (const step of job.steps) {
          if (!isRecord(step) || typeof step.run !== 'string') continue
          const parsed = spawnSync('bash', ['-n'], { input: step.run, encoding: 'utf8' })
          expect(`${String(step.name ?? step.id)}: ${parsed.status}: ${parsed.stderr}`).toBe(`${String(step.name ?? step.id)}: 0: `)
        }
      }
    },
  )
})

describe('Policy workflows', () => {
  const files = ['pr-check-on-head-branch.yml', 'pr-check-after-approve.yml', 'pr-check-on-base-branch.yml'] as const

  function stepsOf(job: Record<string, unknown>): Record<string, unknown>[] {
    const steps = job.steps as unknown[]
    if (!Array.isArray(steps)) throw new TypeError('job must define steps')
    return steps.filter(isRecord)
  }

  function jobsOf(file: string): [string, Record<string, unknown>][] {
    const workflow = loadWorkflow('.github/workflows/' + file)
    if (!isRecord(workflow.jobs)) throw new TypeError(`${file} must define jobs`)
    return Object.entries(workflow.jobs).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
  }

  function runStep(file: string, job: string, id: string): string {
    const step = stepsOf(workflowJob(loadWorkflow('.github/workflows/' + file), job)).find(candidate => candidate.id === id)
    if (step === undefined || typeof step.run !== 'string') throw new TypeError(`${file} ${job} must run the ${id} step`)
    return step.run
  }

  it.each(['pr-check-on-head-branch.yml', 'pr-check-after-approve.yml'])('%s runs on pull_request_target from the base branch', (file) => {
    const workflow = loadWorkflow('.github/workflows/' + file)
    expect(Object.keys(workflow).filter(key => key !== 'name')).toEqual(['on', 'permissions', 'concurrency', 'env', 'jobs'])
    // The experimental compiler switch, which every workflow file carries, is the only workflow-level variable.
    expect(workflow.env).toEqual({ DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER: '${{ vars.DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER }}' })
    const events = workflow.on
    if (!isRecord(events)) throw new TypeError(`${file} must declare events`)
    expect(events).not.toHaveProperty('pull_request')
    expect(events).toHaveProperty('pull_request_target')
  })

  it('runs on develop and the release branches as well as master, on both pull requests and base-branch pushes', () => {
    const branches = ['master', 'develop', 'release/dsh-[0-9]+.[0-9]+.[0-9]+']
    for (const file of ['pr-check-on-head-branch.yml', 'pr-check-after-approve.yml']) {
      const events = loadWorkflow('.github/workflows/' + file).on
      if (!isRecord(events) || !isRecord(events.pull_request_target)) throw new TypeError(`${file} must trigger on pull_request_target`)
      expect(events.pull_request_target.branches).toEqual(branches)
    }
    const events = loadWorkflow('.github/workflows/pr-check-on-base-branch.yml').on
    if (!isRecord(events) || !isRecord(events.push)) throw new TypeError('the base-branch workflow must trigger on push')
    expect(events.push.branches).toEqual(branches)
  })

  it('keeps the pre-merge build behind the merge step, which honours the mode on its failures', () => {
    const steps = stepsOf(workflowJob(loadWorkflow('.github/workflows/pr-check-on-head-branch.yml'), 'pre-merge'))
    const merge = steps.findIndex(step => step.id === 'merge')
    const build = steps.findIndex(step => step.name === "Run the tree's pre-merge check")
    expect(merge).toBeGreaterThanOrEqual(0)
    expect(build).toBeGreaterThan(merge)
    const merging = steps[merge]
    if (merging === undefined || !isRecord(merging.env)) throw new TypeError('the merge step must set env')
    expect(String(merging.env.CHECK_MODE)).toContain('MERGE_POLICY_PRE_MERGE')
    for (const step of steps.slice(merge)) {
      if (typeof step.run !== 'string') continue
      expect(step.run).toContain('"$CHECK_MODE" = block')
    }
    for (const step of steps.slice(merge + 1)) expect(step.if).toBe("steps.merge.outputs.merged == 'true'")
    const run = steps[build]?.run
    if (typeof run !== 'string') throw new TypeError('the pre-merge check step must run a command')
    expect(run).toContain('node scripts/pre-merge-check.ts')
    // The script annotates its own failures; the step keeps a mode-aware guard for a check that crashes.
    expect(run).toContain('exited without reporting')
    expect(run).toContain('"$CHECK_MODE" = block')
  })

  it.each(files)('%s uses only public actions and runs no job on Blacksmith unless the failover switch asks', (file) => {
    for (const [name, job] of jobsOf(file)) {
      for (const step of stepsOf(job)) {
        if (typeof step.uses === 'string') expect(step.uses, `${file} ${name}`).toMatch(/^(actions|pnpm)\//)
      }
      for (const mode of ['', 'selfhosted', 'hosted']) {
        const runner = String(job['runs-on']).startsWith('${{')
          ? evaluateRunsOn(job['runs-on'], { vars: { DSH_CI_FAILOVER_LINUX: mode } })
          : job['runs-on']
        expect(runner, `${file} ${name} with DSH_CI_FAILOVER_LINUX=${mode}`).toBe('ubuntu-latest')
      }
    }
    expect(evaluateRunsOn(workflowJob(loadWorkflow('.github/workflows/pr-check-on-head-branch.yml'), 'pre-merge')['runs-on'], {
      vars: { DSH_CI_FAILOVER_LINUX: 'blacksmith' },
    })).toBe('blacksmith-4vcpu-ubuntu-2404')
  })

  it.each(files)('%s skips every job while the MERGE_POLICY variables are unset or off, and runs them once set', (file) => {
    const context = (value: string) => ({
      vars: { MERGE_POLICY_MASTER_DIFF: value, MERGE_POLICY_PRE_MERGE: value, MERGE_POLICY_HEAD_DIFF: value },
      github: { event: { pull_request: { draft: false } } },
      needs: { master: { result: 'success' } },
    })
    for (const [name, job] of jobsOf(file)) {
      expect(String(job.if)).toContain('vars.MERGE_POLICY_')
      for (const value of ['', 'off']) expect(evaluateRunsOn(job.if, context(value)), `${file} ${name} with ${value || 'unset'}`).toBe(false)
      for (const value of ['report', 'block']) expect(evaluateRunsOn(job.if, context(value)), `${file} ${name} with ${value}`).toBe(true)
    }
  })

  it('fails the Approve Check whenever it runs, because no reviewer-ownership check is available', () => {
    const jobs = jobsOf('pr-check-after-approve.yml')
    expect(jobs.map(([name]) => name)).toEqual(['approve'])
    const job = workflowJob(loadWorkflow('.github/workflows/pr-check-after-approve.yml'), 'approve')
    expect(job.name).toBe('Approve Check')
    expect(job.permissions).toEqual({})
    const [step] = stepsOf(job)
    if (step === undefined || typeof step.run !== 'string' || !isRecord(step.env)) throw new TypeError('the approve job must run one step with env')
    expect(String(step.env.CHECK_MODE)).toContain('vars.MERGE_POLICY_HEAD_DIFF')
    if (process.platform === 'win32') return
    for (const mode of ['report', 'block']) {
      const child = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', step.run], { env: { PATH: process.env.PATH, CHECK_MODE: mode }, encoding: 'utf8', timeout: 10_000 })
      expect(child.error).toBeUndefined()
      expect(child.status).toBe(1)
      expect(child.stdout).toContain('::error title=Approve Check::')
    }
  })

  it('re-runs the head-branch runs of open pull requests into the pushed branch without a private action', () => {
    const job = workflowJob(loadWorkflow('.github/workflows/pr-check-on-base-branch.yml'), 'recheck')
    expect(job.name).toBe('Recheck')
    expect(job.permissions).toEqual({ actions: 'write', contents: 'read', 'pull-requests': 'read' })
    const [step] = stepsOf(job)
    if (step === undefined || typeof step.run !== 'string') throw new TypeError('the recheck job must run one step')
    expect(step.run).toContain('pulls?state=open&base=$BASE_REF')
    expect(step.run).toContain('actions/workflows/pr-check-on-head-branch.yml/runs?event=pull_request_target')
    expect(step.run).toContain('gh run rerun')
  })

  describe.skipIf(process.platform === 'win32')('against a base branch that moved after the pull request', () => {
    const git = (cwd: string, ...args: string[]): string => {
      const child = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=develop', ...args], { cwd, encoding: 'utf8', timeout: 10_000 })
      if (child.status !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr}`)
      return child.stdout.trim()
    }

    /** A remote whose develop moved past the pull request, which changes `shared` the same way or differently. */
    function fixture(pullRequestShared: string): { root: string; runner: string; head: string; base: string } {
      const root = mkdtempSync(join(tmpdir(), 'dsh-policy-'))
      const source = join(root, 'source')
      const runner = join(root, 'runner')
      git(root, 'init', '-q', '--bare', 'origin.git')
      git(root, 'init', '-q', 'source')
      writeFileSync(join(source, 'shared'), 'base\n')
      git(source, 'add', 'shared')
      git(source, 'commit', '-qm', 'base')
      git(source, 'checkout', '-qb', 'pr')
      writeFileSync(join(source, 'shared'), pullRequestShared)
      writeFileSync(join(source, 'feature'), 'feature\n')
      git(source, 'add', '.')
      git(source, 'commit', '-qm', 'pull request')
      const head = git(source, 'rev-parse', 'HEAD')
      git(source, 'checkout', '-q', 'develop')
      writeFileSync(join(source, 'shared'), 'develop\n')
      git(source, 'commit', '-qam', 'develop')
      const base = git(source, 'rev-parse', 'HEAD')
      git(source, 'push', '-q', '../origin.git', 'develop', 'pr:refs/pull/1/head')
      git(root, 'init', '-q', 'runner')
      git(runner, 'remote', 'add', 'origin', pathToFileURL(join(root, 'origin.git')).href)
      return { root, runner, head, base }
    }

    function run(script: string, cwd: string, env: Record<string, string>): { status: number | null; stdout: string; output: string } {
      const output = join(cwd, '..', 'github-output')
      writeFileSync(output, '')
      const child = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        cwd, env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GITHUB_OUTPUT: output, ...env }, encoding: 'utf8', timeout: 30_000,
      })
      expect(child.error).toBeUndefined()
      expect(child.signal).toBeNull()
      return { status: child.status, stdout: child.stdout, output: readFileSync(output, 'utf8') }
    }

    it('notes a clean pull request behind develop and hands the develop commit to pre-merge', () => {
      const { root, runner, head, base } = fixture('base\n')
      try {
        const result = run(runStep('pr-check-on-head-branch.yml', 'master', 'check'), runner, { CHECK_MODE: 'block', BASE_REF: 'develop', HEAD_SHA: head })
        expect(result.status, result.stdout).toBe(0)
        expect(result.output).toBe(`base_sha=${base}\n`)
        expect(result.stdout).toContain(`::notice title=Master Change::the pull request is 1 commits behind develop (${base}) and merges with it without conflicts`)
        const merged = run(runStep('pr-check-on-head-branch.yml', 'pre-merge', 'merge'), runner, { CHECK_MODE: 'block', BASE_REF: 'develop', BASE_SHA: base, HEAD_SHA: head })
        expect(merged.status, merged.stdout).toBe(0)
        expect(merged.output).toBe('merged=true\n')
        expect(readFileSync(join(runner, 'shared'), 'utf8')).toBe('develop\n')
        expect(readFileSync(join(runner, 'feature'), 'utf8')).toBe('feature\n')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })

    it.each([['report', 0, '::warning'], ['block', 1, '::error']] as const)('reports a conflicting pull request in %s mode by naming develop', (mode, status, annotation) => {
      const { root, runner, head, base } = fixture('pull request\n')
      try {
        const result = run(runStep('pr-check-on-head-branch.yml', 'master', 'check'), runner, { CHECK_MODE: mode, BASE_REF: 'develop', HEAD_SHA: head })
        expect(result.status).toBe(status)
        expect(result.stdout).toContain(`${annotation} title=Master Change::the pull request is 1 commits behind develop (${base}) and conflicts with it in shared; merge develop into it and push`)
        const merged = run(runStep('pr-check-on-head-branch.yml', 'pre-merge', 'merge'), runner, { CHECK_MODE: mode, BASE_REF: 'develop', BASE_SHA: base, HEAD_SHA: head })
        expect(merged.status).toBe(status)
        expect(merged.output).toBe('')
        expect(merged.stdout).toContain(`${annotation} title=Pre-Merge Check::the pull request conflicts with ${base}; merge develop into it and push`)
        expect(merged.stdout).not.toContain('master')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })
})
