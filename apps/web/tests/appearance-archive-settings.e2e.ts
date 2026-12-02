/**
 * The General settings rows for code font size, Reduce motion, and automatic
 * archive change the shipped Web client, archive only the idle unpinned
 * Session, and keep their values on a restarted Host that shares the home.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import yaml from 'js-yaml'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, openSettings, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/autolink-cjk-punctuation/session.v4.jsonl', import.meta.url))
const DAY_MS = 24 * 60 * 60 * 1000

/** Read the saved config of one plugin from a scaffold's user settings patch. */
async function savedConfig(scaffold: WebScaffold, id: string): Promise<Record<string, unknown> | undefined> {
  const patches = yaml.load(await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')) as
    { id: string; config?: Record<string, unknown> }[]
  return patches.find(patch => patch.id === id)?.config
}

/** Rendered state the three settings control. */
async function appearance(page: Page): Promise<{ codeSize: string; reduced: boolean }> {
  return await page.evaluate(() => ({
    codeSize: getComputedStyle(document.body).getPropertyValue('--dsh-code-font-size').trim(),
    reduced: document.documentElement.hasAttribute('data-dsh-reduced-motion'),
  }))
}

describe('web e2e: appearance and automatic archive settings', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ workspaceSettingsEditable: true })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('applies each setting, archives only the idle unpinned Session, and restores them after a restart', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-appearance-archive-settings'))
    const fixture = await readFile(FIXTURE, 'utf8')
    const idle = await seedSession(scaffold, fixture, 'auto-archive-idle', undefined, { createdAt: Date.now() - 40 * DAY_MS })
    const pinned = await seedSession(scaffold, fixture, 'auto-archive-pinned', undefined, { createdAt: Date.now() - 40 * DAY_MS })
    const recent = await seedSession(scaffold, fixture, 'auto-archive-recent')
    await scaffold.ctx.workspaceRegistry.pinSession(pinned)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    expect(await appearance(page)).toEqual({ codeSize: '11px', reduced: false })

    await openSettings(page, 'en')
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    // The code size stepper is a top-level row; the More font settings region stays collapsed.
    await dialog.getByRole('button', { name: 'Increase code font size', exact: true }).click()
    await expect.poll(() => appearance(page)).toEqual({ codeSize: '12px', reduced: false })
    const motion = dialog.getByRole('switch', { name: 'Reduce motion', exact: true })
    expect(await motion.getAttribute('aria-checked')).toBe('false')
    await motion.click()
    await expect.poll(() => appearance(page)).toEqual({ codeSize: '12px', reduced: true })
    const archiveRow = dialog.getByText('Automatically archive inactive sessions', { exact: true }).locator('../..')
    await archiveRow.getByRole('button', { name: 'Off', exact: true }).click()
    await page.getByRole('menuitem', { name: '30 days', exact: true }).click()
    await archiveRow.getByRole('button', { name: '30 days', exact: true }).waitFor()

    await expect.poll(() => scaffold.ctx.workspaceRegistry.archivedSessionIds, { timeout: 15_000 }).toEqual([idle])
    expect(scaffold.ctx.workspaceRegistry.archivedSessionIds).not.toContain(recent)
    expect(scaffold.ctx.workspaceRegistry.pinnedSessionIds).toEqual([pinned])
    expect(await savedConfig(scaffold, 'ui-theme')).toMatchObject({ codeFontSize: 12, reduceMotion: 'on' })
    expect(await savedConfig(scaffold, 'ui-workspace')).toMatchObject({ autoArchiveDays: 30 })
    await page.keyboard.press('Escape')
    expect(tripwire.pageErrors).toEqual([])

    // A restarted Host on the same home serves the saved values to a fresh origin.
    const restarted = await launchWebScaffold({ harnessHome: scaffold.harnessHome, workspaceSettingsEditable: true })
    const restartedPage = await newEnglishPage(browser)
    try {
      await restartedPage.goto(restarted.authenticatedUrl, { waitUntil: 'load' })
      await restartedPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await expect.poll(() => appearance(restartedPage)).toEqual({ codeSize: '12px', reduced: true })
      await openSettings(restartedPage, 'en')
      const restoredDialog = restartedPage.getByRole('dialog', { name: 'Settings' })
      await expect.poll(() => restoredDialog.getByRole('switch', { name: 'Reduce motion', exact: true }).getAttribute('aria-checked'))
        .toBe('true')
      await restoredDialog.getByText('Automatically archive inactive sessions', { exact: true }).locator('../..')
        .getByRole('button', { name: '30 days', exact: true }).waitFor()
    } finally {
      await restartedPage.close()
      await restarted.close()
    }
  }, 120_000)
})
