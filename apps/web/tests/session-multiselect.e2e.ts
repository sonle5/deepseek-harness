// Select several sidebar rows with Cmd- and Shift-click, archive and restore
// them together, then archive a project's chats from its menu. This flow
// makes no model calls.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

// The seed is another scenario's committed fixture, reused read-only: this
// spec needs cold Session rows, not new recorded content.
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const PROJECT = 'multiselect-project'
const IDS = ['multiselect-a', 'multiselect-b', 'multiselect-c', 'multiselect-d'] as const

describe('web e2e: sidebar multi-selection archives and restores rows together', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  const row = (id: string): Locator => page.locator(`[data-row-key="session:${id}"]`)
  const projectRow = (): Locator => page.locator('[data-row-key^="workspace:"]').filter({ hasText: PROJECT })
  const archived = (): string[] => [...scaffold.ctx.workspaceRegistry.archivedSessionIds].sort()
  const selected = async (): Promise<string[]> => {
    const out: string[] = []
    for (const id of IDS) if (await row(id).getAttribute('aria-selected') === 'true') out.push(id)
    return out
  }
  async function viewFilter(name: string): Promise<void> {
    await page.getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    const project = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, PROJECT)
    const fixture = await readFile(SEED, 'utf8')
    // Older seeds sort lower, so the rows render in IDS order.
    for (const [index, id] of IDS.entries()) {
      const sessionId = await seedSession(scaffold, fixture, id, undefined, { createdAt: Date.now() - (index + 1) * 60_000 })
      await scaffold.ctx.sessionController.rename({ sessionId, title: `Multiselect ${id.at(-1)!}` })
      await project.attachSession(sessionId)
    }
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await projectRow().waitFor({ timeout: 15_000 })
    // A collapsed project hides its rows until its header is clicked; the
    // project can still expand on its own while the sidebar settles.
    const deadline = Date.now() + 15_000
    while (await row(IDS[3]).count() === 0) {
      if (Date.now() > deadline) throw new Error(`${PROJECT} rows did not appear`)
      if (await projectRow().getAttribute('aria-expanded') === 'false') await projectRow().click()
      await page.waitForTimeout(500)
    }
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('selects with Cmd- and Shift-click, archives the selection, and restores it from Archived only', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-session-multiselect-archive'))
    await expect.poll(() => page.locator('[role="tree"][aria-multiselectable="true"]').count()).toBe(1)
    await row(IDS[0]).click({ modifiers: ['ControlOrMeta'] })
    await row(IDS[2]).click({ modifiers: ['ControlOrMeta'] })
    expect(await selected()).toEqual([IDS[0], IDS[2]])
    // Shift-click replaces the selection with the range from the last toggled row.
    await row(IDS[1]).click({ modifiers: ['Shift'] })
    await row(IDS[3]).click({ modifiers: ['Shift'] })
    expect(await selected()).toEqual([IDS[2], IDS[3]])
    await row(IDS[1]).click({ modifiers: ['ControlOrMeta'] })
    expect(await selected()).toEqual([IDS[1], IDS[2], IDS[3]])

    await row(IDS[2]).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Archive 3 sessions' }).click()
    await expect.poll(archived, { timeout: 10_000 }).toEqual([IDS[1], IDS[2], IDS[3]])
    await expect.poll(() => page.getByText('3 sessions archived', { exact: false }).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => row(IDS[3]).count(), { timeout: 10_000 }).toBe(0)
    expect(await row(IDS[0]).count()).toBe(1)

    await viewFilter('Archived only')
    await expect.poll(() => row(IDS[1]).count(), { timeout: 10_000 }).toBe(1)
    expect(await row(IDS[0]).count()).toBe(0)
    await row(IDS[1]).click({ modifiers: ['ControlOrMeta'] })
    await row(IDS[3]).click({ modifiers: ['Shift'] })
    await row(IDS[1]).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Unarchive 3 sessions' }).click()
    await expect.poll(archived, { timeout: 10_000 }).toEqual([])
    await viewFilter('Hide archived')
    await expect.poll(() => row(IDS[3]).count(), { timeout: 10_000 }).toBe(1)
  }, 120_000)

  it('archives every chat of a project from its menu', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-session-multiselect-project'))
    await projectRow().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Archive chats' }).click()
    // The project action states the count and asks before archiving.
    await page.getByRole('dialog').getByRole('button', { name: 'Archive chats', exact: true }).click()
    await expect.poll(archived, { timeout: 10_000 }).toEqual([...IDS])
    await expect.poll(() => page.getByText('4 chats archived', { exact: false }).count(), { timeout: 10_000 }).toBe(1)
    // Archive keeps every Session log.
    const stored = (await scaffold.ctx.sessionPersistence.list()).map(snapshot => snapshot.header.id)
    for (const id of IDS) expect(stored).toContain(brandString<SessionId>(id))
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 120_000)
})
