/**
 * The document the shell serves the WebView.
 *
 * The bundled client is the served Web application, whose page expects its
 * transport and boot injections to arrive as index injections. A shell that
 * answers the document request itself writes them into the page instead: the
 * transport script runs before the client bundle, and `apps/web`'s entry reads
 * `__DSH_TRANSPORT__` and `__DSH_BOOT_READY__` from the page it was served.
 */

/** Mount point the client entry requires. */
const ROOT_ELEMENT = '<div id="root"></div>'

/** The shell inputs the page receives in its document. */
export interface ShellBoot {
  /** Transport hook script, run before the bundle. */
  readonly transport: string
}

/**
 * Insert the shell's inputs into the built page.
 * @param indexHtml - The built `index.html`.
 * @param boot - The shell inputs.
 * @returns The HTML the WebView loads.
 * @throws When the built page lacks its mount point or `<head>`.
 */
export function renderDocument(indexHtml: string, boot: ShellBoot): string {
  if (!indexHtml.includes(ROOT_ELEMENT)) throw new Error('apps/mobile: bundled index.html has no #root mount point')
  const head = `<head>\n    <script>${pageScript(boot)}</script>`
  const rendered = indexHtml.replace(/<head(\s[^>]*)?>/i, () => head)
  if (rendered === indexHtml) throw new Error('apps/mobile: bundled index.html has no <head>')
  return rendered
}

/**
 * The page script: transport hooks and the readiness gate.
 * @param boot - The shell inputs.
 * @returns One classic script body, with `<` escaped so it cannot close the element.
 */
export function pageScript(boot: ShellBoot): string {
  return [boot.transport, 'globalThis.__DSH_BOOT_READY__ = Promise.withResolvers();'].join('\n').replaceAll('<', '\\u003c')
}
