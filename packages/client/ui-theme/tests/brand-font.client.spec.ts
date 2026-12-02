/** The brand font remains self-contained in the packaged Web application. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('offline brand font', () => {
  it('ships every local OneNexus font family with its redistribution license', () => {
    const css = readFileSync(new URL('../src/styles/brand-font.css', import.meta.url), 'utf8')
    const fontPaths = [...css.matchAll(/url\(\.\/([^)]*\.woff2)\)/gu)].map(match => match[1]!)
    expect(fontPaths).toHaveLength(18)
    for (const fontPath of fontPaths) {
      expect(readFileSync(new URL(`../src/styles/${fontPath}`, import.meta.url)).readUInt32BE(0)).toBe(0x774f4632)
    }
    for (const family of ['Plus Jakarta Sans', 'Space Grotesk', 'Inter', 'IBM Plex Serif']) {
      expect(css).toContain(`font-family: '${family}'`)
    }
    expect(css).toContain('font-weight: 400')
    expect(css).toContain('font-weight: 300 700')
    expect(css).toContain('font-weight: 600')
    expect(css).toContain('font-style: normal')
    expect(css).not.toMatch(/url\(https?:/)
    const licenses = {
      'Plus-Jakarta-Sans-OFL.txt': 'The Plus Jakarta Sans Project Authors',
      'Space-Grotesk-OFL.txt': 'The Space Grotesk Project Authors',
      'Inter-OFL.txt': 'The Inter Project Authors',
      'IBM-Plex-Serif-OFL.txt': 'IBM Corp.',
    }
    for (const [licenseFile, copyright] of Object.entries(licenses)) {
      const license = readFileSync(new URL(`../src/styles/${licenseFile}`, import.meta.url), 'utf8')
      expect(license).toContain('SIL OPEN FONT LICENSE Version 1.1')
      expect(license.split('\n')[0]).toContain(copyright)
    }
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      files: string[]
      exports: Record<string, unknown>
    }
    expect(manifest.files).toContain('lib/styles')
    expect(manifest.exports['./brand-font.css']).toBe('./lib/styles/brand-font.css')

    const build = readFileSync(new URL('../tsdown.config.ts', import.meta.url), 'utf8')
    for (const asset of ['plus-jakarta-sans-*.woff2', 'space-grotesk-*.woff2', 'inter-*.woff2', 'ibm-plex-serif-*.woff2', ...Object.keys(licenses)]) {
      expect(build).toContain(asset)
    }
    expect(build).not.toContain('montserrat-')
  })

  it('assigns Plus Jakarta Sans to text, Space Grotesk to display and Inter to labels, keeping CJK fallbacks', () => {
    const css = readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8')
    const stack = /--dsh-font-family-text-default:\s*([^;]+);/u.exec(css)?.[1] ?? ''
    expect(stack.startsWith("'Plus Jakarta Sans'")).toBe(true)
    for (const fallback of ["'PingFang SC'", "'Hiragino Sans GB'", "'Microsoft YaHei'"]) expect(stack).toContain(fallback)
    expect(css).toContain("--dsw-font-family-display: 'Space Grotesk', var(--dsh-font-family-text-default);")
    expect(css).toContain("--dsw-font-family-label: 'Inter', var(--dsh-font-family-text-default);")
    expect(css).toContain("--dsw-font-family-display: var(--dsh-font-family-text, 'Space Grotesk'), var(--dsh-font-family-text-default);")
    expect(css).toContain("--dsw-font-family-label: var(--dsh-font-family-text, 'Inter'), var(--dsh-font-family-text-default);")
  })

  it('uses the Composer semibold hierarchy for document headings', () => {
    const css = readFileSync(new URL('../src/styles/gradient-shadow-text.css', import.meta.url), 'utf8')
    for (const level of [1, 2, 3]) {
      expect(css).toContain(`--dsw-font-markdown-h${String(level)}: 600`)
      expect(css).toContain(`--dsw-font-markdown-h${String(level)}-font-weight: 600`)
    }
  })
})
