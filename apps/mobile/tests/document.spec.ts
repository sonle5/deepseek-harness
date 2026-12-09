import { describe, expect, it } from 'vitest'
import { MISSING_INJECTIONS, pageScript, renderDocument } from '../src/document.ts'

const page = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>'

describe('document', () => {
  it('refuses to render a page the client cannot boot', () => {
    expect(() => renderDocument(page, { transport: '' })).toThrow(MISSING_INJECTIONS)
  })

  it('reports the missing mount point first', () => {
    expect(() => renderDocument('<html><head></head><body></body></html>', { transport: '' })).toThrow(/#root/)
  })

  it('never installs a readiness gate it cannot settle', () => {
    expect(() => pageScript({ transport: '' })).toThrow(MISSING_INJECTIONS)
  })
})
