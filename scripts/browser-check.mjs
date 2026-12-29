#!/usr/bin/env node
// Browser check of the revision explorer: axe, keyboard, focus, names, uncertainty, recovery and reflow.
// Checkout tooling, not packed. Playwright and axe-core are not dependencies: name a folder that has them.
// Usage: node scripts/browser-check.mjs --playwright <folder> [--browsers chromium,firefox,webkit] [--out file.json] [--shots folder]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDemoServer } from '../demo/serve.mjs'
import { makeZip } from '../test/document-fixtures.js'

const args = process.argv.slice(2)
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const folder = flag('--playwright')
const browsers = flag('--browsers', 'chromium,firefox,webkit').split(',')
if (!folder || browsers.some((name) => !['chromium', 'firefox', 'webkit'].includes(name))) {
  console.error('usage: node scripts/browser-check.mjs --playwright <folder> [--browsers chromium,firefox,webkit] [--out file.json] [--shots folder]')
  process.exit(2)
}
const need = createRequire(path.join(path.resolve(folder), 'package.json'))
const playwright = need('playwright')
const axeSource = readFileSync(need.resolve('axe-core/axe.min.js'), 'utf8')
const shots = flag('--shots')
if (shots) mkdirSync(shots, { recursive: true })

const server = createDemoServer().listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}/`
const report = { date: new Date().toISOString(), system: `${os.type()} ${os.release()} ${os.arch()}`, axe: need('axe-core/package.json').version, browsers: {}, checks: [] }

const list = (version, items, extra) => ({ scope: 's', bundle: 'b', version, complete: true, items, ...extra })
const file = (name, value) => ({ name, mimeType: 'application/json', buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) })
const item = (id, label, content) => ({ id, label, content })

async function run(name) {
  const browser = await playwright[name].launch({ timeout: 180000 })
  report.browsers[name] = browser.version()
  // Safari and WebKit on macOS reach buttons with Option+Tab unless full keyboard access is on.
  const TAB = name === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  const errors = []
  const open = async (hash = '', options = {}) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options })
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(options.url ?? origin + hash)
    await page.waitForSelector('#panel')
    return page
  }
  const focus = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName)
  const live = (page) => page.textContent('#live')
  const tabTo = async (page, id) => {
    const seen = []
    for (let i = 0; i < 60; i += 1) {
      seen.push(await focus(page))
      if (seen.at(-1) === id) return seen
      await page.keyboard.press(TAB)
    }
    throw new Error(`${id} was not reached by keyboard: ${seen.join(' > ')}`)
  }
  const audit = async (page, state) => {
    await page.evaluate(axeSource)
    const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }))
    if (shots) await page.screenshot({ path: path.join(shots, `${name}-${state}.png`), fullPage: true })
    assert.deepEqual(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), [], `axe: ${state}`)
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(wide <= 0, `${state} scrolls sideways by ${wide}px`)
    const small = await page.evaluate(() => [...document.querySelectorAll('button, select, label.filter')].map((node) => [node.id || node.textContent, node.getBoundingClientRect()]).filter(([, r]) => r.width > 0 && (r.width < 24 || r.height < 24)).map(([label]) => label))
    assert.deepEqual(small, [], `smaller than 24 px: ${state}`)
    // Two controls with one name are told apart only by sight.
    const names = await page.evaluate(() => [...document.querySelectorAll('main button')].map((node) => (node.getAttribute('aria-label') ?? node.textContent).trim()))
    assert.deepEqual(names.filter((label, i) => names.indexOf(label) !== i), [], `repeated button names: ${state}`)
  }
  const check = async (title, body) => {
    errors.length = 0
    try {
      await body()
      assert.deepEqual(errors, [], 'the page printed errors')
      report.checks.push({ browser: name, check: title, passed: true })
      console.log(`ok   ${name}: ${title}`)
    } catch (error) {
      report.checks.push({ browser: name, check: title, passed: false, error: error.message })
      console.log(`FAIL ${name}: ${title}\n     ${error.message.split('\n').slice(0, 12).join('\n     ')}`)
    }
  }

  await check('axe finds nothing in any view, in light and dark', async () => {
    for (const colorScheme of ['light', 'dark']) {
      for (const [state, hash] of [['changes', '#changes/1/2'], ['unknown', '#changes/2/3'], ['lineage', '#changes/1/3'], ['same', '#changes/1/1'], ['pages', '#pages'], ['matches', '#matches'], ['files', '#files'], ['bundles', '#bundles']]) {
        const page = await open(hash, { colorScheme })
        await audit(page, `${state}-${colorScheme}`)
        await page.close()
      }
    }
  })

  await check('keyboard only: skip link, tabs, versions, rows and filters, with focus kept after each redraw', async () => {
    const first = await open()
    await first.keyboard.press(TAB)
    assert.equal(await first.evaluate(() => document.activeElement.textContent), 'Skip to results')
    await first.keyboard.press('Enter')
    assert.equal(await focus(first), 'main')
    await first.close()
    // A new page, not a reload: after a reload Firefox goes on from main, past the tabs.
    const page = await open()
    await tabTo(page, 'tab-changes')
    for (const [key, id] of [['ArrowRight', 'tab-pages'], ['End', 'tab-matches'], ['ArrowRight', 'tab-changes'], ['ArrowLeft', 'tab-matches'], ['Home', 'tab-changes']]) {
      await page.keyboard.press(key)
      assert.equal(await focus(page), id)
      assert.equal(await page.getAttribute(`#${id}`, 'aria-selected'), 'true')
    }
    await tabTo(page, 'pick-after')
    await page.selectOption('#pick-after', { label: 'April 7' })
    assert.equal(await focus(page), 'pick-after')
    const rows = await page.locator('.row').count()
    assert.ok(rows >= 5)
    await page.locator('.row').first().focus()
    await page.keyboard.press('ArrowDown')
    const row = await focus(page)
    await page.keyboard.press('Enter')
    assert.equal(await focus(page), row, 'focus stays on the chosen row')
    assert.equal(await page.getAttribute(`[id="${row}"]`, 'aria-current'), 'true')
    // One file with two changes has two rows here. The chosen one is marked, not the first one.
    await page.locator('#view-raw').check({ force: true })
    for (const key of ['enroll:renamed', 'enroll:replaced']) {
      await page.locator(`[id="row-${key}"]`).click()
      assert.deepEqual(await page.locator('.row[aria-current]').evaluateAll((nodes) => nodes.map((node) => node.id)), [`row-${key}`])
    }
    await page.locator('#view-grouped').check({ force: true })
    assert.equal(await page.locator('.row[aria-current]').getAttribute('id'), 'row-enroll')
    const filter = await page.locator('.filters input').first().getAttribute('id')
    await page.locator('.filters input').first().focus()
    await page.keyboard.press('Space')
    assert.equal(await focus(page), filter)
    assert.ok((await page.locator('.row').count()) < rows)
    await page.close()
  })

  await check('a changed result is announced, not only drawn', async () => {
    const page = await open('#changes/1/2')
    assert.equal(await live(page), '')
    await page.selectOption('#pick-before', { label: 'April 7' })
    await page.selectOption('#pick-after', { label: 'May 12' })
    assert.equal(await live(page), await page.textContent('.notice h2'))
    await page.locator('.filters input').first().focus()
    await page.keyboard.press('Space')
    assert.match(await live(page), /^\d+ of \d+ files? shown$/)
    await page.close()
  })

  await check('uncertainty is in words: why a file is not settled, what was read, and what to do next', async () => {
    const page = await open('#changes/2/3')
    assert.match(await page.textContent('.notice'), /can’t be confirmed/)
    await page.locator('.row', { hasText: 'Contact list' }).click()
    assert.match(await page.textContent('.why'), /Why this isn’t settled[\s\S]*Next step: /)
    assert.match(await page.textContent('.version-unknown'), /Not seen, but it may still exist/)
    assert.match(await page.textContent('.folders'), /Not fully read/)
    await page.close()
  })

  await check('recovery: a history gap, a bad list, a list fixed under the same name, and a slow file that was replaced', async () => {
    const page = await open('#changes/1/3')
    assert.equal(await page.getAttribute('.notice', 'role'), 'alert')
    await tabTo(page, 'compare-anyway')
    await page.keyboard.press('Enter')
    assert.equal(await focus(page), 'main')
    assert.match(await page.textContent('.notice'), /says nothing about versions between them/)

    await page.locator('#source-files').check({ force: true })
    await page.setInputFiles('#file-before', file('march.json', list('1', [item('a', 'A.pdf', 'x')])))
    await page.setInputFiles('#file-after', file('april.json', '{broken'))
    await page.waitForSelector('#retry')
    assert.match(await page.textContent('.notice'), /april\.json can’t be read/)
    await audit(page, 'file-error')
    // The person fixes april.json and picks it again. A browser reports no change if the input still holds that file.
    assert.equal(await page.inputValue('#file-after'), '', 'the input was cleared, so the same file can be chosen again')
    await page.setInputFiles('#file-after', file('april.json', list('2', [item('a', 'B.pdf', 'x')])))
    await page.waitForSelector('.row')
    assert.match(await page.textContent('.notice h2'), /1 file changed/)
    await audit(page, 'files-compared')

    // The first choice takes longer to read than the second. The second one counts.
    await page.evaluate(() => {
      const { text } = Blob.prototype
      Blob.prototype.text = function () { return this.name === 'slow.json' ? new Promise((done) => { window.finishSlow = () => done(text.call(this)) }) : text.call(this) }
    })
    await page.setInputFiles('#file-after', file('slow.json', list('9', [])))
    await page.setInputFiles('#file-after', file('fast.json', list('2', [item('a', 'Fast.pdf', 'x')])))
    await page.waitForSelector('.row')
    await page.evaluate(() => window.finishSlow())
    await page.waitForTimeout(100)
    assert.match(await page.textContent('main'), /from march\.json to fast\.json/)

    // A new earlier list is slow and a new later list is fast. The old earlier list must not be compared meanwhile.
    // Even the fast one takes a moment, so the check has to wait for it.
    await page.evaluate(() => {
      const { text } = Blob.prototype
      Blob.prototype.text = function () { return this.name === 'next.json' ? new Promise((done) => setTimeout(() => done(text.call(this)), 100)) : text.call(this) }
    })
    await page.setInputFiles('#file-before', file('slow.json', list('5', [item('a', 'Slow.pdf', 'y')])))
    await page.setInputFiles('#file-after', file('next.json', list('6', [item('a', 'Next.pdf', 'z')])))
    // Not waitForFunction: it needs eval, which the page's content policy refuses.
    await page.locator('#live', { hasText: 'Opened next.json' }).waitFor({ state: 'attached' })
    assert.match(await page.textContent('.notice h2'), /Reading the list/)
    assert.equal(await page.locator('.row').count(), 0)
    // The sample can be used while a list is read.
    await page.locator('#source-sample').check({ force: true })
    assert.equal(await page.locator('.notice-loading').count(), 0)
    await page.locator('#source-files').check({ force: true })
    await page.evaluate(() => window.finishSlow())
    await page.waitForSelector('.row')
    assert.match(await page.textContent('main'), /from slow\.json to next\.json/)
    await page.close()
  })

  await check('pages: the chosen change is marked in words, and ambiguity is visible', async () => {
    const page = await open('#pages')
    assert.match(await page.textContent('.list-pane'), /One of several identical pages was removed/)
    const rows = page.locator('.row')
    await rows.nth(1).focus()
    const id = await focus(page)
    await page.keyboard.press('Enter')
    assert.equal(await focus(page), id)
    assert.match(await page.textContent('.mini-current'), /, selected/)
    // Only the words that changed are marked, on both sides, and a screen reader hears which side it is.
    const marked = (tag) => page.locator(`.sheet ${tag}`).allTextContents()
    assert.deepEqual([await marked('del'), await marked('ins')], [['Taken out: 8:30', 'Taken out: 3:00', 'Taken out: farnilies'], ['Put in: 8:15', 'Put in: 2:45', 'Put in: families']])
    await page.close()
  })

  await check('matches by keyboard: copies need a check, a decision moves focus to its card, and it can be undone', async () => {
    const page = await open('#matches')
    const copy = page.locator('.match', { hasText: 'files share these contents' }).first()
    const accept = copy.locator('button', { hasText: 'Same file' })
    assert.ok(await accept.isDisabled())
    await copy.locator('input').focus()
    const box = await focus(page)
    await page.keyboard.press('Space')
    assert.equal(await focus(page), box)
    await accept.focus()
    await page.keyboard.press('Enter')
    assert.match(await focus(page), /^match-/)
    const names = (await copy.locator('.match-names span').allTextContents()).join(' and ')
    assert.equal(await live(page), `Marked as the same file: ${names}`)
    await audit(page, 'match-decided')
    await page.keyboard.press(TAB)
    assert.match(await page.evaluate(() => document.activeElement.textContent), /Undo/)
    await page.keyboard.press('Enter')
    assert.match(await focus(page), /^match-/)
    assert.equal(await live(page), `Decision cleared: ${names}`)
    // The same words twice in a row are still a change in the page, or nothing would be read out.
    const spoken = []
    for (let i = 0; i < 2; i += 1) {
      await page.locator('.match button:enabled', { hasText: 'Different files' }).first().press('Enter')
      spoken.push(await live(page))
    }
    assert.notEqual(spoken[0], spoken[1])
    await page.goto(`${origin}#changes/1/2`)
    await page.reload()
    await page.evaluate(() => { window.spoken = []; new MutationObserver(() => window.spoken.push(document.querySelector('#live').textContent)).observe(document.querySelector('#live'), { childList: true }) })
    for (const label of ['May 12', 'April 7', 'May 12']) await page.selectOption('#pick-after', { label })
    assert.equal((await page.evaluate(() => window.spoken)).length, 3)
    await page.close()
  })

  await check('320 px wide: no sideways scrolling, and focus follows list to details and back', async () => {
    for (const hash of ['#changes/2/3', '#pages', '#matches', '#files']) {
      const page = await open(hash, { viewport: { width: 320, height: 700 } })
      await audit(page, `narrow-${hash.slice(1).split('/')[0]}`)
      if (hash.startsWith('#changes')) {
        // Firefox puts a box that scrolls in the Tab order. The row of tabs scrolls at this width.
        const stops = await tabTo(page, 'tab-changes')
        assert.ok(!stops.includes('tabs'), 'the row of tabs is a stop of its own')
        await page.locator('.row').first().focus()
        const row = await focus(page)
        await page.keyboard.press('Enter')
        assert.equal(await focus(page), 'back')
        await audit(page, 'narrow-detail')
        assert.ok(await page.locator('#tab-changes').isVisible())
        await page.keyboard.press('Enter')
        assert.equal(await focus(page), row)
      }
      await page.close()
    }
  })

  await check('opens from disk, without a server', async () => {
    const page = await open('', { url: `${pathToFileURL(path.resolve(import.meta.dirname, '../demo/index.html'))}#matches` })
    assert.equal(await page.getAttribute('#tab-matches', 'aria-selected'), 'true')
    await page.close()
  })
  await check('folders and ZIPs: compare locally, review with the keyboard, recover and replace a slow choice', async () => {
    const example = (side) => path.resolve(import.meta.dirname, `../examples/${side}`)
    const archive = (name, files) => ({ name, mimeType: 'application/zip', buffer: makeZip(files) })
    for (const width of [390, 1280]) {
      for (const colorScheme of ['light', 'dark']) {
        const page = await open(width === 390 ? '#bundles' : '', { viewport: { width, height: 850 }, colorScheme })
        const requests = []
        page.on('request', (request) => requests.push(`${request.method()} ${request.url()}`))
        if (width === 1280) {
          await tabTo(page, 'source-sample')
          await page.keyboard.press('ArrowRight')
          await page.keyboard.press('ArrowRight')
          assert.equal(await focus(page), 'source-bundles')
        }
        assert.ok(await page.isChecked('#source-bundles'))
        await page.evaluate(() => {
          window.spoken = []
          new MutationObserver(() => window.spoken.push(document.getElementById('live').textContent))
            .observe(document.getElementById('live'), { childList: true })
        })
        await tabTo(page, 'folder-before')
        await page.setInputFiles('#folder-before', example('before'))
        await page.locator('.notice', { hasText: 'Choose the later' }).waitFor()
        await tabTo(page, 'folder-after')
        await page.setInputFiles('#folder-after', example('after'))
        await page.waitForSelector('.row')
        const announcements = await page.evaluate(() => window.spoken)
        assert.ok(announcements.some((text) => /^Reading files: \d+ of \d+/.test(text)), 'progress was announced in #live')
        assert.match(await live(page), /3 changed, 1 added, 1 removed, 1 renamed, 1 not read/)
        assert.equal(await page.locator('.row').count(), 7)
        assert.match(await page.locator('.row', { hasText: 'garden-plan.txt' }).textContent(), /Inferred/)
        await audit(page, `folders-${width}-${colorScheme}`)
        const scan = page.locator('.row', { hasText: 'scanned-map.pdf' })
        const scanId = await scan.getAttribute('id')
        await tabTo(page, scanId)
        await page.keyboard.press('Enter')
        assert.equal(await focus(page), width === 390 ? 'back' : scanId)
        assert.match(await page.textContent('.why'), /pictures[\s\S]+Next step:/)
        if (width === 390) {
          await page.keyboard.press('Enter')
          assert.equal(await focus(page), scanId)
        }
        assert.ok((await page.evaluate(() => document.getElementById('folder-before').files.length)) > 0, 'the chosen folder survives a redraw')
        await page.setInputFiles('#zip-after', archive('notes.zip', { '../notes.txt': 'bad path' }))
        await page.waitForSelector('.notice-error')
        assert.match(await page.textContent('.notice-error'), /unsafe/i)
        assert.equal(await page.locator('.row').count(), 0)
        assert.equal(await page.inputValue('#zip-after'), '')
        assert.equal(await page.evaluate(() => document.getElementById('folder-after').files.length), 0)
        const before = archive('before.zip', { 'notes.txt': 'Read two chapters.' })
        await page.setInputFiles('#zip-before', before)
        await page.setInputFiles('#zip-after', before)
        await page.locator('.notice', { hasText: 'No changes' }).waitFor()
        await page.evaluate(() => {
          const { arrayBuffer } = Blob.prototype
          Blob.prototype.arrayBuffer = function () {
            if (this.name !== 'slow.zip') return arrayBuffer.call(this)
            return new Promise((done) => { window.finishZip = () => done(arrayBuffer.call(this)) })
          }
        })
        await page.setInputFiles('#zip-after', { ...before, name: 'slow.zip' })
        await page.waitForSelector('.notice-loading')
        await page.setInputFiles('#zip-after', archive('new.zip', { 'notes.txt': 'Read three chapters.' }))
        await page.waitForSelector('.row')
        await page.evaluate(() => window.finishZip())
        await page.waitForTimeout(50)
        await page.locator('.row').press('Enter')
        assert.equal(await page.textContent('.detail-pane del'), 'Taken out: two')
        assert.equal(await page.textContent('.detail-pane ins'), 'Put in: three')
        await audit(page, `zips-${width}-${colorScheme}`)
        await page.setInputFiles('#zip-before', archive('copies-a.zip', { 'copy-1.txt': 'Same note.', 'copy-2.txt': 'Same note.' }))
        await page.setInputFiles('#zip-after', archive('copies-b.zip', { 'copy-1.txt': 'Same note.', 'copy-3.txt': 'Same note.' }))
        await page.waitForSelector('.row')
        assert.match(await page.textContent('.row'), /Ambiguous match/)
        assert.deepEqual(requests, [], 'selecting files must not contact a server')
        await page.close()
      }
    }
    // Also compare folders and ZIPs when opened directly from disk, without a server.
    const disk = await open('', { url: `${pathToFileURL(path.resolve(import.meta.dirname, '../demo/index.html'))}#bundles` })
    const diskRequests = []
    disk.on('request', (request) => diskRequests.push(`${request.method()} ${request.url()}`))
    await disk.setInputFiles('#folder-before', example('before'))
    await disk.setInputFiles('#folder-after', example('after'))
    await disk.waitForSelector('.row')
    assert.match(await live(disk), /3 changed, 1 added, 1 removed, 1 renamed, 1 not read/)
    await disk.setInputFiles('#zip-before', archive('a.zip', { 'notes.txt': 'Read two chapters.' }))
    await disk.setInputFiles('#zip-after', archive('b.zip', { 'notes.txt': 'Read three chapters.' }))
    await disk.waitForSelector('.row')
    await disk.locator('.row').press('Enter')
    assert.equal(await disk.textContent('.detail-pane del'), 'Taken out: two')
    assert.equal(await disk.textContent('.detail-pane ins'), 'Put in: three')
    assert.deepEqual(diskRequests, [], 'disk mode must not contact a server')
    await disk.close()
  })
  await browser.close()
}

for (const name of browsers) {
  try {
    await run(name)
  } catch (error) {
    report.checks.push({ browser: name, check: 'start and finish', passed: false, error: error.message })
    console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`)
  }
}
server.close()
server.closeAllConnections()
const failed = report.checks.filter((entry) => !entry.passed).length
report.passed = failed === 0 && report.checks.length > 0
if (flag('--out')) writeFileSync(flag('--out'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`${report.checks.length - failed} of ${report.checks.length} checks passed`)
process.exitCode = report.passed ? 0 : 1
