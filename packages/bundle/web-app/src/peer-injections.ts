/**
 * The page a caller can serve itself, for its own Peer.
 *
 * A page served by this Host receives its boot injections in the HTML, which
 * only the Host can render. A shell that serves the document itself — the
 * Desktop renderer over IPC, a phone in a WebView — needs the same page for the
 * same Peer, so this plugin renders the built index for the caller over the
 * HTTP `/api` channel it already authenticates on.
 *
 * The Host mounts `/api` ahead of the page routes, so whatever the rows name
 * beneath `/api` reaches Connection, never the page. The routes here therefore
 * live below `/api/shell/`: the page URL `<mount>api/shell/` resolves with its
 * `plugins/...` and `assets/...` references to `/api/shell/plugins/...` and
 * `/api/shell/assets/...`, which this plugin answers from the `/plugins/...`
 * and document-relative asset paths the built page refers to.
 */
import { readFile } from 'node:fs/promises'
import { dirname, normalize, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection, WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-connection'
// Named: building this bundle also builds `index.ts`, and a namespace import would merge that entry's exports here.
import { internals } from './index.ts'

/** Stable plugin name. */
export const name = 'web-app-peer-injections'

/** The page routes run on Connection and read the Host's page routes. */
export const inject = ['connection', 'webServer']

/** Page URL path of one deployment prefix: a trailing slash makes every row reference resolve beneath it. */
export const PEER_PAGE_URL = '/api/shell/'

/** Route prefix the Host serves plugin bundles and their package assets on. */
const PLUGIN_ROUTE = '/plugins/'

/** Host response headers a page response represents itself. */
const DROPPED_HEADERS = new Set(['content-type', 'content-length', 'content-encoding', 'connection'])

const HTML_TYPE = 'text/html; charset=utf-8'

/** Content types of the files a Vite page build emits. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': HTML_TYPE,
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
}

/**
 * Content type of one built page file.
 * @param path - Build-relative path, such as `assets/index-abc.js`.
 * @returns The type for its extension, defaulting to `application/octet-stream`.
 */
export function contentTypeOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot === -1 ? 'application/octet-stream' : CONTENT_TYPES[path.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Copy the Host response headers that describe the entity this route answers.
 * @param headers - The Host response headers.
 * @returns The headers to send.
 */
function entityHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers].filter(([name]) => !DROPPED_HEADERS.has(name)))
}

/**
 * The Host `/plugins/...` request serving one page-directory plugin request.
 * @param url - The request URL the page sent.
 * @param page - The page pathname the routes registered, ending in `/`.
 * @returns The Host pathname and query, or `undefined` when the path names no plugin bundle.
 */
export function bundleRequest(url: URL, page: string): string | undefined {
  const start = url.pathname.lastIndexOf(page + 'plugins/')
  if (start === -1) return undefined
  return PLUGIN_ROUTE + url.pathname.slice(start + page.length + 'plugins/'.length) + url.search
}

/**
 * The build-relative file one page-directory asset request names.
 * @param url - The request URL the page sent.
 * @param page - The page pathname the routes registered, ending in `/`.
 * @returns The file path, or `undefined` when the path names no file inside the build.
 */
export function assetRequest(url: URL, page: string): string | undefined {
  const start = url.pathname.lastIndexOf(page + 'assets/')
  if (start === -1) return undefined
  const path = 'assets/' + url.pathname.slice(start + page.length + 'assets/'.length)
  return path.split('/').includes('..') ? undefined : path
}

/**
 * Render the built frontend document for one Peer, as the Host serves it.
 * @param indexFile - The built `index.html`.
 * @param webServer - The Host's Web server.
 * @param peer - Peer the request authenticated as.
 * @returns The document, with the Host's base and every row for that Peer.
 */
export async function pageDocument(indexFile: string, webServer: WebServer, peer: PeerScope): Promise<string> {
  const index = await readFile(indexFile, 'utf8')
  return webServer.renderIndex(index, peer)
    .replace(/<head(?:\s[^>]*)?>/i, open => `${open}<base href="./">`)
}

/**
 * Serialize one injection table as JSON.
 * @param rows - The Host's rows for the caller's Peer.
 * @returns The table and its rows.
 */
export function tableJson(rows: readonly IndexInjection[]): string {
  return JSON.stringify({ injections: rows })
}

/**
 * Serve one page-directory request.
 * @param distRoot - The built frontend directory.
 * @param page - The page pathname the routes registered, ending in `/`.
 * @param webServer - The Host's Web server.
 * @param request - The request the page sent.
 * @param peer - Peer the request authenticated as.
 * @returns The page document, the injection table, or the entity the Host route answers with.
 */
export async function pageResponse(
  distRoot: string,
  page: string,
  webServer: WebServer,
  request: Request,
  peer: PeerScope,
): Promise<Response> {
  const url = new URL(request.url)
  const relative = url.pathname.slice(url.pathname.lastIndexOf(page) + page.length + 1)
  const answered = (body: string, contentType: string): Response => new Response(request.method === 'HEAD' ? null : body, { headers: { 'content-type': contentType } })
  switch (relative) {
    case '':
    case 'index.html':
      return answered(await pageDocument(normalize(resolve(distRoot, 'index.html')), webServer, peer), HTML_TYPE)
    case 'injections':
      return answered(tableJson(webServer.collectIndexInjections(peer)), 'application/json; charset=utf-8')
  }
  const route = bundleRequest(url, page)
  if (route !== undefined) {
    const response = await webServer.readResource(new Request(new URL(route, webServer.getOrigin()), { method: request.method }), peer)
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers: entityHeaders(response.headers),
    })
  }
  const asset = assetRequest(url, page)
  if (asset === undefined) return new Response(null, { status: 404 })
  const file = normalize(resolve(distRoot, asset))
  if (!file.startsWith(`${normalize(resolve(distRoot))}/`)) return new Response(null, { status: 404 })
  try {
    const body = await readFile(file)
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers: { 'content-type': contentTypeOf(asset) } })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response(null, { status: 404 })
    throw error
  }
}

/**
 * The `/api` path the page routes answer on. The Host answers its page at the
 * origin, so a shell loads this URL at its deployment prefix and every route
 * beneath it arrives on the same channel.
 * @param origin - The Host's own origin, as `ctx.webServer.getOrigin()` reports it.
 * @returns The page path with its trailing slash.
 */
export function pageRoute(origin: string): string {
  return new URL(PEER_PAGE_URL, origin).pathname
}

/**
 * Register the page document, the injection table, and the built page's
 * plugins and assets on the caller's `/api` channel.
 * @param ctx - plugin context carrying Connection and the Web server.
 */
export function apply(ctx: Context): void {
  const distRoot = dirname(internals.resolveDistIndex())
  const page = pageRoute(ctx.webServer.getOrigin())
  ctx.effect(() => ctx.connection.fetch.register({
    path: page.replace(/\/$/, ''),
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: async request => await pageResponse(distRoot, page, ctx.webServer, request, ctx.connection.browserPeer),
  }), 'web-app: peer page')
}
