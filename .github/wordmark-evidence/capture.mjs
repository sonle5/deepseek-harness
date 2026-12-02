// Temporary evidence capture for Issue 151: drives the packaged app over CDP.
// Usage: node capture.mjs <label> <outDir>; the app must listen on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const log = (line) => { console.log(`[${label}] ${line}`) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const report = { label, steps: [], metrics: {} }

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

async function metrics(page) {
  return page.evaluate(async () => {
    await document.fonts.ready
    const pick = (el) => {
      if (el === null || el === undefined) return null
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return { family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, color: s.color, border: s.border, radius: s.borderRadius, w: r.width, h: r.height }
    }
    const row = document.querySelector('[data-window-drag]')
    const mark = row?.querySelector('[data-nexus-brand-mark]')
    const trigger = row?.querySelector('button[aria-haspopup="menu"]')
    const loaded = [...document.fonts].filter(face => face.status === 'loaded').map(face => `${face.family} ${face.weight}`)
    return {
      markTile: pick(mark?.parentElement), mark: pick(mark), name: pick(trigger?.querySelector('span') ?? row?.querySelector('[class*="wordmark"]')),
      menuRow: pick(document.querySelector('[role="menuitemradio"]')), heroMark: pick(document.querySelector('[data-phase="hero"] [data-nexus-brand-mark]')),
      switcher: trigger !== null && trigger !== undefined, loadedFaces: [...new Set(loaded)],
    }
  })
}

async function shot(page, theme, name) {
  await sleep(1000)
  const file = `${theme}-${name}`
  await page.screenshot({ path: join(out, `${file}.png`) })
  await page.screenshot({ path: join(out, `${file}-header.png`), clip: { x: 0, y: 0, width: 320, height: 200 } })
  report.steps.push(file)
  report.metrics[file] = await metrics(page)
  log(`captured ${file}`)
}

const { browser, page } = await connect()
try {
  await page.locator('[data-window-drag]').first().waitFor({ timeout: 240_000 })
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 240_000 }).catch(error => log(`composer: ${error.message}`))
  await sleep(4000)
  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme })
    await sleep(1500)
    try {
      await shot(page, theme, 'switcher-closed')
      const trigger = page.locator('[data-window-drag] button[aria-haspopup="menu"]').first()
      if (await trigger.count() === 0) { report.steps.push(`${theme}: no product switcher`); continue }
      await trigger.click()
      await page.getByRole('menuitemradio').first().waitFor({ timeout: 10_000 })
      await shot(page, theme, 'switcher-open')
      await page.keyboard.press('Escape')
      await sleep(500)
      await page.screenshot({ path: join(out, `${theme}-new-thread.png`) })
    } catch (error) {
      report.steps.push(`${theme}: FAILED ${error.message}`)
      log(error.stack)
    }
  }
} finally {
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2))
  await browser.close().catch(() => {})
}
