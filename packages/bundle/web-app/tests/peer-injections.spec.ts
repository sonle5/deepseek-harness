import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { WebResourceRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { apply, bundleRequest, INJECTIONS_ROUTE, injectionsJson } from '../src/peer-injections.ts'

describe('bundleRequest', () => {
  it('maps a bundle the page resolves beside itself onto the Host plugin route', () => {
    expect(bundleRequest(new URL('https://host/gateway/native/deploy-1/plugins/??a/client.js,b/client.js&rev=7')))
      .toBe('/plugins/??a/client.js,b/client.js&rev=7')
  })

  it('keeps the query of a package-local chunk and a plugin package asset', () => {
    expect(bundleRequest(new URL('https://host/plugins/@scope/pkg/client.chunk.js?rev=abc')))
      .toBe('/plugins/@scope/pkg/client.chunk.js?rev=abc')
  })

  it('leaves every route outside the plugin bundle prefix', () => {
    expect(bundleRequest(new URL('https://host/assets/index-abc.js'))).toBeUndefined()
    expect(bundleRequest(new URL('https://host/pluginsX/a/client.js'))).toBeUndefined()
  })
})

describe('injectionsJson', () => {
  it('serializes the rows as the shell reads them', () => {
    expect(injectionsJson([{ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } }]))
      .toBe('{"injections":[{"kind":"global","name":"__DSH_BOOT__","value":{"rev":"1"}}]}')
  })
})

describe('apply', () => {
  it('registers the rows and their bundles beside the Gateway', () => {
    const registered: WebResourceRoute[] = []
    const webServer = {
      register(route: WebResourceRoute) {
        registered.push(route)
        return () => { registered.splice(registered.indexOf(route), 1) }
      },
    }
    const ctx = {
      webServer,
      effect: (fn: () => () => void) => { fn() },
    } as unknown as Context
    apply(ctx)
    expect(INJECTIONS_ROUTE).toBe('/api/shell/injections')
    expect(registered.map(route => ({ kind: route.kind, path: route.path }))).toEqual([
      { kind: 'exact', path: INJECTIONS_ROUTE },
      { kind: 'prefix', path: '/plugins' },
    ])
    expect(registered[0]?.resource).toBeTypeOf('function')
    void (webServer as unknown as WebServer)
  })
})
