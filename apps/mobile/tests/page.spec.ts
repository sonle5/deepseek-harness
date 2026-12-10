import { describe, expect, it } from 'vitest'
import { loadPageHtml, pageUrl } from '../src/page.ts'

const base = 'https://gateway.example.com/gateway/native/deploy-1/'

describe('pageUrl', () => {
  it('is the deployment prefix itself', () => {
    expect(pageUrl({ base })).toBe(base)
  })

  it('rejects a prefix that is not an absolute directory', () => {
    expect(() => pageUrl({ base: 'https://gateway.example.com/gateway/native/deploy-1' })).toThrow(/ending in/)
    expect(() => pageUrl({ base: '/gateway/native/deploy-1/' })).toThrow(/Invalid URL/)
  })
})

describe('loadPageHtml', () => {
  it('reads the page the deployment answers', async () => {
    const calls: unknown[] = []
    const html = await loadPageHtml(async (url, init) => {
      calls.push({ url, init })
      return new Response('<div id="root"></div>')
    }, base, { 'x-dsh-superagent-native': 'secret' })
    expect(html).toBe('<div id="root"></div>')
    expect(calls).toEqual([{ url: base, init: { headers: { 'x-dsh-superagent-native': 'secret' } } }])
  })

  it('fails with the status when the deployment answers no page', async () => {
    await expect(loadPageHtml(async () => new Response('', { status: 401 }), base, {})).rejects.toThrow(/HTTP 401/)
  })
})
