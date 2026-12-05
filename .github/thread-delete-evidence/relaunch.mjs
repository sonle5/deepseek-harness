// Temporary evidence capture for Issue 160 PR 1: drives the packaged macOS app over CDP.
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
const report = { label, steps: [] }
let shot = 0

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

async function capture(page, name) {
  shot += 1
  const file = `${String(shot).padStart(2, '0')}-${name}`
  await sleep(1200)
  await page.screenshot({ path: join(out, `${file}.png`) })
  try { execFileSync('screencapture', ['-x', join(out, `${file}-window.png`)]) } catch (error) { log(`screencapture ${name}: ${error.message}`) }
  report.steps.push(file)
  log(`captured ${file}`)
}

async function step(name, action) {
  try {
    await action()
  } catch (error) {
    report.steps.push(`${name}: FAILED ${error.message}`)
    log(`${name} failed: ${error.stack}`)
  }
}

const rows = page => page.locator('[data-row-key^="session:"]')
const rowTexts = async page => (await rows(page).allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim())
const selectedRows = async page => rows(page).evaluateAll(nodes => nodes
  .map((node, index) => node.getAttribute('aria-selected') === 'true' ? index : -1).filter(index => index >= 0))
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

const { browser, page } = await connect()
const report = { label: `${label}-relaunch` }
try {
  const workspace = page.locator('[data-row-key^="workspace:"]').first()
  await workspace.waitFor({ timeout: 60_000 })
  report.rows = await (async () => (await page.locator('[data-row-key^="session:"]').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim()))()
  await capture(page, 'after-relaunch')
} catch (error) {
  writeFileSync(join(out, 'relaunch-error.txt'), `${error.stack}\n`)
} finally {
  writeFileSync(join(out, 'relaunch.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
