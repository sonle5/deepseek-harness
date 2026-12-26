/**
 * The page of one deployment: what the shell answers locally and how it
 * relays everything else to the gateway.
 *
 * The client resolves every route against its document base. The WebView loads
 * the bundle from the shell's HTTPS loopback carrier, and the page's document
 * base is the gateway's deployment prefix, `/gateway/native/<id>/`, so each
 * page request names the gateway route it needs. The carrier answers the
 * bundled files itself and relays the rest with the owner credential, which
 * the page never receives.
 */
/** Gateway header carrying the owner session; the gateway checks it before its cookie. */
export const GATEWAY_CREDENTIAL_HEADER = 'x-dsh-superagent-native'

/** Request headers the carrier computes rather than copies from the page. */
const DERIVED_REQUEST_HEADERS = new Set(['host', 'content-length', 'connection', 'upgrade', 'origin', GATEWAY_CREDENTIAL_HEADER])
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
 * The origin prefix of one deployment.
 * @param base - Deployment prefix ending in `/`.
 * @returns Its parsed URL.
 * @throws When the prefix does not end in `/` or is not an absolute URL.
 */
export function deploymentUrl(base: string): URL {
  if (!base.endsWith('/')) throw /* plain-error: a deployment prefix without a trailing slash is a build-input defect; the launch screen reports it */ new Error(`apps/mobile: deployment prefix must end in "/", got ${base}`)
  const url = new URL(base)
  if (url.origin === 'null') throw /* plain-error: a deployment prefix without an origin is a build-input defect; the launch screen reports it */ new Error(`apps/mobile: deployment prefix has no origin: ${base}`)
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
 * The page's `Origin` names its own loopback carrier, which the gateway
 * rejects; the relay sends the gateway origin instead. A credential header the
 * page may carry is replaced, never relayed.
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
    // HTTP field names are case-insensitive; a page that writes `Origin` or
    // `Host` must not slip a second copy past the set below.
    if (value === undefined || DERIVED_REQUEST_HEADERS.has(name.toLowerCase())) continue
    outgoing[name.toLowerCase()] = value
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
    if (value === undefined || WITHHELD_RESPONSE_HEADERS.has(name.toLowerCase())) continue
    outgoing[name] = value
  }
  return outgoing
}

/**
 * The boot inputs the shell installs in the page document.
 *
 * `apps/web` reads `__DSH_SHELL__` in place of the index injections a Host
 * writes into the served HTML; the shell settles `__DSH_BOOT_READY__` after
 * the page has run the injections, and assigns `__DSH_TRANSPORT__`.
 */
export interface ShellInputs {
  /** Document base: the deployment prefix ending in `/`. */
  readonly base: string
  /** Boot injection rows the page applies in order, as JSON. */
  readonly injections: string
  /** Transport hook script the page runs before its bundle. */
  readonly transport: string
}
