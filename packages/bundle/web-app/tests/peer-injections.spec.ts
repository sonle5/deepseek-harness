import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { WebResourceRoute } from '@deepseek-ai/dsh-host-webserver'
import { apply, INJECTIONS_ROUTE, injectionsJson } from '../src/peer-injections.ts'

describe('injectionsJson', () => {
  it('serializes the rows as the shell reads them', () => {
    expect(injectionsJson([{ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } }]))
      .toBe('{"injections":[{"kind":"global","name":"__DSH_BOOT__","value":{"rev":"1"}}]}')
  })
})

describe('apply', () => {
  it('registers only the exact rows endpoint, and no plugin bundle route of its own', () => {
    const registered: WebResourceRoute[] = []
    const ctx = {
      webServer: {
        register(route: WebResourceRoute) {
          registered.push(route)
          return () => { registered.splice(registered.indexOf(route), 1) }
        },
      },
      effect: (fn: () => () => void) => { fn() },
    } as unknown as Context
    apply(ctx)
    expect(INJECTIONS_ROUTE).toBe('/api/shell/injections')
    expect(registered.map(route => ({ kind: route.kind, path: route.path }))).toEqual([{ kind: 'exact', path: INJECTIONS_ROUTE }])
  })
})
