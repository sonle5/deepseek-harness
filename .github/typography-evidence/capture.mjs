// Temporary evidence capture for Issue 148: drives the packaged app over CDP in the dark theme and captures
// Settings > General, the new-thread page and the sidebar, plus the computed typography of each surface.
// Usage: node capture.mjs <label> <outDir>; the app must listen on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const log = (line) => { console.log(`[${label}] ${line}`) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const report = { label, steps: [], typography: {} }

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

async function capture(page, name, clip) {
  await sleep(1500)
  await page.screenshot({ path: join(out, `${name}.png`), ...(clip ? { clip } : {}) })
  report.steps.push(name)
  log(`captured ${name}`)
}

async function step(name, action) {
  try {
    await action()
  } catch (error) {
    report.steps.push(`${name}: FAILED ${error.message}`)
    log(`${name} failed: ${error.stack}`)
    await page.screenshot({ path: join(out, `failed-${name.replaceAll(' ', '-')}.png`) }).catch(() => {})
  }
}

/** Computed font of the first element matching each selector, and whether its first family actually loaded. */
async function typography(page, selectors) {
  return await page.evaluate(async (entries) => {
    await document.fonts.ready
    const result = {}
    for (const [name, selector] of entries) {
      const element = typeof selector === 'string'
        ? document.querySelector(selector)
        : [...document.querySelectorAll('*')].find(candidate => candidate.children.length === 0 && candidate.textContent.trim() === selector.text)
      if (!element) { result[name] = 'missing'; continue }
      const style = getComputedStyle(element)
      const family = style.fontFamily.split(',')[0].trim().replaceAll(/["']/g, '')
      result[name] = {
        text: element.textContent.trim().slice(0, 40),
        family: style.fontFamily,
        size: style.fontSize,
        weight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        wordSpacing: style.wordSpacing,
        textTransform: style.textTransform,
        loaded: document.fonts.check(`${style.fontWeight} ${style.fontSize} "${family}"`),
      }
    }
    return result
  }, Object.entries(selectors))
}

const { browser, page } = await connect()
try {
  // A fresh home shows the preview notice first; the issue compares the page behind it.
  const notice = page.getByRole('button', { name: 'Continue', exact: true })
  await notice.waitFor({ timeout: 120_000 }).then(() => notice.click()).catch(() => {})
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 240_000 })
  await sleep(4000)

  // The issue compares the dark theme; Settings > General carries the Appearance choice.
  await step('settings general', async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
    await page.getByText('General', { exact: true }).first().click()
    await page.getByText('Dark', { exact: true }).first().click()
    await sleep(2000)
    await capture(page, '3-settings-general')
    report.typography.settings = await typography(page, {
      title: { text: 'Settings' },
      navLabel: { text: 'General' },
      rowTitle: { text: 'Language' },
      button: { text: 'Edit shortcuts' },
    })
    await page.getByText('Back to app', { exact: true }).first().click()
  })

  await step('new thread', async () => {
    await page.getByText('New thread', { exact: true }).first().click().catch(() => {})
    await page.locator('[data-composer-input]').first().waitFor({ timeout: 60_000 })
    await sleep(2000)
    await capture(page, '1-new-thread')
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    report.viewport = viewport
    await capture(page, '2-sidebar', { x: 0, y: 0, width: Math.min(320, viewport.width), height: viewport.height })
    report.typography.newThread = await typography(page, {
      body: 'body',
      hero: { text: 'What should we build?' },
      projectsLabel: { text: 'Projects' },
      sidebarRow: { text: 'Plugins' },
    })
  })
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
