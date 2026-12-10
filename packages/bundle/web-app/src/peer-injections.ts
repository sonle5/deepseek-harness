/**
 * The page document for a caller that serves it itself, for the caller's Peer.
 *
 * A page served by this Host receives its boot injections in the HTML, which
 * only the Host can render. A shell that serves the document itself — the
 * Desktop renderer over IPC, a phone in a WebView — needs the same rows for the
 * same Peer, so this plugin renders an index it already holds for the caller
 * over HTTP, on a path Connection's `/api` carrier does not own.
 *
 * The plugin's `apply` mounts the page route with the dist index its config
 * names, and only beside the `/api` route the Gateway owns: from an entry above
 * the Gateway's in the Loader tree, the Gateway's sibling carries the page
 * instead, so the two never take the same path in one tree. A native shell that
 * pins its own copy of the client asks the same route for the rows alone. The rows name plugin bundles at
 * `plugins/...`, relative to the page route that serves them, so this plugin
 * answers those bundles — and the built assets — from the routes and dist the
 * Host answers for them, for the caller's Peer.
 */
import { readFile } from 'node:fs/promises'
import { dirname, normalize, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { internals } from './index.ts'

/** Stable plugin name. */
export const name = 'web-app-peer-injections'

/** The page routes read the Host's own page routes and the Loader order around them. */
export const inject = ['webServer', 'loader']

/** Plugin config: the built index the page renders and the dist its assets come from. */
export interface Config {
  /** Absolute path of the built `index.html`; the runtime plugin's dist when the row omits it. */
  readonly distIndex?: string
}

/** Directory of the page URL: a trailing slash makes every row reference resolve beneath it. */
export const PEER_PAGE_DIRECTORY = '/api/shell/'

/** Route path of the page directory, matched as a prefix. */
const PAGE_ROUTE = '/api/shell'

/** Package whose row owns the `/api` channel and carries the page route beside it. */
const GATEWAY_PACKAGE = '@deepseek-ai/dsh-api-gateway'

/** Route prefix the Host serves plugin bundles and their package assets on. */
const PLUGIN_ROUTE = '/plugins/'

/** Page-directory path of a plugin bundle request. */
const PLUGIN_REQUEST = `${PEER_PAGE_DIRECTORY}plugins/`

/** Page-directory path of a built asset request. */
const ASSET_REQUEST = `${PEER_PAGE_DIRECTORY}assets/`

/** Host response headers a page response writes itself. */
const DROPPED_HEADERS = new Set(['content-length', 'content-encoding', 'connection'])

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
 * @returns The headers to send, less the ones this response writes itself.
 */
function entityHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers].filter(([name]) => !DROPPED_HEADERS.has(name)))
}

/**
 * The Host `/plugins/...` request serving one page-directory plugin request.
 * @param url - The request URL the page sent.
 * @returns The Host pathname and query, or `undefined` when the path names no plugin bundle.
 */
export function bundleRequest(url: URL): string | undefined {
  if (!url.pathname.startsWith(PLUGIN_REQUEST)) return undefined
  return `${PLUGIN_ROUTE}${url.pathname.slice(PLUGIN_REQUEST.length)}${url.search}`
}

/**
 * The build-relative file one page-directory asset request names.
 * @param url - The request URL the page sent.
 * @returns The file path, or `undefined` when the path names no file inside the build.
 */
export function assetRequest(url: URL): string | undefined {
  if (!url.pathname.startsWith(ASSET_REQUEST)) return undefined
  const path = `assets/${url.pathname.slice(ASSET_REQUEST.length)}`
  return path.split('/').includes('..') ? undefined : path
}

/**
 * Render an index document for one Peer, as the Host serves its own page.
 * @param index - The index HTML the caller's shell holds.
 * @param webServer - The Host's Web server.
 * @param peer - Peer the request authenticated as.
 * @returns The document, with the Host's rows and entry-directory base.
 */
export function renderPage(index: string, webServer: WebServer, peer: PeerScope): string {
  return webServer.renderIndex(index, peer)
    .replace(/<head(?:\s[^>]*)?>/i, open => `${open}<base href="./">`)
}

/** The pages the plugin serves and the files one route answers from. */
export interface PageSource {
  /** The index document, read when the page route answers it. */
  readonly index: () => Promise<string>
  /** The built dist directory the page asset requests read. */
  readonly distRoot: string
}

/**
 * Serve one built file of the dist.
 * @param request - The request.
 * @param path - Build-relative path.
 * @param distRoot - The dist directory.
 * @returns The file, or 404 when the build has none.
 */
export async function staticFile(request: Request, path: string, distRoot: string): Promise<Response> {
  const file = normalize(resolve(distRoot, path))
  if (!file.startsWith(`${normalize(resolve(distRoot))}/`)) return new Response(null, { status: 404 })
  try {
    const body = await readFile(file)
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers: { 'content-type': contentTypeOf(path) } })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response(null, { status: 404 })
    throw error
  }
}

/**
 * Serve one page-directory request.
 * @param webServer - The Host's Web server.
 * @param source - the pages the plugin serves.
 * @param request - The request the page sent.
 * @param peer - Peer the request authenticated as.
 * @returns The rendered page, the rows alone, or the entity the Host route answers with.
 */
export async function pageResponse(webServer: WebServer, source: PageSource, request: Request, peer: PeerScope): Promise<Response> {
  const url = new URL(request.url)
  if (request.method === 'GET' && (url.pathname === PEER_PAGE_DIRECTORY || url.pathname === `${PEER_PAGE_DIRECTORY}index.html`)) {
    return new Response(renderPage(await source.index(), webServer, peer), { headers: { 'content-type': HTML_TYPE } })
  }
  if (request.method === 'GET' && url.pathname === `${PEER_PAGE_DIRECTORY}injections`) {
    return new Response(JSON.stringify({ injections: webServer.collectIndexInjections(peer) }), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
  }
  const route = bundleRequest(url)
  if (route !== undefined) {
    const response = await webServer.readResource(new Request(new URL(route, webServer.getOrigin()), { method: request.method }), peer)
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      // The entity keeps its type: the page loads these as classic scripts.
      headers: { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream', ...entityHeaders(response.headers) },
    })
  }
  const asset = assetRequest(url)
  if (asset === undefined) return new Response(null, { status: 404 })
  return await staticFile(request, asset, source.distRoot)
}

/** Route path of the page directory, as a WebServer prefix route registers it. */
const PAGE_PREFIX = PAGE_ROUTE

/**
 * Whether an entry above this one owns the page route, as the Gateway's row
 * does when this plugin mounts beside it.
 * @param ctx - plugin context carrying the Loader.
 * @returns True when the Gateway's row is above this one in the Loader tree.
 */
export function coveredAbove(ctx: Context): boolean {
  for (const entry of ctx.loader.entries()) {
    if (entry.fiber === ctx.fiber) return false
    if (entry.options.name === GATEWAY_PACKAGE) return true
  }
  return false
}

/**
 * Mount the page route ahead of the Host's page routes, unless an entry above
 * this one already carries it. It is a prefix route, so every request beneath
 * the page directory reaches {@link pageResponse}.
 * @param ctx - plugin context carrying the Web server and Loader.
 * @param config - the built index the page renders and the dist its assets come from.
 */
export function apply(ctx: Context, config: Config = {}): void {
  if (coveredAbove(ctx)) return
  const indexFile = config.distIndex ?? internals.resolveDistIndex()
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: PAGE_PREFIX,
    resource: async (request, peer) => await pageResponse(
      ctx.webServer,
      { index: async () => await readFile(indexFile, 'utf8'), distRoot: dirname(indexFile) },
      request,
      peer as PeerScope,
    ),
  }), 'web-app: peer page')
}
