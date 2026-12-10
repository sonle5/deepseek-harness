/**
 * The boot rows of the caller's own Peer, for a shell that serves the page.
 *
 * A page served by this Host receives its boot injections in the HTML, which
 * only the Host can render. A shell that serves its own pinned copy of the
 * client — the Desktop renderer over IPC, a phone in a WebView — needs the rows
 * the Host would render for it, not a page from some other build, so this
 * plugin answers `{ injections }` for the Peer the request authenticated as.
 *
 * The endpoint lives at `api/shell/injections` beside the Gateway's `/api`
 * route: the longer prefix wins, so the Gateway's single interceptor is never
 * asked to arbitrate. The rows name plugin bundles at `plugins/...`, relative
 * to the page that applies them, so the plugin answers those bundles — and the
 * package assets they load — from the Host's own `/plugins/...` route for the
 * same Peer.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection, WebServer, WebResourceRoute } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'

/** Stable plugin name. */
export const name = 'web-app-peer-injections'

/** The routes read the Host's own injection table and plugin bundles. */
export const inject = ['webServer']

/** Path of the boot rows: the page URL `api/shell/` plus `injections`. */
export const INJECTIONS_ROUTE = '/api/shell/injections'

/** Route prefix the Host serves plugin bundles and their package assets on. */
const PLUGIN_ROUTE = '/plugins/'

/** Page-relative path of a plugin bundle request, beside the page that applies the rows. */
const PLUGIN_REQUEST = 'plugins/'

/** Host response headers a bundle response writes itself. */
const DROPPED_HEADERS = new Set(['content-length', 'content-encoding', 'connection'])

/**
 * The Host `/plugins/...` request serving one page-relative plugin request.
 * @param url - The request URL the page sent.
 * @returns The Host pathname and query, or `undefined` when the path names no plugin bundle.
 */
export function bundleRequest(url: URL): string | undefined {
  const suffix = `/${PLUGIN_REQUEST}`
  const start = url.pathname.lastIndexOf(suffix)
  if (start === -1) return undefined
  return `${PLUGIN_ROUTE}${url.pathname.slice(start + suffix.length)}${url.search}`
}

/**
 * The Host response headers a bundle response carries.
 * @param headers - The Host response headers.
 * @returns The headers to send, less the ones this response writes itself.
 */
function entityHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers].filter(([name]) => !DROPPED_HEADERS.has(name)))
}

/**
 * Serialize one Peer's boot rows.
 * @param rows - The Host's rows for the caller's Peer.
 * @returns The `{ injections }` body the shell applies to its page.
 */
export function injectionsJson(rows: readonly IndexInjection[]): string {
  return JSON.stringify({ injections: rows })
}

/**
 * Serve one plugin bundle request the shell's page resolves beside itself.
 * @param webServer - The Host's Web server.
 * @param request - The request the page sent.
 * @param peer - Peer the request authenticated as.
 * @returns The Host's own answer for the bundle route, or 404 outside it.
 */
export async function bundleResponse(webServer: WebServer, request: Request, peer: PeerScope): Promise<Response> {
  const route = bundleRequest(new URL(request.url))
  if (route === undefined) return new Response(null, { status: 404 })
  const response = await webServer.readResource(new Request(new URL(route, webServer.getOrigin()), { method: request.method }), peer)
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    // The entity keeps its type: the page loads these as classic scripts.
    headers: { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream', ...entityHeaders(response.headers) },
  })
}

/** The routes this plugin registers, in registration order. */
function routes(webServer: WebServer): readonly WebResourceRoute[] {
  return [
    {
      kind: 'exact',
      path: INJECTIONS_ROUTE,
      resource: (request, peer) => Promise.resolve(request.method !== 'GET'
        ? new Response(null, { status: 404 })
        : new Response(injectionsJson(webServer.collectIndexInjections(peer as PeerScope)), {
          headers: { 'content-type': 'application/json; charset=utf-8' },
        })),
    },
    {
      kind: 'prefix',
      path: `/${PLUGIN_REQUEST.replace(/\/$/, '')}`,
      resource: async (request, peer) => await bundleResponse(webServer, request, peer as PeerScope),
    },
  ]
}

/**
 * Mount the boot-row endpoint and its plugin bundles beside the Gateway's
 * `/api` route.
 * @param ctx - plugin context carrying the Web server.
 */
export function apply(ctx: Context): void {
  for (const route of routes(ctx.webServer)) {
    ctx.effect(() => ctx.webServer.register(route), `web-app: peer ${route.path}`)
  }
}
