// Temporary evidence capture for Issue 107: drives the packaged app over CDP, selects Composer and visits its views.
// Usage: node capture.mjs <label> <outDir>; the app must listen on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const log = (line) => { console.log(`[${label}] ${line}`) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function connect() {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
      for (let wait = 0; wait < 60; wait++) {
        const page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith('dsh-app://app'))
        if (page !== undefined) return { browser, page }
        await sleep(2000)
      }
      throw new Error('no dsh-app page')
    } catch (error) {
      log(`connect attempt ${attempt}: ${error.message}`)
      await sleep(2000)
    }
  }
  throw new Error('renderer never became reachable')
}

function composerPage(browser) {
  return browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith('dsh-app://composer'))
}

const { browser, page } = await connect()
const report = { label, views: {} }

try {
  await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 240_000 })
  await page.getByRole('button', { name: 'Switch product' }).first().click()
  await page.getByRole('menuitemradio', { name: 'Composer' }).click()
  const nav = page.getByRole('navigation', { name: 'Composer navigation' })
  await nav.waitFor({ timeout: 240_000 })
  let composer
  for (let wait = 0; wait < 60 && composer === undefined; wait++) { composer = composerPage(browser); if (composer === undefined) await sleep(2000) }
  if (composer === undefined) throw new Error('no dsh-app://composer page')
  await sleep(4000)
  report.sidebarRows = await nav.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
  log(`sidebar rows: ${report.sidebarRows.join(', ')}`)

  for (const row of report.sidebarRows) {
    await nav.getByRole('button', { name: row, exact: true }).click()
    await sleep(3500)
    const state = await composer.evaluate(() => ({
      heading: document.querySelector('header h1')?.textContent ?? null,
      fullBanner: [...document.querySelectorAll('[role="status"]')].some(node => node.textContent?.includes('OneNexus is not connected')),
      compactIndicator: [...document.querySelectorAll('header button')].some(node => node.getAttribute('aria-label') === 'OneNexus is not connected'),
      comingSoon: document.body.textContent?.includes('Coming Soon') ?? false,
      lastView: localStorage.getItem('nexus-composer-last-view'),
    }))
    report.views[row] = state
    const slug = row.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    await composer.screenshot({ path: join(out, `composer-${slug}.png`) })
    execFileSync('screencapture', ['-x', join(out, `window-${slug}.png`)])
    log(`${row}: ${JSON.stringify(state)}`)
  }
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
