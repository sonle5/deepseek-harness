import { describe, expect, it } from 'vitest'
import { relayPage, upgradeTarget, type GatewayResponse, type RelayDeps } from '../src/relay.ts'
import type { PageOrigin } from '../src/shell.ts'

const origin: PageOrigin = {
  base: 'https://gateway.example.com/gateway/native/deploy-1/',
  files: new Map([
    ['/index.html', { contentType: 'text/html; charset=utf-8', body: new TextEncoder().encode('page') }],
  ]),
}

/** The relay with a recorded gateway transport. */
function relay(response: GatewayResponse = { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"ok":true}') }): RelayDeps & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    origin,
    credential: 'secret',
    calls,
    send(target, method, body) {
      calls.push({ target, method, body })
      return Promise.resolve(response)
    },
  }
}

describe('relayPage', () => {
  it('answers a bundled file with its type and length', async () => {
    const page = await relayPage(relay(), { url: '/', method: 'GET', headers: {} }, undefined)
    expect(page.status).toBe(200)
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(new TextDecoder().decode(page.body)).toBe('page')
  })

  it('omits the body of a HEAD request', async () => {
    const page = await relayPage(relay(), { url: '/', method: 'HEAD', headers: {} }, undefined)
    expect(page.body.byteLength).toBe(0)
  })

  it('relays a gateway route with the credential and withholds set-cookie', async () => {
    const deps = relay({ status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'x' }, body: new Uint8Array() })
    const page = await relayPage(deps, { url: '/api/session/list?limit=1', method: 'POST', headers: { origin: 'https://localhost:1' } }, new Uint8Array([1]))
    expect(deps.calls).toEqual([{
      target: { target: 'https://gateway.example.com/gateway/native/deploy-1/api/session/list?limit=1', headers: { 'x-dsh-superagent-native': 'secret', origin: 'https://gateway.example.com' } },
      method: 'POST',
      body: new Uint8Array([1]),
    }])
    expect(page.headers).toEqual({ 'cache-control': 'no-store', 'content-type': 'application/json' })
  })
})

describe('relayPage header policy', () => {
  it('withholds set-cookie whatever its casing', async () => {
    const deps = relay({ status: 200, headers: { 'Set-Cookie': 'a', 'SET-COOKIE': ['b'], 'content-type': 'text/plain' }, body: new Uint8Array() })
    const page = await relayPage(deps, { url: '/api/x', method: 'GET', headers: {} }, undefined)
    expect(page.headers).toEqual({ 'cache-control': 'no-store', 'content-type': 'text/plain' })
  })

  it('replaces a page-supplied credential or origin in any casing', async () => {
    const deps = relay()
    await relayPage(deps, {
      url: '/api/x',
      method: 'GET',
      headers: { Origin: 'https://evil.example', HOST: 'evil', 'X-Dsh-Superagent-Native': 'page' },
    }, undefined)
    const call = deps.calls[0] as { target: { headers: Record<string, string | string[]> } }
    expect(call.target.headers).toEqual({ origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' })
  })
})

describe('upgradeTarget', () => {
  it('maps the page socket onto the deployment prefix', () => {
    expect(upgradeTarget(origin, 'secret', '/remote.mux')).toEqual({
      target: 'wss://gateway.example.com/gateway/native/deploy-1/remote.mux',
      headers: { origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' },
    })
  })
})
