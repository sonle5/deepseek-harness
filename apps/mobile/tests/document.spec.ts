import { describe, expect, it } from 'vitest'
import { renderDocument, renderRow } from '../src/document.ts'

const page = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div><script type="module" src="assets/index.js"></script></body></html>'
const boot = { transport: 'globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: "x" };' }

describe('renderRow', () => {
  it('assigns a global, including an explicit undefined', () => {
    expect(renderRow({ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } })).toBe('globalThis["__DSH_BOOT__"] = {"rev":"1"};')
    expect(renderRow({ kind: 'global', name: 'x', value: undefined })).toBe('globalThis["x"] = undefined;')
  })

  it('runs an inline script as written and installs styles and markup', () => {
    expect(renderRow({ kind: 'script', placement: 'head', text: 'globalThis.a = 1' })).toBe('globalThis.a = 1')
    expect(renderRow({ kind: 'style', text: 'body{}' })).toContain('document.head.append')
    expect(renderRow({ kind: 'html', placement: 'body', html: '<div id="x"></div>' }))
      .toBe('document.body.insertAdjacentHTML(\'beforeend\', "<div id=\\"x\\"></div>");')
  })

  it('refuses a row that needs the page to wait for a script', () => {
    expect(() => renderRow({ kind: 'script-src', placement: 'head', src: 'plugins/a/client.js' })).toThrow(/cannot run/)
    expect(() => renderRow({ kind: 'script-preload', src: 'plugins/a/client.js' })).toThrow(/cannot run/)
  })
})

describe('renderDocument', () => {
  it('applies the transport and the rows before the client bundle, then settles the gate', () => {
    const html = renderDocument(page, boot, [{ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } }])
    const script = html.indexOf('<script>')
    expect(html.slice(script, html.indexOf('</script>', script))).toContain('__DSH_TRANSPORT__')
    expect(html.indexOf('__DSH_TRANSPORT__')).toBeLessThan(html.indexOf('__DSH_BOOT__'))
    expect(html.indexOf('__DSH_BOOT__')).toBeLessThan(html.indexOf('__DSH_BOOT_READY__'))
    expect(html.indexOf('__DSH_BOOT_READY__')).toBeLessThan(html.indexOf('assets/index.js'))
  })

  it('cannot be closed early by a row\'s text', () => {
    const html = renderDocument(page, boot, [{ kind: 'script', placement: 'body', text: 'const x = "</script><b>"' }])
    expect(html).toContain('const x = "<\\/script><b>"')
  })

  it('rejects a page without its mount point or head', () => {
    expect(() => renderDocument('<html><head></head><body></body></html>', boot, [])).toThrow(/#root/)
    expect(() => renderDocument('<div id="root"></div>', boot, [])).toThrow(/<head>/)
  })
})
