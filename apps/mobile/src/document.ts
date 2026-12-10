/**
 * The document the shell serves the WebView.
 *
 * The page is the Host-rendered document for the owner Peer, fetched from the
 * deployment at the page URL. The shell adds only what a page served inside a
 * WebView needs before its bundle runs: the transport script, which installs
 * the Remote stream socket that crosses the native bridge. The rows the Host
 * rendered stay as they are, and the Host's readiness tail settles
 * `__DSH_BOOT_READY__` after the last row, before the client entry.
 */

/** Mount point the client entry requires. */
const ROOT_ELEMENT = '<div id="root"></div>'

/** The one script element the shell appends after the page's body content. */
const TRANSPORT_MARKER = '<script data-dsh-mobile-transport>'

/**
 * Render the app document.
 * @param html - The page document the deployment answered.
 * @param transport - The transport hook script.
 * @returns The HTML the WebView loads.
 * @throws When the document is not the built client page.
 */
export function renderDocument(html: string, transport: string): string {
  if (!html.includes(ROOT_ELEMENT)) throw new Error('apps/mobile: the deployment page has no #root mount point')
  if (!/<\/body>/i.test(html)) throw new Error('apps/mobile: the deployment page has no </body>')
  const script = `${TRANSPORT_MARKER}\n${transport.replaceAll('</script', '<\\/script')}\n</script>`
  return html.replace(/<\/body>/i, () => script)
}

/**
 * Whether a document already carries the shell's transport script.
 * @param html - The page document.
 * @returns True when {@link renderDocument} ran on it.
 */
export function hasTransport(html: string): boolean {
  return html.includes(TRANSPORT_MARKER)
}
