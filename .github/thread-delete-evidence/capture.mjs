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
try {
  // Four threads in the default project; the placeholder key fails each model turn, and the thread stays listed.
  for (const prompt of ['Release checklist', 'Bug triage', 'Dashboard chart legend', 'Refund webhook tests']) {
    await page.getByText('New thread', { exact: true }).first().click({ timeout: 240_000 })
    const input = page.locator('[data-composer-input][contenteditable="true"]').first()
    await input.waitFor({ timeout: 120_000 })
    await input.click()
    await page.keyboard.type(prompt)
    await page.keyboard.press('Enter')
    await sleep(6000)
  }
  await page.locator('[data-row-key^="workspace:"]').first().waitFor({ timeout: 60_000 })
  if (await rows(page).count() < 4) await page.locator('[data-row-key^="workspace:"]').first().click()
  await sleep(2000)
  report.rows = await rowTexts(page)
  await capture(page, 'initial')

  // Open the thread the flow will later delete, and note its title.
  const target = (await rows(page).nth(2).innerText()).split('\n')[0].trim()
  report.target = target
  await rows(page).nth(2).click()
  await sleep(2500)
  await capture(page, 'open-before-delete')

  await step('row menu', async () => {
    await rows(page).nth(2).click({ button: 'right' })
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem').first().waitFor({ timeout: 10_000 })
    report.rowMenu = await menu.getByRole('menuitem').allInnerTexts()
    await capture(page, 'row-menu')
    const remove = menu.getByRole('menuitem', { name: /^Delete chat$/ })
    report.hasDeleteChat = await remove.count() > 0
    await page.keyboard.press('Escape')
    await sleep(800)
  })

  await step('archive then delete from Archived only', async () => {
    await page.getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitemradio', { name: 'Archived only' }).or(page.getByRole('menuitem', { name: 'Archived only' })).click()
    await page.keyboard.press('Escape')
    await sleep(1500)
    if (await page.getByRole('menuitem', { name: /^Archive session$/ }).count() === 0) {
      await rows(page).nth(2).click({ button: 'right' })
      await page.getByRole('menu').getByRole('menuitem', { name: /^Archive/ }).first().click()
      await sleep(2500)
      await page.getByRole('button', { name: 'View options' }).click()
      await page.getByRole('menuitemradio', { name: 'Archived only' }).or(page.getByRole('menuitem', { name: 'Archived only' })).click()
      await page.keyboard.press('Escape')
      await sleep(1500)
    }
    report.archivedOnly = await rowTexts(page)
    await rows(page).nth(0).click({ button: 'right' })
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem').first().waitFor({ timeout: 10_000 })
    report.archivedMenu = await menu.getByRole('menuitem').allInnerTexts()
    await capture(page, 'archived-only-menu')
    const remove = menu.getByRole('menuitem', { name: /^Delete/ })
    report.hasDeleteInArchived = await remove.count() > 0
    if (await remove.count() === 0) { await page.keyboard.press('Escape'); return }
    await remove.click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor({ timeout: 10_000 })
    report.confirm = await dialog.innerText()
    await capture(page, 'confirm-single')
    await dialog.getByRole('button', { name: /^(Delete|删除)$/ }).click()
    await sleep(3000)
    report.afterDelete = { rows: await rowTexts(page), toast: await page.getByRole('alert').allInnerTexts() }
    await capture(page, 'after-delete')
  })

  await step('batch confirmation', async () => {
    await page.getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitemradio', { name: 'Hide archived' }).or(page.getByRole('menuitem', { name: 'Hide archived' })).click()
    await page.keyboard.press('Escape')
    await sleep(1500)
    if (await rows(page).count() < 2) return
    await rows(page).nth(0).click({ modifiers: [modifier] })
    await rows(page).nth(1).click({ modifiers: ['Shift'] })
    report.batchSelection = await selectedRows(page)
    await rows(page).nth(0).click({ button: 'right' })
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem').first().waitFor({ timeout: 10_000 })
    report.batchMenu = await menu.getByRole('menuitem').allInnerTexts()
    const remove = menu.getByRole('menuitem', { name: /^Delete/ })
    report.hasBatchDelete = await remove.count() > 0
    if (await remove.count() === 0) { await page.keyboard.press('Escape'); return }
    await remove.click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor({ timeout: 10_000 })
    report.batchConfirm = await dialog.innerText()
    await capture(page, 'confirm-batch')
    await page.keyboard.press('Escape')
  })

  // Relaunch: the deleted thread must not come back.
  await step('persistence', async () => {
    report.persistedRows = await rowTexts(page)
    await capture(page, 'before-relaunch')
  })
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
