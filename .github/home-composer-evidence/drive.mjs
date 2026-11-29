// Temporary evidence capture for Issue 106: drives the packaged app's renderer over CDP.
// Captures the home composer (full window and composer crop) in light and dark, then selects
// Full access and captures the composer again; writes the composer's accessibility snapshot.
// Usage: node drive.mjs <label> <outDir>; the app must listen on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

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
      throw new Error('no dsh-app page')
    } catch (error) {
      log(`connect attempt ${attempt}: ${error.message}`)
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  }
  throw new Error('renderer never became reachable')
}

const { browser, page } = await connect()
const input = page.locator('[data-composer-input]').first()
const seat = page.locator('[data-composer-seat]').first()

async function bothThemes(name) {
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(1200)
    await page.screenshot({ path: join(out, `${name}-${scheme}.png`) })
    await seat.screenshot({ path: join(out, `${name}-${scheme}-composer.png`) })
    log(`captured ${name}-${scheme}`)
  }
}

try {
  await input.waitFor({ timeout: 240_000 })
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.waitForTimeout(3000)
  writeFileSync(join(out, '01-home.aria.yml'), await seat.ariaSnapshot())
  await bothThemes('01-home')

  // Full access goes through a confirmation; the risk-coloured chip is the result.
  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('button', { name: /^Access mode/ }).click()
  await page.getByRole('menuitemradio', { name: /Full access/ }).or(page.getByRole('menuitem', { name: /Full access/ })).first().click()
  const acknowledge = page.getByRole('checkbox', { name: /understand the risks/ })
  if (await acknowledge.isVisible().catch(() => false)) await acknowledge.check()
  const enable = page.getByRole('button', { name: 'Enable Full access' })
  if (await enable.isVisible().catch(() => false)) await enable.click()
  await page.waitForTimeout(1500)
  writeFileSync(join(out, '02-full-access.aria.yml'), await seat.ariaSnapshot())
  await bothThemes('02-full-access')
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  await browser.close()
}
