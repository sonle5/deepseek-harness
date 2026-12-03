/** Applying one comparison hunk's reverse to a file's current text. */
import { readFile, stat, writeFile } from 'node:fs/promises'
import { applyPatch, reversePatch } from 'diff'
import type { WorkspaceActionResult, WorkspaceDiffHunk } from './types.ts'

/**
 * Apply the reverse of one comparison hunk to a file's current text, keeping the file's own final-newline state.
 * @param chosen - the comparison hunk to reverse.
 * @param file - the file's current path.
 * @param maxFileBytes - inclusive byte cap on the current file.
 * @param signal - cancels the reads and the write.
 * @returns the result; `conflict` once later edits changed the hunk's lines.
 */
export async function revertHunkText(
  chosen: WorkspaceDiffHunk, file: string, maxFileBytes: number, signal: AbortSignal,
): Promise<WorkspaceActionResult> {
  let current: string
  try {
    if ((await stat(file)).size > maxFileBytes) return { ok: false, reason: 'unavailable' }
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
