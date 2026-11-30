/** The product-name gate rejects upstream name forms in locale copy and admits provider and command text. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { findProductNameViolations, localeSources, skillFrontmatter, skillSources } from './verify-product-name.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const texts = (file: string, source: string): string[] => findProductNameViolations(file, source).map(violation => violation.text)

it.each([
  ['DSH', "restartNotice: 'Restart DSH to apply the change.'"],
  ['DSH', "'Erstellen Sie ein DSH-Plugin'"],
  ['DeepSeek Harness', "addressDescription: 'Sign in to DeepSeek Harness on another device.'"],
  ['Harness', "welcomeKeyDescription: 'Configure official DeepSeek models to start using Harness'"],
])('rejects %s in %s', (name, source) => {
  expect(texts('packages/client/ui-example/src/client/locales.ts', source)).toEqual([name])
})

it('admits the product name, provider names, the dsh command and DSH_* variables', () => {
  expect(texts('packages/client/ui-example/src/client/locales.ts', [
    "title: 'Nexus Superharness'",
    "description: 'Configure official DeepSeek models to start using Superharness'",
    "hint: 'Sends Session logs to DeepSeek with official DeepSeek API requests.'",
    "command: 'Run dsh plugin add, then read DSH_HOME and dsh-doc.'",
  ].join('\n'))).toEqual([])
})

it('reports every occurrence with its line', () => {
  expect(findProductNameViolations('apps/desktop/src/locale.ts', "a: 'ok'\nb: 'DSH and DSH'"))
    .toEqual([{ file: 'apps/desktop/src/locale.ts', line: 2, text: 'DSH' }, { file: 'apps/desktop/src/locale.ts', line: 2, text: 'DSH' }])
})

it('exempts only the allowlisted badge-skill metadata', () => {
  const badge = '{ "meta": { "title": "DSH" } }'
  expect(texts('packages/experimental/skill-badge/locale/en.json', badge)).toEqual([])
  expect(texts('packages/experimental/skill-badge-other/locale/en.json', badge)).toEqual(['DSH'])
})

it('discovers every locale owner form and skips tests, specs and build output', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-product-name-'))
  roots.push(root)
  const owners = [
    'apps/desktop/installer/locales/en_US.json',
    'apps/desktop/src/locale.ts',
    'packages/client/ui-a/src/client/locales.ts',
    'packages/client/ui-b/src/client/locale.ts',
    'packages/client/ui-c/src/client/guide-locales.ts',
    'packages/client/ui-d/src/client/locales/en.ts',
    'packages/client/ui-e/src/locale/en.json',
    'packages/group/plugin/locale/en.json',
  ]
  const ignored = [
    'packages/client/ui-a/src/client/View.tsx',
    'packages/client/ui-a/tests/locales.ts',
    'packages/client/ui-a/lib/locales.ts',
    'packages/client/ui-a/src/client/locales.spec.ts',
  ]
  for (const file of [...owners, ...ignored]) {
    mkdirSync(dirname(resolve(root, file)), { recursive: true })
    writeFileSync(resolve(root, file), '')
  }
  expect(localeSources(root)).toEqual([...owners].sort())
})

it('rejects the upstream name in skill frontmatter and admits it in the skill body', () => {
  const skill = [
    '---',
    'name: dsh-doc',
    'description: Use when a task needs facts about DeepSeek Harness (DSH) itself.',
    '---',
    '',
    '# Answer questions about DSH',
  ].join('\n')
  expect(findProductNameViolations('packages/preset/agent-preset/skills/dsh-doc/SKILL.md', skillFrontmatter(skill))).toEqual([
    { file: 'packages/preset/agent-preset/skills/dsh-doc/SKILL.md', line: 3, text: 'DeepSeek Harness' },
    { file: 'packages/preset/agent-preset/skills/dsh-doc/SKILL.md', line: 3, text: 'DSH' },
  ])
  expect(skillFrontmatter('# DSH without frontmatter')).toBe('')
})

it('discovers packaged skill entries and skips tests and build output', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-product-name-skills-'))
  roots.push(root)
  const owners = [
    'packages/preset/agent-preset/skills/dsh-doc/SKILL.md',
    'packages/skill/skill-office/assets/office/SKILL.md',
  ]
  const ignored = [
    'packages/preset/agent-preset/skills/dsh-doc/references/SKILL-notes.md',
    'packages/preset/agent-preset/tests/fixtures/skills/x/SKILL.md',
    'packages/preset/agent-preset/lib/skills/dsh-doc/SKILL.md',
    'packages/preset/agent-preset/src/skills/x/SKILL.md',
  ]
  for (const file of [...owners, ...ignored]) {
    mkdirSync(dirname(resolve(root, file)), { recursive: true })
    writeFileSync(resolve(root, file), '')
  }
  expect(skillSources(root)).toEqual([...owners].sort())
})
