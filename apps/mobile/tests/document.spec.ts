import { describe, expect, it } from 'vitest'
import { renderDocument, renderRow } from '../src/document.ts'

const page = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div><script type="module" src="assets/index.js"></script></body></html>'
const boot = { transport: 'globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: "x" };' }

describe('renderRow', () => {
  it('assigns a global, including an explicit undefined, in the head', () => {
    expect(renderRow({ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } })).toEqual({
      kind: 'inline', placement: 'head', markup: 'globalThis["__DSH_BOOT__"] = {"rev":"1"};',
    })
    expect(renderRow({ kind: 'global', name: 'x', value: undefined }).kind).toBe('inline')
  })

  it('keeps each row\'s own placement', () => {
    expect(renderRow({ kind: 'script', placement: 'body', text: 'document.body.toggleAttribute("x")' }))
      .toEqual({ kind: 'inline', placement: 'body', markup: 'document.body.toggleAttribute("x")' })
    expect(renderRow({ kind: 'style', text: 'body{}' })).toMatchObject({ kind: 'inline', placement: 'head' })
    expect(renderRow({ kind: 'html', placement: 'body', html: '<div id="x"></div>' })).toMatchObject({ kind: 'inline', placement: 'body' })
  })

  it('names an external script and its preload rather than refusing them', () => {
    expect(renderRow({ kind: 'script-src', placement: 'head', src: 'plugins/a/client.js' }))
      .toEqual({ kind: 'external', placement: 'head', src: 'plugins/a/client.js' })
    expect(renderRow({ kind: 'script-preload', src: 'plugins/b/client.js' }))
      .toEqual({ kind: 'preload', src: 'plugins/b/client.js' })
  })
})

describe('renderDocument', () => {
  it('puts head rows after <head>, body rows after <body>, and the gate before the page scripts', () => {
    const html = renderDocument(page, boot, [
      { kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } },
      { kind: 'script', placement: 'body', text: 'document.body.toggleAttribute("data-ds-dark-theme", true)' },
      { kind: 'script-src', placement: 'head', src: 'plugins/a/client.js' },
    ])
    expect(html.indexOf('__DSH_TRANSPORT__')).toBeGreaterThan(html.indexOf('<head>'))
    expect(html.indexOf('__DSH_BOOT__')).toBeGreaterThan(html.indexOf('__DSH_TRANSPORT__'))
    expect(html.indexOf('src="plugins/a/client.js"')).toBeGreaterThan(html.indexOf('__DSH_BOOT__'))
    // The body row runs where the document has a body, after the body opens.
    expect(html.indexOf('toggleAttribute')).toBeGreaterThan(html.indexOf('<body>'))
    expect(html.indexOf('__DSH_BOOT_READY__')).toBeGreaterThan(html.indexOf('toggleAttribute'))
    expect(html.indexOf('__DSH_BOOT_READY__')).toBeLessThan(html.indexOf('assets/index.js'))
  })

  it('starts the transport before every row and preloads what the rows name', () => {
    const html = renderDocument(page, boot, [{ kind: 'script-preload', src: 'plugins/a/client.js?x=1&y=2' }])
    expect(html.indexOf('__DSH_TRANSPORT__')).toBeLessThan(html.indexOf('<link rel="preload"'))
    expect(html).toContain('<link rel="preload" as="script" href="plugins/a/client.js?x=1&amp;y=2">')
  })

  it('cannot be closed early by a row\'s text or attribute', () => {
    const html = renderDocument(page, boot, [
      { kind: 'script', placement: 'body', text: 'const x = "</script><b>"' },
      { kind: 'script-src', placement: 'head', src: 'plugins/"><b>/client.js' },
    ])
    expect(html).toContain('const x = "<\\/script><b>"')
    expect(html).toContain('src="plugins/&quot;&gt;&lt;b&gt;/client.js"')
  })

  it('runs a body-placed row after the body opens, as the Host\'s default theme row requires', () => {
    // The Host's ui-theme row is a body script that reads document.body.
    const html = renderDocument(page, boot, [{ kind: 'script', placement: 'body', text: 'document.body.toggleAttribute("data-ds-dark-theme", true)' }])
    expect(html.indexOf('<body>')).toBeLessThan(html.indexOf('toggleAttribute'))
    expect(html.indexOf('toggleAttribute')).toBeLessThan(html.indexOf('__DSH_BOOT_READY__'))
  })

  it('rejects a page without its mount point or head', () => {
    expect(() => renderDocument('<html><head></head><body></body></html>', boot, [])).toThrow(/#root/)
    expect(() => renderDocument('<div id="root"></div>', boot, [])).toThrow(/<head>/)
  })
})
