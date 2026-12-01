/** Validate workspace-change records that cross the Host routes and address their summary, comparison, and native-open actions. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  WorkspaceActionResult, WorkspaceChangedFile, WorkspaceChangesSummary, WorkspaceDiffHunk, WorkspaceFileDiff, WorkspaceReviewFile,
  WorkspaceReviewState,
} from '@deepseek-ai/dsh-workspace-changes/types'

/** Authenticated GET route serving one announced change summary while its Session lives. */
export const CHANGED_FILES_PATH = '/api/changes.summary'

/** Authenticated GET route serving one listed file's turn-start and turn-end comparison while its Session lives. */
export const CHANGES_DIFF_PATH = '/api/changes.diff'

/** Authenticated POST route for opening a changed file on the Host desktop. */
export const CHANGES_OPEN_PATH = '/api/changes.open'

/** Authenticated GET route serving what a review of one summary may do in its repository. */
export const CHANGES_REVIEW_PATH = '/api/changes.review'

/** Authenticated POST route reverting a changed file, or one hunk of it, to its turn-start content. */
export const CHANGES_REVERT_PATH = '/api/changes.revert'

/** Authenticated POST route staging or unstaging a changed file in its repository's index. */
export const CHANGES_STAGE_PATH = '/api/changes.stage'

/** Authenticated POST route committing a summary's repository index; the JSON body carries `message`. */
export const CHANGES_COMMIT_PATH = '/api/changes.commit'

/**
 * Browser-relative form of {@link CHANGED_FILES_PATH}; see
 * .agents/notes/implemented/architecture/2026-09-14-web-document-relative-app-routes.md.
 */
export const CHANGED_FILES_ROUTE = CHANGED_FILES_PATH.slice(1)

/** Browser-relative form of {@link CHANGES_DIFF_PATH}. */
export const CHANGES_DIFF_ROUTE = CHANGES_DIFF_PATH.slice(1)

/** Browser-relative form of {@link CHANGES_OPEN_PATH}. */
export const CHANGES_OPEN_ROUTE = CHANGES_OPEN_PATH.slice(1)

/** Browser-relative form of {@link CHANGES_REVIEW_PATH}. */
export const CHANGES_REVIEW_ROUTE = CHANGES_REVIEW_PATH.slice(1)

/** Browser-relative form of {@link CHANGES_REVERT_PATH}. */
export const CHANGES_REVERT_ROUTE = CHANGES_REVERT_PATH.slice(1)

/** Browser-relative form of {@link CHANGES_STAGE_PATH}. */
export const CHANGES_STAGE_ROUTE = CHANGES_STAGE_PATH.slice(1)

/** Browser-relative form of {@link CHANGES_COMMIT_PATH}. */
export const CHANGES_COMMIT_ROUTE = CHANGES_COMMIT_PATH.slice(1)

/** Resource-address prefix of a turn's review tab in the right Sidebar. */
export const CHANGES_REVIEW_ADDRESS = 'dsh-resource://changes-review/session/'

/**
 * The summary fields the route serves; the Host keeps the snapshot ids to itself. `cwd` is the directory the
 * turn started in, which the listed paths are relative to; the Session may work elsewhere by the time it is read.
 */
export type ChangesSummary = Pick<WorkspaceChangesSummary, 'turn' | 'cwd' | 'files' | 'total' | 'added' | 'deleted'>

/** The comparison the route serves, as the Host computed it. */
export type ChangesDiff = WorkspaceFileDiff

/** What the review route serves, as the Host read it. */
export type ChangesReviewState = WorkspaceReviewState

/** What the revert, stage, and commit routes answer with. */
export type ChangesActionResult = WorkspaceActionResult

/** Coordinates of one turn's review: the viewed Session, the announcing event, and the turn it summarized. */
export interface ChangesReviewCoordinates {
  sessionId: SessionId
  seq: number
  /** The summarized turn, carried for the tab title. */
  turn: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate one changed-file record read from the summary route.
 * @param value - decoded JSON.
 * @returns whether the record carries a path, a display path, and line counts.
 */
export function isChangedFile(value: unknown): value is WorkspaceChangedFile {
  if (!isRecord(value)) return false
  const { path, display, added, deleted, binary, oversized } = value
  return typeof path === 'string' && path.length > 0 && typeof display === 'string' && display.length > 0
    && Number.isSafeInteger(added) && Number.isSafeInteger(deleted)
    && (binary === undefined || binary === true) && (oversized === undefined || oversized === true)
}

/**
 * Validate a summary read from the summary route.
 * @param value - decoded JSON.
 * @returns whether the value identifies a turn, its directory, a complete file list, the total count, and the line totals.
 */
export function isChangesSummary(value: unknown): value is ChangesSummary {
  if (!isRecord(value)) return false
  const { turn, cwd, files, total, added, deleted } = value
  return Number.isSafeInteger(turn) && (turn as number) >= 1 && typeof cwd === 'string' && Number.isSafeInteger(total)
    && Number.isSafeInteger(added) && Number.isSafeInteger(deleted)
    && Array.isArray(files) && files.every(isChangedFile)
}

function isHunk(value: unknown): value is WorkspaceDiffHunk {
  if (!isRecord(value)) return false
  const { oldStart, oldLines, newStart, newLines, lines } = value
  return [oldStart, oldLines, newStart, newLines].every(field => Number.isSafeInteger(field) && (field as number) >= 0)
    && Array.isArray(lines) && lines.every(line => typeof line === 'string' && /^[+ -]/.test(line))
}

/**
 * Validate a comparison read from the comparison route.
 * @param value - decoded JSON.
 * @returns whether the value is a text comparison with well-formed hunks, or a binary or oversized refusal.
 */
export function isChangesDiff(value: unknown): value is ChangesDiff {
  if (!isRecord(value)) return false
  const { kind, path, display } = value
  if (typeof path !== 'string' || path.length === 0 || typeof display !== 'string' || display.length === 0) return false
  if (kind === 'binary' || kind === 'oversized') return true
  if (kind !== 'text') return false
  const { before, after, hunks, coarse } = value
  return typeof before === 'boolean' && typeof after === 'boolean' && typeof coarse === 'boolean'
    && Array.isArray(hunks) && hunks.every(isHunk)
}

function isReviewFile(value: unknown): value is WorkspaceReviewFile {
  if (!isRecord(value)) return false
  const { stageable, staged, revertible, reverted, revertedHunks } = value
  return [stageable, staged, revertible, reverted].every(field => typeof field === 'boolean')
    && Array.isArray(revertedHunks) && revertedHunks.every(hunk => Number.isSafeInteger(hunk) && (hunk as number) >= 0)
}

/**
 * Validate a review state read from the review route.
 * @param value - decoded JSON.
 * @returns whether the value marks a summary without a repository, or carries the index facts and each file's review state.
 */
export function isChangesReviewState(value: unknown): value is ChangesReviewState {
  if (!isRecord(value)) return false
  if (value.git === false) return true
  return value.git === true && typeof value.hasStaged === 'boolean' && Array.isArray(value.files) && value.files.every(isReviewFile)
}

const ACTION_FAILURES: ReadonlySet<unknown> = new Set(['not-git', 'conflict', 'unavailable', 'empty', 'failed'])

/**
 * Validate an action result read from the revert, stage, or commit route.
 * @param value - decoded JSON.
 * @returns whether the value is a success, with an optional commit id, or a known refusal with an optional detail.
 */
export function isChangesActionResult(value: unknown): value is ChangesActionResult {
  if (!isRecord(value)) return false
  if (value.ok === true) return value.commit === undefined || typeof value.commit === 'string'
  return value.ok === false && ACTION_FAILURES.has(value.reason) && (value.detail === undefined || typeof value.detail === 'string')
}

/**
 * Validate the `workspace/changes` event data read from a Session log.
 * @param value - decoded durable event data.
 * @returns whether the event names a turn.
 */
export function isChangesEvent(value: unknown): value is { turn: number } {
  return isRecord(value) && Number.isSafeInteger(value.turn) && (value.turn as number) >= 1
}

/**
 * Build authenticated coordinates for the summary one `workspace/changes` event announced.
 * @param sessionId - owning Session.
 * @param seq - event sequence.
 * @returns document-relative summary route.
 */
export function changesSummaryUrl(sessionId: SessionId, seq: number): string {
  return `${CHANGED_FILES_ROUTE}?${new URLSearchParams({ sessionId, seq: String(seq) })}`
}

/**
 * Build authenticated coordinates for one listed file's comparison.
 * @param sessionId - owning Session.
 * @param seq - workspace/changes event sequence.
 * @param index - original index in the summary's files array.
 * @returns document-relative comparison route.
 */
export function changesDiffUrl(sessionId: SessionId, seq: number, index: number): string {
  return `${CHANGES_DIFF_ROUTE}?${new URLSearchParams({ sessionId, seq: String(seq), index: String(index) })}`
}

/**
 * Build authenticated coordinates for a changed file's native open.
 * @param sessionId - owning Session.
 * @param seq - workspace/changes event sequence.
 * @param index - original index in the summary's files array.
 * @returns document-relative action route.
 */
export function changedFileUrl(sessionId: SessionId, seq: number, index: number): string {
  return `${CHANGES_OPEN_ROUTE}?${new URLSearchParams({ sessionId, seq: String(seq), index: String(index) })}`
}

/**
 * Build authenticated coordinates for the review state of one summary.
 * @param sessionId - owning Session.
 * @param seq - workspace/changes event sequence.
 * @returns document-relative review route.
 */
export function changesReviewUrl(sessionId: SessionId, seq: number): string {
  return `${CHANGES_REVIEW_ROUTE}?${new URLSearchParams({ sessionId, seq: String(seq) })}`
}

/**
 * Build authenticated coordinates for reverting a changed file or one of its hunks.
 * @param sessionId - owning Session.
 * @param seq - workspace/changes event sequence.
 * @param index - original index in the summary's files array.
 * @param hunk - index into the file's comparison hunks, or undefined for the whole file.
 * @returns document-relative action route.
 */
export function changesRevertUrl(sessionId: SessionId, seq: number, index: number, hunk?: number): string {
  const query = new URLSearchParams({ sessionId, seq: String(seq), index: String(index) })
  if (hunk !== undefined) query.set('hunk', String(hunk))
  return `${CHANGES_REVERT_ROUTE}?${query}`
}

/**
 * Build authenticated coordinates for staging or unstaging a changed file.
 * @param sessionId - owning Session.
 * @param seq - workspace/changes event sequence.
 * @param index - original index in the summary's files array.
 * @param staged - true to stage, false to unstage.
 * @returns document-relative action route.
 */
export function changesStageUrl(sessionId: SessionId, seq: number, index: number, staged: boolean): string {
  return `${CHANGES_STAGE_ROUTE}?${new URLSearchParams({ sessionId, seq: String(seq), index: String(index), staged: staged ? '1' : '0' })}`
}

/**
 * Build authenticated coordinates for committing a summary's repository index.
 * @param sessionId - owning Session.
 * @param seq - workspace/changes event sequence.
 * @returns document-relative action route.
 */
export function changesCommitUrl(sessionId: SessionId, seq: number): string {
  return `${CHANGES_COMMIT_ROUTE}?${new URLSearchParams({ sessionId, seq: String(seq) })}`
}

/**
 * The right-Sidebar address of one turn's review. The Session and the event
 * sequence identify the content; the turn rides along for the tab title.
 * @param coordinates - viewed Session, announcing event, and turn.
 * @returns a `dsh-resource://changes-review/session/…` address.
 */
export function changesReviewAddress(coordinates: ChangesReviewCoordinates): string {
  const { sessionId, seq, turn } = coordinates
  return `${CHANGES_REVIEW_ADDRESS}${encodeURIComponent(sessionId)}/${seq}/${turn}`
}

/**
 * Read the coordinates back out of a review address.
 * @param address - a resource address.
 * @returns the coordinates, or undefined for any other address.
 */
export function parseChangesReviewAddress(address: string): ChangesReviewCoordinates | undefined {
  if (!address.startsWith(CHANGES_REVIEW_ADDRESS)) return undefined
  const parts = address.slice(CHANGES_REVIEW_ADDRESS.length).split('/')
  if (parts.length !== 3) return undefined
  const [sessionId, seq, turn] = parts as [string, string, string]
  if (sessionId === '' || !/^\d+$/.test(seq) || !/^[1-9]\d*$/.test(turn)) return undefined
  try {
    return { sessionId: decodeURIComponent(sessionId) as SessionId, seq: Number(seq), turn: Number(turn) }
  } catch {
    // A malformed percent sequence is not an address this package minted.
    return undefined
  }
}
