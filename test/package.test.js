import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import * as core from '../index.js'
import * as browser from '../browser.js'
import { createDemoServer } from '../demo/serve.mjs'
import { buildBundle } from '../scripts/build-demo.mjs'
import { utf8ByteLength } from '../src/bytes.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = (file) => readFileSync(path.join(root, file), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('packaging: every relative link in a packed document points to a packed file', () => {
  const isPacked = (file) =>
    ['README.md', 'LICENSE', 'package.json'].includes(file) ||
    pkg.files.some((entry) => file === entry || file.startsWith(`${entry}/`))
  const documents = ['README.md', 'CHANGELOG.md', ...readdirSync(path.join(root, 'docs')).map((name) => `docs/${name}`)]
  let links = 0
  for (const document of documents) {
    for (const [, target] of read(document).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|#)/.test(target)) continue
      const file = path.posix.normalize(path.posix.join(path.posix.dirname(document), target.split('#')[0])).replace(/\/$/, '')
      assert.ok(existsSync(path.join(root, file)), `${document} links to missing ${target}`)
      assert.ok(isPacked(file), `${document} links to ${target}, which is not in the package`)
      links += 1
    }
  }
  assert.ok(links > 20)
})

test('packaging: the core and browser entry load no Node modules, and the package has no dependencies', () => {
  const seen = new Set()
  const visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const [, specifier] of read(file).matchAll(/from '([^']+)'/g)) {
      assert.ok(specifier.startsWith('.'), `${file} imports ${specifier}`)
      visit(path.posix.join(path.posix.dirname(file), specifier))
    }
  }
  visit('browser.js')
  assert.ok(seen.has('src/external.js'))
  assert.deepEqual(Object.keys(browser).sort(), Object.keys(core).sort())
  assert.equal(pkg.private, true)
  for (const key of ['dependencies', 'peerDependencies', 'optionalDependencies']) assert.equal(pkg[key], undefined)
})

test('BD-13: the demo bundle is current and runs with browser globals only', async () => {
  assert.equal(read('demo/app.bundle.js'), buildBundle(), 'run npm run build:demo')
  // Load the core half of the bundle without Buffer or process.
  const result = vm.runInNewContext(
    buildBundle('browser.js').replace(/load\("browser\.js"\)\n\}\)\(\)/, 'globalThis.api = load("browser.js")\n})()') +
      `;const rows = ['{"type":"header","scope":"s","bundle":"b","version":"1","revision":"r1","parentRevision":null}',
        '{"type":"item","revision":"r1","id":"a","label":"é\u{1F600}","content":"c"}', '{"type":"end","revision":"r1","complete":true,"totalItems":1}'].join('\\n')
      ;[typeof Buffer, typeof process, api.importManifestJsonl(rows).items[0].label]`,
    { TextDecoder, TextEncoder },
  )
  assert.deepEqual([...result], ['undefined', 'undefined', 'é\u{1F600}'])
})

test('utf8ByteLength without Buffer matches Buffer, including lone surrogates', () => {
  const source = read('src/bytes.js').replace(/^export /gm, '')
  const portable = vm.runInNewContext(`${source}; utf8ByteLength`)
  for (const text of ['', 'abc', 'é', '\u{1F600}', '\uD800', '\uDC00', 'a\uD800b', '\uD800\uD800\uDC00', '\uFFFF']) {
    assert.equal(portable(text), Buffer.byteLength(text))
    assert.equal(utf8ByteLength(text), Buffer.byteLength(text))
  }
})

test('BD-13: the demo server listens locally and serves only its own files', async () => {
  const server = createDemoServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const page = await fetch(base)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/)
    const html = await page.text()
    for (const [, target] of html.matchAll(/(?:href|src)="((?!data:|#)[^"]+)"/g)) {
      assert.equal((await fetch(`${base}/${target}`)).status, 200, target)
    }
    for (const target of ['/serve.mjs', '/../package.json', '/%2e%2e/package.json', '/constructor', '/vendor/']) {
      assert.equal((await fetch(base + target)).status, 404, target)
    }
    assert.equal((await fetch(base, { method: 'POST' })).status, 404)
    // Every icon the app names exists in the page.
    const symbols = new Set([...html.matchAll(/<symbol id="icon-([^"]+)"/g)].map((m) => m[1]))
    const used = [...read('demo/app.js').matchAll(/icon(?:: |\()'([a-z0-9-]+)'/g)].map((m) => m[1])
    assert.ok(used.length > 10)
    for (const name of used) assert.ok(symbols.has(name), name)
  } finally {
    server.close()
  }
})

test('BD-25: the package includes the bundle API, command and samples but no handoff', () => {
  assert.deepEqual(pkg.exports['./bundle'], { types: './bundle.d.ts', default: './src/bundle.js' })
  assert.deepEqual(pkg.bin, { 'bundle-diff': 'bin/bundle-diff.mjs' })
  for (const item of ['bin', 'examples', 'bundle.d.ts']) assert.ok(pkg.files.includes(item))
  assert.deepEqual(pkg.files.filter((item) => item.startsWith('docs')), [
    'docs/ABOUT.md', 'docs/ARCHITECTURE.md', 'docs/BENCHMARKS.md', 'docs/MIGRATION.md',
    'docs/REQUIREMENTS.md', 'docs/ROADMAP.md', 'docs/TESTING.md',
  ])
})

test('BD-25: example folders match the generator byte for byte', async () => {
  const { execFileSync } = await import('node:child_process')
  execFileSync(process.execPath, ['scripts/make-examples.mjs', '--check'], { cwd: root })
})
