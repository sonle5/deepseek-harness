import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { serve, type Relay } from '../src/carrier.ts'
import type { PageOrigin } from '../src/shell.ts'

const origin: PageOrigin = {
  base: 'https://gateway.example.com/gateway/native/deploy-1/',
  files: new Map([
    ['/index.html', { contentType: 'text/html; charset=utf-8', body: new TextEncoder().encode('page') }],
  ]),
}

/** A response that records what the carrier wrote. */
function response(): ServerResponse & { status?: number; headers?: Record<string, string | string[]>; written: string } {
  const target = {
    status: undefined as number | undefined,
    headers: undefined as Record<string, string | string[]> | undefined,
    written: '',
    writeHead(status: number, headers: Record<string, string | string[]>) {
      target.status = status
      target.headers = headers
      return target
    },
    write(chunk: Uint8Array) { target.written += new TextDecoder().decode(chunk); return true },
    end(chunk?: Uint8Array) { if (chunk !== undefined) target.written += new TextDecoder().decode(chunk) },
  }
  // The carrier writes only head, body, and drain handling, which this stand-in implements.
  return target as ServerResponse & { status?: number; headers?: Record<string, string | string[]>; written: string }
}

/** A page request with `url` and `method`. */
function pageRequest(url: string, method = 'GET'): IncomingMessage {
  return { url, method, headers: {} } as IncomingMessage
}

describe('serve', () => {
  it('answers a bundled file with its type and length', async () => {
    const relay: Relay = { fetch: () => { throw new Error('the gateway must not be contacted') } }
    const target = response()
    await serve(origin, 'secret', relay, pageRequest('/'), target)
    expect(target.status).toBe(200)
    expect(target.headers).toEqual({ 'content-type': 'text/html; charset=utf-8', 'content-length': '4' })
    expect(target.written).toBe('page')
  })

  it('omits a HEAD body', async () => {
    const relay: Relay = { fetch: () => { throw new Error('the gateway must not be contacted') } }
    const target = response()
    await serve(origin, 'secret', relay, pageRequest('/', 'HEAD'), target)
    expect(target.status).toBe(200)
    expect(target.written).toBe('')
  })

  it('streams a gateway route and withholds set-cookie', async () => {
    const calls: { target: string; headers: Record<string, string | string[]> }[] = []
    const relay: Relay = {
      fetch(_request, target, headers, onResponse) {
        calls.push({ target, headers })
        onResponse(200, { 'content-type': 'application/json', 'set-cookie': ['dsh-superagent-gateway=secret'] })
        return (async function* () { yield new TextEncoder().encode('{"ok":true}') })()
      },
    }
    const target = response()
    await serve(origin, 'secret', relay, pageRequest('/api/session/list'), target)
    expect(calls).toEqual([{
      target: 'https://gateway.example.com/gateway/native/deploy-1/api/session/list',
      headers: { origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' },
    }])
    expect(target.headers).toEqual({ 'content-type': 'application/json' })
    expect(target.written).toBe('{"ok":true}')
  })
})
