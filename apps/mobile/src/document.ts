/**
 * The document the shell serves the WebView.
 *
 * The bundled client is the served Web application, whose page expects the
 * Host's index injections — the transport, `__DSH_BOOT__`, and the module
 * loader facade — to be in the document before its bundle runs. A shell that
 * answers the document request itself cannot produce the Host's injection
 * table, because the Host renders it for the page's own Peer. This module
 * therefore refuses to render a document that would boot: the client would
 * either wait forever on `__DSH_BOOT_READY__` or throw on the missing boot
 * manifest, and a page that silently fails is worse than one that says why.
 */

/** The error both functions raise: this module cannot produce a page the client can boot. */
export const MISSING_INJECTIONS = 'apps/mobile: the page needs the Host index injections (__DSH_BOOT__, __ModuleLoader__), which only a Host renders'

/** Mount point the client entry requires. */
const ROOT_ELEMENT = '<div id="root"></div>'

/** What the shell brings to the page when it renders the document itself. */
export interface ShellBoot {
  /** Transport hook script, run before the bundle. */
  readonly transport: string
}

/**
 * Render the app document.
 * @param indexHtml - The built `index.html`.
 * @param boot - The shell inputs.
 * @returns The HTML the WebView loads.
 * @throws The missing-injection error: no shell can render a page the client can boot.
 */
export function renderDocument(indexHtml: string, boot: ShellBoot): string {
  if (!indexHtml.includes(ROOT_ELEMENT)) throw /* plain-error: a bundle without #root is a build defect; the launch screen reports its message */ new Error('apps/mobile: bundled index.html has no #root mount point')
  void boot.transport
  throw /* plain-error: MISSING_INJECTIONS is the documented launch failure until the adapter lands */ new Error(MISSING_INJECTIONS)
}

/**
 * The document-start script for the page.
 * @param boot - The shell inputs.
 * @returns The script that runs before the bundle.
 * @throws The missing-injection error: see {@link renderDocument}.
 */
export function pageScript(boot: ShellBoot): string {
  void boot.transport
  throw /* plain-error: pageScript cannot boot without Host injections; it reports MISSING_INJECTIONS */ new Error(MISSING_INJECTIONS)
}
