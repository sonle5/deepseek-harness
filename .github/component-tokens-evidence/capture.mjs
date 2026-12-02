// Temporary evidence capture for Issue 150: drives the packaged app over CDP in the dark theme and records the
// composer, a menu, and a dialog with primary and secondary buttons, plus their computed styles.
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
const report = { label, steps: [], styles: {} }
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

/** Computed style facts the issue compares, read from one element. */
async function styles(locator, name) {
  report.styles[name] = await locator.first().evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor, color: style.color,
      border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius, shadow: style.boxShadow, weight: style.fontWeight, opacity: style.opacity,
      transition: style.transitionTimingFunction,
      ease: getComputedStyle(document.body).getPropertyValue('--ds-ease-in-out').trim(),
    }
  })
}

const { browser, page } = await connect()
try {
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 240_000 })
  // Dark palette: the same attribute the theme presenter writes for the Dark setting.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', '') })
  await sleep(4000)
  report.dark = await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))

  await step('composer', async () => {
    await styles(page.getByRole('button', { name: 'Send' }), 'send-disabled')
    await capture(page, 'composer-empty')
    const input = page.locator('[data-composer-input][contenteditable="true"]').first()
    await input.click()
    await page.keyboard.type('Compare the component tokens')
    await sleep(800)
    await styles(page.getByRole('button', { name: 'Send' }), 'send-enabled')
    await capture(page, 'composer-typed')
    // The composer card is the nearest ancestor of the input that carries a shadow.
    await input.evaluate((element) => {
      let node = element.parentElement
      while (node !== null && getComputedStyle(node).boxShadow === 'none') node = node.parentElement
      node?.setAttribute('data-evidence-card', '')
    })
    await styles(page.locator('[data-evidence-card]'), 'composer-card')
  })

  await step('menu', async () => {
    const trigger = page.getByRole('button', { name: /^Project actions for / }).first()
    await trigger.hover({ force: true })
    await trigger.click({ force: true })
    const menu = page.getByRole('menu').last()
    await menu.waitFor({ timeout: 10_000 })
    await styles(menu, 'menu')
    await styles(menu.getByRole('menuitem').first(), 'menu-item')
    await capture(page, 'project-menu')
    await page.getByRole('menuitem', { name: /^Rename/ }).first().click()
  })

  await step('dialog', async () => {
    const dialog = page.getByRole('dialog').last()
    await dialog.waitFor({ timeout: 10_000 })
    await styles(dialog, 'dialog')
    const primary = dialog.getByRole('button', { name: 'Rename', exact: true })
    await styles(primary, 'dialog-primary')
    await styles(dialog.getByRole('button', { name: 'Cancel', exact: true }), 'dialog-secondary')
    await capture(page, 'rename-dialog')
    await primary.hover()
    await sleep(500)
    await styles(primary, 'dialog-primary-hover')
    await capture(page, 'rename-dialog-primary-hover')
    await page.mouse.down()
    await sleep(300)
    await styles(primary, 'dialog-primary-pressed')
    await page.mouse.move(5, 5)
    await page.mouse.up()
    await page.keyboard.press('Escape')
  })

  // Reduced motion: the same composer with the media feature on, recording the computed transition.
  await step('reduced motion', async () => {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await sleep(500)
    report.reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
    await styles(page.getByRole('button', { name: 'Send' }), 'send-reduced-motion')
  })
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
