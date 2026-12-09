import { describe, expect, it } from 'vitest'
import { transportSource } from '../src/web-transport.ts'

/** Run a transport script against a stand-in page global. */
function install(source: string): Record<string, unknown> {
  const page: Record<string, unknown> = {}
  new Function('globalThis', source)(page)
  return page
}

describe('transportSource', () => {
  it('sets the Client stream base to the page origin', () => {
    expect(install(transportSource('https://localhost:18472/')).__DSH_TRANSPORT__)
      .toEqual({ streamBaseUrl: 'https://localhost:18472/' })
  })

  it('keeps members a carrier installed earlier', () => {
    const page = install(`globalThis.__DSH_TRANSPORT__ = { ownsHost: true };${transportSource('http://localhost:18472/')}`)
    expect(page.__DSH_TRANSPORT__).toEqual({ ownsHost: true, streamBaseUrl: 'http://localhost:18472/' })
  })

  it('rejects an origin without a trailing slash', () => {
    expect(() => transportSource('https://localhost:18472')).toThrow(/trailing slash/)
  })

  it('rejects a non-http scheme', () => {
    expect(() => transportSource('file:///tmp/')).toThrow(/http\(s\)/)
  })
})
