/** Per-turn workspace change summaries, the Session event announcing them, and the Host service serving them with their comparisons. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
export interface WorkspaceChangedFile {
  /** Path relative to the Session working directory, or an absolute Host path outside it. */
  path: string
  /**
   * Sort key and label: the relative path inside the working directory, a
   * `../` path for repository files above it, a `~` path under the home
   * directory, otherwise the absolute path. Always slash-separated.
   */
  display: string
  /** Lines added; zero for a binary or oversized file. */
  added: number
  /** Lines deleted; zero for a binary or oversized file. */
  deleted: number
  /** Present when git reported the file as binary, or when a captured side holds a NUL byte. */
  binary?: true
  /** Present when a captured side exceeded the plugin's `maxFileBytes`; the file is listed without counts or comparison. */
  oversized?: true
}

/** Files changed during one top-level turn, kept on the Host until the plugin's retention period expires. */
export interface WorkspaceChangesSummary {
  /** The turn whose file changes this summary describes. */
  turn: number
  /** The Session working directory `path` values are relative to, as it stood when the turn started. */
  cwd: string
  /** Changed files in `display` order, capped at the plugin's `maxFiles`. */
  files: WorkspaceChangedFile[]
  /** Complete changed-file count, including files omitted by the cap. */
  total: number
  /** Lines added over every changed file, including files omitted by the cap. */
  added: number
  /** Lines deleted over every changed file, including files omitted by the cap. */
  deleted: number
  /** Git tree ids of the turn-start and turn-end snapshots; absent when no snapshot was taken. */
  snapshot?: { before: string; after: string }
}

/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
export interface WorkspaceDiffHunk {
  /** First line of the hunk in the turn-start content, 1-based; a side without lines starts at 1 with zero lines. */
  oldStart: number
  /** Lines of the hunk taken from the turn-start content. */
  oldLines: number
  /** First line of the hunk in the turn-end content, 1-based; a side without lines starts at 1 with zero lines. */
  newStart: number
  /** Lines of the hunk taken from the turn-end content. */
  newLines: number
  /** Hunk body in order, each line prefixed with `+`, `-`, or a space. */
  lines: string[]
}

/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
export type WorkspaceFileDiff =
  | {
    kind: 'text'
    /** The listed file's `path`. */
    path: string
    /** The listed file's `display`. */
    display: string
    /** Whether the file existed at turn start. */
    before: boolean
    /** Whether the file existed at turn end. */
    after: boolean
    /** Hunks in file order; empty when both sides hold the same lines. */
    hunks: WorkspaceDiffHunk[]
    /** True when the line comparison exceeded the plugin's `diffTimeoutMs` and every line is shown as replaced. */
    coarse: boolean
  }
  /** A side git reported as binary or that holds a NUL byte; no lines are served. */
  | { kind: 'binary'; path: string; display: string }
  /** A side larger than the plugin's `maxFileBytes`; no lines are served. */
  | { kind: 'oversized'; path: string; display: string }

/** What a review may do with one listed file, index-aligned with the summary's `files`. */
export interface WorkspaceReviewFile {
  /** Whether the file lies in the repository's work tree outside its ignore rules, so staging covers it. */
  stageable: boolean
  /** Whether the repository's index holds a change to the file, or to its old path after a rename. */
  staged: boolean
  /** Whether the file's turn-start content was kept, so a revert can restore it; false for a file captured over the byte cap. */
  revertible: boolean
  /** Whether a whole-file revert of this file succeeded. */
  reverted: boolean
  /** Indexes into the comparison's hunks whose revert succeeded. */
  revertedHunks: number[]
}

/** The repository facts a review of one summary acts on. */
export type WorkspaceReviewState =
  /** The turn's directory is outside any repository, or the Host has no git; the review stays read-only. */
  | { git: false }
  | {
    git: true
    /** Whether the repository's index holds any change, which a commit would record. */
    hasStaged: boolean
    files: WorkspaceReviewFile[]
  }

/** The settled result of a revert, a stage, an unstage, or a commit. */
export type WorkspaceActionResult =
  | { ok: true; /** The short id of the new commit; present on a commit only. */ commit?: string }
  | {
    ok: false
    /**
     * `not-git` for a summary without a repository; `conflict` when the hunk's lines no longer match the file;
     * `unavailable` when the turn-start content was not kept, the hunk does not exist, or the file exceeds the byte cap;
     * `empty` when a commit has no message or nothing is staged; `failed` when git or the filesystem refused.
     */
    reason: 'not-git' | 'conflict' | 'unavailable' | 'empty' | 'failed'
    /** The refusing command's output or the filesystem error, for `failed`. */
    detail?: string
  }

/**
 * Serves the summaries and file comparisons the recorder keeps, for live Sessions and Sessions reopened after a Host
 * restart, and acts on the files of the turns those records describe, whether the running Host recorded them or read
 * them back.
 */
export interface WorkspaceChanges {
  /**
   * The summary announced by one `workspace/changes` event.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined when this Host never recorded it, its record expired, or its record file is unreadable.
   */
  summary(sessionId: SessionId, seq: number): Promise<WorkspaceChangesSummary | undefined>
  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined when this Host never recorded the summary, its record expired, or no file has that index.
   * @throws when the record file is unreadable or a content read fails.
   */
  diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>
  /**
   * Read what a review of one summary may do: whether it has a repository, and each listed file's staging and revert state.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param signal - cancels the index read.
   * @returns the state, or undefined when no record exists for it or its record file is unreadable; a turn whose
   * repository is gone reports every listed file as unavailable. A record read back after a restart reports the reverts
   * this Host performed on it, since reverts are not stored.
   * @throws when the record file is unreadable or git fails to read the repository's index.
   */
  reviewState(sessionId: SessionId, seq: number, signal: AbortSignal): Promise<WorkspaceReviewState | undefined>
  /**
   * Write turn-start content back to the work tree. Without a hunk the whole file returns to its turn-start
   * content, or is deleted when it did not exist; with a hunk only that hunk's lines are reverted in the current
   * file, which fails with `conflict` once later edits changed them. The repository's index and refs stay unchanged.
   * Actions on one Session run one at a time, after its queued snapshots.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param hunk - an index into the file's comparison hunks, or undefined for the whole file.
   * @param signal - cancels the action before it writes.
   * @returns the result, undefined when no file has that index, or `failed` when the record cannot be read.
   */
  revert(
    sessionId: SessionId, seq: number, index: number, hunk: number | undefined, signal: AbortSignal,
  ): Promise<WorkspaceActionResult | undefined>
  /**
   * Stage or unstage one listed file in the repository's own index; a rename covers its old path too.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param staged - true to stage the work-tree content, false to reset the index entry to `HEAD`.
   * @param signal - cancels the action.
   * @returns the result, undefined when no file has that index, or `failed` when the record cannot be read.
   */
  stage(sessionId: SessionId, seq: number, index: number, staged: boolean, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
  /**
   * Commit everything staged in the summary's repository with the repository's own configuration and hooks.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param message - the commit message; blank refuses with `empty`.
   * @param signal - cancels the commit.
   * @returns the result with the new commit's short id, or `failed` when the record cannot be read.
   */
  commit(sessionId: SessionId, seq: number, message: string, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * A completed top-level turn's changed files were summarized; the summary itself stays on the
     * Host and is served by `workspaceChanges.summary` for the event's sequence, also after the
     * Session is reopened. The latest event for one turn replaces earlier ones.
     */
    'workspace/changes': { turn: number }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Per-turn changed-file summaries and comparisons of live Sessions. */
    workspaceChanges: WorkspaceChanges
  }
}
