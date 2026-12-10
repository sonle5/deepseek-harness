import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { apply, assetRequest, bundleRequest, contentTypeOf, coveredAbove, PEER_PAGE_DIRECTORY } from '../src/peer-injections.ts'

const base = 'https://gateway.example.com/gateway/native/deploy-1/'
const page = (relative: string): URL => new URL(`${PEER_PAGE_DIRECTORY}${relative}`, base)

describe('bundleRequest', () => {
  it('maps a bundle the page resolves beside its document onto the Host plugin route', () => {
    expect(PEER_PAGE_DIRECTORY).toBe('/api/shell/')
    expect(bundleRequest(page('plugins/??a/client.js,b/client.js&rev=7'))).toBe('/plugins/??a/client.js,b/client.js&rev=7')
  })

  it('keeps the query of a package-local chunk and a plugin package asset', () => {
    expect(bundleRequest(page('plugins/@scope/pkg/client.chunk.js?rev=abc'))).toBe('/plugins/@scope/pkg/client.chunk.js?rev=abc')
    expect(bundleRequest(page('plugins/@scope/pkg/assets/icon-1.svg'))).toBe('/plugins/@scope/pkg/assets/icon-1.svg')
  })

  it('leaves every other page route to the Host', () => {
    expect(bundleRequest(page('assets/index-abc.js'))).toBeUndefined()
    expect(bundleRequest(new URL('/plugins/a/client.js', base))).toBeUndefined()
  })
})

describe('assetRequest', () => {
  it('names the built file a page asset request asks for', () => {
    expect(assetRequest(page('assets/index-abc.js'))).toBe('assets/index-abc.js')
    expect(assetRequest(page('assets/fonts/inter.woff2'))).toBe('assets/fonts/inter.woff2')
  })

  it('refuses a path that leaves the build and every route outside it', () => {
    expect(assetRequest(page('assets/../../index.html'))).toBeUndefined()
    expect(assetRequest(page('plugins/a/client.js'))).toBeUndefined()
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

describe('apply', () => {
  /** A plugin context whose Web server records its routes; the second entry is this plugin's. */
  function context(entries: readonly { name: string }[]): { ctx: Context; routes: WebRoute[] } {
    const routes: WebRoute[] = []
    const self = {}
    const ctx: Record<string, unknown> = {
      webServer: {
        register(route: WebRoute) {
          routes.push(route)
          return () => { routes.splice(routes.indexOf(route), 1) }
        },
      },
      loader: { entries: () => entries.map((entry, index) => ({ options: entry, fiber: index === 1 ? self : undefined })) },
      effect: (fn: () => () => void) => { fn() },
    }
    ctx.fiber = self
    return { ctx: ctx as unknown as Context, routes }
  }

  it('mounts the page prefix beside the Gateway, reading the configured index', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-peer-apply-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    writeFileSync(join(dir, 'index.html'), '<head></head><body><div id="root"></div></body>')
    const { ctx, routes } = context([{ name: '@deepseek-ai/dsh-host-webserver' }, { name: '@deepseek-ai/dsh-web-app/peer-injections' }, { name: '@deepseek-ai/dsh-api-gateway' }])
    apply(ctx, { distIndex: join(dir, 'index.html') })
    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({ kind: 'prefix', path: '/api/shell' })
  })

  it('leaves the page to the Gateway row above it', () => {
    const { ctx, routes } = context([{ name: '@deepseek-ai/dsh-api-gateway' }, { name: '@deepseek-ai/dsh-web-app/peer-injections' }])
    expect(coveredAbove(ctx)).toBe(true)
    apply(ctx, { distIndex: 'unused' })
    expect(routes).toHaveLength(0)
  })
})
