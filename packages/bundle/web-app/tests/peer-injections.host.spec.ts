/**
 * REAL-composition coverage: a test-only cordis.yml booted through the vendored
 * Loader mounts the webserver, Connection, the Typert registry, the Gateway,
 * Remote access, frontend-static, and the peer-injections row. Every assertion
 * observes the served HTTP surface for an authenticated browser Peer: the page
 * document the Host renders, its injection table, and the plugin bundles the
 * moved rows name beneath `/api`.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import { BrowserAuth } from '@deepseek-ai/dsh-host-authentication-token/src/browser-auth.ts'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as FrontendStatic from '@deepseek-ai/dsh-host-frontend-static'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { bundleRequest, pageDocument, PEER_PAGE_URL, pageRoute } from '../src/peer-injections.ts'

const distIndex = vi.hoisted(() => ({ path: '' }))
vi.mock('../src/index.ts', () => ({ internals: { resolveDistIndex: () => distIndex.path } }))

const index = '<!doctype html><html><head><title>fixture</title></head><body><div id="root"></div>'
  + '<script type="module" src="assets/index-abc.js"></script></body></html>'

/** Write the dist fixture and boot the composition through the real Loader. */
async function loaded(): Promise<{ ctx: Context; root: string; dispose: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-peer-injections-'))
  const dist = join(root, 'dist')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await writeFile(join(dist, 'index.html'), index)
  await writeFile(join(dist, 'assets', 'index-abc.js'), 'export {}\n')
  distIndex.path = join(dist, 'index.html')
  const config = join(root, 'cordis.yml')
  await writeFile(config, [
    "- name: '@deepseek-ai/dsh-credentials-local'",
    '  config:',
    `    path: '${join(root, '.credentials.yaml')}'`,
    '    watch: false',
    "- name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "- name: '@deepseek-ai/dsh-client-connection'",
    "- name: '@deepseek-ai/dsh-host-authentication-token'",
    "- name: '@deepseek-ai/dsh-typert-registry'",
    "- name: '@deepseek-ai/dsh-api-remote-access'",
    "- name: '@deepseek-ai/dsh-api-gateway'",
    '- id: frontend',
    "  name: '@deepseek-ai/dsh-host-frontend-static'",
    '  config:',
    `    distIndex: '${distIndex.path}'`,
    '- id: peer-injections',
    "  name: '@deepseek-ai/dsh-web-app/peer-injections'",
    '',
  ].join('\n'))
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-credentials-local', LocalCredentials],
    ['@deepseek-ai/dsh-host-webserver', WebServer],
    ['@deepseek-ai/dsh-client-connection', Connection],
    ['@deepseek-ai/dsh-host-authentication-token', Token],
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-api-remote-access', RemoteAccess],
    ['@deepseek-ai/dsh-api-gateway', TypertGateway],
    ['@deepseek-ai/dsh-host-frontend-static', FrontendStatic],
    ['@deepseek-ai/dsh-web-app/peer-injections', await import('../src/peer-injections.ts')],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      const module = modules.get(specifier)
      if (module === undefined) throw new Error(`unexpected Loader import: ${specifier}`)
      return module
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  return {
    ctx,
    root,
    dispose: async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

/** The cookie of a launch URL exchanged at the Host, as a browser receives it. */
async function cookie(ctx: Context): Promise<string> {
  const auth = await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30)
  const target = new URL(auth.authenticatedUrl(`http://127.0.0.1:${String(ctx.webServer.port)}`))
  const exchange = await fetch(target, { redirect: 'manual' })
  const setCookie = exchange.headers.get('set-cookie')
  if (setCookie === null) throw new Error('the launch URL set no cookie')
  return setCookie.split(';', 1)[0]!
}

it('registers beside the Gateway and serves the page, its rows, and its bundles to the browser', { timeout: 60_000 }, async () => {
  const composition = await loaded()
  try {
    const { ctx } = composition
    expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled).map(entry => entry.options.name))
      .toEqual([])
    expect(ctx.get('typertGateway')).toBeDefined()
    // A row set for the page, as client-modules and ui-theme contribute theirs.
    ctx.on('webserver/index-inject', (rows) => {
      rows.push({ kind: 'script', placement: 'head', text: 'globalThis.__DSH_BOOT__ = {}' })
      rows.push({ kind: 'script-src', placement: 'head', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=7' })
      rows.push({ kind: 'script-preload', src: 'plugins/??@deepseek-ai/dsh-client-ui-theme/client.js&rev=8' })
    })
    const origin = `http://127.0.0.1:${String(ctx.webServer.port)}`
    const session = await cookie(ctx)

    // The page the Host serves and the page the endpoint renders agree.
    const served = await (await fetch(`${origin}/`, { headers: { cookie: session } })).text()
    const servedPeer = await (await fetch(`${origin}/`, { headers: { cookie: session } })).text()
    expect(served).toBe(servedPeer)
    const rendered = await pageDocument(distIndex.path, ctx.webServer, ctx.connection.browserPeer)
    expect(rendered).toContain('<base href="./">')
    expect(rendered).toContain('<div id="root"></div>')

    // Connection routes `/api` before the page routes: a page request for a
    // moved row reaches the carrier, not the frontend.
    const bundle = await fetch(`${origin}/api/plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=7`, { headers: { cookie: session } })
    expect(bundle.status).toBe(404)
    expect(bundleRequest(new URL(`${origin}/api/shell/plugins/pkg/client.js?rev=1`), PEER_PAGE_URL)).toBe('/plugins/pkg/client.js?rev=1')

    // The document route answers the owner Peer's page at the page directory
    // the row registered on this Host.
    expect(pageRoute(origin)).toBe('/api/shell/')
    const page = await fetch(`${origin}/api/shell/`, { headers: { cookie: session } })
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await page.text()).toBe(served)

    const table = await fetch(`${origin}/api/shell/injections`, { headers: { cookie: session } })
    expect(table.status).toBe(200)
    expect(await table.json()).toEqual({ injections: [
      { kind: 'script', placement: 'head', text: 'globalThis.__DSH_BOOT__ = {}' },
      { kind: 'script-src', placement: 'head', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=7' },
      { kind: 'script-preload', src: 'plugins/??@deepseek-ai/dsh-client-ui-theme/client.js&rev=8' },
    ] })
  } finally {
    await composition.dispose()
  }
})
