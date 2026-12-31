import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { makeZip, rels, xlsxFiles } from './document-fixtures.js'

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const letter = (c) => String.fromCharCode(65 + c)
const cell = (ref, v, style) => typeof v === 'string' ? `<c r="${ref}"${style} t="inlineStr"><is><t>${v}</t></is></c>` : `<c r="${ref}"${style}><v>${v}</v></c>`
const sheet = (rows, styles = {}) => rows.map((values, r) => `<row r="${r + 1}">${values.map((v, c) => v === null ? '' : cell(`${letter(c)}${r + 1}`, v, styles[c] ? ` s="${styles[c]}"` : '')).join('')}</row>`).join('')
const ROWS = [['Day', 'Item', 'Price', 'Count', 'Place'], ...Array.from({ length: 8 }, (_, i) => [`Day ${i}`, `Item ${i * 7}`, 100 + i * 13, i * 3 + 1, `Pier ${i * 5}`])]
const put = (rows, at, values) => rows.map((row, i) => [...row.slice(0, at), values[i] ?? null, ...row.slice(at)])
const REGION = ['Region', ...Array.from({ length: 8 }, (_, i) => `Zone ${i * 11}`)]
const WIDE = put(ROWS, 2, REGION)
function book(rows, { head = '', tail = '', styles, notes } = {}) {
  const files = xlsxFiles([{ id: 1, name: 'Stock', rows: '' }])
  files['xl/worksheets/sheet1.xml'] = `<worksheet xmlns="${S}">${head}<sheetData>${sheet(rows, styles)}</sheetData>${tail}</worksheet>`
  if (notes) {
    files['xl/worksheets/_rels/sheet1.xml.rels'] = rels([['rId3', 'comments', '../comments1.xml']])
    files['xl/comments1.xml'] = `<comments xmlns="${S}"><authors><author>Ann</author></authors><commentList>${notes.map(([ref, text]) => `<comment ref="${ref}" authorId="0"><text><t>${text}</t></text></comment>`).join('')}</commentList></comments>`
  }
  return makeZip(files)
}
async function compare(before, after, options) {
  const report = await compareBundles(...[before, after].map((data) => openZipBundle(makeZip({ 'a.xlsx': data }))), options)
  return { details: report.changed[0]?.details, text: formatBundleReport(report) }
}

test('columns: styles, widths, ranges and filters that only move along with a column are no other change, both ways', async () => {
  const [head, wideHead] = ['<cols><col min="1" max="2" width="9"/><col min="3" max="5" width="20" customWidth="1"/></cols>',
    '<cols><col min="1" max="2" width="9"/><col min="3" max="3" width="33"/><col min="4" max="6" width="20" customWidth="1"/></cols>']
  const tail = (price, count, end, id) => `<autoFilter ref="A1:${end}9"><filterColumn colId="${id}"><filters><filter val="1"/></filters></filterColumn></autoFilter><mergeCells><mergeCell ref="A12:${count}12"/></mergeCells><conditionalFormatting sqref="${price}2:${count}9"><cfRule type="expression"><formula>$${price}2&gt;3</formula></cfRule></conditionalFormatting>`
  const narrow = book(ROWS, { head, tail: tail('C', 'D', 'E', 3), styles: { 0: 1, 2: 2 } })
  const wide = book(WIDE, { head: wideHead, tail: tail('D', 'E', 'F', 4), styles: { 0: 1, 2: 4, 3: 2 } })
  for (const [before, after, kind] of [[narrow, wide, 'inserted'], [wide, narrow, 'removed']]) {
    const { details } = await compare(before, after)
    assert.deepEqual(details.columns.map((c) => [c.kind, c.afterCol ?? c.beforeCol, c.header]), [[kind, 'C', 'Region']])
    assert.deepEqual([details.cells, details.rows, details.otherParts, details.mixedParts], [[], [], undefined, undefined], kind)
  }
  // The same sheet with one setting that did not move along.
  for (const [aspect, more] of [
    ['mergedCells', { tail: tail('D', 'E', 'F', 4).replace('A12:E12', 'A12:D12') }], ['filter', { tail: tail('D', 'E', 'F', 3) }],
    ['conditionalFormatting', { tail: tail('D', 'E', 'F', 4).replace('$D2', '$C2') }], ['columnWidths', { head: wideHead.replace('width="20"', 'width="21"') }],
    ['cellFormatting', { styles: { 0: 1, 2: 4, 3: 3 } }],
  ]) {
    const { details } = await compare(narrow, book(WIDE, { head: wideHead, tail: tail('D', 'E', 'F', 4), styles: { 0: 1, 2: 4, 3: 2 }, ...more }))
    assert.deepEqual(details.mixedParts?.map((m) => m.aspects), [[aspect]], aspect)
  }
})

test('columns: rows, notes and a value in a row of its own still fit beside an inserted column', async () => {
  const later = [...WIDE.slice(0, 4), ['Day x', 'Item x', 'Zone x', 1, 2, 'Pier x'], ...WIDE.slice(4)]
  const both = await compare(book(ROWS, { styles: { 2: 2 } }), book(later, { styles: { 3: 2 } }))
  assert.deepEqual([both.details.columns.length, both.details.rows.length, both.details.cells.length, both.details.mixedParts], [1, 1, 0, undefined])
  const alone = await compare(book(ROWS), book([...WIDE, [null, null, 'Zone total']]))
  assert.deepEqual([alone.details.columns.length, alone.details.rows, alone.details.cells, alone.details.mixedParts], [1, [], [], undefined])
  const noted = await compare(book(ROWS, { notes: [['C3', 'Ask twice.'], ['A2', 'Fine.']] }), book(WIDE, { notes: [['D3', 'Ask once.'], ['A2', 'Fine.']] }))
  assert.deepEqual(noted.details.notes.map((n) => [n.kind, n.beforeCell, n.afterCell, n.after]), [['edited', 'C3', 'D3', 'Ask once.']])
  const moved = await compare(book(ROWS, { notes: [['C3', 'Ask twice.']] }), book(WIDE, { notes: [['D3', 'Ask twice.']] }))
  assert.deepEqual([moved.details.notes, moved.details.otherParts], [undefined, undefined])
})

test('columns: alignColumns takes true or false only, and false compares by letter', async () => {
  const [before, after] = [book(ROWS), book(WIDE)]
  const plain = await compare(before, after, { alignColumns: false })
  assert.equal(plain.details.columns, undefined)
  assert.ok(plain.details.cells.length > 20)
  assert.doesNotMatch(plain.text, /\(was /)
  assert.deepEqual((await compare(before, after, { alignColumns: true })).details, (await compare(before, after)).details)
  for (const alignColumns of [null, 0, 'false', {}]) await assert.rejects(compare(before, after, { alignColumns }), { message: 'invalid options' })
  const run = (...args) => spawnSync(process.execPath, ['bin/bundle-diff.mjs', ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' })
  assert.match(run('--help').stdout, /--align-columns[^]*--no-align-columns/)
  assert.equal(run('examples/before', 'examples/after', '--align-columns', '--no-align-columns').status, 2)
  // A long title is cut, and a title from the file cannot break the report.
  const odd = await compare(before, book(put(ROWS, 2, [`*Zone*\n${'z'.repeat(80)}`, ...REGION.slice(1)])))
  assert.match(odd.text, /column C \(\*Zone\*\\u\{a\}z{32}…\) added/)
})
