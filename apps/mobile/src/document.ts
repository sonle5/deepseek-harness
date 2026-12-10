/**
 * The document the shell serves the WebView.
 *
 * The app ships its own pinned copy of the Web client, and the client boots
 * from the index injections its Host renders for the page's Peer. This module
 * applies the rows the deployment answered to the pinned page, in table order
 * and at the placement each row names, then settles `__DSH_BOOT_READY__` —
 * which `apps/web`'s entry awaits — before the client bundle runs.
 */
import type { BootRow } from './injections.ts'

/** Mount point the client entry requires. */
const ROOT_ELEMENT = '<div id="root"></div>'

/** The script that settles the readiness gate the client entry awaits. */
const READY = 'globalThis.__DSH_BOOT_READY__ = Promise.withResolvers();\nglobalThis.__DSH_BOOT_READY__.resolve();'

/** What the shell brings to the page beyond the rows. */
export interface ShellBoot {
  /** Transport hook script, which installs the Remote stream socket the page cannot open alone. */
  readonly transport: string
}

/**
 * Render the app document.
 *
 * Rows run in table order: every row is handed to the page's own bootstrap as
 * data, and the transport script runs ahead of them, so `__DSH_TRANSPORT__`
 * exists before the client entry reads it. A row that would make the page wait
 * for an external script is refused rather than reordered.
 * @param indexHtml - The built `index.html` of the pinned client.
 * @param boot - The shell inputs.
 * @param rows - The Host's boot rows for this page.
 * @returns The HTML the WebView loads.
 * @throws When the page lacks its mount point, or a row needs the document to wait for a script.
 */
export function renderDocument(indexHtml: string, boot: ShellBoot, rows: readonly BootRow[]): string {
  if (!indexHtml.includes(ROOT_ELEMENT)) throw new Error('apps/mobile: bundled index.html has no #root mount point')
  const script = [boot.transport, ...rows.map(renderRow), READY].join('\n')
  const rendered = indexHtml.replace(/<head(\s[^>]*)?>/i, open => `${open}\n<script>${escapeScript(script)}</script>`)
  if (rendered === indexHtml) throw new Error('apps/mobile: bundled index.html has no <head>')
  return rendered
}

/**
 * Render one row as page script.
 * @param row - One Host boot row.
 * @returns JavaScript statements for the row.
 * @throws When the row needs the document to wait for an external script.
 */
export function renderRow(row: BootRow): string {
  switch (row.kind) {
    case 'global':
      return `globalThis[${JSON.stringify(row.name)}] = ${row.value === undefined ? 'undefined' : JSON.stringify(row.value)};`
    case 'script':
      return row.text
    case 'style':
      return `document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(row.text)} }));`
    case 'html':
      return `document.${row.placement}.insertAdjacentHTML('beforeend', ${JSON.stringify(row.html)});`
    case 'script-src':
    case 'script-preload':
      // The row table is applied before the client bundle, and a script the
      // page must wait for cannot run in that window; reaching one is a boot
      // order the shell does not support.
      throw new Error(`apps/mobile: injection row ${row.kind} ${row.src} cannot run before the client bundle`)
    default:
      return assertNever(row)
  }
}

/** Refuse a row kind this module does not render. */
function assertNever(row: never): never {
  throw new Error(`apps/mobile: unknown injection row ${JSON.stringify(row)}`)
}

/**
 * Keep a row's text from closing the script element early.
 * @param script - The page script.
 * @returns The script with every closing tag sequence escaped.
 */
function escapeScript(script: string): string {
  return script.replace(/<\/(script)/gi, '<\\/$1')
}
