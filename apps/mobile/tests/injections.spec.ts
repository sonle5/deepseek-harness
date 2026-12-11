import { describe, expect, it } from 'vitest'
import { fetchInjections, PEER_INJECTIONS_ROUTE, readInjections } from '../src/injections.ts'

describe('readInjections', () => {
  it('reads the rows the Host renders', () => {
    const rows = [{ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } }, { kind: 'script', placement: 'head', text: 'x' }]
    expect(readInjections(JSON.stringify({ injections: rows }))).toEqual(rows)
  })

  it('rejects a reply without a table or with a row this shell cannot apply', () => {
    expect(() => readInjections('not json')).toThrow(/no injection table/)
    expect(() => readInjections('{}')).toThrow(/no injection table/)
    expect(() => readInjections(JSON.stringify({ injections: [{ kind: 'unknown' }] }))).toThrow(/unknown injection row/)
  })
})

describe('fetchInjections', () => {
  it('asks the deployment endpoint with the owner credential', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const doFetch: typeof fetch = async (input, init) => {
      calls.push({ url: input instanceof URL ? input.href : input instanceof Request ? input.url : input, init })
      return new Response('{"injections":[]}')
    }
    const body = await fetchInjections(doFetch, `https://gateway.example.com/gateway/native/deploy-1/${PEER_INJECTIONS_ROUTE}`, 'secret')
    expect(body).toBe('{"injections":[]}')
    expect(calls).toEqual([{
      url: `https://gateway.example.com/gateway/native/deploy-1/${PEER_INJECTIONS_ROUTE}`,
      init: { headers: { origin: 'https://gateway.example.com', 'x-dsh-superagent-native': 'secret' } },
    }])
  })

  it('fails with the status when the deployment answers no table', async () => {
    await expect(fetchInjections(async () => new Response('', { status: 401 }), 'https://gateway.example.com/api/shell/injections', 'x'))
      .rejects.toThrow(/HTTP 401/)
  })
})
