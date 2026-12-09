/**
 * The page relay of one deployment.
 *
 * Each page request either names a bundled file, which the shell answers from
 * the app's copy of the client build, or a gateway route, which the shell
 * relays with the owner credential. This module owns that decision and the
 * gateway's response headers; a platform adapter runs the HTTP transport.
 */
import { answerRequest } from './bridge.ts'
import { relayHeaders, type PageOrigin } from './shell.ts'

/** One gateway request: the absolute URL and the headers to send. */
export interface GatewayTarget {
  /** Absolute gateway URL. */
  readonly target: string
  /** Gateway request headers, credential included. */
  readonly headers: Record<string, string | string[]>
}

/** One gateway response, already decoded. */
export interface GatewayResponse {
  /** Gateway status. */
  readonly status: number
  /** Response headers as the gateway sent them. */
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  /** Response body. */
  readonly body: Uint8Array
}

/** One page response. */
export interface PageResponse {
  /** Status the WebView receives. */
  readonly status: number
  /** Page-visible headers. */
  readonly headers: Record<string, string | string[]>
  /** Response body. */
  readonly body: Uint8Array
}

/** Response headers the page must not receive: `set-cookie` would hand it a credential. */
const WITHHELD_HEADERS = new Set(['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'])

/** What the relay needs. */
export interface RelayDeps {
  /** Page origin: deployment prefix and bundled files. */
  readonly origin: PageOrigin
  /** Owner session for gateway routes. */
  readonly credential: string
  /**
   * Send one gateway request.
   * @param target - Gateway URL and headers.
   * @param method - Request method.
   * @param body - Request body, when the page sent one.
   * @returns The gateway response.
   */
  send(target: GatewayTarget, method: string, body: Uint8Array | undefined): Promise<GatewayResponse>
}

/**
 * Answer one page request.
 * @param deps - Page origin, credential, and gateway transport.
 * @param request - Page request URL, method, and headers.
 * @param body - Request body, when the page sent one.
 * @returns The response the WebView receives.
 */
export async function relayPage(
  deps: RelayDeps,
  request: { readonly url: string; readonly method: string; readonly headers: Readonly<Record<string, string | string[] | undefined>> },
  body: Uint8Array | undefined,
): Promise<PageResponse> {
  const plan = answerRequest(deps.origin, deps.credential, { url: request.url, headers: request.headers })
  if (plan.kind === 'file') {
    return {
      status: 200,
      headers: {
        'content-type': plan.file.contentType,
        'content-length': String(plan.file.body.byteLength),
        'cache-control': 'no-store',
      },
      body: request.method === 'HEAD' ? new Uint8Array() : plan.file.body,
    }
  }
  const relayed = await deps.send({ target: plan.target, headers: plan.headers }, request.method, body)
  const headers: Record<string, string | string[]> = { 'cache-control': 'no-store' }
  for (const [name, value] of Object.entries(relayed.headers)) {
    // HTTP field names are case-insensitive; a gateway `Set-Cookie` must not
    // reach the page in any casing.
    if (value === undefined || WITHHELD_HEADERS.has(name.toLowerCase())) continue
    headers[name] = value
  }
  return { status: relayed.status, headers, body: relayed.body }
}

/**
 * The gateway socket standing behind one page socket upgrade.
 * @param origin - Page origin and bundled files.
 * @param credential - Owner session.
 * @param requestUrl - Page socket URL, origin-form.
 * @returns The gateway socket URL and the headers its handshake carries.
 */
export function upgradeTarget(origin: PageOrigin, credential: string, requestUrl: string): GatewayTarget {
  const page = new URL(requestUrl, 'http://page.invalid')
  const target = new URL(page.pathname.slice(1) + page.search, origin.base)
  target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
  return { target: target.toString(), headers: relayHeaders(origin, credential, {}) }
}
