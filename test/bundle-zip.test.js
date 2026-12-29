import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openFilesBundle } from '../src/bundle/files.js'
import { openBundle, openFolderBundle } from '../src/bundle/node.js'
import { openZipBundle } from '../src/bundle/zip.js'
import { makeZip } from './document-fixtures.js'

const paths = (source) => source.entries.map((entry) => entry.path)
const read = async (entry) => new TextDecoder().decode(await entry.read())
const central = (bytes) => bytes.readUInt32LE(bytes.length - 6)
const exceeds = { code: 'LIMIT_EXCEEDED', message: 'bundle exceeds limits' }
const invalid = { code: 'INVALID_ARCHIVE', message: 'invalid bundle archive' }
const unsupported = { code: 'UNSUPPORTED_ARCHIVE', message: 'unsupported bundle archive' }

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), 'bundle-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('BD-19: ZIP paths are normalized, sorted and checked before exposing any entries', () => {
  const zip = makeZip({ './Z//a.txt': 'A', './a/': '', 'a/e\u0301.txt': 'B' }, { comment: 'notes' })
  const source = openZipBundle(zip, { name: 'summer/notes.zip' })
  assert.equal(source.name, 'notes.zip')
  assert.deepEqual(paths(source), ['Z/a.txt', 'a/é.txt'])
  for (const name of ['', '.', '../a', '/a', 'a/..', 'a/../b', 'a\\b', 'C:x', './d:/x', 'a\0b', 'a\nb', 'a\x7f']) {
    assert.throws(() => openZipBundle(makeZip({ good: 'A', [name]: 'X' })), {
      code: 'UNSAFE_PATH', message: 'unsafe bundle archive',
    })
  }
  for (const [a, b] of [['./a', 'a'], ['A', 'a'], ['é', 'e\u0301'], ['x//y', 'x/y'], ['x', 'X/y'], ['x/y', 'x'], ['x/', 'x']]) {
    assert.throws(() => openZipBundle(makeZip({ [a]: '', [b]: '' })), {
      code: 'DUPLICATE_PATH', message: 'unsafe bundle archive',
    })
  }
})

test('BD-19: ZIP names use UTF-8 unless a legacy name requires CP437', () => {
  const zip = makeZip({ 'a.txt': 'summer' })
  zip[30] = zip[central(zip) + 46] = 0x82
  assert.deepEqual(paths(openZipBundle(zip)), ['é.txt'])
  zip.writeUInt16LE(1 << 11, central(zip) + 8)
  assert.throws(() => openZipBundle(zip), invalid)
})

test('BD-19: inconsistent ZIP structure is refused separately from unsupported formats', () => {
  const zip = makeZip({ a: 'A', b: 'B' })
  assert.throws(() => openZipBundle(Buffer.concat([zip, Buffer.from('x')])), invalid)
  assert.throws(() => openZipBundle(zip.subarray(0, -1)), invalid)
  assert.throws(() => openZipBundle(makeZip({ a: 'A' }, { patch: { a: { centralName: 'b' } } })), invalid)
  for (const offset of [1, zip.length + 4]) {
    assert.throws(() => openZipBundle(makeZip({ a: 'A' }, { patch: { a: { offset } } })), invalid)
  }
  const overlap = Buffer.from(zip)
  overlap.writeUInt32LE(4, central(overlap) + 20)
  assert.throws(() => openZipBundle(overlap), invalid)
  for (const at of [zip.length - 18, zip.length - 16, central(zip) + 34]) {
    const multi = Buffer.from(zip)
    multi.writeUInt16LE(1, at)
    assert.throws(() => openZipBundle(multi), unsupported)
  }
  for (const at of [zip.length - 6, central(zip) + 24, central(zip) + 42]) {
    const large = Buffer.from(zip)
    large.writeUInt32LE(0xffffffff, at)
    assert.throws(() => openZipBundle(large), unsupported)
  }
})

test('BD-19: individual unreadable ZIP entries never hide a readable neighbor', async () => {
  const patch = {
    b: { flags: 1 }, c: { method: 12 }, d: { crc: 0 }, e: { size: 1 }, f: { size: 4, method: 0 },
    g: { method: 0 },
  }
  const zip = makeZip({ a: 'target', b: 'B', c: 'C', d: 'D', e: 'Edit', f: 'F', g: 'G', h: '' }, { patch })
  zip.writeUInt32LE(0o120777 * 65536, central(zip) + 38)
  const source = openZipBundle(zip)
  const reasons = ['symlink', 'encrypted', 'unsupportedCompression', 'damaged', 'damaged', 'damaged']
  for (const [i, code] of reasons.entries()) {
    await assert.rejects(source.entries[i].read(), { code, message: 'unreadable bundle entry' })
  }
  assert.equal(await read(source.entries[6]), 'G')
  assert.equal(await read(source.entries[7]), '')
})

test('BD-19: ZIP limits apply to each file and to the whole listing, even for skipped files', async () => {
  const zip = makeZip({ a: 'A', 'a/b/c.txt': 'B' })
  assert.throws(() => openZipBundle(zip, { limits: { maxEntries: 1 } }), exceeds)
  const deep = makeZip({ 'a/b/c.txt': 'B' })
  assert.throws(() => openZipBundle(deep, { limits: { maxDepth: 1 } }), exceeds)
  const files = makeZip({ a: 'A', b: 'BB', '.DS_Store': 'C' })
  assert.throws(() => openZipBundle(files, { limits: { maxTotalBytes: 3 } }), exceeds)
  const source = openZipBundle(files, { limits: { maxFileBytes: 1, maxTotalBytes: 4 } })
  assert.equal(source.entries[1].problem, 'tooLarge')
  assert.deepEqual(source.skipped, ['.DS_Store'])
  assert.throws(() => openZipBundle(makeZip({ a: Buffer.alloc(1_048_577) })), exceeds)
  assert.throws(() => openZipBundle(makeZip({ a: Buffer.alloc(600_000), b: Buffer.alloc(600_000) })), exceeds)
})

test('BD-19: ZIP budget counts each entry once across reads without sharing mutable output', async () => {
  const zip = makeZip({ a: 'ABCDE', b: 'FGHIJ' }, { patch: { a: { method: 0 } } })
  const source = openZipBundle(new Uint8Array(zip), { limits: { maxTotalBytes: 10 } })
  const [a, b] = source.entries
  ;(await a.read())[0] = 0
  assert.equal(await read(b), 'FGHIJ')
  assert.equal(await read(a), 'ABCDE')
  assert.equal(await read(b), 'FGHIJ')
})

test('BD-19: folder, ZIP and browser listings share exclusions and deterministic relative paths', async (t) => {
  const root = await folder(t)
  const files = { 'Z.txt': 'Z', 'plan/a': 'A', 'plan/Thumbs.db': '', '.DS_Store': '', 'desktop.ini': '', '~$b': '' }
  await mkdir(join(root, 'plan'))
  const selection = []
  for (const [path, data] of Object.entries(files)) {
    await writeFile(join(root, path), data)
    const file = new File([data], path.split('/').at(-1))
    Object.defineProperty(file, 'webkitRelativePath', { value: `summer/${path}` })
    selection.push(file)
  }
  const disk = await openBundle(pathToFileURL(root))
  const web = openFilesBundle(selection)
  const archive = join(root, 'logs.zip')
  await writeFile(archive, makeZip(files))
  const zip = await openBundle(archive)
  assert.deepEqual([disk.kind, web.kind, zip.kind], ['folder', 'files', 'zip'])
  assert.equal(web.name, 'summer')
  assert.equal(zip.name, 'logs.zip')
  for (const source of [disk, web, zip]) {
    assert.deepEqual(paths(source), ['Z.txt', 'plan/a'])
    assert.deepEqual(source.skipped, ['.DS_Store', 'desktop.ini', 'plan/Thumbs.db', '~$b'])
    assert.equal(await read(source.entries[1]), 'A')
  }
  assert.throws(() => openFilesBundle(selection, { limits: { maxEntries: 2 } }), exceeds)
  await assert.rejects(openFolderBundle(root, { limits: { maxTotalBytes: 1 } }), exceeds)
  await assert.rejects(openFolderBundle(root, { limits: { maxEntries: 2 } }), exceeds)
  await assert.rejects(openFolderBundle(join(root, 'missing')), { code: 'NOT_FOUND' })
})

test('BD-19: ignored folders and links are never traversed, including on later reads', async (t) => {
  const root = await folder(t)
  for (const dir of ['.git', '__MACOSX', 'plan']) {
    await mkdir(join(root, dir))
    await writeFile(join(root, dir, 'notes.txt'), dir)
  }
  await symlink('plan', join(root, 'shortcut'), 'dir')
  const source = await openFolderBundle(root)
  assert.deepEqual(paths(source), ['plan/notes.txt', 'shortcut'])
  assert.equal(source.skipped.length, 2)
  assert.equal(source.entries[1].problem, 'symlink')
  assert.equal(await read(source.entries[0]), 'plan')
  await rename(join(root, 'plan'), join(root, 'old'))
  await symlink('old', join(root, 'plan'), 'dir')
  await assert.rejects(source.entries[0].read(), { code: 'symlink' })
  await assert.rejects(openFolderBundle(join(root, 'plan')), { code: 'NOT_FOUND' })
  await assert.rejects(openFolderBundle(`${join(root, 'plan')}/`), { code: 'NOT_FOUND' })

  await writeFile(join(root, 'live.txt'), 'hello')
  const fresh = await openFolderBundle(root)
  const live = fresh.entries.find((entry) => entry.path === 'live.txt')
  await writeFile(join(root, 'live.txt'), 'hello world')
  await assert.rejects(live.read(), { code: 'damaged' })
  await unlink(join(root, 'live.txt'))
  await symlink('old', join(root, 'live.txt'))
  await assert.rejects(live.read(), { code: 'symlink' })
})

test('BD-19: unlisted folders and unreadable files are reported without failing the listing', async (t) => {
  if (process.getuid?.() === 0) return
  const root = await folder(t)
  const blocked = join(root, 'blocked')
  const secret = join(root, 'secret.txt')
  await mkdir(blocked)
  await writeFile(join(blocked, 'inside.txt'), 'hidden')
  await writeFile(secret, 'notes')
  await chmod(blocked, 0o000)
  await chmod(secret, 0o000)
  try {
    const source = await openFolderBundle(root)
    assert.deepEqual(source.unlisted, ['blocked'])
    assert.deepEqual(paths(source), ['secret.txt'])
    await assert.rejects(source.entries[0].read(), { code: 'notPermitted' })

    await chmod(root, 0o000)
    const rootBlocked = await openFolderBundle(root)
    assert.deepEqual(rootBlocked.unlisted, [''])
    assert.deepEqual(rootBlocked.entries, [])
  } finally {
    await chmod(root, 0o700).catch(() => {})
    await chmod(blocked, 0o700).catch(() => {})
    await chmod(secret, 0o600).catch(() => {})
  }
})

test('BD-19: ZIP reader handles subarray views, runtime output budget, and invalid sources', async (t) => {
  const zip = makeZip({ a: 'ABCDE', b: 'FGHIJ' }, { patch: { a: { size: 7 } } })
  const padded = new Uint8Array(zip.length + 12)
  padded.set(zip, 7)
  const view = padded.subarray(7, 7 + zip.length)
  // Entry `a` claims 7 bytes but inflates to 5: actual output (5) leaves 5 bytes for `b`.
  const source = openZipBundle(view, { limits: { maxTotalBytes: 12 } })
  await assert.rejects(source.entries[0].read(), { code: 'damaged' })
  assert.equal(await read(source.entries[1]), 'FGHIJ')

  const lying = makeZip({ bomb: 'x'.repeat(5000), ok: 'yes' }, { patch: { bomb: { size: 4 } } })
  const safe = openZipBundle(lying)
  await assert.rejects(safe.entries[0].read(), { code: 'damaged' })
  assert.equal(await read(safe.entries[1]), 'yes')

  const root = await folder(t)
  const archive = join(root, 'a.zip')
  const link = join(root, 'link.zip')
  await writeFile(archive, makeZip({ a: '1' }))
  await symlink(archive, link)
  await assert.rejects(openBundle(link), { code: 'NOT_FOUND' })
  for (const bad of [null, 42, {}, new URL('https://example.com/a.zip')]) {
    await assert.rejects(openBundle(bad), { message: 'invalid bundle source' })
  }
  assert.throws(() => openZipBundle('not bytes'), invalid)
})

test('BD-19: opening a source validates options even for empty bundles', async () => {
  const zip = makeZip({})
  for (const options of [null, { other: 1 }, { limits: null }, { limits: { maxEntries: 0 } },
    { limits: { maxDepth: 1.5 } }, { limits: { document: { maxCells: 0 } } }, { limits: { unknown: 2 } }]) {
    assert.throws(() => openZipBundle(zip, options), { message: 'invalid options' })
    assert.throws(() => openFilesBundle([], options), { message: 'invalid options' })
    await assert.rejects(openFolderBundle('missing', options), { message: 'invalid options' })
  }
})

test('BD-19: over-depth ZIP entries fail fast before building ancestor sets', () => {
  const deepName = `${'a/'.repeat(5000)}x.txt`
  const start = performance.now()
  assert.throws(() => openZipBundle(makeZip({ [deepName]: 'hi' })), { code: 'LIMIT_EXCEEDED' })
  assert.ok(performance.now() - start < 200)
  assert.throws(() => openZipBundle(makeZip({ 'a/b/c/d/x.txt': 'hi' }), { limits: { maxDepth: 3 } }), { code: 'LIMIT_EXCEEDED' })
})
