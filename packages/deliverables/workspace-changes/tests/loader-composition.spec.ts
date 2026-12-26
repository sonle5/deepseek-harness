/**
 * REAL-composition proof: the shipped YAML rows (session store, local
 * subprocess runtime, workspace-changes) boot through the vendored Loader, a
 * logged turn ends with its recorded changes, and a second composition over the
 * same harness home serves them after the first is disposed.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as WorkspaceChangesPlugin from '@deepseek-ai/dsh-workspace-changes'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { changes, endTurn, git, startTurn, toolCall } from './support.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

let root: string | undefined
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Boot the shipped rows through the Loader, with the harness home inside `directory`. */
async function compose(directory: string): Promise<Context> {
  await writeFile(join(directory, 'cordis.yml'), [
    "- name: '@deepseek-ai/dsh-session-store'",
    "- name: '@deepseek-ai/dsh-subprocess-local'",
    "- name: '@deepseek-ai/dsh-fs-local'",
    "- name: '@deepseek-ai/dsh-workspace-changes'",
    '  config:',
    `    dshHome: ${JSON.stringify(join(directory, 'home'))}`,
    '',
  ].join('\n'))
  const context = new Context()
  contexts.push(context)
  context.baseUrl = `${pathToFileURL(directory).href}/`
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-workspace-changes', WorkspaceChangesPlugin],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(directory, 'cordis.yml')).href } })
  await context.loader.await()
  await context.plugin(MemorySessionDataService)
  const unloaded = [...context.loader.entries()]
    .filter(entry => entry.fiber === undefined && !entry.disabled)
    .map(entry => entry.options.name)
  expect(unloaded).toEqual([])
  return context
}

describe('real Loader composition', () => {
  it('loads the shipped rows, records a turn’s changes, and serves them again after a restart', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-workspace-changes-loader-'))
    const cwd = join(root, 'ws')
    const context = await compose(root)

    await writeFile(join(root, 'placeholder'), '')
    await rm(cwd, { recursive: true, force: true })
    git(root, 'init', '-q', cwd)
    await writeFile(join(cwd, 'tracked.txt'), 'one\n')
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'init')
    const session = await createLiveSession(context, { id: brandString<SessionId>('composed'), meta: { cwd } })
    startTurn(session, 1)
    await context.waterfall('tools/pre-execute', { agent: { session } } as never, () => Promise.resolve(undefined as never))
    await writeFile(join(cwd, 'tracked.txt'), 'one\ntwo\n')
    toolCall(session, 1, 'bash', { command: 'x' })
    endTurn(session, 1)
    await context.waterfall('tools/pre-execute', { agent: { session } } as never, () => Promise.resolve(undefined as never))
    const [recorded, ...rest] = await changes(context, session)
    expect(rest).toEqual([])
    expect(recorded).toEqual({
      turn: 1, cwd, total: 1, added: 1, deleted: 0,
      files: [{ path: 'tracked.txt', display: 'tracked.txt', added: 1, deleted: 0 }],
      snapshot: { before: expect.stringMatching(/^[0-9a-f]+$/) as string, after: expect.stringMatching(/^[0-9a-f]+$/) as string },
    })
    const seq = session.snapshotEvents().findLast(event => event.type === 'workspace/changes')!.seq
    const signal = new AbortController().signal
    const diff = await context.workspaceChanges.diff(session.id, seq, 0, signal)
    expect(diff).toMatchObject({ kind: 'text', hunks: [{ lines: [' one', '+two'] }] })

    await contexts.shift()!.fiber.dispose()
    const restarted = await compose(root)
    expect(await restarted.workspaceChanges.summary(session.id, seq)).toEqual(recorded)
    expect(await restarted.workspaceChanges.diff(session.id, seq, 0, signal)).toEqual(diff)
  })
})
