import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { openFilesBundle } from '../src/bundle/files.js'
import { docxFiles, makeZip } from './document-fixtures.js'

async function folder(t, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'repair-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, data] of Object.entries(files)) await writeFile(join(dir, name), data)
  return dir
}
const docx = (text) => makeZip(docxFiles(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`))
const file = (name, text) => ({ kind: 'file', name, unlisted: [], skipped: [],
  entries: text === undefined ? [] : [{ path: name, size: Buffer.byteLength(text), problem: null, read: async () => Buffer.from(text) }] })

test('a text file that starts like a ZIP is compared as text when it has no known extension', async (t) => {
  const dir = await folder(t, { 'pk-text.out': 'PK\x03\x04 starts a ZIP. We meet on Monday.', 'pk-text2.out': 'PK\x03\x04 starts a ZIP. We meet on Friday.' })
  const report = await compareBundles(join(dir, 'pk-text.out'), join(dir, 'pk-text2.out'))
  assert.equal(report.before.kind, 'file')
  assert.deepEqual(report.renamed[0].details.textChanges.map(({ before, after }) => [before, after]), [['We meet on Monday.', 'We meet on Friday.']])
})

test('the entry limit for archives does not reject one Office file without a known extension', async (t) => {
  const dir = await folder(t, { 'a.bin': docx('Visit the beach.'), 'b.bin': docx('Visit the forest.'), 'v1.bundle': makeZip({ a: '1', b: '2', c: '3' }) })
  const report = await compareBundles(join(dir, 'a.bin'), join(dir, 'b.bin'), { limits: { maxEntries: 2 } })
  assert.equal(report.before.kind, 'file')
  assert.equal(report.renamed[0].details.textChanges[0].after, 'Visit the forest.')
  // It still applies to an archive.
  await assert.rejects(compareBundles(join(dir, 'v1.bundle'), join(dir, 'v1.bundle'), { limits: { maxEntries: 2 } }), { code: 'LIMIT_EXCEEDED' })
})

test('a file without read permission is listed as not read', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const dir = await folder(t, { 'unreadable.bin': 'secret', 'ok.bin': 'plain' })
  await chmod(join(dir, 'unreadable.bin'), 0)
  const report = await compareBundles(join(dir, 'unreadable.bin'), join(dir, 'ok.bin'))
  assert.deepEqual(report.unread.map(({ reason, side }) => [reason, side]), [['notPermitted', 'before']])
  assert.equal(report.complete, false)
})

test('a source of kind file without an entry is compared without a crash', async () => {
  const report = await compareBundles(file('a.txt'), file('b.txt', 'Rain.'))
  assert.deepEqual([report.added.map((row) => row.afterPath), report.removed, report.renamed], [['b.txt'], [], []])
  assert.equal((await compareBundles(file('a.txt'), file('b.txt'))).complete, true)
})

test('a single file against files picked in a browser is a mixed input', async () => {
  const picked = openFilesBundle([new File(['Rain.'], 'a.txt')])
  for (const pair of [[picked, file('a.txt', 'Rain.')], [file('a.txt', 'Rain.'), picked]]) {
    await assert.rejects(compareBundles(...pair), { code: 'MIXED_INPUTS' })
  }
})

test('Markdown reports do not turn addresses into links or row values into table cells', async () => {
  const mail = await compareBundles(openZipBundle(makeZip({ 'a.txt': 'Write to ann.lee+x@mail.example now.' })), openZipBundle(makeZip({ 'a.txt': 'Write to bob@mail.example now.' })))
  const md = formatBundleReport(mail, { format: 'markdown' })
  assert.ok(md.includes('ann.lee+x\\@mail.example') && md.includes('bob\\@mail.example'), md)
  assert.ok(formatBundleReport(mail).includes('bob@mail.example'))
  const row = { kind: 'inserted', sheetId: '1', sheetName: 'Log', beforeRow: null, afterRow: 2, cellCount: 2, ambiguous: false,
    cells: [{ col: 1, value: 'a|b', formula: null }, { col: 2, value: 5, formula: null }] }
  const side = { name: 'a', files: 1, complete: true, root: null, skipped: [] }
  const report = { before: side, after: side, changed: [{ beforePath: 'x', afterPath: 'x', details: { textChanges: [], textChangesOmitted: 0, aligned: true, rows: [row], coverage: 'content' } }],
    added: [], removed: [], renamed: [], unread: [], unchangedCount: 0, suggestions: [] }
  assert.ok(formatBundleReport(report, { format: 'markdown' }).includes('row 2 added: a\\|b \\| 5'))
  assert.ok(formatBundleReport(report).includes('row 2 added: a|b | 5'))
})
