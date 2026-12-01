// Temporary evidence capture for Issue 140: drives the packaged app over CDP with Change requests & worktrees on.
// Usage: node capture.mjs <label> <outDir> <repo>; the app must listen on --remote-debugging-port=9222.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const [label, out, repo] = process.argv.slice(2)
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

const { browser, page } = await connect()
try {
  // Enabling the plugin leaves the window on the Plugins page; a new thread brings back the composer.
  await page.getByText('New thread', { exact: true }).first().click({ timeout: 240_000 })
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 120_000 })
  await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 60_000 })
  await sleep(4000)
  await capture(page, 'new-session')

  // The run-location control: a static label before, a Local / New worktree menu after.
  const picker = page.locator('[data-run-location]')
  report.picker = await picker.count()
  if (report.picker > 0) {
    await step('picker menu', async () => {
      await picker.first().click()
      await page.getByRole('menu', { name: 'Where this Session runs' }).waitFor({ timeout: 10_000 })
      await capture(page, 'run-location-menu')
      await page.getByRole('menuitem', { name: 'New worktree' }).click()
      await page.locator('[data-run-location="worktree"]').waitFor({ timeout: 10_000 })
      await capture(page, 'new-worktree-chosen')
    })
  } else {
    await step('legacy worktree option', async () => {
      const checkbox = page.getByRole('checkbox', { name: 'New worktree' })
      if (await checkbox.count() === 0) return
      await checkbox.first().check()
      await capture(page, 'new-worktree-checked')
    })
  }

  // Sending starts the worktree; the placeholder key makes the model turn fail, after the worktree exists.
  await step('send', async () => {
    const input = page.locator('[data-composer-input][contenteditable="true"]').first()
    await input.click()
    await page.keyboard.type('Show the worktree')
    await page.keyboard.press('Enter')
    await page.locator('[data-forge-creation]').waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {})
    await sleep(8000)
    await capture(page, 'session-after-send')
  })

  report.worktrees = execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
  log(report.worktrees)
  const linked = report.worktrees.split('\n\n').map(block => block.split('\n')[0]?.replace('worktree ', '')).filter(path => path && path !== repo && !path.endsWith(repo))
  report.linked = linked
  for (const path of linked) {
    try { report[`env:${path}`] = execFileSync('cat', [join(path, '.env')], { encoding: 'utf8' }) } catch (error) { report[`env:${path}`] = `missing: ${error.message}` }
  }

  // Branch in the Session header and the Session list.
  await step('header branch', async () => {
    const header = page.locator('[data-forge-header-worktree]')
    await header.waitFor({ timeout: 30_000 })
    report.headerText = await header.innerText()
    await capture(page, 'header-and-sidebar-branch')
    await header.getByRole('button', { name: 'Worktree directory actions' }).click()
    await page.getByRole('menu').last().waitFor({ timeout: 10_000 })
    report.menuItems = await page.getByRole('menuitem').allInnerTexts()
    await capture(page, 'worktree-directory-menu')
  })

  // Remove with uncommitted changes: confirm, then the warning and the forced removal.
  await step('remove dirty', async () => {
    if (linked.length === 0) throw new Error('no linked worktree')
    writeFileSync(join(linked[0], 'scratch.txt'), 'uncommitted\n')
    await page.getByRole('menuitem', { name: 'Remove worktree…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Remove this worktree?' })
    await dialog.waitFor({ timeout: 10_000 })
    await capture(page, 'remove-confirmation')
    await dialog.getByRole('button', { name: 'Remove worktree', exact: true }).click()
    await dialog.getByRole('button', { name: 'Discard changes and remove', exact: true }).waitFor({ timeout: 30_000 })
    await capture(page, 'remove-uncommitted-warning')
    await dialog.getByRole('button', { name: 'Discard changes and remove', exact: true }).click()
    await dialog.waitFor({ state: 'detached', timeout: 30_000 })
    await capture(page, 'worktree-removed')
    report.afterRemoval = execFileSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'utf8' })
    report.branches = execFileSync('git', ['-C', repo, 'branch', '--list'], { encoding: 'utf8' })
  })
} catch (error) {
  writeFileSync(join(out, 'error.txt'), `${error.stack}\n`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await browser.close()
}
