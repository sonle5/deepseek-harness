import { describe, expect, it } from 'vitest'
import { assetRequest, bundleRequest, contentTypeOf, PEER_PAGE_URL } from '../src/peer-injections.ts'

const base = 'https://gateway.example.com/gateway/native/deploy-1/'
const page = (relative: string): URL => new URL(`.${PEER_PAGE_URL}${relative}`, base)

describe('bundleRequest', () => {
  it('maps a bundle the page resolves beside its document onto the Host plugin route', () => {
    expect(bundleRequest(page('plugins/??a/client.js,b/client.js&rev=7'), PEER_PAGE_URL)).toBe('/plugins/??a/client.js,b/client.js&rev=7')
  })

  it('keeps the query of a package-local chunk and a plugin package asset', () => {
    expect(bundleRequest(page('plugins/@scope/pkg/client.chunk.js?rev=abc'), PEER_PAGE_URL))
      .toBe('/plugins/@scope/pkg/client.chunk.js?rev=abc')
    expect(bundleRequest(page('plugins/@scope/pkg/assets/icon-1.svg'), PEER_PAGE_URL))
      .toBe('/plugins/@scope/pkg/assets/icon-1.svg')
  })

  it('reads the page from its end, so a shorter mount still reaches it', () => {
    const mounted = new URL(`https://app.example.com/mount${PEER_PAGE_URL}plugins/a/client.js`)
    expect(bundleRequest(mounted, PEER_PAGE_URL)).toBe('/plugins/a/client.js')
  })

  it('leaves every other page route to the Host', () => {
    expect(bundleRequest(page('assets/index-abc.js'), PEER_PAGE_URL)).toBeUndefined()
    expect(bundleRequest(new URL('/plugins/a/client.js', base), PEER_PAGE_URL)).toBeUndefined()
  })
})

describe('assetRequest', () => {
  it('names the built file a page asset request asks for', () => {
    expect(assetRequest(page('assets/index-abc.js'), PEER_PAGE_URL)).toBe('assets/index-abc.js')
    expect(assetRequest(page('assets/fonts/inter.woff2'), PEER_PAGE_URL)).toBe('assets/fonts/inter.woff2')
  })

  it('refuses a path that leaves the build and every route outside it', () => {
    expect(assetRequest(page('assets/../../index.html'), PEER_PAGE_URL)).toBeUndefined()
    expect(assetRequest(page('plugins/a/client.js'), PEER_PAGE_URL)).toBeUndefined()
  })
})

describe('contentTypeOf', () => {
  it('types the files a page build emits', () => {
    expect(contentTypeOf('assets/index-abc.js')).toBe('text/javascript; charset=utf-8')
    expect(contentTypeOf('assets/index-abc.css')).toBe('text/css; charset=utf-8')
    expect(contentTypeOf('assets/logo.WOFF2')).toBe('font/woff2')
    expect(contentTypeOf('LICENSE')).toBe('application/octet-stream')
  })
})
