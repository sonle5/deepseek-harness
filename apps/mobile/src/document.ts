/**
 * The document the shell serves the WebView.
 *
 * The app ships its own pinned copy of the Web client, and the client boots
 * from the index injections its Host renders for the page's Peer. This module
 * writes the rows into the pinned page as the Host writes them into the page it
 * serves: head rows after `<head>`, body rows after `<body>`, each group in
 * table order, and the readiness gate `__DSH_BOOT_READY__` — which `apps/web`'s
 * entry awaits — after the last body row and before the page's own scripts.
 */
import type { BootRow } from './injections.ts'

/** Mount point the client entry requires. */
const ROOT_ELEMENT = '<div id="root"></div>'

/** The script that settles the readiness gate the client entry awaits. */
const READY = 'globalThis.__DSH_BOOT_READY__ = (globalThis.__DSH_BOOT_READY__ ?? Promise.withResolvers());\nglobalThis.__DSH_BOOT_READY__.resolve();'

/** What the shell brings to the page beyond the rows. */
export interface ShellBoot {
  /** Transport hook script, which installs the Remote stream socket the page cannot open alone. */
  readonly transport: string
  /**
   * Reads one script row the page loads, so the shell can confirm the page's
   * bundle route answers it before the page runs.
   * @param src - The row's `src`, relative to the page.
   * @returns Completion when the script is reachable.
   */
  readonly checkScript?: (src: string) => Promise<void>
}

/** How one page script reaches the document. */
export type Rendered =
  /** Markup that runs synchronously where the parser reaches it. */
  | { readonly kind: 'inline'; readonly placement: 'head' | 'body'; readonly markup: string }
  /** A script the page must fetch and run before the next row. */
  | { readonly kind: 'external'; readonly placement: 'head' | 'body'; readonly src: string }
  /** A preload hint for a script the page runs later. */
  | { readonly kind: 'preload'; readonly src: string }

/**
 * Render the app document.
 *
 * Rows keep table order inside their region, as the served page keeps it: a
 * body row can read `document.body`, and the readiness gate settles only after
 * the last row of either region. The transport script runs ahead of every row.
 * @param indexHtml - The built `index.html` of the pinned client.
 * @param boot - The shell inputs.
 * @param rows - The Host's boot rows for this page.
 * @returns The HTML the WebView loads.
 * @throws When the page lacks its mount point or head, or a row needs the page to wait for a script this shell cannot run.
 */
export function renderDocument(indexHtml: string, boot: ShellBoot, rows: readonly BootRow[]): string {
  if (!indexHtml.includes(ROOT_ELEMENT)) throw new Error('apps/mobile: bundled index.html has no #root mount point')
  const rendered = rows.map(renderRow)
  const head = rendered.flatMap(entry => entry.kind === 'preload'
    ? [`<link rel="preload" as="script" href="${escapeAttribute(entry.src)}">`]
    : entry.placement === 'head' ? [entry.kind === 'inline' ? `<script>${escapeScript(entry.markup)}</script>` : external(entry.src)] : [])
  // The transport runs first, then the head rows, then the body rows and the
  // readiness gate — each script element its own, so one row's failure cannot
  // keep the gate from settling.
  const lead = [`<script>${escapeScript(boot.transport)}</script>`, ...head].join('')
  const body = [
    ...rendered.flatMap(entry => entry.kind === 'preload' || entry.placement === 'head'
      ? []
      : [entry.kind === 'inline' ? `<script>${escapeScript(entry.markup)}</script>` : external(entry.src)]),
    `<script>${READY}</script>`,
  ].join('')
  const withHead = indexHtml.replace(/<head(\s[^>]*)?>/i, open => `${open}${lead}`)
  if (withHead === indexHtml) throw new Error('apps/mobile: bundled index.html has no <head>')
  const withBody = withHead.replace(/<body(\s[^>]*)?>/i, open => `${open}${body}`)
  return withBody.endsWith('</html>') ? withBody : `${withBody}${body}`
}

/**
 * Render one row as page script.
 * @param row - One Host boot row.
 * @returns The script markup, the script to fetch, or the preload hint for the row.
 */
export function renderRow(row: BootRow): Rendered {
  switch (row.kind) {
    case 'global':
      return { kind: 'inline', placement: 'head', markup: `globalThis[${JSON.stringify(row.name)}] = ${row.value === undefined ? 'undefined' : JSON.stringify(row.value)};` }
    case 'script':
      return { kind: 'inline', placement: row.placement, markup: row.text }
    case 'style':
      return { kind: 'inline', placement: 'head', markup: `document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(row.text)} }));` }
    case 'html':
      return { kind: 'inline', placement: row.placement, markup: `document.${row.placement}.insertAdjacentHTML('beforeend', ${JSON.stringify(row.html)});` }
    case 'script-src':
      return { kind: 'external', placement: row.placement, src: row.src }
    case 'script-preload':
      return { kind: 'preload', src: row.src }
    default:
      return assertNever(row)
  }
}

/** One external script element. */
function external(src: string): string {
  return `<script src="${escapeAttribute(src)}"></script>`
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

/**
 * Escape text for a quoted HTML attribute.
 * @param value - The attribute value.
 * @returns The value safe inside double quotes.
 */
function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
