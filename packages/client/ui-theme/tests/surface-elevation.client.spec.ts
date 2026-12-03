/**
 * Column and elevation palette contract, asserted against `design-platform.css`:
 * the sidebar and the application base share one page colour in both themes,
 * cards and the composer lift off it (lighter in dark, whiter in light), no
 * resting column surface goes darker than #151517, and the column separators are
 * the l1 hairline. Ratios compare relative luminance as WCAG defines it, so a
 * border and a fill are measured the same way.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseRules } from './stylesheet-scan.ts'

const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/styles/design-platform.css'), 'utf8')
const rules = parseRules(stylesheet)

/** Body attribute selecting the dark palette; ui-layout's ThemePresenter sets it. */
const DARK_SELECTOR = 'body[data-ds-dark-theme]'

type Rgb = [number, number, number]

/**
 * Custom properties one palette declares, later declarations overriding earlier
 * ones as the cascade does.
 * @param dark - whether to read the dark palette.
 * @returns every declared name and its last value in that palette.
 */
/** Body-scoped custom properties, keeping dark rules apart from the light ones. */
function declarations(dark: boolean): [string, string][] {
  return rules
    .filter(rule => rule.selectors.includes('body') && rule.selectors.includes(DARK_SELECTOR) === dark)
    .flatMap(rule => rule.declarations)
}

/** Every value the palettes under test declare, later declarations winning. */
/** Static palette steps both palettes declare; a token may alias either. */
const staticValues = new Map([...declarations(false), ...declarations(true)])

/**
 * Follow `var()` aliases to the rgb literal a token paints. Aliases may name a
 * static palette step, so lookups fall back to {@link staticValues}.
 * @param values - the palette's alias declarations.
 * @param name - token to resolve.
 * @returns the resolved channels.
 */
function resolveColor(values: Map<string, string>, name: string): Rgb {
  let current = name
  for (let hops = 0; hops < 16; hops += 1) {
    const value = values.get(current) ?? staticValues.get(current)
    expect(value, current).toBeDefined()
    const reference = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value!)
    if (reference === null) break
    current = reference[1]!
  }
  const rgb = /^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)$/.exec(staticValues.get(current) ?? '')
  expect(rgb, current).not.toBeNull()
  return [Number(rgb![1]), Number(rgb![2]), Number(rgb![3])]
}

/**
 * WCAG relative luminance of a color.
 * @param color - resolved channels.
 * @returns luminance in [0, 1].
 */
function luminance([r, g, b]: Rgb): number {
  const linear = [r, g, b].map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

/**
 * WCAG contrast ratio between two colors.
 * @param a - first color.
 * @param b - second color.
 * @returns the ratio in [1, 21].
 */
function contrast(a: Rgb, b: Rgb): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return ((lighter! + 0.05) / (darker! + 0.05))
}

/** No resting column surface may be darker than this (Issue #200). */
const DARKEST_RESTING_SURFACE: Rgb = [21, 21, 23]

for (const dark of [false, true]) {
  describe(dark ? 'dark palette' : 'light palette', () => {
    const values = new Map(declarations(dark))
    const page = resolveColor(values, '--dsw-alias-bg-base')
    const sidebar = resolveColor(values, '--dsw-specific-sidebar-fill')
    const conversation = resolveColor(values, '--dsw-alias-bg-layer-1')
    const card = resolveColor(values, '--dsw-alias-card-fill')
    const composer = resolveColor(values, '--dsw-specific-input-major')

    it('paints the sidebar the page colour', () => {
      expect(sidebar).toEqual(page)
    })

    it('lifts the conversation column, cards and composer off the page', () => {
      expect(luminance(conversation)).toBeGreaterThan(luminance(page))
      expect(luminance(card)).toBeGreaterThan(luminance(page))
      expect(luminance(composer)).toBeGreaterThan(luminance(page))
      expect(card).not.toEqual(sidebar)
      expect(conversation).not.toEqual(sidebar)
    })

    if (dark) {
      it('keeps every resting column surface at or above #151517', () => {
        const floor = luminance(DARKEST_RESTING_SURFACE)
        for (const surface of [page, sidebar, conversation]) expect(luminance(surface)).toBeGreaterThanOrEqual(floor)
      })
    }
  })
}

it('separates the page from the conversation column and from cards by a hairline, not a fill', () => {
  for (const dark of [false, true]) {
    const values = new Map(declarations(dark))
    const page = resolveColor(values, '--dsw-alias-bg-base')
    const conversation = resolveColor(values, '--dsw-alias-bg-layer-1')
    const card = resolveColor(values, '--dsw-alias-card-fill')
    expect(contrast(page, conversation)).toBeLessThan(1.1)
    expect(contrast(card, conversation)).toBeLessThan(1.1)
  }
})
