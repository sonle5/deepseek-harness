/**
 * Column fill ownership, asserted against ui-layout's frame stylesheet.
 * The frame paints the page colour and each column paints itself: the sidebar
 * takes the page fill and the centre is the content plane. The centre's fill is
 * platform-neutral on purpose — the conversation paints its own layer-1 over it
 * on macOS, so a darwin-only rule looks correct there while the web shell and
 * Windows fall through to the frame's darker ground and the centre reads as a
 * fill step against a right column that is already on the plane. Gating the
 * centre's background to a platform therefore fails here, whichever platform
 * the gate names.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseRules, type CssRule } from './stylesheet-scan.ts'

const frameSheet = readFileSync(
  resolve(import.meta.dirname, '../../ui-layout/src/client/AppFrame.module.css'),
  'utf8',
)
const rules = parseRules(frameSheet)

/** Whether a selector is scoped to a platform or shell chrome attribute. */
function gated(rule: CssRule): boolean {
  return rule.selectors.some(selector => selector.includes(':global(['))
}

/** Background declarations a rule makes. */
function backgrounds(rule: CssRule): string[] {
  return rule.declarations.filter(([property]) => property === 'background').map(([, value]) => value)
}

/** Rules whose selector list names the class. */
function rulesFor(className: string): CssRule[] {
  return rules.filter(rule => rule.selectors.some(selector => selector.trim().split(/\s+/).at(-1) === className))
}

describe('frame column fills', () => {
  it('gives the centre the content plane in its platform-neutral rule', () => {
    const base = rulesFor('.centerCol').filter(rule => !gated(rule))
    expect(base).toHaveLength(1)
    expect(backgrounds(base[0]!)).toEqual(['var(--dsw-alias-bg-layer-1)'])
  })

  it('never repaints the centre behind a platform gate', () => {
    // A platform rule may add geometry (the darwin hairline, the Windows corner
    // radius). A fill there applies on that platform alone, so the other shells
    // keep the frame's ground showing through and the defect above returns.
    for (const rule of rulesFor('.centerCol')) {
      if (!gated(rule)) continue
      expect(backgrounds(rule), rule.selectors.join(', ')).toEqual([])
    }
  })

  it('paints the sidebar with the page fill in its bare rule', () => {
    // Other ungated rules reach the sidebar through the drawer state; the bare
    // class rule is the one that owns its resting fill.
    const bare = rules.filter(rule => rule.selectors.includes('.sidebarCol'))
    expect(bare).toHaveLength(1)
    expect(backgrounds(bare[0]!)).toEqual(['var(--dsw-specific-sidebar-fill)'])
  })
})
