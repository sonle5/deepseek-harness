// Evidence capture for Issue 149 in the dark theme: Settings > General, the new-thread page, the sidebar,
// a conversation and the Account menu, plus the computed palette tokens.
// Usage: node capture.mjs <url|cdp> <outDir> [workspace]
//   url: a `dsh web` URL, opened in a 1440x900 @2x Chromium page.
//   cdp: attach to a packaged app listening on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

const [target, out, workspace] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const log = line => console.log(`[capture] ${line}`)
const report = { target: target === 'cdp' ? 'packaged app' : 'web', steps: [] }
const TOKENS = [
  '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-layer-3',
  '--dsw-specific-sidebar-fill', '--dsw-specific-input-major',
  '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary', '--dsw-alias-label-caption',
  '--dsw-alias-border-l2', '--dsw-alias-border-l3', '--dsw-alias-border-l4',
]

async function open() {
  if (target !== 'cdp') {
    const browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' })
    const page = await context.newPage()
    await page.goto(target)
    return { browser, page }
  }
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

const { browser, page } = await open()

async function capture(name, clip) {
  await sleep(1500)
  await page.mouse.move(1, 1)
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

const composer = () => page.locator('[data-composer-input]').first()

/** Opens a workspace through the in-page directory browser when the composer has none yet. */
async function ensureWorkspace() {
  const editable = await composer().evaluate(element => element.isContentEditable || !element.hasAttribute('disabled')).catch(() => false)
  const chooser = page.getByText('Choose workspace', { exact: false }).first()
  if (editable && !(await chooser.isVisible().catch(() => false))) return
  if (workspace === undefined) return
  await chooser.click()
  const add = page.getByRole('menuitem', { name: /Add project/ })
  if (await add.isVisible({ timeout: 3000 }).catch(() => false)) await add.click()
  await page.getByRole('button', { name: 'Edit path' }).click()
  const path = page.getByRole('textbox').last()
  await path.fill(workspace.endsWith('/') ? workspace : `${workspace}/`)
  await path.press('Enter')
  await sleep(1500)
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await sleep(2000)
}

try {
  const notice = page.getByRole('button', { name: 'Continue', exact: true })
  await notice.waitFor({ timeout: 120_000 }).then(() => notice.click()).catch(() => {})
  await composer().waitFor({ timeout: 240_000 })
  await sleep(3000)

  await step('settings general', async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
    await page.getByText('General', { exact: true }).first().click()
    await page.getByText('Dark', { exact: true }).first().click()
    await sleep(1500)
    await capture('04-settings')
    await page.getByText('Back to app', { exact: true }).first().click()
  })

  await step('new thread', async () => {
    await page.getByText('New thread', { exact: true }).first().click()
    await composer().waitFor({ timeout: 60_000 })
    await ensureWorkspace()
    await capture('01-new-thread')
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    report.viewport = viewport
    await capture('02-sidebar', { x: 0, y: 0, width: Math.min(360, viewport.width), height: viewport.height })
  })

  await step('conversation', async () => {
    await composer().click()
    await page.keyboard.type('Summarize the dark palette change')
    await page.keyboard.press('Enter')
    await page.getByText('What changes', { exact: true }).first().waitFor({ timeout: 120_000 })
    await sleep(3000)
    await capture('03-conversation')
  })

  await step('account menu', async () => {
    await page.getByText('Account', { exact: true }).first().click()
    await page.getByRole('menu').first().waitFor({ timeout: 10_000 })
    await capture('05-menu')
    await page.keyboard.press('Escape')
  })

  report.tokens = await page.evaluate((names) => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const hex = (value) => {
      probe.style.color = ''
      probe.style.color = value
      const match = getComputedStyle(probe).color.match(/[\d.]+/g)
      if (!match) return value
      const [r, g, b, a = 1] = match.map(Number)
      const parts = [r, g, b].map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')
      return a >= 1 ? `#${parts}` : `#${parts}${Math.round(a * 255).toString(16).padStart(2, '0')}`
    }
    const style = getComputedStyle(document.body)
    const result = Object.fromEntries(names.map(name => [name, hex(style.getPropertyValue(name).trim())]))
    probe.remove()
    return result
  }, TOKENS)
} catch (error) {
  report.error = error.stack
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
