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
 * Words a model prepends to its own title, each with its colon, as in `Title:`
 * or `Session title:`, matched case-insensitively.
 */
const LABEL_WORDS = ['session title:', 'title:'] as const
/** Leading Markdown list marker without stars, as in `- Title`, `+ Title`, or `1) Title`. */
const MARKDOWN_BULLET = /^(?:[-+]|\d+[.)])[ \t]+/

/** Reject an invalid public text limit. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
}

/**
 * Read the run of emphasis stars at the start of `text`, up to three.
 * @param text - the text to inspect.
 * @returns the number of leading stars.
 */
function starRun(text: string): number {
  let stars = 0
  while (stars < 3 && text[stars] === '*') stars++
  return stars
}

/**
 * Match one label word at `offset`, ignoring case.
 * @param text - the title text.
 * @param offset - where the label word may start.
 * @returns the length of the matched label word, or zero when none matches.
 */
function labelWordAt(text: string, offset: number): number {
  const candidate = text.slice(offset, offset + 20).toLowerCase()
  const word = LABEL_WORDS.find(item => candidate.startsWith(item))
  return word === undefined ? 0 : word.length
}

/**
 * Count the stars that immediately follow the colon at `offset`.
 * @param text - the title text.
 * @param offset - the index just after the colon.
 * @returns the number of consecutive stars there.
 */
function starsAfter(text: string, offset: number): number {
  let stars = 0
  while (text[offset + stars] === '*') stars++
  return stars
}

/**
 * Drop one label at the start of the text: the label word, the stars that
 * close the run opened before it, and one emphasis pair around the label
 * text. A title renders as plain text, so stars that wrap the label text are
 * dropped only when that text also closes them.
 * @param text - trimmed title text.
 * @returns the text after the label, or `undefined` when no label starts the
 *   text or the label leaves no title.
 */
function dropLabel(text: string): string | undefined {
  const opening = starRun(text)
  const word = labelWordAt(text, opening)
  if (word === 0) return undefined
  // Label words carry their colon, which a closing star run follows.
  const afterColon = opening + word
  const afterWord = text.slice(afterColon).trimStart()
  const closedBefore = opening > 0 && starsAfter(afterWord, 0) === opening
  const body = closedBefore ? afterWord.slice(opening) : afterWord
  const trailing = opening > 0 && !closedBefore && starsAtEnd(body) === opening
  const label = (trailing ? body.slice(0, body.length - opening) : body).trim()
  if (label.length === 0) return undefined
  const wrap = starRun(label)
  if (wrap === 0 || starsAtEnd(label) !== wrap) return label
  return starRunText(label, wrap)
}

/**
 * Count the stars that end `text`.
 * @param text - the text to inspect.
 * @returns the number of consecutive trailing stars.
 */
function starsAtEnd(text: string): number {
  let stars = 0
  while (stars < text.length && text[text.length - 1 - stars] === '*') stars++
  return stars
}

/**
 * Remove the star pair of `count` stars around `text`.
 * @param text - trimmed text whose first `count` and last `count` characters
 *   are stars.
 * @param count - the pair length.
 * @returns the text inside the pair, or the text itself when that body is empty.
 */
function starRunText(text: string, count: number): string {
  return text.slice(count, text.length - count).trim()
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
  for (let dropped = dropMarkup(text)?.trim(); dropped !== undefined && dropped.length > 0; dropped = dropMarkup(text)?.trim()) {
    text = dropped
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
