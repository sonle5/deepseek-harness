// Temporary evidence capture for Issue 101: drives the packaged app's renderer over CDP and captures an
// expanded edit tool row's diff card in light and dark, a narrow window, and its open-file and diff-panel actions.
// Usage: node drive.mjs <label> <outDir>; the app must listen on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const log = (line) => { console.log(`[${label}] ${line}`) }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function connect() {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
      for (let wait = 0; wait < 60; wait++) {
        const page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith('dsh-app://app'))
        if (page !== undefined) return { browser, page }
        await pause(2000)
      }
      throw new Error('no dsh-app page')
    } catch (error) {
      log(`connect attempt ${attempt}: ${error.message}`)
      await pause(2000)
    }
  }
  throw new Error('renderer never became reachable')
}

const { browser, page } = await connect()

async function aria(name, selector = 'body') {
  const text = await page.locator(selector).first().ariaSnapshot().catch(error => `aria snapshot failed: ${error.message}`)
  writeFileSync(join(out, `${name}.aria.yml`), `${text}\n`)
}

async function cardShots(name) {
  const card = page.locator('[data-variant="edit"]').first()
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    await pause(1500)
    await page.screenshot({ path: join(out, `${name}-${scheme}.png`) })
    await card.screenshot({ path: join(out, `${name}-${scheme}-card.png`) }).catch(error => log(`card shot: ${error.message}`))
    log(`captured ${name}-${scheme}`)
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

// Seeded fixture titles may show as "Untitled", so open each seeded Session row until its edit names the file.
async function openSession(file) {
  const rows = page.getByText(/^(Untitled|Bounded diff example|Switch config to release|First use the read tool)$/)
  const count = await rows.count()
  for (let index = 0; index < count; index++) {
    await rows.nth(index).click()
    const done = await page.getByText('DONE', { exact: true }).first().waitFor({ timeout: 30_000 }).then(() => true, () => false)
    if (!done) continue
    const controls = page.locator('[data-turn-process], [data-process-activity]')
    await controls.first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {})
    for (let n = 0; n < await controls.count(); n++) {
      const control = controls.nth(n)
      if (await control.isVisible() && await control.getAttribute('aria-expanded') === 'false') await control.click()
    }
    const edit = page.locator('[data-variant="edit"]').first()
    if (await edit.count() === 0 || !(await edit.textContent()).includes(file)) continue
    if (await edit.locator('[data-diff]').count() === 0) await edit.locator('[data-expandable]').click()
    await edit.locator('[data-diff]').waitFor({ timeout: 20_000 })
    await edit.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await pause(1000)
    log(`opened Session ${index} for ${file}`)
    return edit
  }
  throw new Error(`no seeded Session edits ${file}`)
}

async function clickIfPresent(name, file) {
  const button = page.getByRole('button', { name, exact: true }).first()
  if (await button.count() === 0) { log(`no "${name}" action`); writeFileSync(join(out, `${file}.txt`), `no "${name}" action\n`); return false }
  await button.hover()
  await pause(1200)
  await page.screenshot({ path: join(out, `${file}-tooltip.png`) })
  await button.click()
  await pause(4000)
  await page.screenshot({ path: join(out, `${file}.png`) })
  log(`clicked ${name}`)
  return true
}

try {
  await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 240_000 })
  await page.setViewportSize({ width: 1280, height: 820 })
  await pause(3000)

  await openSession('config.txt')
  await cardShots('01-small-edit')
  await aria('01-small-edit', '[data-variant="edit"]')

  await openSession('large.txt')
  await cardShots('02-long-edit-collapsed')
  await aria('02-long-edit-collapsed', '[data-variant="edit"]')
  const expand = page.locator('[data-variant="edit"] [data-diff]').getByRole('button', { name: /more diff lines/ }).first()
  if (await expand.count() > 0) {
    await expand.click()
    await pause(1000)
    await page.screenshot({ path: join(out, '03-long-edit-expanded-light.png') })
    await page.getByRole('button', { name: 'Collapse diff' }).first().click().catch(error => log(`collapse: ${error.message}`))
    await pause(500)
  }

  await page.setViewportSize({ width: 760, height: 820 })
  await pause(1500)
  await page.screenshot({ path: join(out, '04-narrow-light.png') })
  await page.setViewportSize({ width: 1280, height: 820 })
  await pause(1500)

  if (await clickIfPresent('View diff in sidebar', '05-diff-panel')) {
    await page.emulateMedia({ colorScheme: 'dark' })
    await pause(1500)
    await page.screenshot({ path: join(out, '05-diff-panel-dark.png') })
    await page.emulateMedia({ colorScheme: 'light' })
    await aria('05-diff-panel')
  }
  await openSession('config.txt')
  await clickIfPresent('Open file', '06-open-file')
  await aria('06-open-file')
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  await browser.close()
}
