import { availableParallelism } from 'node:os'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv } from './vitest.shared.ts'

const DEFAULT_EXPECTED_MAX_WORKERS = 3

function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback

  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`)
  }
  return value
}

const expectedMaxWorkers = positiveIntFromEnv(
  'DSH_EXPECTED_MAX_WORKERS',
  Math.min(DEFAULT_EXPECTED_MAX_WORKERS, availableParallelism()),
)

/**
 * Owner-local assembled expected-output tests that do not use a recorded session as their input.
 *
 * Every case boots its own application process, and several exercise controller withdrawal and rebinding
 * whose short-lived lifecycle work competes with the sibling processes for CPU, so the file budget bounds
 * how many of those processes run at once. `DSH_EXPECTED_MAX_WORKERS` overrides it.
 */
export default defineConfig({
  plugins: [tsconfigPaths({ projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    execArgv: vitestExecArgv,
    setupFiles: ['./scripts/test-proxy-environment.ts'],
    include: [
      'apps/cli/tests/**/*.expected.e2e.ts',
      'packages/*/*/tests/**/*.expected.e2e.ts',
    ],
    testTimeout: 120_000,
    hookTimeout: 30_000,
    maxWorkers: expectedMaxWorkers,
  },
})
