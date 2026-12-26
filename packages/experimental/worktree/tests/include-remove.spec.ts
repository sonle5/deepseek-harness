import { existsSync } from 'node:fs'
import { mkdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { contents, git, harness, repository, testAgent } from './harness.ts'

let ctx: Context | undefined
const roots: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function repo(): Promise<string> {
  const root = await repository()
  roots.push(root)
  return root
}

describe('copying .worktreeinclude files into a new worktree', () => {
  it('copies the untracked files the patterns select, ignored or not, and leaves the rest and the pool behind', async () => {
    const root = await repo()
    await writeFile(join(root, '.gitignore'), '.env*\nnode_modules/\n')
    await writeFile(join(root, '.worktreeinclude'), '# local secrets\n.env*\nconfig/local.json\n')
    await git(root, 'add', '.gitignore', '.worktreeinclude')
    await git(root, 'commit', '-m', 'ignore')
    await mkdir(join(root, 'config'))
    await mkdir(join(root, 'node_modules/pkg'), { recursive: true })
    await writeFile(join(root, '.env'), 'SECRET=1\n')
    await writeFile(join(root, '.env.local'), 'LOCAL=1\n')
    await writeFile(join(root, 'config/local.json'), '{}\n')
    await writeFile(join(root, 'node_modules/pkg/index.js'), 'module.exports = 1\n')
    await writeFile(join(root, 'scratch.txt'), 'not listed\n')
    await symlink('.env', join(root, '.env.link'))
    ctx = await harness(root)
    const first = await testAgent(ctx, root, 'first')

    const result = await ctx.worktrees.create(first, { name: 'with-env' })

    expect(await contents(join(result.path, '.env'))).toBe('SECRET=1\n')
    expect(await contents(join(result.path, '.env.local'))).toBe('LOCAL=1\n')
    expect(await contents(join(result.path, 'config/local.json'))).toBe('{}\n')
    expect(await readlink(join(result.path, '.env.link'))).toBe('.env')
    expect(existsSync(join(result.path, 'node_modules'))).toBe(false)
    expect(existsSync(join(result.path, 'scratch.txt'))).toBe(false)

    // A second worktree from the source copies nothing out of the first one inside the pool.
    await writeFile(join(result.path, '.env.pool'), 'POOL=1\n')
    const second = await testAgent(ctx, root, 'second')
    const next = await ctx.worktrees.create(second, { name: 'second' })
    expect(existsSync(join(next.path, '.agents'))).toBe(false)
    expect(await contents(join(next.path, '.env'))).toBe('SECRET=1\n')
  })

  it('keeps a tracked file the patterns also match, and copies nothing without an include file', async () => {
    const root = await repo()
    await writeFile(join(root, '.worktreeinclude'), 'tracked.txt\n')
    await writeFile(join(root, 'tracked.txt'), 'edited\n')
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)

    const result = await ctx.worktrees.create(agent, { name: 'tracked' })
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('initial\n')
    expect(existsSync(join(result.path, '.worktreeinclude'))).toBe(false)

    await rm(join(root, '.worktreeinclude'))
    await writeFile(join(root, '.env'), 'SECRET=1\n')
    const other = await testAgent(ctx, root, 'other')
    const plain = await ctx.worktrees.create(other, { name: 'plain' })
    expect(existsSync(join(plain.path, '.env'))).toBe(false)
  })
})

describe('removing the worktree a Session created', () => {
  it('returns the Session to the source checkout, removes the checkout, and keeps the branch', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'done' })
    await mkdir(join(created.path, 'nested'))
    await ctx.workingDirectory.set(agent, join(created.path, 'nested'))
    await writeFile(join(created.path, 'nested', '.keep'), '')
    await git(created.path, 'add', 'nested/.keep')
    await git(created.path, 'commit', '-m', 'work')

    await expect(ctx.worktrees.remove(agent)).resolves.toEqual(created)

    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(existsSync(created.path)).toBe(false)
    expect(await git(root, 'worktree', 'list', '--porcelain')).not.toContain(created.path)
    expect(await git(root, 'log', '-1', '--format=%s', 'done')).toBe('work')
  })

  it('removes the innermost of two created worktrees that contain the working directory', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const outer = await ctx.worktrees.create(agent, { name: 'outer' })
    const inner = await ctx.worktrees.create(agent, { name: 'inner' })
    expect(inner.path.startsWith(`${outer.path}${sep}`)).toBe(true)

    await expect(ctx.worktrees.remove(agent)).resolves.toEqual(inner)
    expect(ctx.workingDirectory.get(agent.session)).toBe(outer.path)
    expect(existsSync(inner.path)).toBe(false)

    await expect(ctx.worktrees.remove(agent)).resolves.toEqual(outer)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
  })

  it('keeps a checkout with uncommitted changes unless forced', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'dirty' })
    await writeFile(join(created.path, 'untracked.txt'), 'draft\n')

    await expect(ctx.worktrees.remove(agent)).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' })
    expect(ctx.workingDirectory.get(agent.session)).toBe(created.path)
    expect(await contents(join(created.path, 'untracked.txt'))).toBe('draft\n')

    await expect(ctx.worktrees.remove(agent, { force: true })).resolves.toEqual(created)
    expect(existsSync(created.path)).toBe(false)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
  })

  it('counts an edited or new ignored file that .worktreeinclude selects as uncommitted, but not an unchanged copy', async () => {
    const root = await repo()
    await writeFile(join(root, '.gitignore'), '.env*\nbuild/\n')
    await writeFile(join(root, '.worktreeinclude'), '.env*\n')
    await git(root, 'add', '.gitignore', '.worktreeinclude')
    await git(root, 'commit', '-m', 'ignore')
    await writeFile(join(root, '.env'), 'SECRET=1\n')
    await symlink('.env', join(root, '.env.link'))
    ctx = await harness(root)
    const clean = await testAgent(ctx, root, 'clean')
    const copied = await ctx.worktrees.create(clean, { name: 'copied' })
    // Ignored output the include patterns do not select is not counted.
    await mkdir(join(copied.path, 'build'))
    await writeFile(join(copied.path, 'build/out.js'), '1\n')
    await expect(ctx.worktrees.remove(clean)).resolves.toEqual(copied)

    const edited = await testAgent(ctx, root, 'edited')
    const changed = await ctx.worktrees.create(edited, { name: 'edited' })
    await writeFile(join(changed.path, '.env'), 'SECRET=2\n')
    await expect(ctx.worktrees.remove(edited)).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' })
    expect(await contents(join(changed.path, '.env'))).toBe('SECRET=2\n')

    const added = await testAgent(ctx, root, 'added')
    const fresh = await ctx.worktrees.create(added, { name: 'added' })
    await writeFile(join(fresh.path, '.env.local'), 'LOCAL=1\n')
    await expect(ctx.worktrees.remove(added)).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' })

    const relinked = await testAgent(ctx, root, 'relinked')
    const linked = await ctx.worktrees.create(relinked, { name: 'relinked' })
    await rm(join(linked.path, '.env.link'))
    await symlink('.env.other', join(linked.path, '.env.link'))
    await expect(ctx.worktrees.remove(relinked)).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' })
    await rm(join(linked.path, '.env.link'))
    await writeFile(join(linked.path, '.env.link'), 'SECRET=1\n')
    await expect(ctx.worktrees.remove(relinked)).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' })
    await expect(ctx.worktrees.remove(relinked, { force: true })).resolves.toEqual(linked)
  })

  it('refuses outside a created worktree and for a locked checkout, and forgets a directory already deleted', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    await expect(ctx.worktrees.remove(agent)).rejects.toMatchObject({ code: 'WORKTREE_NOT_ENTERED' })

    const locked = await ctx.worktrees.create(agent, { name: 'locked' })
    await git(root, 'worktree', 'lock', locked.path)
    await expect(ctx.worktrees.remove(agent)).rejects.toMatchObject({ code: 'WORKTREE_LOCKED' })
    expect(ctx.workingDirectory.get(agent.session)).toBe(locked.path)
    await git(root, 'worktree', 'unlock', locked.path)

    const other = await testAgent(ctx, root, 'gone')
    const gone = await ctx.worktrees.create(other, { name: 'gone' })
    await rm(gone.path, { recursive: true, force: true })
    await git(root, 'worktree', 'prune')
    await expect(ctx.worktrees.remove(other)).rejects.toThrow()
    expect(await git(root, 'rev-parse', '--verify', 'gone')).toBe(gone.baseCommit)
  })

  it('rejects a removal cancelled before it starts and every removal after disposal', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'kept' })
    const controller = new AbortController()
    controller.abort(new Error('caller stopped'))
    await expect(ctx.worktrees.remove(agent, {}, controller.signal)).rejects.toThrow('caller stopped')
    const service = ctx.worktrees
    await ctx.fiber.dispose()
    ctx = undefined
    await expect(service.remove(agent)).rejects.toMatchObject({ code: 'WORKTREE_UNAVAILABLE' })
    expect(existsSync(created.path)).toBe(true)
  })
})
