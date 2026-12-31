import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as api from '../src/bundle.js'
import { docxFiles, makeZip, rels, xlsxFiles } from './document-fixtures.js'
import { buildXrefPdf } from './oracle-helpers.js'

const { compareBundles, formatBundleReport, openZipBundle } = api
const root = fileURLToPath(new URL('..', import.meta.url))
const run = (...args) => spawnSync(process.execPath, ['bin/bundle-diff.mjs', ...args], { cwd: root, encoding: 'utf8' })
const example = (name) => [`examples/before/${name}`, `examples/after/${name}`]
const HELP = 'Run "bundle-diff --help" for options.'

async function folder(t, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'single-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, data] of Object.entries(files)) await writeFile(join(dir, name), data)
  return dir
}
function ok(...args) {
  const result = run(...args)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  return result.stdout
}
function fails(...args) {
  const result = run(...args)
  assert.equal(result.status, 2, result.stdout)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr.trim().split('\n').length, 1, result.stderr)
  return result.stderr
}
const docx = (text) => makeZip(docxFiles(`<w:p><w:r><w:t>Hello.</w:t></w:r></w:p><w:p><w:r><w:t>${text}</w:t></w:r></w:p>`))

test('two workbooks are compared by cell, not by the XML files inside them', () => {
  const out = ok(...example('weather-log.xlsx'))
  assert.match(out, /^Compared weather-log\.xlsx \(1 file\) with weather-log\.xlsx \(1 file\)$/m)
  assert.match(out, /^1 changed, 0 added, 0 removed, 0 renamed, 0 not read, 0 unchanged$/m)
  assert.match(out, /March!C5 {3}12\.5 -> 13\.5/)
  assert.match(out, /March {3}row 9 added/)
  assert.doesNotMatch(out, /xml|6 files/)
})

test('two PDFs are compared by sentence', () => {
  const out = ok(...example('release-notes.pdf'))
  assert.match(out, /page 1\n\s+- The guide keeps your last five routes on this device\.\n\s+\+ The guide keeps your last ten routes on this device\./)
})

test('two text files are compared by line', () => {
  const out = ok(...example('reading-notes.md'))
  assert.match(out, /line 7\n\s+- The second chapter takes two evenings\.\n\s+\+ The second chapter takes three evenings\./)
})

test('two scanned PDFs are not read, and never unchanged', () => {
  const out = ok(...example('scanned-map.pdf'))
  assert.match(out, /1 not read, 0 unchanged/)
  assert.match(out, /NOT READ[^]*scanned-map\.pdf {3}the pages are pictures without text \(both\)/)
  assert.equal(run(...example('scanned-map.pdf'), '--exit-code').status, 1)
})

test('two Word files with different names are compared with each other by paragraph', async (t) => {
  const dir = await folder(t, { 'before.docx': docx('Visit the beach.'), 'after.docx': docx('Visit the forest.') })
  const paths = [join(dir, 'before.docx'), join(dir, 'after.docx')]
  const out = ok(...paths)
  assert.match(out, /word\/document\.xml, paragraph 2\n\s+- Visit the beach\.\n\s+\+ Visit the forest\./)
  assert.match(out, /before\.docx -> after\.docx/)
  assert.doesNotMatch(out, /Content_Types|<w:|please confirm/)
  const report = await compareBundles(paths[0], pathToFileURL(paths[1]))
  assert.deepEqual([report.added.length, report.removed.length, report.renamed.length], [0, 0, 1])
  // The caller named both files, so the pair is not a guess.
  assert.deepEqual(report.renamed[0].identity, { basis: 'id', inferred: false })
  assert.equal(report.renamed[0].requiresConfirmation, false)
  assert.equal(report.renamed[0].contentChanged, true)
  assert.equal(report.before.kind, 'file')
  assert.equal(run(paths[0], paths[0], '--exit-code').status, 0)
})

test('two ZIP archives still open as archives, with the same report', () => {
  assert.equal(ok('examples/before.zip', 'examples/after.zip'), `Compared before.zip (1 file) with after.zip (1 file)

1 changed, 0 added, 0 removed, 0 renamed, 0 not read, 0 unchanged

CHANGED
  release-notes.pdf
    page 1
      - The guide keeps your last five routes on this device.
      + The guide keeps your last ten routes on this device.
    page 1: edited
`)
})

test('archives are recognized by content when the name does not say .zip', async (t) => {
  const zip = (word) => makeZip({ 'notes/a.txt': `Meet at the ${word}.` })
  const dir = await folder(t, { 'v1.bundle': zip('pier'), v2: zip('gate'), 'office.zip': docx('Hi.'), 'bad.zip': 'not an archive' })
  const report = await compareBundles(join(dir, 'v1.bundle'), join(dir, 'v2'))
  assert.deepEqual([report.before.kind, report.changed[0].afterPath], ['zip', 'notes/a.txt'])
  // An explicit .zip name always means an archive, whatever it holds.
  assert.equal((await compareBundles(join(dir, 'office.zip'), join(dir, 'office.zip'))).before.files, 3)
  assert.match(fails(join(dir, 'bad.zip'), join(dir, 'bad.zip')), /invalid bundle archive/)
})

test('documents are recognized by content when the name does not help', async (t) => {
  const deck = (word) => makeZip({
    '[Content_Types].xml': docxFiles('')['[Content_Types].xml'],
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': `<p:presentation xmlns:p="urn:p">${word}</p:presentation>`,
  })
  const dir = await folder(t, {
    'a.bin': docx('Visit the beach.'), 'b.bin': docx('Visit the forest.'),
    'a.pptx': deck('one'), 'b.pptx': deck('two'), 'a.odt': makeZip({ mimetype: 'x', 'content.xml': 'one' }),
    'b.odt': makeZip({ mimetype: 'x', 'content.xml': 'two' }), 'broken.docx': 'PK\x03\x04 cut', 'signature.txt': 'PK\x03\x04 starts a ZIP.',
  })
  const pair = (a, b) => compareBundles(join(dir, a), join(dir, b))
  assert.equal((await pair('a.bin', 'b.bin')).renamed[0].details.textChanges[0].after, 'Visit the forest.')
  for (const ext of ['pptx', 'odt']) {
    const [entry] = (await pair(`a.${ext}`, `b.${ext}`)).renamed
    assert.deepEqual([entry.contentChanged, entry.details.coverage], [true, 'bytes'], ext)
  }
  assert.equal((await pair('broken.docx', 'a.bin')).unread[0].reason, 'damaged')
  assert.equal((await pair('signature.txt', 'signature.txt')).unchangedCount, 1)
})

test('a file named directly is never skipped and keeps its limits and reasons', async (t) => {
  const book = (n) => makeZip(xlsxFiles([{ id: 1, name: 'Log', rows: `<row r="1"><c r="A1"><v>${n}</v></c></row>` }]))
  const dir = await folder(t, { '~$log.xlsx': book(1), 'log.xlsx': book(2), 'cut.pdf': buildXrefPdf([{ text: 'Map' }]).subarray(0, 40) })
  const report = await compareBundles(join(dir, '~$log.xlsx'), join(dir, 'log.xlsx'))
  assert.equal(report.renamed[0].details.cells.length, 1)
  assert.deepEqual(report.before.skipped, [])
  const cut = await compareBundles(join(dir, 'cut.pdf'), join(dir, 'cut.pdf'))
  assert.deepEqual([cut.unread[0].reason, cut.unchangedCount], ['damaged', 0])
  const small = await compareBundles(join(dir, 'log.xlsx'), join(dir, 'log.xlsx'), { limits: { maxFileBytes: 10 } })
  assert.deepEqual([small.unread[0].reason, small.unchangedCount], ['tooLarge', 0])
  await assert.rejects(compareBundles(join(dir, 'log.xlsx'), join(dir, 'log.xlsx'), { limits: { maxTotalBytes: 10 } }), { code: 'LIMIT_EXCEEDED' })
})

test('openFileBundle opens one file as a source', async (t) => {
  const dir = await folder(t, { 'a.txt': 'Rain.' })
  const source = await api.openFileBundle(pathToFileURL(join(dir, 'a.txt')))
  assert.deepEqual([source.kind, source.name, source.entries.map(({ path, size }) => [path, size])], ['file', 'a.txt', [['a.txt', 5]]])
  assert.equal(new TextDecoder().decode(await source.entries[0].read()), 'Rain.')
  await writeFile(join(dir, 'a.txt'), 'Rain and wind.')
  await assert.rejects(source.entries[0].read(), { code: 'damaged' })
  await symlink(join(dir, 'a.txt'), join(dir, 'link.txt'))
  for (const input of [dir, join(dir, 'missing.txt'), join(dir, 'link.txt'), '']) {
    await assert.rejects(api.openFileBundle(input), { code: 'NOT_FOUND', message: 'bundle not found' })
  }
  await assert.rejects(api.openFileBundle(join(dir, 'a.txt'), { other: 1 }), { message: 'invalid options' })
  await assert.rejects(api.openFileBundle(42), { message: 'invalid bundle source' })
})

test('IDs from the caller still decide how two files are paired', async (t) => {
  const dir = await folder(t, { 'a.txt': 'Rain.', 'b.txt': 'Wind.' })
  const report = await compareBundles(join(dir, 'a.txt'), join(dir, 'b.txt'),
    { ids: { before: { 'a.txt': '1' }, after: { 'b.txt': '2' } } })
  assert.deepEqual([report.removed.length, report.added.length], [1, 1])
})

test('a file against a folder or an archive stops with a fixed message', async (t) => {
  const dir = await folder(t, { 'private-name.txt': 'Rain.' })
  await mkdir(join(dir, 'private-folder'))
  const file = join(dir, 'private-name.txt')
  for (const other of [join(dir, 'private-folder'), 'examples/before', 'examples/before.zip']) {
    for (const pair of [[file, other], [other, file]]) {
      const message = fails(...pair)
      assert.match(message, /cannot compare a single file with a folder or ZIP archive/)
      assert.match(message, /two files, or two folders or ZIP archives/)
      assert.doesNotMatch(message, /private|examples/)
    }
  }
  await assert.rejects(compareBundles(file, dir), { code: 'MIXED_INPUTS' })
  // A folder against an archive is a supported pair.
  assert.equal(run('examples/before', 'examples/after.zip').status, 0)
})

test('short flags, exit codes and hints lead a new reader to the options', () => {
  assert.equal(ok('-h'), ok('--help'))
  assert.equal(ok('-V'), ok('--version'))
  const help = ok('--help')
  assert.match(help, /-h, --help/)
  assert.match(help, /--max-changes <n> .*\(default 20\)/)
  assert.match(help, /-V, --version/)
  assert.match(help, /Exit codes:\n[^]*0 [^]*--exit-code[^]*1 [^]*2 /)
  for (const args of [[], ['examples/before'], ['examples/before', 'examples/after', 'extra'], ['--secret-flag'], ['-x'],
    ['examples/before', 'examples/after', '--format', 'secret-format'], ['examples/before', 'examples/after', '--format']]) {
    const message = fails(...args)
    assert.ok(message.includes(HELP), message)
    assert.doesNotMatch(message, /secret|extra|examples/)
  }
  assert.notEqual(fails(), fails('--secret-flag'))
})

test('Markdown nests changes without broken bullets and leaves plain names readable', async () => {
  const zip = (files) => openZipBundle(makeZip(files))
  const report = await compareBundles(
    zip({ 'release-notes_v1.2 (final).md': 'We ship on Monday.', '1. plan.txt': 'Dig.', '- a_b_ c.txt': 'Dig.', 'www.txt': 'See https://a.example/x or www.b.example.' }),
    zip({ 'release-notes_v1.2 (final).md': '# *We* ship on [Friday](x) <b>.', '1. plan.txt': 'Dug.', '- a_b_ c.txt': 'Dug.', 'www.txt': 'See https://a.example/y or www.b.example.' }))
  const md = formatBundleReport(report, { format: 'markdown' })
  assert.doesNotMatch(md, /^\s*- +[-+] /m)
  assert.ok(md.includes('\n- release-notes_v1.2 (final).md\n  - line 1\n    - before: We ship on Monday.\n    - after: '), md)
  assert.ok(md.includes('\\*We\\* ship on \\[Friday\\](x) \\<b\\>.'), md)
  // These would start a list or emphasis, or become a live link.
  assert.ok(md.includes('\n- 1\\. plan.txt\n'), md)
  assert.ok(md.includes('\n- \\- a_b\\_ c.txt\n'), md)
  assert.doesNotMatch(md, /https:\/\/|www\.b/)
})

test('unread files say when their bytes are equal', async () => {
  const zip = (seed) => openZipBundle(makeZip({ 'map.pdf': buildXrefPdf([{ imageOnly: true, imageSeed: seed }]) }))
  const same = formatBundleReport(await compareBundles(zip('a'), zip('a')))
  assert.match(same, /map\.pdf {3}the pages are pictures without text \(both\) \(identical bytes\)/)
  assert.doesNotMatch(formatBundleReport(await compareBundles(zip('a'), zip('b'))), /identical bytes/)
})

test('the summary counts renamed files that were also edited', async () => {
  const zip = (files) => openZipBundle(makeZip(files))
  const ids = { before: { a: '1', b: '2' }, after: { c: '1', d: '2' } }
  const text = formatBundleReport(await compareBundles(zip({ a: 'Rain.', b: 'Wind.' }), zip({ c: 'Snow.', d: 'Wind.' }), { ids }))
  assert.match(text, /, 2 renamed \(1 also edited\), 0 not read/)
  assert.match(ok('examples/before', 'examples/after'), /, 1 renamed, 1 not read/)
})

test('added and removed rows show their first values', async () => {
  const cell = (ref, value) => typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>`
    : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`
  const row = (r, values) => `<row r="${r}">${values.map((v, i) => cell(String.fromCharCode(65 + i) + r, v)).join('')}</row>`
  const base = [1, 2, 3, 4].map((n) => row(n, [n, `Station ${n}`]))
  const book = (...rows) => openZipBundle(makeZip({ 'log.xlsx': makeZip(xlsxFiles([{ id: 1, name: 'Log', rows: rows.join('') }])) }))
  const long = [5, 'Harbor_Point', 'x'.repeat(100), 1, 2, 3, 4, 5]
  const [small, big] = [book(...base), book(...base, row(5, long))]
  assert.match(formatBundleReport(await compareBundles(small, big)),
    /^ {4}Log {3}row 5 added: 5 \| Harbor_Point \| x{39}… \| 1 \| 2 \| 3 \| …$/m)
  assert.match(formatBundleReport(await compareBundles(big, small)), /row 5 removed: 5 \| Harbor_Point/)
  assert.match(ok('examples/before', 'examples/after'), /^ {4}March {3}row 9 added: .+$/m)
})

test('the README shows the real output of the quick start', async () => {
  const readme = await readFile(join(root, 'README.md'), 'utf8')
  assert.ok(readme.includes('```text\n' + ok('examples/before', 'examples/after') + '```'))
})
