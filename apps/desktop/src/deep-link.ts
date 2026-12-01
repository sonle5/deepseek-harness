/** Desktop application links: `<scheme>://open` and `<scheme>://thread/<session-id>`. */

/** A link the Desktop application acts on. */
export type DesktopLink =
  | { readonly kind: 'open' }
  | { readonly kind: 'thread'; readonly sessionId: string }

/** Characters every minted Session id uses; anything else cannot name a Session. */
const SESSION_ID = /^[\w.:-]{1,200}$/u

/**
 * Format the link that opens one Session.
 * @param scheme - application URL scheme without the colon.
 * @param sessionId - Session the link opens.
 * @returns `<scheme>://thread/<encoded session id>`.
 */
export function desktopThreadLink(scheme: string, sessionId: string): string {
  return `${scheme}://thread/${encodeURIComponent(sessionId)}`
}

/**
 * Read an application link.
 * @param url - URL the operating system delivered.
 * @param schemes - URL schemes this application registers, without the colon.
 * @returns the link, or undefined for any other URL, including a malformed Session id.
 */
export function parseDesktopLink(url: string, schemes: readonly string[]): DesktopLink | undefined {
  const parsed = URL.parse(url)
  if (parsed === null || !schemes.some(scheme => parsed.protocol === `${scheme}:`)
    || parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return undefined
  if (parsed.hostname === 'open') return parsed.pathname === '' || parsed.pathname === '/' ? { kind: 'open' } : undefined
  if (parsed.hostname !== 'thread') return undefined
  const segment = parsed.pathname.replace(/^\/|\/$/gu, '')
  let sessionId: string
  try {
    sessionId = decodeURIComponent(segment)
  } catch (_error) {
    // URIError: a malformed percent escape cannot name a Session.
    return undefined
  }
  return SESSION_ID.test(sessionId) ? { kind: 'thread', sessionId } : undefined
}

/**
 * Find an application link among process arguments; Windows and Linux pass the link as an argument.
 * @param argv - command line of this or a later launch.
 * @param schemes - URL schemes this application registers, without the colon.
 * @returns the last application link, or undefined.
 */
export function findDesktopLink(argv: readonly string[], schemes: readonly string[]): DesktopLink | undefined {
  let found: DesktopLink | undefined
  for (const argument of argv) {
    if (!schemes.some(scheme => argument.startsWith(`${scheme}:`))) continue
    found = parseDesktopLink(argument, schemes) ?? found
  }
  return found
}
