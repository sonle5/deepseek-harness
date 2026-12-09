/**
 * The loopback carrier the WebView talks to.
 *
 * The carrier serves the bundled client at its own origin and forwards every
 * other request to the deployment through the gateway, attaching the owner
 * credential the page never sees. The page therefore behaves exactly like the
 * served Web application: its own `fetch` and `WebSocket` calls reach the
 * carrier, which owns relay, credentials and cancellation.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { answerRequest } from './bridge.ts'
import { pageResponseHeaders, type PageOrigin } from './shell.ts'

/** What a relay needs from the platform. */
export interface Relay {
  /**
   * Send one request to the gateway and stream its response back.
   * @param request - The page's request.
   * @param target - Absolute gateway URL.
   * @param headers - Gateway request headers, including the credential.
   * @param onResponse - Called once with the gateway status and page-visible headers.
   * @returns The response body stream.
   */
  fetch(
    request: IncomingMessage,
    target: string,
    headers: Record<string, string | string[]>,
    onResponse: (status: number, headers: Record<string, string | string[]>) => void,
  ): AsyncIterable<Uint8Array>
}

/**
 * Answer one page request.
 * @param origin - Page origin and its bundled files.
 * @param credential - Owner session for gateway routes.
 * @param relay - Gateway transport.
 * @param request - The page's request.
 * @param response - The response to write.
 */
export async function serve(
  origin: PageOrigin,
  credential: string,
  relay: Relay,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const answer = answerRequest(origin, credential, { url: request.url ?? '/', headers: request.headers })
  if (answer.kind === 'file') {
    response.writeHead(200, { 'content-type': answer.file.contentType, 'content-length': String(answer.file.body.byteLength) })
    response.end(request.method === 'HEAD' ? undefined : answer.file.body)
    return
  }
  const body = relay.fetch(request, answer.target, answer.headers, (status, headers) => {
    response.writeHead(status, pageResponseHeaders(headers))
  })
  for await (const chunk of body) {
    if (!response.write(chunk)) await new Promise<void>(resolve => response.once('drain', () => { resolve() }))
  }
  response.end()
}
