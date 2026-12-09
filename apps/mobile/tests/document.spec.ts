import { describe, expect, it } from 'vitest'
import { pageScript, renderDocument } from '../src/document.ts'

const transport = 'globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: "https://gateway.example.com/gateway/native/deploy-1/" };'

describe('renderDocument', () => {
  it('runs the transport and installs the readiness gate before the entry', () => {
    const html = renderDocument('<!doctype html><html><head><title>x</title></head><body><div id="root"></div><script type="module" src="./assets/index.js"></script></body></html>', { transport })
    expect(html.indexOf(transport)).toBeGreaterThan(html.indexOf('<head>'))
    expect(html.indexOf('__DSH_BOOT_READY__')).toBeGreaterThan(html.indexOf(transport))
    expect(html.indexOf('__DSH_BOOT_READY__')).toBeLessThan(html.indexOf('assets/index.js'))
  })

  it('rejects a page without its mount point', () => {
    expect(() => renderDocument('<html><head></head><body></body></html>', { transport })).toThrow(/#root/)
  })

  it('rejects a page without a head', () => {
    expect(() => renderDocument('<div id="root"></div>', { transport })).toThrow(/<head>/)
  })
})

describe('pageScript', () => {
  it('cannot close the script element', () => {
    expect(pageScript({ transport: 'const x = "</script>"' })).not.toContain('</script>')
  })
})
