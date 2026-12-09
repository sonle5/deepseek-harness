/**
 * Mapping one page request onto the carrier.
 *
 * The page origin exists twice: the instance the WebView loads, and the
 * gateway's own instance that a relay dials. Every page path is served either
 * by the bundled files or by the gateway beneath its deployment prefix. The
 * carrier owns the transport; this module owns which of the two answers, and
 * what a relayed request may carry.
 */
import { GATEWAY_CREDENTIAL_HEADER, pageFile, relayHeaders, type PageFile, type PageOrigin } from './shell.ts'

/** The answer to one page request. */
export type PageAnswer =
  /** A bundled file. */
  | { readonly kind: 'file'; readonly file: PageFile }
  /** A gateway route and the headers it is relayed with. */
  | { readonly kind: 'gateway'; readonly target: string; readonly headers: Record<string, string | string[]> }

/**
 * Decide how the carrier answers one page request.
 * @param origin - Page origin and bundled files.
 * @param credential - Owner session attached to gateway routes.
 * @param request - Page request URL and headers.
 * @returns The bundled file or the gateway request.
 */
export function answerRequest(
  origin: PageOrigin,
  credential: string,
  request: { readonly url: string; readonly headers: Readonly<Record<string, string | string[] | undefined>> },
): PageAnswer {
  const file = pageFile(origin.files, request.url)
  if (file !== undefined) return { kind: 'file', file }
  const page = new URL(request.url, 'http://page.invalid')
  return {
    kind: 'gateway',
    target: new URL(page.pathname.slice(1) + page.search, origin.base).toString(),
    headers: relayHeaders(origin, credential, request.headers),
  }
}

/**
 * The gateway route of one page socket, such as the Remote stream.
 * @param origin - Page origin.
 * @param requestUrl - Page socket URL, origin-form.
 * @returns The gateway socket URL and the headers its handshake carries.
 */
export function answerUpgrade(
  origin: PageOrigin,
  credential: string,
  requestUrl: string,
): { readonly target: string; readonly headers: Record<string, string> } {
  const page = new URL(requestUrl, 'http://page.invalid')
  return {
    target: new URL(page.pathname.slice(1) + page.search, origin.base).toString(),
    headers: { origin: new URL(origin.base).origin, [GATEWAY_CREDENTIAL_HEADER]: credential },
  }
}
