import { describe, expect, it } from 'vitest'
import { answerRequest, answerUpgrade } from '../src/bridge.ts'
import type { PageOrigin } from '../src/shell.ts'

const origin: PageOrigin = {
  base: 'https://gateway.example.com/gateway/native/deploy-1/',
  files: new Map([
    ['/index.html', { contentType: 'text/html; charset=utf-8', body: new TextEncoder().encode('page') }],
    ['/assets/index-abc.js', { contentType: 'text/javascript; charset=utf-8', body: new Uint8Array([1]) }],
  ]),
}

describe('answerRequest', () => {
  it('answers the document and the bundled assets from the bundle', () => {
    expect(answerRequest(origin, 'secret', { url: '/', headers: {} })).toMatchObject({ kind: 'file' })
    expect(answerRequest(origin, 'secret', { url: '/assets/index-abc.js?v=2', headers: {} }))
      .toMatchObject({ kind: 'file', file: { contentType: 'text/javascript; charset=utf-8' } })
  })

  it('maps an API request beneath the deployment prefix with the credential', () => {
    const answer = answerRequest(origin, 'secret', {
      url: '/api/session/list?x=1',
      headers: { origin: 'https://gateway.example.com', cookie: 'dsh-superagent-gateway=old' },
    })
    expect(answer).toEqual({
      kind: 'gateway',
      target: 'https://gateway.example.com/gateway/native/deploy-1/api/session/list?x=1',
      headers: { cookie: 'dsh-superagent-gateway=old', origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' },
    })
  })

  it('replaces a page-supplied credential and origin instead of relaying them', () => {
    const answer = answerRequest(origin, 'secret', {
      url: '/plugins/pkg/client.js',
      headers: { origin: 'http://localhost:18472', host: 'localhost:18472', 'x-dsh-superagent-native': 'page-value' },
    })
    expect(answer).toMatchObject({
      target: 'https://gateway.example.com/gateway/native/deploy-1/plugins/pkg/client.js',
      headers: { origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' },
    })
    expect((answer as { headers: Record<string, string> }).headers.host).toBeUndefined()
  })
})

describe('answerUpgrade', () => {
  it('relays the Remote stream socket beneath the deployment prefix', () => {
    expect(answerUpgrade(origin, 'secret', '/remote.mux')).toEqual({
      target: 'https://gateway.example.com/gateway/native/deploy-1/remote.mux',
      headers: { origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' },
    })
  })
})
