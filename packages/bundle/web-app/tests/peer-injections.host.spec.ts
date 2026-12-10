/**
 * REAL-composition coverage: a test-only cordis.yml booted through the vendored
 * Loader mounts the webserver, frontend-static, and the peer-injections page
 * route, as the Web runtime mounts them. Every assertion observes the served
 * HTTP surface: the rendered page for an authenticated Peer, its rows, the
 * plugin bundles the rows name, and the built assets.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import { BrowserAuth } from '@deepseek-ai/dsh-host-authentication-token/src/browser-auth.ts'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import * as FrontendStatic from '@deepseek-ai/dsh-host-frontend-static'
import { mount, PEER_PAGE_DIRECTORY } from '../src/peer-injections.ts'

const index = '<!doctype html><html><head><title>fixture</title></head><body><div id="root"></div></body></html>'

const distIndex = vi.hoisted(() => ({ path: '' }))

/** In-memory credential records the token plugin exchanges its launch token in. */
class MemoryCredentials extends Service {
  private record: CredentialRecord | undefined

  constructor(ctx: Context) {
    super(ctx, 'credentials')
  }

  /** Apply one modification to the stored record, as the token plugin does. */
  async modifyRecord(
    _key: unknown,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    this.record = (await mutate(this.record)) ?? this.record
    return this.record
  }

  /** Read the stored record. */
  readRecord(): Promise<CredentialRecord | undefined> {
    return Promise.resolve(this.record)
  }
}

/** The page route as the Web runtime mounts it. */
const pageMount = (ctx: Context): void => {
  mount(ctx, { index: async () => await readFile(distIndex.path, 'utf8'), distRoot: dirname(distIndex.path) })
}

/** Write the dist fixture and boot the composition through the real Loader. */
async function loaded(): Promise<{ ctx: Context; origin: string; dispose: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-peer-injections-'))
  const dist = join(root, 'dist')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await writeFile(join(dist, 'index.html'), index)
  await writeFile(join(dist, 'assets', 'index-abc.js'), 'export {}\n')
  distIndex.path = join(dist, 'index.html')
  const config = join(root, 'cordis.yml')
  await writeFile(config, [
    "- name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "- name: '@deepseek-ai/dsh-host-authentication-token'",
    '- id: frontend',
    "  name: '@deepseek-ai/dsh-host-frontend-static'",
    '  config:',
    `    distIndex: '${distIndex.path}'`,
    '',
  ].join('\n'))
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(MemoryCredentials).await()
  await ctx.plugin(Connection).await()
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-host-webserver', WebServer],
    ['@deepseek-ai/dsh-host-authentication-token', Token],
    ['@deepseek-ai/dsh-host-frontend-static', FrontendStatic],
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
  pageMount(ctx)
  return {
    ctx,
    origin: ctx.get('webServer').getOrigin(),
    dispose: async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

/**
 * The cookie the Host's token plugin issues for its launch URL, as a browser
 * keeps it: the exchange runs through the request pipeline the server runs.
 */
const setCookie = vi.hoisted(() => ({ value: undefined as string | undefined }))

/** The cookie of a launch URL exchanged at the Host, as a browser receives it. */
async function cookie(ctx: Context, origin: string): Promise<string> {
  const auth = await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30)
  const target = new URL(auth.authenticatedUrl(`${origin}/`))
  await ctx.waterfall('webserver/request', {
    method: 'GET',
    url: `${target.pathname}${target.search}`,
    headers: { host: target.host },
    socket: { destroyed: false },
  }, {
    destroyed: false,
    writeHead(_status: number, headers?: Readonly<Record<string, string>>) { setCookie.value = headers?.['set-cookie'] },
    end() {},
  }, async () => {})
  const value = setCookie.value
  if (value === undefined) throw new Error('the launch URL set no cookie')
  return value.split(';', 1)[0]!
}

it('serves the page, its rows, its bundles, and its assets to the browser', { timeout: 60_000 }, async () => {
  const composition = await loaded()
  try {
    const { ctx, origin } = composition
    expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled).map(entry => entry.options.name))
      .toEqual([])
    const contributed = [
      { kind: 'script', placement: 'head', text: 'globalThis.__DSH_BOOT__ = {}' },
      { kind: 'script-src', placement: 'head', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=7' },
    ] as const
    ctx.on('webserver/index-inject', (rows) => { rows.push(...contributed) })
    const session = await cookie(ctx, origin)
    const get = async (path: string, withSession = true): Promise<{ status: number; type: string | null; body: string }> => {
      const response = await fetch(`${origin}${path}`, withSession ? { headers: { cookie: session } } : {})
      return { status: response.status, type: response.headers.get('content-type'), body: await response.text() }
    }

    // The page route is the page URL plus the directory the rows resolve beneath.
    expect(PEER_PAGE_DIRECTORY).toBe('/api/shell/')
    const page = await get('/api/shell/')
    expect(page.status).toBe(200)
    expect(page.type).toBe('text/html; charset=utf-8')
    expect(page.body).toContain('<div id="root"></div>')
    expect(page.body.match(/<base\b/g)).toHaveLength(1)
    const boot = page.body.indexOf('globalThis.__DSH_BOOT__')
    expect(page.body.indexOf('<base href="./">')).toBeLessThan(boot)
    expect(page.body.indexOf('__DSH_BOOT_READY__')).toBeGreaterThan(boot)
    expect(await get('/api/shell/index.html')).toEqual(page)

    const table = await get('/api/shell/injections')
    expect(table.status).toBe(200)
    const { injections } = JSON.parse(table.body) as { injections: unknown[] }
    expect(injections).toEqual(contributed)

    // A built asset the rows name is served from the dist.
    const asset = await get('/api/shell/assets/index-abc.js')
    expect(asset).toMatchObject({ status: 200, type: 'text/javascript; charset=utf-8', body: 'export {}\n' })
    expect((await get('/api/shell/assets/missing.js')).status).toBe(404)

    // A plugin bundle resolves through the Host's own plugin route.
    expect((await get('/api/shell/plugins/unknown/client.js')).status).toBe(404)

    // The page directory is a page of the owner: nothing else answers it, and
    // an unauthenticated caller receives no page.
    expect((await get('/api/shell/', false)).status).toBe(401)
    expect((await get('/')).status).toBe(200)
  } finally {
    await composition.dispose()
  }
})
