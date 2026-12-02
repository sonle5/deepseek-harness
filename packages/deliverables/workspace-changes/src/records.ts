/**
 * Turn records: the served summary of one `workspace/changes` event with the
 * content sources of its listed files, their durable JSON files in the
 * Session's directory, the per-file comparison, and the retention sweep of
 * Session directories.
 */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Capture } from './capture.ts'
import { compareText } from './compare.ts'
import { blobText, gitWorkspace, treeBlob, type GitRunner, type GitWorkspace } from './git.ts'
import { canonicalPath } from './paths.ts'
import type { WorkspaceChangesSummary, WorkspaceFileDiff } from './types.ts'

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
 * turn was recorded, or the two sides to read and compare when asked for.
 */
export type FileSources =
  | { refusal: 'binary' | 'oversized' }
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

/** One side of a listed file as its record file stores it; a copy is named by the SHA-1 of its bytes. */
type StoredSide =
  | { kind: 'snapshot'; tree: string; path: string }
  | { kind: 'absent' }
  | { kind: 'file'; name: string; binary: boolean }

type StoredSources = { refusal: 'binary' | 'oversized' } | { before: StoredSide; after: StoredSide }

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
    z.object({ refusal: z.union(['binary', 'oversized'] as const).required() }),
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
 * @returns once the file is replaced in one step.
 * @throws when the file cannot be written.
 */
export async function writeRecord(directory: string, seq: number, record: TurnRecord): Promise<void> {
  const workspace = record.sources.flatMap(sources =>
    sources.refusal === undefined ? [sources.before, sources.after] : []).find(side => side.kind === 'snapshot')?.repository.workspace
  const stored: StoredRecord = {
    version: RECORD_VERSION,
    summary: record.summary,
    ...workspace === undefined ? {} : { repository: { root: workspace.root, gitDir: workspace.gitDir, alternate: workspace.alternate } },
    sources: record.sources.map(sources => sources.refusal === undefined
      ? { before: toStored(sources.before), after: toStored(sources.after) }
      : { refusal: sources.refusal }),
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
  return {
    summary,
    async materialize(git) {
      const { repository: location } = stored
      let repository: Repository | undefined
      if (location !== undefined) {
        if (git === null) throw new Error('git is unavailable to read the turn snapshots')
        repository = { git, workspace: gitWorkspace(location.root, location.gitDir, await canonicalPath(directory), location.alternate) }
      }
      const side = (stored: StoredSide): ContentSource => {
        switch (stored.kind) {
          case 'snapshot':
            if (repository === undefined) throw new Error('a snapshot side names no repository')
            return { kind: 'snapshot', repository, tree: stored.tree, path: stored.path }
          case 'absent': return stored
          case 'file': return { kind: 'file', file: join(directory, 'captures', stored.name), binary: stored.binary }
        }
      }
      return {
        summary,
        sources: stored.sources.map(sources => 'refusal' in sources ? sources : { before: side(sources.before), after: side(sources.after) }),
      }
    },
  }
}

/** A snapshot side larger than the byte cap. */
const OVERSIZED = Symbol('oversized')

/** One side's text, null for an absent file, or {@link OVERSIZED} for a snapshot side beyond the byte cap. */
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
