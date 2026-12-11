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
 * asked to arbitrate. The rows name plugin bundles at `plugins/...`, which the
 * Host already serves on its own `/plugins` route.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection, WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'

/** Stable plugin name. */
export const name = 'web-app-peer-injections'

/** The endpoint reads the Host's own injection table. */
export const inject = ['webServer']

/** Path of the boot rows: the page URL `api/shell/` plus `injections`. */
export const INJECTIONS_ROUTE = '/api/shell/injections'

/**
 * Serialize one Peer's boot rows.
 * @param rows - The Host's rows for the caller's Peer.
 * @returns The `{ injections }` body the shell applies to its page.
 */
export function injectionsJson(rows: readonly IndexInjection[]): string {
  return JSON.stringify({ injections: rows })
}

/**
 * Serve the boot rows for the Peer the request authenticated as.
 * @param webServer - The Host's Web server.
 * @param request - The request the shell sent.
 * @param peer - Peer the request authenticated as.
 * @returns The `{ injections }` body for GET, and nothing for other methods.
 */
export function injectionsResponse(webServer: WebServer, request: Request, peer: PeerScope): Response {
  // The webserver answers every method but GET and HEAD before this resource runs.
  if (request.method !== 'GET') return new Response(null, { status: 405 })
  return new Response(injectionsJson(webServer.collectIndexInjections(peer)), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * Mount the boot-row endpoint beside the Gateway's `/api` route.
 * @param ctx - plugin context carrying the Web server.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: INJECTIONS_ROUTE,
    resource: (request, peer) => Promise.resolve(injectionsResponse(ctx.webServer, request, peer as PeerScope)),
  }), `web-app: peer ${INJECTIONS_ROUTE}`)
}
