/**
 * The page URL the WebView loads.
 *
 * The page is the deployment prefix itself, so every route the page resolves —
 * its own files, `/api` calls, `/plugins` bundles, and the plugin asset paths
 * the rows name — arrives at the carrier beneath that prefix with the page's
 * directory already gone. The carrier asks the deployment for the page, relays
 * every other route with the credential, and answers the bundled files.
 */

/** Deployment prefix to check. */
export interface DeploymentPrefix {
  /** Deployment prefix ending in `/`. */
  readonly base: string
}

/** Page origin inputs: the deployment prefix and the bundled client. */
export interface PageInputs extends DeploymentPrefix {
  /** Deployment prefix ending in `/`. */
  readonly base: string
  /** Whether the built client contains a file at this build-relative path, such as `assets/index-abc.js`. */
  readonly hasFile: (path: string) => boolean
}

/**
 * The page URL of one deployment.
 * @param inputs - Deployment prefix.
 * @returns The URL the WebView loads.
 * @throws When the prefix is not an absolute URL ending in `/`.
 */
export function pageUrl(inputs: DeploymentPrefix): string {
  const url = new URL(inputs.base)
  if (url.origin === 'null' || !url.href.endsWith('/') || url.search !== '' || url.hash !== '') {
    throw new Error(`apps/mobile: deployment prefix must be an absolute URL ending in "/", got ${inputs.base}`)
  }
  return url.href
}

/**
 * Whether one page request names a file of the bundled client.
 * @param inputs - Deployment prefix and bundled files.
 * @param requestUrl - Page request URL, absolute or origin-form.
 * @returns The build-relative path of the bundled file, or `undefined` for a deployment route.
 */
export function bundledPath(inputs: PageInputs, requestUrl: string): string | undefined {
  const page = new URL(requestUrl, inputs.base)
  const prefix = new URL(inputs.base)
  if (page.origin !== prefix.origin || !page.pathname.startsWith(prefix.pathname)) return undefined
  const path = page.pathname.slice(prefix.pathname.length)
  if (path === '' || path.endsWith('/')) return inputs.hasFile(`${path}index.html`) ? `${path}index.html` : undefined
  return inputs.hasFile(path) ? path : undefined
}

/**
 * The page document, loaded the way the WebView's first navigation loads it.
 * @param doFetch - The platform `fetch`.
 * @param url - The page URL.
 * @param headers - Request headers the page navigation carries.
 * @returns The page HTML.
 * @throws When the deployment answers no page.
 */
export async function loadPageHtml(
  doFetch: typeof fetch,
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<string> {
  const response = await doFetch(url, { headers: { ...headers } })
  if (!response.ok) throw new Error(`apps/mobile: the deployment answered HTTP ${String(response.status)} for its page`)
  return await response.text()
}
