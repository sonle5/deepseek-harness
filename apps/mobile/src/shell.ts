/**
 * The page carrier of one deployment.
 *
 * The client runs on the gateway's deployment origin, so every relative URL it
 * uses resolves beneath the gateway prefix and its own `fetch` and
 * `WebSocket` reach the gateway. The page cannot set the origin it runs on, so
 * the shell answers that origin itself with the bundled files and relays the
 * gateway routes. The credential stays in this process: the page reads only
 * files this module answers, none of which carry it.
 */
import { Buffer } from 'node:buffer'

/** Gateway header carrying the owner session; the gateway checks it before its cookie. */
export const GATEWAY_CREDENTIAL_HEADER = 'x-dsh-superagent-native'

/** Request headers the carrier computes rather than copies from the page. */
const DERIVED_REQUEST_HEADERS = new Set(['host', 'content-length', 'connection', 'upgrade', 'origin'])
/** Response headers the page must not receive; `set-cookie` would hand it a credential. */
const WITHHELD_RESPONSE_HEADERS = new Set(['set-cookie'])

/** One file the shell answers for the page. */
export interface PageFile {
  /** Content type the page decodes the file with. */
  readonly contentType: string
  /** The file bytes. */
  readonly body: Uint8Array
}

/** The deployment page origin: its prefix and the bundled client served beneath it. */
export interface PageOrigin {
  /** Deployment prefix ending in `/`, the document base of every page URL. */
  readonly base: string
  /** Bundled files keyed by page pathname, such as `/index.html` or `/assets/index-abc.js`. */
  readonly files: ReadonlyMap<string, PageFile>
}

/**
 * The separately deployable origin prefix of one deployment.
 * @param base - Deployment prefix ending in `/`.
 * @returns Its parsed URL.
 * @throws When the prefix does not end in `/` or is not an absolute URL.
 */
export function deploymentUrl(base: string): URL {
  if (!base.endsWith('/')) throw new Error(`apps/mobile: deployment prefix must end in "/", got ${base}`)
  const url = new URL(base)
  if (url.origin === 'null') throw new Error(`apps/mobile: deployment prefix has no origin: ${base}`)
  return url
}

/**
 * Whether a page path lies beneath the deployment prefix.
 * @param origin - The page origin.
 * @param requestUrl - Page request URL, origin-form.
 * @returns True for a gateway route beneath the prefix.
 */
export function underDeploymentBase(origin: PageOrigin, requestUrl: string): boolean {
  return new URL(requestUrl, 'http://page.invalid').pathname.startsWith(deploymentUrl(origin.base).pathname)
}

/**
 * Resolve a page request against the page origin's files.
 *
 * The lookup follows the path exactly as the browser sent it: the WHATWG URL
 * parser has already removed `..` segments, so no request can name a file
 * outside the bundled tree.
 * @param files - Bundled files keyed by page pathname.
 * @param requestUrl - Page request URL, origin-form.
 * @returns The file, or undefined when the page origin does not own the request.
 */
export function pageFile(files: ReadonlyMap<string, PageFile>, requestUrl: string): PageFile | undefined {
  const pathname = new URL(requestUrl, 'http://page.invalid').pathname
  return files.get(pathname === '/' || pathname.endsWith('/') ? `${pathname}index.html` : pathname)
}

/**
 * Headers for a page request relayed to the gateway.
 *
 * The page's `Origin` names the deployment origin, which the gateway checks
 * against its own host; the relay therefore sends the gateway origin. A
 * credential header the page may carry is replaced, never relayed.
 * @param origin - The page origin.
 * @param credential - Owner session.
 * @param headers - Page request headers.
 * @returns Gateway request headers.
 */
export function relayHeaders(
  origin: PageOrigin,
  credential: string,
  headers: Readonly<Record<string, string | string[] | undefined>>,
): Record<string, string | string[]> {
  const outgoing: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || DERIVED_REQUEST_HEADERS.has(name)) continue
    outgoing[name] = value
  }
  outgoing.origin = deploymentUrl(origin.base).origin
  outgoing[GATEWAY_CREDENTIAL_HEADER] = credential
  return outgoing
}

/**
 * The page-visible part of a gateway response's headers.
 * @param headers - Gateway response headers.
 * @returns The same headers without `set-cookie`.
 */
export function pageResponseHeaders(headers: Readonly<Record<string, string | string[] | undefined>>): Record<string, string | string[]> {
  const outgoing: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || WITHHELD_RESPONSE_HEADERS.has(name)) continue
    outgoing[name] = value
  }
  return outgoing
}

/**
 * Encode a value into a response header the WebView bridge can read back.
 * @param value - JSON-serializable value.
 * @returns Base64 of its UTF-8 JSON.
 */
export function encodeHeaderValue(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
}

/**
 * Decode a value produced by {@link encodeHeaderValue}.
 * @param value - Base64 of UTF-8 JSON.
 * @returns The decoded value.
 * @throws When the value is not base64 JSON.
 */
export function decodeHeaderValue<T>(value: string): T {
  return JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as T
}
