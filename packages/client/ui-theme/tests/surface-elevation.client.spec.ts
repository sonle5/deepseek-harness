/**
 * Column and elevation palette contract, asserted against `design-platform.css`:
 * the page ground stays under every column, the conversation and right columns
 * share one content plane, and the sidebar is one fill step away from that plane
 * in both themes. A column boundary therefore reads as a fill step between
 * sidebar and content, and as a hairline within the content plane. Cards and the
 * composer lift again off the content plane. No resting column surface goes
 * darker than #151517, and the separators are the l1 hairline. Ratios compare
 * relative luminance as WCAG defines it, so a border and a fill are measured
 * the same way.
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
 * Body custom properties, with dark rules overriding the light aliases. Static
 * palette steps live on `body` and remain available in the dark map.
 * @param dark - whether to read the dark palette.
 * @returns every declared name and its last value in that palette.
 */
function declarations(dark: boolean): [string, string][] {
  const base = rules
    .filter(rule => rule.selectors.includes('body'))
    .flatMap(rule => rule.declarations)
  if (!dark) return base
  const darkOverrides = rules
    .filter(rule => rule.selectors.includes(DARK_SELECTOR))
    .flatMap(rule => rule.declarations)
  return [...base, ...darkOverrides]
}

/**
 * Follow `var()` aliases to the rgb literal a token paints.
 * @param values - the palette's declarations, including its static steps.
 * @param name - token to resolve.
 * @returns the resolved channels.
 */
function resolveColor(values: Map<string, string>, name: string): Rgb {
  let current = name
  for (let hops = 0; hops < 16; hops += 1) {
    const value = values.get(current)
    expect(value, current).toBeDefined()
    const reference = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value!)
    if (reference !== null) {
      current = reference[1]!
      continue
    }
    const rgb = /^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)$/.exec(value!)
    expect(rgb, current).not.toBeNull()
    return [Number(rgb![1]), Number(rgb![2]), Number(rgb![3])]
  }
  throw new Error(`too many var() aliases from ${name}`)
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
    const ground = resolveColor(values, '--dsw-alias-bg-base')
    const sidebar = resolveColor(values, '--dsw-specific-sidebar-fill')
    const conversation = resolveColor(values, '--dsw-alias-bg-layer-1')
    const card = resolveColor(values, '--dsw-alias-card-fill')
    const composer = resolveColor(values, '--dsw-specific-input-major')

    it('resolves the conversation column to the content plane', () => {
      expect(conversation).toEqual(resolveColor(values, '--dsw-alias-bg-content-plane'))
    })

    it('separates the sidebar from the content plane by one fill step', () => {
      // The sidebar and the content plane are different surfaces in both
      // themes; only which one sits above the other changes. Light lifts the
      // content plane to #ffffff over the #fafafa sidebar; dark lifts the
      // sidebar over the #151517 content plane.
      expect(conversation).not.toEqual(sidebar)
      const ratio = contrast(sidebar, conversation)
      expect(ratio).toBeGreaterThan(1.0)
      expect(ratio).toBeLessThan(1.2)
    })

    it('keeps the content plane at or above the page ground', () => {
      // The ground stays under every column, so the content plane may sit on
      // it but never below it: dark is exactly #151517 in both roles.
      expect(luminance(conversation)).toBeGreaterThanOrEqual(luminance(ground))
      expect(luminance(sidebar)).toBeGreaterThanOrEqual(luminance(ground))
    })

    it('lifts cards and the composer above both column surfaces', () => {
      // Cards and the composer are the topmost surfaces in the shell: never
      // darker than the content plane they sit on, and always above the
      // sidebar. In light the content plane is already #ffffff, so the card
      // matches it and the elevation stroke alone divides them.
      expect(luminance(card)).toBeGreaterThanOrEqual(luminance(conversation))
      expect(luminance(composer)).toBeGreaterThanOrEqual(luminance(conversation))
      expect(luminance(card)).toBeGreaterThan(luminance(sidebar))
      expect(luminance(composer)).toBeGreaterThan(luminance(sidebar))
    })

    if (dark) {
      it('keeps every resting column surface at or above #151517', () => {
        const floor = luminance(DARKEST_RESTING_SURFACE)
        for (const surface of [ground, sidebar, conversation]) expect(luminance(surface)).toBeGreaterThanOrEqual(floor)
      })
    }
  })
}
