// Temporary evidence capture for Issue 104: drives the packaged app's renderer over CDP.
// Usage: node capture.mjs <label> <outDir>. The app listens on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const [label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const log = (line) => { console.log(`[${label}] ${line}`) }

async function connect() {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
      for (let wait = 0; wait < 60; wait++) {
        const page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith('dsh-app://app'))
        if (page !== undefined) return { browser, page }
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
      throw new Error('no matching page')
    } catch (error) {
      log(`connect attempt ${attempt}: ${error.message}`)
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  }
  throw new Error('renderer never became reachable')
}

async function shot(page, name) {
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(out, `${name}.png`) })
  log(`captured ${name}`)
}

const { browser, page } = await connect()
const steps = []
try {
  await page.emulateMedia({ colorScheme: 'light' })
  const trigger = page.getByRole('button', { name: 'Account menu', exact: true, includeHidden: true })
  await trigger.waitFor({ state: 'attached', timeout: 240_000 })
  if (!await trigger.isVisible()) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
  await shot(page, '00-app')
  // Account menu entry.
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.waitFor({ timeout: 30_000 })
  await shot(page, '01-settings-general')
  steps.push(`settings box: ${JSON.stringify(await dialog.boundingBox())} viewport: ${JSON.stringify(page.viewportSize() ?? await page.evaluate(() => [innerWidth, innerHeight]))}`)
  // Plugins entry: before, it leaves Settings; after, it renders inside Settings.
  await dialog.getByRole('button', { name: 'Plugins', exact: true }).click()
  await page.waitForTimeout(3000)
  steps.push(`after Plugins click, settings open: ${await dialog.count() > 0}`)
  await shot(page, '02-plugins-entry')
  if (await dialog.count() > 0) {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    steps.push('Escape closed Settings')
    await shot(page, '03-after-escape')
  }
  // Cmd+, is a native menu accelerator, so send a real keystroke through System Events to the frontmost app.
  try {
    execFileSync('osascript', ['-e', `tell application "${process.env.DSH_APP_PROCESS}" to activate`, '-e', 'delay 1',
      '-e', 'tell application "System Events" to keystroke "," using command down'], { stdio: 'pipe' })
  } catch (error) { steps.push(`osascript keystroke failed: ${String(error.stderr ?? error.message).trim()}`) }
  await dialog.waitFor({ timeout: 10_000 }).then(() => steps.push('Cmd+, (native keystroke) opened Settings'), () => steps.push('Cmd+, (native keystroke) did not open Settings'))
  await shot(page, '04-cmd-comma')
  // Settings over the sidebar Plugins panel: Add plugin opens one dialog.
  try {
  if (await dialog.count() > 0) await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
  await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
  await page.locator('[data-plugin-panel]').first().waitFor({ timeout: 30_000 })
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await dialog.waitFor({ timeout: 30_000 })
  await dialog.getByRole('button', { name: 'Plugins', exact: true }).click()
  const settingsPage = dialog.locator('[data-plugin-panel]')
  await settingsPage.waitFor({ timeout: 30_000 })
  steps.push(`plugin pages mounted with Settings over the panel: ${await page.locator('[data-plugin-panel]').count()}`)
  await settingsPage.getByRole('button', { name: 'Add plugin', exact: true }).click()
  const install = page.getByRole('dialog', { name: 'Add plugin', exact: true })
  await install.first().waitFor({ timeout: 10_000 }).catch(() => {})
  steps.push(`Add plugin dialogs open: ${await install.count()}`)
  await shot(page, '05-add-plugin-over-panel')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1000)
  steps.push(`after one Escape: Add plugin dialogs ${await install.count()}, Settings open ${await dialog.count() > 0}`)
  } catch (error) {
    steps.push(`Settings over the Plugins panel: ${error.message.split('\n')[0]}`)
    await shot(page, '05-add-plugin-over-panel')
  }
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'steps.txt'), `${steps.join('\n')}\n`)
  await browser.close()
}
