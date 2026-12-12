/**
 * REAL-composition coverage: a test-only cordis.yml booted through the vendored
 * Loader mounts the webserver, the Typert registry, the Gateway, Remote access
 * and the peer-injections row in the base order — the Gateway above the row —
 * and every assertion observes the served HTTP surface for an authenticated
 * browser Peer.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import { BrowserAuth } from '@deepseek-ai/dsh-host-authentication-token/src/browser-auth.ts'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import * as PeerInjections from '../src/peer-injections.ts'

/** In-memory credential records the token plugin exchanges its launch token in. */
class MemoryCredentials extends CredentialProvider {
  private record: CredentialRecord | undefined

  /** Records live in memory; every other operation is unexpected in this fixture. */
  resolve(): Promise<undefined> { throw new Error('unexpected credential resolve') }
  describe(): Promise<never> { throw new Error('unexpected credential description') }
  set(): Promise<never> { throw new Error('unexpected credential write') }
  unset(): Promise<never> { throw new Error('unexpected credential removal') }
  describeRecord(): Promise<never> { throw new Error('unexpected record description') }
  listRecords(): Promise<never> { throw new Error('unexpected record listing') }
  deleteRecord(): Promise<never> { throw new Error('unexpected record removal') }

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

/** Boot the composition in the profile's order through the real Loader. */
async function loaded(): Promise<{ ctx: Context; root: Context; origin: string; dispose: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-peer-injections-'))
  const rows = readFileSync(new URL('./peer-injections.composition.yml', import.meta.url), 'utf8')
  const config = join(root, 'cordis.yml')
  writeFileSync(config, rows)
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(MemoryCredentials).await()
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-host-webserver', WebServer],
    ['@deepseek-ai/dsh-client-connection', Connection],
    ['@deepseek-ai/dsh-host-authentication-token', Token],
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-api-remote-access', RemoteAccess],
    ['@deepseek-ai/dsh-api-gateway', TypertGateway],
    ['@deepseek-ai/dsh-web-app/peer-injections', PeerInjections],
    // The Host's own plugin bundle route, which client-modules owns in a real profile.
    ['@fixture/plugins-owner', {
      name: 'plugins-owner',
      inject: ['webServer'],
      apply(ctx: Context) {
        ctx.effect(() => ctx.webServer.register({
          kind: 'prefix',
          path: '/plugins',
          auth: 'anonymous',
          resource: (request: Request) => Promise.resolve(request.url.includes('/client.js')
            ? new Response('export {}', { headers: { 'content-type': 'text/javascript; charset=utf-8' } })
            : new Response(null, { status: 404 })),
        }), 'fixture: plugin bundles')
      },
    }],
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
    // The context the fixture created is the application root that owns the
    // plugins; the Loader, credentials and HTTP surface are its services.
    root: ctx,
    origin: ctx.get('webServer')?.getOrigin() ?? '',
    dispose: async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

/** The cookie the Host's token plugin issues for its launch URL, as a browser keeps it. */
async function cookie(ctx: Context, root: Context, origin: string): Promise<string> {
  // Asking the running server for one of its launch URLs returns the 303 a
  // browser follows; the cookie it sets is the session every later request carries.
  const auth = await BrowserAuth.create(root, ctx.credentials, 30)
  const login = await fetch(auth.authenticatedUrl(`${origin}/`), { redirect: 'manual' })
  if (login.status !== 303) throw new Error(`the launch URL answered ${String(login.status)}, not a redirect`)
  const value = login.headers.get('set-cookie')
  if (value === null) throw new Error('the launch URL set no cookie')
  return value.split(';', 1)[0]!
}

it('answers the caller Peer\'s boot rows beside the Gateway and relays its plugin bundles', { timeout: 60_000 }, async () => {
  const composition = await loaded()
  try {
    const { ctx, origin } = composition
    expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled).map(entry => entry.options.name))
      .toEqual([])
    // The base order: the Gateway's row is above the row under test.
    const names = [...ctx.loader.entries()].map(entry => entry.options.name)
    expect(names.indexOf('@deepseek-ai/dsh-api-gateway')).toBeLessThan(names.indexOf('@deepseek-ai/dsh-web-app/peer-injections'))

    ctx.on('webserver/index-inject', (rows) => {
      rows.push({ kind: 'script', placement: 'head', text: 'globalThis.__DSH_BOOT__ = {}' })
      rows.push({ kind: 'script-src', placement: 'head', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=7' })
    })
    const session = await cookie(ctx, ctx, origin)

    const table = await fetch(`${origin}${PeerInjections.INJECTIONS_ROUTE}`, { headers: { cookie: session } })
    expect(table.status).toBe(200)
    expect(table.headers.get('content-type')).toBe('application/json; charset=utf-8')
    const { injections } = await table.json() as { injections: unknown[] }
    expect(injections.slice(0, 1)).toEqual([{ kind: 'global', name: '__DSH_REMOTE_ACCESS__', value: { type: 'baseline', owner: true } }])
    expect(injections.slice(1)).toEqual([
      { kind: 'script', placement: 'head', text: 'globalThis.__DSH_BOOT__ = {}' },
      { kind: 'script-src', placement: 'head', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=7' },
    ])

    // The rows name plugin bundles on the Host's own `/plugins` route, which
    // the row neither claims nor proxies.
    const bundle = await fetch(`${origin}/plugins/??a/client.js&rev=7`)
    expect(bundle.status).toBe(200)
    expect(await bundle.text()).toBe('export {}')

    // Without the owner's credential there are no rows.
    expect((await fetch(`${origin}${PeerInjections.INJECTIONS_ROUTE}`)).status).toBe(401)
    // Only GET is the table; every other method receives no rows.
    expect((await fetch(`${origin}${PeerInjections.INJECTIONS_ROUTE}`, { method: 'POST', headers: { cookie: session } })).status).toBe(405)
  } finally {
    await composition.dispose()
  }
})
