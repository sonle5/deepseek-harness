/**
 * Turn records: the served summary of one `workspace/changes` event with the
 * content sources of its listed files, their durable JSON files in the
 * Session's directory, the per-file comparison, and the retention sweep of
 * Session directories.
 */
import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { applyPatch, reversePatch } from 'diff'
import z from '@deepseek-ai/schemastery'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Capture } from './capture.ts'
import { compareText } from './compare.ts'
import { blobText, commitIndex, gitWorkspace, restoreWorkTree, stagePaths, stagedPaths, treeBlob, type GitRunner, type GitWorkspace } from './git.ts'
import { canonicalPath } from './paths.ts'
import type { WorkspaceActionResult, WorkspaceChangesSummary, WorkspaceFileDiff, WorkspaceReviewState } from './types.ts'

/** The repository enclosing the working directory and the runner that snapshots it. */
export interface Repository {
  git: GitRunner
  workspace: GitWorkspace
}

/** Where one readable side of a listed file's content lives. */
export type ContentSource =
  /** A path in a snapshot tree; absence, size, and text are read from git when asked for. */
  | { kind: 'snapshot'; repository: Repository; tree: string; path: string }
  | Exclude<Capture, { kind: 'oversized' }>

/**
 * What a listed file's comparison is served from: a refusal decided when the
 * turn was recorded, or the two sides to read and compare when asked for. A
 * binary comparison names both sides, which a revert restores; one recorded
 * before those sides were kept names none, and keeps its file read-only.
 */
export type FileSources =
  | { refusal: 'oversized' }
  | { refusal: 'binary'; before?: ContentSource; after?: ContentSource }
  | { refusal?: undefined; before: ContentSource; after: ContentSource }

/** A served summary with the content sources of its listed files, index-aligned with `summary.files`. */
export interface TurnRecord {
  summary: WorkspaceChangesSummary
  sources: FileSources[]
}

/** Bounds of one comparison. */
export interface CompareLimits {
  /** Inclusive byte cap on a snapshot blob read for a comparison. */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
}

/** Version of the record file format this package writes and reads. */
const RECORD_VERSION = 1
/** Hexadecimal characters of the SHA-256 of a Session id that name its directory. */
const SESSION_DIRECTORY_HEX = 32
const SESSION_DIRECTORY = new RegExp(`^[0-9a-f]{${SESSION_DIRECTORY_HEX}}$`)
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const CAPTURE_NAME = /^[0-9a-f]{40}$/

/** Reverts one record performed in this process, which its reviews report; reverts are not stored. */
export interface Reverts {
  /** Files whose whole-file revert succeeded. */
  files: Set<number>
  /** Hunk indexes whose revert succeeded, by file. */
  hunks: Map<number, Set<number>>
}

/** One side of a listed file as its record file stores it; a copy is named by the SHA-1 of its bytes. */
type StoredSide =
  | { kind: 'snapshot'; tree: string; path: string }
  | { kind: 'absent' }
  | { kind: 'file'; name: string; binary: boolean }

/**
 * A file whose comparison was refused. A binary comparison names the sides it kept, which a later writer records so the
 * file can be reverted; records written before that carry the refusal alone and keep their files read-only.
 */
type StoredRefusal =
  | { refusal: 'oversized' }
  | { refusal: 'binary'; before?: Extract<StoredSide, { kind: 'file' }>; after?: Extract<StoredSide, { kind: 'file' }> }

type StoredSources = StoredRefusal | { before: StoredSide; after: StoredSide }

/** The JSON a record file holds; validation keeps an absent optional object as `undefined`. */
interface StoredRecord {
  version: typeof RECORD_VERSION
  summary: Omit<WorkspaceChangesSummary, 'snapshot'> & { snapshot?: WorkspaceChangesSummary['snapshot'] | undefined }
  /** The repository the snapshot sides are read from; absent when the turn took no snapshot. */
  repository?: { root: string; gitDir: string; alternate: string } | undefined
  sources: StoredSources[]
}

const count = z.natural().required()
const objectId = z.string().pattern(OBJECT_ID).required()
const StoredSide = z.union([
  z.object({ kind: z.const('snapshot').required(), tree: objectId, path: z.string().required() }),
  z.object({ kind: z.const('absent').required() }),
  z.object({ kind: z.const('file').required(), name: z.string().pattern(CAPTURE_NAME).required(), binary: z.boolean().required() }),
])
const StoredCopy = StoredSide
const StoredRecord: z<StoredRecord> = z.object({
  version: z.const(RECORD_VERSION).required(),
  summary: z.object({
    turn: count,
    cwd: z.string().required(),
    files: z.array(z.object({
      path: z.string().required(),
      display: z.string().required(),
      added: count,
      deleted: count,
      binary: z.const(true),
      oversized: z.const(true),
    })).required(),
    total: count,
    added: count,
    deleted: count,
    // An absent optional object stays absent instead of being filled as `{}`.
    snapshot: z.union([z.const(undefined), z.object({ before: objectId, after: objectId })]),
  }).required(),
  repository: z.union([
    z.const(undefined),
    z.object({ root: z.string().required(), gitDir: z.string().required(), alternate: z.string().required() }),
  ]),
  sources: z.array(z.union([
    z.union([
      z.object({ refusal: z.const('oversized').required() }),
      z.object({ refusal: z.const('binary').required(), before: StoredCopy, after: StoredCopy }),
    ]),
    z.object({ before: StoredSide.required(), after: StoredSide.required() }),
  ])).required(),
})

/**
 * The durable directory of one Session's snapshot objects, captured copies, and record files.
 * @param root - directory holding every Session's directory.
 * @param sessionId - the recorded Session.
 * @returns a directory named by a hash of the Session id, so no id can address a path outside `root`.
 */
export function sessionDirectory(root: string, sessionId: SessionId): string {
  return join(root, createHash('sha256').update(sessionId).digest('hex').slice(0, SESSION_DIRECTORY_HEX))
}

function recordFile(directory: string, seq: number): string {
  return join(directory, 'records', `${seq}.json`)
}

function toStored(side: ContentSource): StoredSide {
  switch (side.kind) {
    case 'snapshot': return { kind: 'snapshot', tree: side.tree, path: side.path }
    case 'absent': return side
    case 'file': return { kind: 'file', name: basename(side.file), binary: side.binary }
  }
}

/**
 * Write one record next to the snapshot objects and copies its sources name.
 * @param directory - the Session's directory.
 * @param seq - sequence of the announcing event.
 * @param record - the record served for that event.
 * @param repository - the repository the turn snapshotted, or null for a turn that took no snapshot.
 * @returns once the file is replaced in one step.
 * @throws when the file cannot be written.
 */
export async function writeRecord(
  directory: string, seq: number, record: TurnRecord, repository: Repository | null,
): Promise<void> {
  const stored: StoredRecord = {
    version: RECORD_VERSION,
    summary: record.summary,
    ...repository === null ? {} : {
      repository: { root: repository.workspace.root, gitDir: repository.workspace.gitDir, alternate: repository.workspace.alternate },
    },
    sources: record.sources.map((sources): StoredSources => {
      if (sources.refusal === undefined) return { before: toStored(sources.before), after: toStored(sources.after) }
      if (sources.refusal === 'oversized' || sources.before === undefined || sources.after === undefined) {
        return { refusal: sources.refusal }
      }
      return {
        refusal: sources.refusal,
        before: toStored(sources.before) as Extract<StoredSide, { kind: 'file' }>,
        after: toStored(sources.after) as Extract<StoredSide, { kind: 'file' }>,
      }
    }),
  }
  await writeFileAtomic(recordFile(directory, seq), `${JSON.stringify(stored)}\n`, { mode: 0o600, dirMode: 0o700 })
}

/** A record read back from its file: the summary, and the sources once git is known. */
export interface LoadedRecord {
  summary: WorkspaceChangesSummary
  /**
   * The record with its sources resolved.
   * @param git - the runner that reads snapshot sides, or null when git is unavailable.
   * @returns the record.
   * @throws when a source is a snapshot side and git is unavailable.
   */
  materialize(git: GitRunner | null): Promise<TurnRecord>
  /**
   * A reviewer of the record read back from its file, which remembers the reverts it performs.
   * @param git - the runner that reads snapshot sides, or null when git is unavailable.
   * @param limits - the byte cap and comparison bound the served comparison uses.
   * @returns the reviewer, or undefined for a record that names no repository.
   * @throws when git is unavailable to address the record's repository.
   */
  reviewer(git: GitRunner | null, limits: CompareLimits): Promise<RecordReviewer | undefined>
}

/**
 * Read one record file.
 * @param directory - the Session's directory.
 * @param seq - sequence of the announcing event.
 * @returns the record, or undefined when no file exists for the sequence.
 * @throws when the file cannot be read or does not hold a valid record.
 */
export async function readRecord(directory: string, seq: number): Promise<LoadedRecord | undefined> {
  let text: string
  try {
    text = await readFile(recordFile(directory, seq), 'utf8')
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined
    throw error
  }
  const stored = StoredRecord(JSON.parse(text) as StoredRecord)
  const { snapshot, ...counts } = stored.summary
  const summary: WorkspaceChangesSummary = { ...counts, ...snapshot === undefined ? {} : { snapshot } }
  /** The repository the record's snapshot sides read from, once git is known; undefined for a turn without one. */
  const address = async (git: GitRunner | null): Promise<Repository | undefined> => {
    const { repository: location } = stored
    if (location === undefined) return undefined
    if (git === null) throw new Error('git is unavailable to read the turn snapshots')
    return { git, workspace: gitWorkspace(location.root, location.gitDir, await canonicalPath(directory), location.alternate) }
  }
  const side = (side: StoredSide, repository: Repository | undefined): ContentSource => {
    switch (side.kind) {
      case 'snapshot':
        if (repository === undefined) throw new Error('a snapshot side names no repository')
        return { kind: 'snapshot', repository, tree: side.tree, path: side.path }
      case 'absent': return side
      case 'file': return { kind: 'file', file: join(directory, 'captures', side.name), binary: side.binary }
    }
  }
  const materialize = async (git: GitRunner | null): Promise<TurnRecord> => {
    const repository = await address(git)
    return {
      summary,
      sources: stored.sources.map((sources): FileSources => {
        if (!('refusal' in sources)) return { before: side(sources.before, repository), after: side(sources.after, repository) }
        // A record written before the sides were kept carries the refusal alone, or an oversized side kept none.
        if (sources.refusal === 'oversized') return { refusal: sources.refusal }
        if (sources.before === undefined || sources.after === undefined) return { refusal: sources.refusal }
        return { refusal: sources.refusal, before: side(sources.before, repository), after: side(sources.after, repository) }
      }),
    }
  }
  /** Whether the repository a record names still exists; a removed work tree or git directory is gone. */
  const present = async (repository: Repository): Promise<boolean> => {
    for (const path of [repository.workspace.root, repository.workspace.gitDir]) {
      try {
        await stat(path)
      } catch (error: unknown) {
        if ((error as { code?: unknown }).code === 'ENOENT') return false
        throw error
      }
    }
    return true
  }
  return {
    summary,
    materialize,
    async reviewer(git, limits) {
      const repository = await address(git)
      if (repository === undefined) return undefined
      if (!await present(repository)) return undefined
      const reverts: Reverts = { files: new Set(), hunks: new Map() }
      return { record: () => reviewRecord(directory, summary, stored.sources, repository, reverts, limits) }
    },
  }
}

/** A review of one record file, created when asked so every call reports the reverts performed so far. */
export interface RecordReviewer {
  /**
   * The review.
   * @returns the review.
   */
  record(): RecordReview
}

/** What a review of one record file acts on; see `WorkspaceChanges`. */
export interface RecordReview {
  /** See `WorkspaceChanges.reviewState`. */
  reviewState(signal: AbortSignal): Promise<WorkspaceReviewState>
  /** See `WorkspaceChanges.revert`. */
  revert(index: number, hunk: number | undefined, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
  /** See `WorkspaceChanges.stage`. */
  stage(index: number, staged: boolean, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
  /** See `WorkspaceChanges.commit`. */
  commit(message: string, signal: AbortSignal): Promise<WorkspaceActionResult>
}

/** The absolute path of a listed file and the repository-relative paths its snapshots cover. */
interface StoredPath {
  absolute: string
  paths: string[]
}

/**
 * A review of one record read back from its file, acting on the repository its snapshots name. Each listed file is
 * located from the record alone: a snapshotted file at its turn-end path under the repository root, a captured one at
 * the working directory the turn started in plus the path the summary lists. Reverts write the work tree only; staging
 * and commits write the repository's own index and refs, so they persist.
 * @param directory - the Session's directory, holding the copies a captured side names.
 * @param summary - the record's summary, index-aligned with `sides`.
 * @param sides - each listed file's stored sides.
 * @param repository - the repository the record names.
 * @param reverts - the reverts this process performed on the record.
 * @param limits - the byte cap and comparison bound the served comparison uses, so a hunk reverts the hunk it showed.
 * @returns the review.
 */
export function reviewRecord(
  directory: string, summary: WorkspaceChangesSummary, sides: readonly StoredSources[], repository: Repository, reverts: Reverts,
  limits: CompareLimits,
): RecordReview {
  const workTree = (path: string): string => resolve(repository.workspace.root, path)
  /** The sides a binary refusal kept, when it kept them; a record written before then has none. */
  const kept = (entry: StoredRefusal): [StoredSide, StoredSide] | undefined =>
    entry.refusal === 'binary' && entry.before !== undefined && entry.after !== undefined ? [entry.before, entry.after] : undefined
  /** Where a listed file is now, from the record's snapshot sides or its summary path. */
  const locate = (index: number): StoredPath | undefined => {
    const entry = sides[index]
    if (entry === undefined) return undefined
    const [before, after] = 'refusal' in entry ? kept(entry) ?? [] : [entry.before, entry.after]
    const snapshots = [before, after].flatMap(side => side?.kind === 'snapshot' ? [side.path] : [])
    if (snapshots.length > 0) return { absolute: workTree(snapshots[0] as string), paths: [...new Set(snapshots)] }
    // A captured side keeps no path, so the summary's path, relative to the turn's directory, names the file.
    return { absolute: resolve(summary.cwd, summary.files[index]?.path ?? ''), paths: [] }
  }
  const copyOf = (side: StoredSide | undefined) => side?.kind === 'file' ? join(directory, 'captures', side.name) : undefined
  const text = async (side: StoredSide, signal: AbortSignal): Promise<string | null | typeof OVERSIZED> => {
    const copy = copyOf(side)
    if (copy !== undefined) return readFile(copy, { encoding: 'utf8', signal })
    /* v8 ignore next -- a comparison of two snapshot sides reads them through the row diff, not here. */
    if (side.kind !== 'snapshot') return null
    const blob = await treeBlob(repository.git, repository.workspace, side.tree, side.path, signal)
    if (blob === null) return null
    if (blob.size > limits.maxFileBytes) return OVERSIZED
    return blobText(repository.git, repository.workspace, blob.oid, limits.maxFileBytes, signal)
  }
  /** Return one listed file to its turn-start content, through git for a snapshot side and from a copy otherwise. */
  const revertFile = async (
    entry: { before: StoredSide; after: StoredSide }, location: StoredPath, signal: AbortSignal,
  ): Promise<WorkspaceActionResult> => {
    if (entry.before.kind === 'snapshot') {
      // A rename restores its old path and removes its new one.
      for (const path of location.paths.length > 0 ? location.paths : [relative(repository.workspace.root, location.absolute)]) {
        const blob = await treeBlob(repository.git, repository.workspace, entry.before.tree, path, signal)
        if (blob === null) await rm(workTree(path), { force: true })
        else await restoreWorkTree(repository.git, repository.workspace, entry.before.tree, path, signal)
      }
      return { ok: true }
    }
    // A captured side restores from its copy; a file the turn created kept none, so reverting it deletes it.
    const copy = copyOf(entry.before)
    if (copy === undefined) {
      await rm(location.absolute, { force: true })
    } else {
      await mkdir(dirname(location.absolute), { recursive: true })
      await copyFile(copy, location.absolute)
    }
    return { ok: true }
  }
  return {
    async reviewState(signal) {
      const staged = await stagedPaths(repository.git, repository.workspace, signal)
      return {
        git: true,
        hasStaged: staged.size > 0,
        files: sides.map((entry, index) => {
          const paths = locate(index)?.paths ?? []
          const sides = 'refusal' in entry ? kept(entry) : [entry.before, entry.after]
          return {
            stageable: paths.length > 0,
            staged: paths.some(path => staged.has(path)),
            // A kept turn-start side restores the file; an oversized side kept none.
            revertible: sides !== undefined,
            reverted: reverts.files.has(index),
            revertedHunks: [...reverts.hunks.get(index) ?? []],
          }
        }),
      }
    },
    async revert(index, hunk, signal) {
      const entry = sides[index]
      if (entry === undefined) return undefined
      const location = locate(index)
      if (location === undefined) return { ok: false, reason: 'unavailable' }
      let result: WorkspaceActionResult
      if ('refusal' in entry) {
        const sides = kept(entry)
        // A binary comparison serves no hunks, and one written without its sides keeps nothing to restore.
        result = hunk !== undefined || sides === undefined
          ? { ok: false, reason: 'unavailable' }
          : await revertFile({ before: sides[0], after: sides[1] }, location, signal)
      } else {
        result = hunk === undefined
          ? await revertFile(entry, location, signal)
          : await revertHunk(entry, hunk, location.absolute, text, limits, signal)
      }
      if (result.ok && hunk === undefined) reverts.files.add(index)
      else if (result.ok && hunk !== undefined) reverts.hunks.set(index, new Set(reverts.hunks.get(index)).add(hunk))
      return result
    },
    async stage(index, staged, signal) {
      const paths = locate(index)?.paths ?? []
      if (sides[index] === undefined) return undefined
      if (paths.length === 0) return { ok: false, reason: 'unavailable' }
      await stagePaths(repository.git, repository.workspace, paths, staged, signal)
      return { ok: true }
    },
    async commit(message, signal) {
      const { git: runner, workspace } = repository
      if (message.trim() === '' || (await stagedPaths(runner, workspace, signal)).size === 0) return { ok: false, reason: 'empty' }
      return { ok: true, commit: await commitIndex(runner, workspace, message, signal) }
    },
  }
}

/**
 * Apply the reverse of one comparison hunk to a file's current text.
 * @param entry - the listed file's stored sides.
 * @param hunk - an index into the comparison hunks.
 * @param file - the file's current path.
 * @param text - reads one side's text, or reports it over the byte cap.
 * @param limits - the byte cap and comparison bound the served comparison uses.
 * @param signal - cancels the reads and the write.
 * @returns the result.
 */
async function revertHunk(
  entry: Exclude<StoredSources, { refusal: 'binary' | 'oversized' }>, hunk: number, file: string,
  text: (side: StoredSide, signal: AbortSignal) => Promise<string | null | typeof OVERSIZED>,
  limits: CompareLimits, signal: AbortSignal,
): Promise<WorkspaceActionResult> {
  const [before, after] = await Promise.all([text(entry.before, signal), text(entry.after, signal)])
  if (before === OVERSIZED || after === OVERSIZED) return { ok: false, reason: 'unavailable' }
  const chosen = compareText(before, after, limits.diffTimeoutMs).hunks[hunk]
  if (chosen === undefined) return { ok: false, reason: 'unavailable' }
  let current: string
  try {
    if ((await stat(file)).size > limits.maxFileBytes) return { ok: false, reason: 'unavailable' }
    current = await readFile(file, { encoding: 'utf8', signal })
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return { ok: false, reason: 'conflict' }
    throw error
  }
  // Comparisons terminate the last line, so the patch applies to terminated text and the result keeps the file's own ending.
  const terminated = current === '' || current.endsWith('\n')
  const patch = { oldFileName: '', newFileName: '', oldHeader: undefined, newHeader: undefined, hunks: [chosen] }
  const reverted = applyPatch(terminated ? current : `${current}\n`, reversePatch(patch))
  if (reverted === false) return { ok: false, reason: 'conflict' }
  signal.throwIfAborted()
  await writeFile(file, terminated || !reverted.endsWith('\n') ? reverted : reverted.slice(0, -1))
  return { ok: true }
}

/** A snapshot side larger than the byte cap. */
const OVERSIZED = Symbol('oversized')

/**
 * One side's text.
 * @param source - a snapshot tree path, a captured copy, or an absent file.
 * @param maxFileBytes - inclusive byte cap on a snapshot blob.
 * @param signal - cancels the read.
 * @returns the text, null for an absent file, or {@link OVERSIZED} for a snapshot side beyond the byte cap.
 */
async function readSide(source: ContentSource, maxFileBytes: number, signal: AbortSignal): Promise<string | null | typeof OVERSIZED> {
  switch (source.kind) {
    case 'absent': return null
    case 'file': return readFile(source.file, { encoding: 'utf8', signal })
    case 'snapshot': {
      const { git, workspace } = source.repository
      const blob = await treeBlob(git, workspace, source.tree, source.path, signal)
      if (blob === null) return null
      if (blob.size > maxFileBytes) return OVERSIZED
      return blobText(git, workspace, blob.oid, maxFileBytes, signal)
    }
  }
}

/**
 * Compare one listed file's contents at turn start and turn end.
 * @param record - the turn's record.
 * @param index - the file's index in the summary's `files`.
 * @param limits - byte cap and comparison time bound.
 * @param signal - cancels the reads.
 * @returns the comparison, or undefined when no file has that index.
 * @throws when a read fails.
 */
export async function diffRecord(
  record: TurnRecord, index: number, limits: CompareLimits, signal: AbortSignal,
): Promise<WorkspaceFileDiff | undefined> {
  const file = record.summary.files[index]
  const sources = record.sources[index]
  if (file === undefined || sources === undefined) return undefined
  const { path, display } = file
  if (sources.refusal !== undefined) return { kind: sources.refusal, path, display }
  const [before, after] = await Promise.all([
    readSide(sources.before, limits.maxFileBytes, signal), readSide(sources.after, limits.maxFileBytes, signal),
  ])
  if (before === OVERSIZED || after === OVERSIZED) return { kind: 'oversized', path, display }
  const { hunks, coarse } = compareText(before, after, limits.diffTimeoutMs)
  return { kind: 'text', path, display, before: before !== null, after: after !== null, hunks, coarse }
}

/**
 * Remove Session directories whose last record predates a cutoff. Entries whose
 * names this package does not mint and symbolic links stay untouched.
 * @param root - directory holding every Session's directory.
 * @param cutoffMs - modification time, in epoch milliseconds, a kept directory must reach.
 * @param warn - reports a directory that could not be inspected or removed.
 * @returns once every expired directory is removed.
 */
export async function sweepSessionDirectories(
  root: string, cutoffMs: number, warn: (message: string) => void,
): Promise<void> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code !== 'ENOENT') warn(`workspace-changes: cannot read ${root}: ${String(error)}`)
    return
  }
  for (const name of names.filter(name => SESSION_DIRECTORY.test(name))) {
    const directory = join(root, name)
    try {
      const stats = await lstat(directory)
      if (!stats.isDirectory() || stats.mtimeMs >= cutoffMs) continue
      await rm(directory, { recursive: true, force: true })
    } catch (error: unknown) {
      warn(`workspace-changes: cannot remove expired ${directory}: ${String(error)}`)
    }
  }
}
