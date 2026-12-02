/** Static child program that copies the source checkout's `.worktreeinclude` files into a new checkout inside the process sandbox. */

/** File in the source checkout root whose gitignore-style patterns select the untracked files a new checkout receives. */
export const WORKTREE_INCLUDE_FILE = '.worktreeinclude'

/**
 * Module prelude of both child programs: imports, and `listIncluded(git, cwd, source, pool)`, which resolves to the
 * untracked paths of `cwd`, ignored ones included, that match the patterns of the source checkout's
 * {@link WORKTREE_INCLUDE_FILE}, excluding the pool, or to null when the source has no include file.
 */
const LIST_INCLUDED = `
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
async function listIncluded(git, cwd, source, pool) {
  const include = path.join(source, '${WORKTREE_INCLUDE_FILE}');
  try {
    await fs.access(include);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
  const listed = execFileSync(git, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--others', '--ignored',
    '--exclude-from=' + include, '--', ':(exclude,top,literal)' + pool,
  ], { cwd, maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] }).toString('utf8');
  return listed.split('\\0').filter(name => name.length > 0);
}
`

/**
 * The child receives the Git executable, the source root, the destination, and the relative worktree pool as literal
 * argv. It lists the source's untracked files, ignored ones included, that match the patterns of
 * {@link WORKTREE_INCLUDE_FILE}, excluding the pool, and copies each regular file and symbolic link to the same
 * relative path. A path the checkout already holds is kept. Other file types are skipped. It prints the number of
 * entries copied, 0 without an include file.
 */
export const COPY_INCLUDED = `${LIST_INCLUDED}
async function main() {
  const [git, source, destination, pool] = process.argv.slice(1);
  const listed = await listIncluded(git, source, source, pool);
  let copied = 0;
  for (const name of listed ?? []) {
    const from = path.join(source, name);
    const to = path.join(destination, name);
    const stat = await fs.lstat(from);
    if (!stat.isFile() && !stat.isSymbolicLink()) continue;
    await fs.mkdir(path.dirname(to), { recursive: true });
    try {
      if (stat.isSymbolicLink()) await fs.symlink(await fs.readlink(from), to);
      else await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
      copied++;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  process.stdout.write(String(copied));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
`

/**
 * The child receives the Git executable, the source root, the checkout, and the relative worktree pool as literal
 * argv. It lists the checkout's untracked files, ignored ones included, that the source's {@link WORKTREE_INCLUDE_FILE}
 * patterns select, excluding the pool, and prints 1 when a regular file or symbolic link among them differs from the
 * source's entry at the same relative path or the source lacks it, else 0. Other file types are skipped.
 * `git status` omits ignored files, so this finds edits to copies that `git worktree remove` would discard.
 */
export const INCLUDED_CHANGED = `${LIST_INCLUDED}
async function same(from, to) {
  const [left, right] = await Promise.all([fs.lstat(from), fs.lstat(to).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  })]);
  if (right === null) return false;
  if (left.isSymbolicLink()) return right.isSymbolicLink() && await fs.readlink(from) === await fs.readlink(to);
  if (!left.isFile()) return true;
  if (!right.isFile() || left.size !== right.size) return false;
  const [a, b] = await Promise.all([fs.readFile(from), fs.readFile(to)]);
  return a.equals(b);
}
async function main() {
  const [git, source, checkout, pool] = process.argv.slice(1);
  const listed = await listIncluded(git, checkout, source, pool);
  for (const name of listed ?? []) {
    if (!await same(path.join(checkout, name), path.join(source, name))) {
      process.stdout.write('1');
      return;
    }
  }
  process.stdout.write('0');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
`
