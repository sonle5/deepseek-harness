import { describe, expect, it } from 'vitest'
import { hasTransport, renderDocument } from '../src/document.ts'

const page = '<!doctype html><html><head><base href="./"><script>globalThis.__DSH_BOOT__ = {}</script></head>'
  + '<body><div id="root"></div><script type="module" src="assets/index.js"></script>'
  + '<script>(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers()).resolve()</script></body></html>'

describe('renderDocument', () => {
  it('runs the transport after the page content and before no row the Host rendered', () => {
    const html = renderDocument(page, 'globalThis.__DSH_TRANSPORT__ = {};')
    expect(html).toContain('<script data-dsh-mobile-transport>\nglobalThis.__DSH_TRANSPORT__ = {};\n</script>')
    expect(html.indexOf('data-dsh-mobile-transport')).toBeGreaterThan(html.indexOf('__DSH_BOOT_READY__'))
    // Every row the Host rendered keeps its place and its text.
    for (const row of ['<base href="./">', 'globalThis.__DSH_BOOT__ = {}', 'src="assets/index.js"']) expect(html).toContain(row)
  })

  it('cannot be closed early by the transport text', () => {
    const html = renderDocument(page, 'const closing = "</script>"')
    expect(html.match(/<\/script>/g)?.length).toBe(4)
    expect(html).toContain('const closing = "<\\/script>"')
  })

  it('reports a document that already carries the transport', () => {
    expect(hasTransport(page)).toBe(false)
    expect(hasTransport(renderDocument(page, ''))).toBe(true)
  })

  it('refuses a page without its mount point or body', () => {
    expect(() => renderDocument('<html><body><div id="app"></div></body></html>', '')).toThrow(/#root/)
    expect(() => renderDocument('<div id="root"></div>', '')).toThrow(/<\/body>/)
  })
})
