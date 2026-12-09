/**
 * The transport hook script installed in the page before the client bundle runs.
 *
 * `@deepseek-ai/dsh-client-connection` reads `globalThis.__DSH_TRANSPORT__`
 * (`ClientTransportHooks`) to select a physical carrier. The shell relays the
 * page's own HTTP requests and the Remote stream socket, so it supplies only
 * the Host base: the page origin, which serves the bundled files and forwards
 * every other path to the gateway.
 */

/** Page global carrying the transport hooks. */
const TRANSPORT_GLOBAL = '__DSH_TRANSPORT__'

/**
 * The script that installs the transport hooks.
 * @param pageOrigin - Origin the page is served from, ending in `/`.
 * @returns JavaScript that runs before the client bundle and sets only the stream base.
 * @throws When the origin is not an http(s) URL ending in `/`, or carries a query or fragment.
 */
export function transportSource(pageOrigin: string): string {
  const url = new URL(pageOrigin)
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !pageOrigin.endsWith('/') || url.search !== '' || url.hash !== '') {
    throw new Error(`apps/mobile: page origin must be http(s) with a trailing slash, got ${pageOrigin}`)
  }
  return `globalThis.${TRANSPORT_GLOBAL} = Object.assign(globalThis.${TRANSPORT_GLOBAL} ?? {}, ${JSON.stringify({ streamBaseUrl: url.href })})`
}
