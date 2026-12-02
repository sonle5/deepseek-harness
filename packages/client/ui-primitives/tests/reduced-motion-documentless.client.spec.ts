import { afterEach, expect, it, vi } from 'vitest'
import { prefersReducedMotion } from '../src/reduced-motion.ts'

afterEach(() => { vi.unstubAllGlobals() })

it('reads only the media query where no document exists', () => {
  expect(typeof document).toBe('undefined')
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true }) as MediaQueryList))
  expect(prefersReducedMotion()).toBe(true)
})
