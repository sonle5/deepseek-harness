// Temporary evidence helper for Issue 140: turns on Change requests & worktrees from the packaged app's Plugins page.
// Usage: node enable.mjs <label> <outDir>; prints "restart" when the page asks for a restart.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const NAME = '@deepseek-ai/dsh-experimental-forge-bundle'

let browser
let page
for (let attempt = 0; attempt < 90 && page === undefined; attempt++) {
  try {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
    page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith('dsh-app://app'))
    if (page === undefined) throw new Error('no dsh-app page yet')
  } catch (error) {
    console.log(`[${label}] attempt ${attempt}: ${error.message}`)
    page = undefined
    await sleep(2000)
  }
}
try {
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 240_000 })
  await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  await panel.waitFor({ timeout: 60_000 })
  let card = page.locator(`[data-plugin-package="${NAME}"]`)
  if (await card.count() === 0) {
    await panel.getByRole('button', { name: 'More', exact: true }).click()
    card = page.locator(`[data-plugin-package="${NAME}"]`)
  }
  await card.first().waitFor({ timeout: 60_000 })
  const toggle = card.first().getByRole('switch').first()
  if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click()
  await sleep(8000)
  await page.screenshot({ path: join(out, '00-plugin-enabled.png') })
  const restart = await page.getByText('Restart Nexus Superharness to apply the change', { exact: false }).count()
  console.log(restart > 0 ? 'restart' : 'live')
} catch (error) {
  writeFileSync(join(out, 'enable-error.txt'), `${error.stack}\n`)
  await page?.screenshot({ path: join(out, 'enable-error.png') }).catch(() => {})
  console.log('restart')
} finally {
  await browser?.close()
}
