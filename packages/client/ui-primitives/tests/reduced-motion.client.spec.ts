// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prefersReducedMotion } from '../src/reduced-motion.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-dsh-reduced-motion')
})

describe('prefersReducedMotion', () => {
  it('reports no reduction without the setting or a media query', () => {
    vi.stubGlobal('matchMedia', undefined)
    expect(prefersReducedMotion()).toBe(false)
  })

  it('follows the OS media query while the setting follows the system', () => {
    const query = vi.fn((_media: string) => ({ matches: true }) as MediaQueryList)
    vi.stubGlobal('matchMedia', query)
    expect(prefersReducedMotion()).toBe(true)
    expect(query).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    query.mockReturnValue({ matches: false } as MediaQueryList)
    expect(prefersReducedMotion()).toBe(false)
  })

  it('reduces motion when the setting marks the root, regardless of the OS', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false }) as MediaQueryList))
    document.documentElement.setAttribute('data-dsh-reduced-motion', '')
    expect(prefersReducedMotion()).toBe(true)
  })
})
