/** Static child program that copies the source checkout's `.worktreeinclude` files into a new checkout inside the process sandbox. */

/** File in the source checkout root whose gitignore-style patterns select the untracked files a new checkout receives. */
export const WORKTREE_INCLUDE_FILE = '.worktreeinclude'

/**
 * The child receives the Git executable, the source root, the destination, and the relative worktree pool as literal
 * argv. It lists the source's untracked files, ignored ones included, that match the patterns of
 * {@link WORKTREE_INCLUDE_FILE}, excluding the pool, and copies each regular file and symbolic link to the same
 * relative path. A path the checkout already holds is kept. Other file types are skipped. It prints the number of
 * entries copied, 0 without an include file.
 */
export const COPY_INCLUDED = `
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
async function main() {
  const [git, source, destination, pool] = process.argv.slice(1);
  try {
    await fs.access(path.join(source, '${WORKTREE_INCLUDE_FILE}'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    process.stdout.write('0');
    return;
  }
  const listed = execFileSync(git, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--others', '--ignored',
    '--exclude-from=${WORKTREE_INCLUDE_FILE}', '--', ':(exclude,top,literal)' + pool,
  ], { cwd: source, maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] }).toString('utf8');
  let copied = 0;
  for (const name of listed.split('\\0')) {
    if (name.length === 0) continue;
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
