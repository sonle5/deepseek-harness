/** Reclaiming the delete tombstones a crash leaves behind in a JSONL root. @module */
import type { Context } from '@deepseek-ai/cordis'
import { readdir, rm } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'

/** Names `delete` gives a Session directory between the rename and its removal. */
export const TOMBSTONE_PATTERN = /^\..+\.deleting-[0-9a-f]{12}$/

/** Whether a filesystem error means absence; every non-ENOENT failure must surface. */
function isENOENT(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/**
 * Remove every delete tombstone under one JSONL root. A crash between a
 * delete's rename and removal leaves these; startup reclaims them before any
 * listing serves Sessions.
 * @param root - the backend's session root directory.
 * @returns resolution once every tombstone is removed.
 */
export async function sweepDeletedTombstones(root: string): Promise<void> {
  let projects: Dirent[]
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch (error: unknown) {
    if (isENOENT(error)) return
    throw error
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = join(root, project.name)
    for (const name of await readdir(dir)) {
      if (TOMBSTONE_PATTERN.test(name)) await rm(join(dir, name), { recursive: true, force: true })
    }
  }
}

/**
 * Reclaim delete tombstones at startup, reporting rather than failing the
 * provider: an unreadable root must not stop the app from serving listings.
 * @param ctx - plugin context used for the warning.
 * @param root - the backend's session root directory.
 * @returns resolution once the sweep settles.
 */
export async function sweepStartupTombstones(ctx: Context, root: string): Promise<void> {
  try {
    await sweepDeletedTombstones(root)
  } catch (error: unknown) {
    ctx.logger.warn(`session-persistence-jsonl: leftover delete tombstones were not removed: ${String(error)}`)
  }
}
