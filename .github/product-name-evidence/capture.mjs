// Temporary evidence capture for Issue 95: drives the packaged app's renderer over CDP.
// Usage: node capture.mjs <phase> <label> <outDir>; phase is welcome or main. The app listens on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [phase, label, out] = process.argv.slice(2)
const require = createRequire(join(process.cwd(), 'apps/web/package.json'))
const { chromium } = require('playwright')
const log = (line) => { console.log(`[${label}/${phase}] ${line}`) }

async function connect(match) {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
      for (let wait = 0; wait < 60; wait++) {
        const pages = browser.contexts().flatMap(context => context.pages())
        log(`pages: ${pages.map(candidate => candidate.url()).join(' ')}`)
        const page = pages.find(candidate => match(candidate.url()))
        if (page !== undefined) return { browser, page }
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
      throw new Error('no matching page')
    } catch (error) {
      log(`connect attempt ${attempt}: ${error.message}`)
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  }
  throw new Error('renderer never became reachable')
}

async function shot(page, name, locator) {
  await page.waitForTimeout(1000)
  await page.screenshot({ path: join(out, `${name}.png`) })
  if (locator !== undefined) {
    await locator.scrollIntoViewIfNeeded().catch(() => {})
    await locator.screenshot({ path: join(out, `${name}-crop.png`) }).catch((error) => { log(`crop ${name}: ${error.message}`) })
  }
  log(`captured ${name}`)
}

const { browser, page } = await connect(phase === 'welcome' ? url => url.includes('welcome.html') : url => url.startsWith('dsh-app://app'))
try {
  await page.emulateMedia({ colorScheme: 'light' })
  if (phase === 'welcome') {
    await page.locator('#api-key').waitFor({ timeout: 120_000 })
    await page.locator('#api-key').click()
    await page.getByText('Add an API key to get started').waitFor({ timeout: 30_000 })
    writeFileSync(join(out, 'welcome-text.txt'), `${await page.locator('body').innerText()}\n`)
    await shot(page, '01-welcome-api-key')
  } else {
    const trigger = page.getByRole('button', { name: 'Account menu', exact: true, includeHidden: true })
    await trigger.waitFor({ state: 'attached', timeout: 240_000 })
    if (!await trigger.isVisible()) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
    await trigger.click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.waitFor({ timeout: 30_000 })
    const upload = dialog.getByRole('switch', { name: 'Upload Session Log when using the official model API' })
    await upload.waitFor({ timeout: 30_000 })
    await upload.scrollIntoViewIfNeeded()
    writeFileSync(join(out, 'general-text.txt'), `${await dialog.innerText()}\n`)
    await shot(page, '02-settings-general', dialog)
    await dialog.getByRole('button', { name: 'Agent presets' }).click()
    const creator = dialog.locator('[data-agent-preset-id="cordis"]')
    await creator.waitFor({ timeout: 30_000 })
    writeFileSync(join(out, 'presets-text.txt'), `${await dialog.innerText()}\n`)
    await shot(page, '03-settings-agent-presets', creator)
    await dialog.getByRole('button', { name: 'Close' }).last().click()
    await page.getByRole('button', { name: 'Standard mode', exact: true }).click()
    const item = page.getByRole('menuitem', { name: /^Creator mode/u })
    await item.waitFor({ timeout: 30_000 })
    await shot(page, '04-mode-menu-creator', page.getByRole('menu'))
  }
} catch (error) {
  writeFileSync(join(out, `error-${phase}.txt`), `${error.stack}\n`)
  await page.screenshot({ path: join(out, `error-${phase}.png`) }).catch(() => {})
} finally {
  await browser.close()
}
