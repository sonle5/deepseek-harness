/** Title text normalization and UTF-8-safe truncation. */

/** Operating-system-command escape sequences, including unterminated tails. */
const OSC_SEQUENCE = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu
/** Control-sequence-introducer escapes such as SGR color codes. */
const CSI_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu
/** Remaining two-byte ESC control sequences. */
const ESC_SEQUENCE = /\u001B[@-_]/gu
/** Non-whitespace C0/C1 control characters. */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
/** Directional and invisible controls that can make a displayed title deceptive. */
const DIRECTIONAL_CONTROL = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu
/** Leading Markdown heading or blockquote marker, as in `## Title` or `> Title`. */
const MARKDOWN_HEADING = /^(?:#{1,6}|>)[ \t]+/
/**
 * The word a model prepends to its own title, such as `Title:` or
 * `Session title:`, case-insensitively.
 */
const LABEL_WORDS = ['session title:', 'title:'] as const
/** Emphasis wrappers a model may put around its label word, longest first. */
const LABEL_STARS = ['**', '*', ''] as const
/** Leading Markdown list marker without stars, as in `- Title`, `+ Title`, or `1) Title`. */
const MARKDOWN_BULLET = /^(?:[-+]|\d+[.)])[ \t]+/

/** Reject an invalid public text limit. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
}

/**
 * Drop one label at the start of the text, including the emphasis stars that
 * wrap the label word itself, the colon, and the space after it. Emphasis that
 * wraps the label text is dropped too, so the label's own markers cannot
 * become new ones.
 * @param text - trimmed title text.
 * @returns the text after the label, or `undefined` when no label starts it or
 *   the label leaves no title.
 */
function dropLabel(text: string): string | undefined {
  const lower = text.toLowerCase()
  for (const stars of LABEL_STARS) {
    for (const word of LABEL_WORDS) {
      const head = stars + word
      if (!lower.startsWith(head)) continue
      return unwrapEmphasis(text.slice(head.length + stars.length))
    }
  }
  return undefined
}

/**
 * Drop one emphasis pair that wraps all of `text`, as in `Title: **Bold**`.
 * @param text - the label text, including an emphasis pair around it.
 * @returns the text without that pair; text whose inner text starts with a
 *   star keeps the pair.
 */
function unwrapEmphasis(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  for (const marker of ['***', '**', '*']) {
    if (!trimmed.startsWith(marker) || !trimmed.endsWith(marker)) continue
    const inner = trimmed.slice(marker.length, trimmed.length - marker.length)
    const unmarked = inner.startsWith('*') ? '' : inner.trim()
    return unmarked.length > 0 ? unmarked : trimmed
  }
  return trimmed
}

/**
 * Drop the leading block marker or label at the start of the text.
 * @param text - trimmed title text.
 * @returns the text after one leading block marker or label, or `undefined`
 *   when none starts the text.
 */
function dropMarkup(text: string): string | undefined {
  const heading = MARKDOWN_HEADING.exec(text) ?? MARKDOWN_BULLET.exec(text)
  if (heading !== null) return text.slice(heading[0].length)
  return dropLabel(text)
}

/**
 * Drop the leading block markers and label, since a title is a label, not
 * rendered Markdown. Only leading markup is removed, so emphasis inside the
 * title text survives; markup that leaves no title is kept.
 * @param input - the title text after control removal.
 * @returns the title text without its leading markup.
 */
function stripMarkdownPrefix(input: string): string {
  let text = input
  for (let dropped = dropMarkup(text); dropped !== undefined; dropped = dropMarkup(text)) {
    const rest = dropped.trim()
    if (rest.length === 0) return input
    text = rest
  }
  return text
}

/** Remove controls and produce one trimmed, whitespace-normalized line. */
function cleanTitleText(input: string): string {
  const cleaned = input
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, '')
    .replace(ESC_SEQUENCE, '')
    .replace(CONTROL_CHARACTER, '')
    .replace(DIRECTIONAL_CONTROL, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return stripMarkdownPrefix(cleaned)
}

/**
 * Truncate a string to a UTF-8 byte budget without splitting a Unicode code point.
 * @param input - normalized title text.
 * @param maxBytes - positive UTF-8 byte budget.
 * @returns the longest leading code-point prefix within the budget.
 */
export function truncateTitleUtf8(input: string, maxBytes: number): string {
  assertPositiveInteger('maxBytes', maxBytes)
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input
  let used = 0
  let output = ''
  for (const character of input) {
    const bytes = Buffer.byteLength(character, 'utf8')
    if (used + bytes > maxBytes) break
    output += character
    used += bytes
  }
  return output
}

/**
 * Normalize one accepted session title and enforce its UTF-8 byte budget.
 * @param input - untrusted title text.
 * @param maxBytes - positive maximum encoded size.
 * @returns a terminal-safe one-line title, possibly empty after sanitization.
 */
export function normalizeSessionTitle(input: string, maxBytes: number): string {
  return truncateTitleUtf8(cleanTitleText(input), maxBytes).trimEnd()
}

/**
 * Derive the deterministic first-prompt fallback.
 * @param input - text from the first eligible human message.
 * @param maxWords - positive whitespace-delimited word cap.
 * @param maxBytes - positive UTF-8 byte cap.
 * @returns the normalized leading words within both limits.
 */
export function fallbackSessionTitle(input: string, maxWords: number, maxBytes: number): string {
  assertPositiveInteger('maxWords', maxWords)
  const words = cleanTitleText(input).split(' ').filter(Boolean).slice(0, maxWords)
  return truncateTitleUtf8(words.join(' '), maxBytes).trimEnd()
}
