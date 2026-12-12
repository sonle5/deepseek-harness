/**
 * The Host's boot rows for the page the shell renders.
 *
 * The bundled client is the served Web application: its page boots from the
 * index injections the Host renders for the page's own Peer — `__DSH_BOOT__`,
 * `__ModuleLoader__`, the transport, and the readiness gate. The shell serves
 * its own pinned copy of the client, so it asks the deployment for the rows
 * instead of the page: `GET api/shell/injections` answers `{ injections }` on
 * the Connection `/api` channel, for the Peer the request authenticated as.
 */

/** Gateway header carrying the owner session; the gateway checks it before its cookie. */
export const GATEWAY_CREDENTIAL_HEADER = 'x-dsh-superagent-native'

/** Endpoint on the deployment's `/api` channel that answers the page's boot rows. */
export const PEER_INJECTIONS_ROUTE = 'api/shell/injections'

/**
 * Read the page's boot rows from the deployment as the owner.
 * @param doFetch - The platform `fetch`.
 * @param url - The absolute injection endpoint URL beneath the deployment prefix.
 * @param credential - Owner session for this launch.
 * @returns The endpoint's reply body.
 * @throws When the deployment answers no table.
 */
export async function fetchInjections(doFetch: typeof fetch, url: string, credential: string): Promise<string> {
  const deployment = new URL(url)
  const response = await doFetch(url, {
    headers: { origin: deployment.origin, [GATEWAY_CREDENTIAL_HEADER]: credential },
  })
  if (!response.ok) throw new Error(`apps/mobile: the deployment answered HTTP ${String(response.status)} for its boot rows`)
  return await response.text()
}

/** One boot row, as the Host renders it. */
export type BootRow =
  | { readonly kind: 'global'; readonly name: string; readonly value: unknown }
  | { readonly kind: 'script'; readonly placement: 'head' | 'body'; readonly text: string }
  | { readonly kind: 'script-src'; readonly placement: 'head' | 'body'; readonly src: string }
  | { readonly kind: 'script-preload'; readonly src: string }
  | { readonly kind: 'style'; readonly text: string }
  | { readonly kind: 'html'; readonly placement: 'head' | 'body'; readonly html: string }

/**
 * Confirm one script row the page loads is reachable through the deployment.
 * @param doFetch - The platform `fetch`.
 * @param url - The script's absolute URL beneath the deployment prefix.
 * @param credential - Owner session for this launch.
 * @throws When the deployment would not serve the script.
 */
export async function checkScriptReachable(doFetch: typeof fetch, url: string, credential: string): Promise<void> {
  const deployment = new URL(url)
  const response = await doFetch(url, { headers: { origin: deployment.origin, [GATEWAY_CREDENTIAL_HEADER]: credential } })
  if (!response.ok) throw new Error(`apps/mobile: the deployment would not serve the script ${new URL(url).pathname} (HTTP ${String(response.status)})`)
}

/**
 * Read the `{ injections }` body of one reply.
 * @param body - The reply body.
 * @returns The rows, in table order.
 * @throws When the deployment answers no table or a row this shell cannot apply.
 */
export function readInjections(body: string): BootRow[] {
  let reply: unknown
  try {
    reply = JSON.parse(body)
  } catch {
    throw new Error('apps/mobile: the deployment answered no injection table')
  }
  const rows = typeof reply === 'object' && reply !== null ? (reply as { injections?: unknown }).injections : undefined
  if (!Array.isArray(rows)) throw new Error('apps/mobile: the deployment answered no injection table')
  for (const row of rows) assertRow(row)
  return rows as BootRow[]
}

/** Check one row is well formed before the page runs it. */
function assertRow(row: unknown): void {
  const kind = typeof row === 'object' && row !== null ? (row as { kind?: unknown }).kind : undefined
  if (kind === 'global' || kind === 'script' || kind === 'script-src' || kind === 'script-preload' || kind === 'style' || kind === 'html') return
  throw new Error(`apps/mobile: the deployment answered an unknown injection row ${JSON.stringify(kind)}`)
}
