// Temporary evidence helper for Issue 124: waits until the packaged app's renderer shows the workspace composer.
// Usage: node wait.mjs <label>. The app listens on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'

const [label] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

for (let attempt = 0; attempt < 90; attempt++) {
  try {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
    const page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith('dsh-app://app'))
    if (page === undefined) throw new Error('no dsh-app page yet')
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 240_000 })
    console.log(`[${label}] workspace ready`)
    // Disconnect without closing the app's windows.
    await browser.close()
    process.exit(0)
  } catch (error) {
    console.log(`[${label}] attempt ${attempt}: ${error.message}`)
    await sleep(2000)
  }
}
console.log(`[${label}] workspace never became ready`)
