import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compareXlsxCells } from '../src/adapters.js'
import { alignRows, pairRows } from '../src/adapters/xlsx-align.js'
import { createXmlParser } from '../src/adapters/xml-stream.js'
import { inflateRawChunks } from '../src/adapters/inflate.js'
import { expandFormula, formulaSkeleton, formulaSkeletonText, parseFormula, sameFormula } from '../src/adapters/xlsx-formula.js'
import { makeZip, rels, xlsxFiles } from './document-fixtures.js'
import { deflateRawSync } from 'node:zlib'

const letters = (col) => (col > 26 ? letters(Math.floor((col - 1) / 26)) : '') + String.fromCharCode(65 + ((col - 1) % 26))
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The XML of one cell. Text goes into `strings` when that is given, else it stands in the cell. */
function cellXml(ref, value, strings) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`
  if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`
  if (typeof value === 'string') {
    if (!strings) return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
    let index = strings.indexOf(value)
    if (index === -1) index = strings.push(value) - 1
    return `<c r="${ref}" t="s"><v>${index}</v></c>`
  }
  if (value.xml) return value.xml.replace('REF', ref)
  if (value.e) return `<c r="${ref}" t="e"><v>${value.e}</v></c>`
  const type = typeof value.v === 'string' ? ' t="str"' : ''
  return `<c r="${ref}"${type}><f>${escape(value.f)}</f>${value.v === undefined ? '' : `<v>${value.v}</v>`}</c>`
}

/** `rows` is a list of rows from row 1. An empty list is a row without cells. */
const rowsXml = (rows, strings) =>
  rows.map((cells, r) => `<row r="${r + 1}">${cells.map((value, c) => cellXml(`${letters(c + 1)}${r + 1}`, value, strings)).join('')}</row>`).join('')

/** `sheets` is `{ Name: rows }`, or a list of `[name, id, rows]`. */
function book(sheets, { shared = false, strings = [], extra } = {}) {
  const list = Array.isArray(sheets) ? sheets : Object.entries(sheets).map(([name, rows], i) => [name, i + 1, rows])
  const table = shared ? strings : null
  const parts = list.map(([name, id, rows]) => ({ name, id, rows: typeof rows === 'string' ? rows : rowsXml(rows, table) }))
  return makeZip(xlsxFiles(parts, strings.map(escape), extra))
}

const diff = (before, after, options) => compareXlsxCells(before, after, options)
const one = (before, after, options) => diff(book({ Log: before }), book({ Log: after }), options)
const cellsOf = (result) => result.cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.beforeValue, c.afterValue])
const rowsOf = (result) => result.rows.map((r) => [r.kind, r.beforeRow, r.afterRow, r.ambiguous])
const nothing = (result) => {
  assert.deepEqual([result.sheets, result.rows, result.cells, result.changesOmitted], [[], [], [], 0])
}

const weather = (n) =>
  Array.from({ length: n }, (_, i) => [`Day ${i + 1}`, 10 + ((i * 7) % 13), ['sun', 'rain', 'wind'][i % 3], i * 1.5 + 0.25, `station note ${i * 31}`])
const insertAt = (rows, at, ...added) => [...rows.slice(0, at), ...added, ...rows.slice(at)]
const withCell = (rows, row, col, value) => rows.map((cells, r) => (r === row ? cells.map((old, c) => (c === col ? value : old)) : cells))

test('BD-21: a value, a formula, both, an added and a removed cell are told apart', async () => {
  const before = [
    ['Trip', 'Cost', 'Sum', 'Note', 'Extra'],
    ['Train', 40, { f: 'B2*2', v: 80 }, null, 'window seat'],
    ['Hotel', 90, { f: 'B3*2', v: 180 }, 'late', 'quiet'],
    ['Museum', 12, { f: 'B4*2', v: 24 }, 'open', 'free on Sunday'],
  ]
  const after = [
    ['Trip', 'Cost', 'Sum', 'Note', 'Extra'],
    ['Train', 41, { f: 'B2*2', v: 80 }, 'platform 4', 'window seat'],
    ['Hotel', 90, { f: 'B3*3', v: 270 }, null, 'quiet'],
    ['Museum', 12, { f: 'B4+12', v: 24 }, 'open', 'free on Sunday'],
  ]
  const result = await one(before, after)
  assert.deepEqual(result.rows, [])
  assert.deepEqual(cellsOf(result), [
    ['value', 'B2', 'B2', 40, 41],
    ['added', 'D2', 'D2', null, 'platform 4'],
    ['valueAndFormula', 'C3', 'C3', 180, 270],
    ['removed', 'D3', 'D3', 'late', null],
    ['formula', 'C4', 'C4', 24, 24],
  ])
  assert.deepEqual(result.cells[2], {
    kind: 'valueAndFormula', sheetId: '1', sheetName: 'Log', beforeSheetName: 'Log', beforeRef: 'C3', afterRef: 'C3', row: 3, col: 3,
    beforeValue: 180, afterValue: 270, beforeType: 'number', afterType: 'number', beforeFormula: 'B3*2', afterFormula: 'B3*3', basis: 'sameRow',
  })
  assert.deepEqual([result.cells[1].beforeType, result.cells[1].afterType], ['empty', 'text'])
  assert.deepEqual(result.stats, { beforeCells: 19, afterCells: 19, unchangedCells: 15 })
})

test('BD-21: the same workbook gives nothing, and the input is not changed', async () => {
  const bytes = book({ Log: weather(300), Empty: [], Other: weather(5) }, { shared: true })
  const copy = new Uint8Array(bytes)
  const result = await diff(copy, new Uint8Array(bytes))
  nothing(result)
  assert.deepEqual(result.stats, { beforeCells: 1525, afterCells: 1525, unchangedCells: 1525 })
  assert.ok(Buffer.from(copy).equals(bytes))
})

test('BD-21: inserted and deleted rows do not change the rows below them', async () => {
  const base = weather(60)
  const added = [['Day 12b', 3, 'fog', 99.5, 'extra visit'], ['Day 12c', 4, 'hail', 98.5, 'second visit']]
  const grown = await one(base, insertAt(base, 12, ...added))
  assert.deepEqual(grown.cells, [])
  assert.deepEqual(grown.rows, added.map((cells, i) => ({
    kind: 'inserted', sheetId: '1', sheetName: 'Log', beforeRow: null, afterRow: 13 + i, cellCount: 5,
    cells: cells.map((value, c) => ({ col: c + 1, value, formula: null })), ambiguous: false,
  })))
  const shrunk = await one(insertAt(base, 12, ...added), base)
  assert.deepEqual([shrunk.cells, rowsOf(shrunk)], [[], [['removed', 13, null, false], ['removed', 14, null, false]]])
  // At both ends, and a row without cells in between.
  const ends = await one(base, [added[0], ...base.slice(0, 30), [], ...base.slice(30), added[1]])
  assert.deepEqual([ends.cells, rowsOf(ends)], [[], [['inserted', null, 1, false], ['inserted', null, 63, false]]])
})

test('BD-21: an edit is found under its new place after insertions and deletions', async () => {
  const base = weather(80)
  let after = withCell(base, 50, 3, 1234)
  after = insertAt(after, 20, ['Visit', 1, 'fog', 2, 'x'])
  after = after.filter((_, i) => i !== 5)
  after = insertAt(after, 0, ['Title'])
  const result = await one(base, after)
  assert.deepEqual(rowsOf(result), [['inserted', null, 1, false], ['removed', 6, null, false], ['inserted', null, 21, false]])
  assert.deepEqual(cellsOf(result), [['value', 'D51', 'D52', base[50][3], 1234]])
})

test('BD-21: an edit next to an insertion, in one gap, stays an edit', async () => {
  const base = weather(20)
  const extra = (n) => [`Visit ${n}`, 77 + n, 'fog', -n, `guest ${n}`]
  const edited = withCell(base, 10, 1, 500)
  for (const [name, after, inserted, ref] of [
    ['insertion above', insertAt(edited, 10, extra(1)), [11], 'B12'],
    ['insertion below', insertAt(edited, 11, extra(1)), [12], 'B11'],
    ['insertions on both sides', insertAt(insertAt(edited, 11, extra(1)), 10, extra(2), extra(3)), [11, 12, 14], 'B13'],
  ]) {
    const result = await one(base, after)
    assert.deepEqual(cellsOf(result), [['value', 'B11', ref, base[10][1], 500]], name)
    assert.deepEqual(result.rows.map((r) => [r.kind, r.afterRow]), inserted.map((row) => ['inserted', row]), name)
  }
  const removed = await one(insertAt(base, 10, extra(1)), edited)
  assert.deepEqual([cellsOf(removed), rowsOf(removed)], [[['value', 'B12', 'B11', base[10][1], 500]], [['removed', 11, null, false]]])
  // A column that says the same everywhere decides nothing.
  const status = (rows) => rows.map((cells) => [...cells, 'ok', 'ok', 'ok'])
  const same = await one(status(base), status(insertAt(edited, 10, extra(1))))
  assert.deepEqual(cellsOf(same), [['value', 'B11', 'B12', base[10][1], 500]])
})

test('BD-21: a column of row numbers changes, but the rows stay matched', async () => {
  const number = (rows) => rows.map((cells, i) => [i + 1, ...cells])
  const base = weather(30)
  const after = insertAt(withCell(base, 10, 1, 500), 10, ['Visit', 77, 'fog', 9, 'guest'])
  const result = await one(number(base), number(after))
  assert.deepEqual(rowsOf(result), [['inserted', null, 11, false]])
  assert.deepEqual(cellsOf(result).filter(([, ref]) => !ref.startsWith('A')), [['value', 'C11', 'C12', base[10][1], 500]])
  assert.equal(result.cells.filter((c) => c.col === 1 && c.afterValue === c.beforeValue + 1).length, 20)
})

test('BD-21: with equal rows, only the added or removed one is listed, and it is ambiguous', async () => {
  const same = ['Rest day', 0, 'none']
  const base = [['Day', 'Pages', 'Book'], ['Mon', 12, 'Atlas'], same, same, same, ['Fri', 30, 'Tales'], same, ['Sun', 8, 'Atlas']]
  const grown = await one(base, insertAt(base, 3, same))
  assert.deepEqual([grown.cells, grown.rows.map((r) => [r.kind, r.ambiguous])], [[], [['inserted', true]]])
  const shrunk = await one(base, base.filter((_, i) => i !== 2))
  assert.deepEqual([shrunk.cells, shrunk.rows.map((r) => [r.kind, r.ambiguous])], [[], [['removed', true]]])
  // Many copies and no unique row at all.
  const [a, b] = [['a', 1], ['b', 2]]
  const list = Array.from({ length: 400 }, (_, i) => ((i * i) % 7 < 3 ? a : b))
  const more = await one(list, insertAt(list, 100, a, b, b))
  assert.deepEqual([more.cells, more.rows.map((r) => [r.kind, r.ambiguous])], [[], Array(3).fill(['inserted', true])])
})

test('BD-21: a sum over equal rows is not a formula change, wherever the copy was added', async () => {
  const same = ['Rest', 0]
  const make = (copies, from, to) => [['Day', 'Pages'], ...Array(copies).fill(same), ['Total', { f: `SUM(B${from}:B${to})`, v: 0 }]]
  for (const [copies, from, to] of [[4, 2, 5], [4, 3, 5], [2, 2, 3]]) {
    const result = await one(make(3, 2, 4), make(copies, from, to))
    assert.deepEqual([result.cells, result.rows.length, result.rows[0].ambiguous], [[], 1, true], `${from}:${to}`)
  }
})

test('BD-21: a row that only moved is one entry', async () => {
  const base = weather(12)
  const moved = [...base.slice(0, 2), ...base.slice(3, 9), base[2], ...base.slice(9)]
  const result = await one(base, moved)
  assert.deepEqual([result.cells, rowsOf(result)], [[], [['moved', 3, 9, false]]])
  // The reference inside a moved row follows it. A real edit in it is still found.
  const formulas = (rows, edit) => rows.map((cells, i) => [...cells, { f: `B${i + 1}*${edit === i ? 'C' : 'B'}${edit === i ? i + 3 : i + 1}` }])
  assert.deepEqual((await one(formulas(base), formulas(moved))).cells, [])
  const other = formulas(moved)
  other[8] = [...other[8].slice(0, 5), { f: 'B9*B2' }]
  assert.deepEqual((await one(formulas(base), other)).cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.afterFormula]), [['formula', 'F3', 'F9', 'B9*B2']])
})

test('BD-21: lists of one or two columns pair by place when nothing else is known', async () => {
  const list = (...names) => names.map((name) => [name])
  const result = await one(list('Atlas', 'Tales', 'Maps'), list('Atlas', 'Stories', 'Maps'))
  assert.deepEqual(cellsOf(result), [['value', 'A2', 'A2', 'Tales', 'Stories']])
  assert.equal(result.cells[0].basis, 'samePosition')
  const wide = await one([['a', 1, 2, 3], ['b', 4, 5, 6]], [['a', 1, 2, 3], ['z', 7, 8, 9]])
  assert.deepEqual([wide.cells, wide.rows.map((r) => r.kind)], [[], ['removed', 'inserted']])
  const swapped = await one([['h', 0], [12, 'open'], [13, 'done']], [['h', 0], [12, 'done'], [13, 'closed']])
  assert.deepEqual(cellsOf(swapped), [['value', 'B2', 'B2', 'open', 'done'], ['value', 'B3', 'B3', 'done', 'closed']])
})

test('BD-21: string storage, number spelling, style and phonetic text are not changes', async () => {
  const rows = weather(25)
  const strings = [...new Set(rows.flat().filter((v) => typeof v === 'string'))]
  const plain = book({ Log: rows }, { shared: true, strings: [...strings] })
  nothing(await diff(plain, book({ Log: rows }, { shared: true, strings: ['unused', ...strings.toReversed()] })))
  nothing(await diff(plain, book({ Log: rows })))

  const raw = (xml) => book({ Log: `<row r="1">${xml}</row>` })
  const pairs = [
    ['<c r="A1"><v>1</v></c>', '<c r="A1" t="n" s="4"><v>1.0</v></c>'],
    ['<c r="A1"><v>100000</v></c>', '<c r="A1"><v>1E+5</v></c>'],
    ['<c r="A1" t="b"><v>1</v></c>', '<c r="A1" t="b"><v>true</v></c>'],
    ['<c r="A1"><v>1</v></c>', '<c r="A1"><v>1</v></c><c r="B1" s="3"/><c r="C1" s="3"><v></v></c>'],
    ['<c r="A1" t="str"><v>a&amp;b</v></c>', '<c r="A1" t="inlineStr"><is><r><t>a</t></r><r><rPr><b/></rPr><t><![CDATA[&b]]></t></r></is></c>'],
    ['<c r="A1" t="inlineStr"><is><t>&#x6771;</t></is></c>', '<c r="A1" t="inlineStr"><is><t>東</t><rPh sb="0" eb="1"><t>ひがし</t></rPh><phoneticPr fontId="1"/></is></c>'],
    ['<c r="B1"><v>2</v></c>', '<!-- note --><c r="B1"><v>2</v></c><?pi x?>'],
    ['<c><v>5</v></c><c><v>6</v></c>', '<c r="A1"><v>5</v></c><c r="B1"><v>6</v></c>'],
    ['<c r="B1"><v>6</v></c><c r="A1"><v>5</v></c>', '<c r="A1"><v>5</v></c><c r="B1"><v>6</v></c>'],
  ]
  for (const [a, b] of pairs) nothing(await diff(raw(a), raw(b)))

  const shared = (si) => ({ strings: [], extra: { 'xl/sharedStrings.xml': `<sst>${si}</sst>` } })
  const cell = { Log: '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' }
  nothing(await diff(book(cell, shared('<si><t>東京</t></si>')), book(cell, shared('<si><r><t>東</t></r><r><t>京</t></r><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si>'))))
})

test('BD-21: every type of value is reported as stored', async () => {
  const raw = (xml) => book({ Log: `<row r="1">${xml}<c r="H1"><v>1</v></c><c r="I1"><v>2</v></c><c r="J1"><v>3</v></c><c r="K1"><v>4</v></c></row>` })
  const result = await diff(
    raw('<c r="A1"><v>7</v></c><c r="B1" t="b"><v>0</v></c><c r="C1" t="e"><v>#DIV/0!</v></c><c r="D1" t="d"><v>2026-01-02</v></c><c r="E1"><f>1/0</f></c>'),
    raw('<c r="A1" t="inlineStr"><is><t>7</t></is></c><c r="B1" t="b"><v>1</v></c><c r="C1" t="e"><v>#N/A</v></c><c r="D1" t="d"><v>2026-01-03</v></c><c r="E1" t="e"><f>1/0</f><v>#DIV/0!</v></c>'),
  )
  assert.deepEqual(result.cells.map((c) => [c.kind, c.beforeValue, c.beforeType, c.afterValue, c.afterType]), [
    ['value', 7, 'number', '7', 'text'],
    ['value', false, 'boolean', true, 'boolean'],
    ['value', '#DIV/0!', 'error', '#N/A', 'error'],
    ['value', '2026-01-02', 'date', '2026-01-03', 'date'],
    ['value', null, 'empty', '#DIV/0!', 'error'],
  ])
})

test('BD-21: references that moved with their rows are no formula change, but saved results are values', async () => {
  const table = (rows, total) => [
    ['Item', 'Price', 'Count', 'Cost'],
    ...rows.map(([name, price, count], i) => [name, price, count, { f: `B${i + 2}*C${i + 2}`, v: price * count }]),
    ['Total', null, null, { f: `SUM(D2:D${rows.length + 1})`, v: total }],
  ]
  const rows = Array.from({ length: 10 }, (_, i) => [`Item ${i}`, i + 2, 3 * i + 1])
  const sum = (list) => list.reduce((all, [, price, count]) => all + price * count, 0)
  const more = insertAt(rows, 5, ['New item', 1, 100])
  const result = await one(table(rows, sum(rows)), table(more, sum(more)))
  assert.deepEqual(rowsOf(result), [['inserted', null, 7, false]])
  assert.deepEqual(result.rows[0].cells[3], { col: 4, value: 100, formula: 'B7*C7' })
  assert.deepEqual(result.cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.beforeFormula, c.afterFormula]), [['value', 'D12', 'D13', 'SUM(D2:D11)', 'SUM(D2:D12)']])

  // Rows deleted at the start, in the middle and at the end of a range.
  for (const gone of [[0], [4, 5, 6], [9], [8, 9]]) {
    const fewer = rows.filter((_, i) => !gone.includes(i))
    const less = await one(table(rows, 1), table(fewer, 1))
    assert.deepEqual([less.cells, less.rows.length], [[], gone.length], `${gone}`)
  }
  // The same shift without an insertion is a change.
  const edited = table(rows, sum(rows))
  edited[4] = [...edited[4].slice(0, 3), { f: 'B6*C5', v: edited[4][3].v }]
  const wrong = await one(table(rows, sum(rows)), edited)
  assert.deepEqual(wrong.cells.map((c) => [c.kind, c.afterRef, c.beforeFormula, c.afterFormula]), [['formula', 'D5', 'B5*C5', 'B6*C5']])
})

test('BD-21: a reference to an edited row between two insertions follows it', async () => {
  const base = weather(12)
  const after = insertAt(insertAt(withCell(base, 6, 1, 500), 7, ['v1', 71, 'x', 72, 'y']), 6, ['v2', 73, 'z', 74, 'w'])
  const sums = (row) => [[{ f: `Log!B${row}*2` }, 'kept', 'here']]
  const same = await diff(book({ Sums: sums(7), Log: base }), book({ Sums: sums(8), Log: after }))
  assert.deepEqual(cellsOf(same), [['value', 'B7', 'B8', base[6][1], 500]])
  const other = await diff(book({ Sums: sums(7), Log: base }), book({ Sums: sums(9), Log: after }))
  assert.deepEqual(other.cells.map((c) => c.kind), ['formula', 'value'])
})

test('BD-21: shared formulas are written out from their first cell', async () => {
  const row = (r, f) => `<row r="${r}"><c r="A${r}"><v>${r * 3}</v></c><c r="B${r}">${f}<v>${r * 6}</v></c></row>`
  const shared = row(1, '<f t="shared" ref="B1:B4" si="0">A1*2+$A$1-LOG10(A1)</f>') + [2, 3, 4].map((r) => row(r, '<f t="shared" si="0"/>')).join('')
  const plain = [1, 2, 3, 4].map((r) => row(r, `<f>A${r}*2+$A$1-LOG10(A${r})</f>`)).join('')
  nothing(await diff(book({ Log: shared }), book({ Log: plain })))
  const result = await diff(book({ Log: shared }), book({ Log: plain.replace('A3*2', 'A2*2') }))
  assert.deepEqual(result.cells.map((c) => [c.kind, c.afterRef, c.beforeFormula, c.afterFormula]), [['formula', 'B3', 'A3*2+$A$1-LOG10(A3)', 'A2*2+$A$1-LOG10(A3)']])
  await assert.rejects(diff(book({ Log: row(1, '<f t="shared" si="9"/>') }), book({ Log: plain })), { message: 'invalid office document' })
})

test('BD-21 formulas: only true references count as references', () => {
  const skeleton = (text) => formulaSkeleton(parseFormula(text))
  assert.equal(skeleton('SUM(A1:$B$20)'), skeleton('SUM(A7:$B$9)'))
  assert.notEqual(skeleton('SUM(A1:B2)'), skeleton('SUM(A1:C2)'))
  for (const [a, b] of [['LOG10(A1)', 'LOG2(A1)'], ['"A1"&B1', '"A2"&B1'], ['Table1[Day 1]', 'Table1[Day 2]'], ['1E5+A1', '1E6+A1'], ['rate_2024*2', 'rate_2025*2'], ['A1B2', 'A1B3']]) {
    assert.notEqual(skeleton(a), skeleton(b), a)
  }
  assert.equal(skeleton("'My ''log'' 3'!A1+Data2!B$2"), skeleton("Plan!A9+'x y'!B$7"))
  const shift = (text, rows, cols) => expandFormula(parseFormula(text), rows, cols)
  assert.equal(shift('A1+$A1+A$1+$A$1&"A1"+LOG10(Z9)+Log1!B2+1:3+B:$C+T[A1]', 2, 1), 'B3+$A3+B$1+$A$1&"A1"+LOG10(AA11)+Log1!C4+3:5+C:$C+T[A1]')
  assert.equal(shift('A1+B5', -2, 0), '#REF!+B3')
  // Broken input is kept as it is, and long input does not take long.
  for (const text of ["'", '"', '[', "'''''", 'A1"', '$', 'Table1[[a]', '\u{1F600}A1', `${"'".repeat(60000)}A1`]) assert.equal(shift(text, 0, 0), text)

  const map = (matches) => ({ sheet: (name) => (name === null ? { name: null, matches } : name === 'Old' ? { name: 'New', matches: (x, y) => y === x + 5 } : { name, matches: (x, y) => x === y }) })
  const same = (a, b) => sameFormula(a, b, map((x, y) => y === x + 1))
  assert.equal(same('A1+B2', 'A2+B3'), true)
  assert.equal(same('A1+B2', 'A2+B2'), false)
  assert.equal(same('A1+B2', 'A1+B2'), true)
  assert.equal(same('Old!A1:B2*C1', "'New'!A6:B7*C2"), true)
  assert.equal(same('Old!A1', 'Old!A1+0'), false)
  assert.equal(same("Other!A1+'[1]Old'!A4", "Other!A1+'[1]Old'!A4+A1"), false)
  assert.equal(same("'[1]Old'!A4+A1", "'[1]Old'!A4+A2"), true)
  assert.equal(same("'[1]Old'!A4", "'[1]Old'!A5"), false)
  assert.equal(same('SUM(1:3)', 'SUM(2:4)'), true)
  assert.equal(same('A1', '$A2'), false)
})

test('BD-21: a renamed sheet is one entry, also inside formulas', async () => {
  const sums = (name, row = 2) => [[{ f: `SUM(${name}!B1:B${row})`, v: 3 }, 'sum', 'of pages']]
  const byId = await diff(book([['Old log', 7, weather(9)], ['Sums', 8, sums("'Old log'")]]), book([['Log', 7, withCell(weather(9), 4, 1, 90)], ['Sums', 8, sums('Log')]]))
  assert.deepEqual(byId.sheets, [{ kind: 'renamed', beforeName: 'Old log', afterName: 'Log', sheetId: '7', cellCount: 45 }])
  assert.deepEqual([byId.rows, cellsOf(byId)], [[], [['value', 'B5', 'B5', 12, 90]]])
  assert.deepEqual([byId.cells[0].beforeSheetName, byId.cells[0].sheetName], ['Old log', 'Log'])

  // Other IDs, as some tools number the sheets again. Half of the rows is enough.
  const rows = weather(20)
  const byRows = await diff(book([['Plan', 1, [['x']]], ['Old', 2, rows]]), book([['New', 1, withCell(rows, 3, 1, 90)], ['Plan', 2, [['x']]]]))
  assert.deepEqual(byRows.sheets.map((s) => [s.kind, s.beforeName, s.afterName]), [['renamed', 'Old', 'New']])
  assert.equal(byRows.cells.length, 1)
  // The numbers point to one sheet and the rows to another.
  const renumbered = await diff(book([['A', 1, [['a', 1], ['b', 2]]], ['B', 2, rows]]), book([['B2', 1, rows]]))
  assert.deepEqual(renumbered.sheets.map((s) => [s.kind, s.beforeName, s.afterName]), [['renamed', 'B', 'B2'], ['removed', 'A', null]])
})

test('BD-21: sheets are matched by name first, and added and removed ones are listed', async () => {
  const [a, b] = [weather(6), weather(12).slice(6)]
  // The ID of one sheet is now used by another.
  nothing(await diff(book([['A', 1, a], ['B', 2, b]]), book([['B', 1, b], ['A', 2, a]])))
  const result = await diff(book([['A', 1, a], ['Gone', 2, [['x', 1]]]]), book([['Added', 3, b], ['A', 1, withCell(a, 0, 0, 'First')]]))
  assert.deepEqual(result.sheets, [
    { kind: 'added', beforeName: null, afterName: 'Added', sheetId: '3', cellCount: 30 },
    { kind: 'removed', beforeName: 'Gone', afterName: null, sheetId: '2', cellCount: 2 },
  ])
  assert.deepEqual([result.rows, cellsOf(result)], [[], [['value', 'A1', 'A1', 'Day 1', 'First']]])
  assert.deepEqual(result.stats, { beforeCells: 32, afterCells: 60, unchangedCells: 29 })
})

test('BD-21: a long table with a changed column and a new row stays matched by its first column', async () => {
  const make = (rate) => Array.from({ length: 30_000 }, (_, i) => [`Item ${i}`, i % 5, 'in stock', (i * 37) % 101, 'shelf', i * rate, 'a', 'b', 'c', 'd'])
  const after = make(3)
  after.splice(15_000, 0, ['Item new', 1, 'ordered', 5, 'desk', 7, 'a', 'b', 'c', 'd'])
  const result = await one(make(2), after, { maxChanges: 50 })
  assert.deepEqual([result.sheets, rowsOf(result)], [[], [['inserted', null, 15_001, false]]])
  assert.equal(result.cells.length, 50)
  assert.equal(result.changesOmitted, 30_000 - 1 - 50)
  assert.ok(result.cells.every((c) => c.col === 6 && c.beforeRef === c.afterRef))
})

test('BD-21: what is too large to pair is paired by place or reported as not aligned', async () => {
  const make = (rows, from) => Array.from({ length: rows }, (_, i) => [from + i])
  const equal = await one([['h'], ...make(2100, 0)], [['h'], ...make(2100, 10_000)], { maxChanges: 10 })
  assert.deepEqual([equal.sheets, equal.rows, equal.cells.length, equal.changesOmitted], [[], [], 10, 2090])
  assert.equal(equal.cells[0].basis, 'samePosition')
  const uneven = await one([['h'], ...make(2100, 0)], [['h'], ...make(2101, 10_000)], { maxChanges: 10 })
  assert.deepEqual(uneven.sheets, [{ kind: 'notAligned', beforeName: 'Log', afterName: 'Log', sheetId: '1', cellCount: 2102 }])
  assert.deepEqual([uneven.cells, uneven.rows.length, uneven.changesOmitted], [[], 10, 4191])
})

test('BD-21: random edits, insertions and deletions are all found, and nothing else', async () => {
  let seed = 7
  const random = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return (seed >>> 8) % n
  }
  for (let round = 0; round < 40; round += 1) {
    const rows = Array.from({ length: 30 + random(60) }, (_, i) =>
      random(4) === 0 ? ['Rest day', 0, 'none', 'ok', 'home'] : [`Day ${i}`, random(20), ['sun', 'rain'][random(2)], 'ok', `note ${random(1e6)}`],
    )
    const expected = []
    const after = []
    rows.forEach((cells, i) => {
      const what = random(12)
      if (what === 0) after.push([`Visit ${round}-${i}`, random(99) + 100, 'fog', 'new', `guest ${random(1e6)}`])
      if (what === 1 && cells[0] !== 'Rest day') return
      if (what <= 3 && cells[0] !== 'Rest day') {
        const col = 1 + random(4)
        after.push(cells.map((value, c) => (c === col ? `edit ${i}` : value)))
        expected.push([`${letters(col + 1)}${i + 1}`, `${letters(col + 1)}${after.length}`, `edit ${i}`])
      } else after.push(cells)
    })
    const strings = round % 2 ? { shared: true, strings: ['edit 3', 'ok', 'fog'] } : {}
    const result = await diff(book({ Log: rows }, { shared: true }), book({ Log: after }, strings))
    assert.deepEqual(result.cells.map((c) => [c.beforeRef, c.afterRef, c.afterValue]), expected, `round ${round}`)
    assert.equal(result.rows.filter((r) => r.kind === 'inserted').length - result.rows.filter((r) => r.kind === 'removed').length, after.length - rows.length)
    assert.ok(result.rows.every((r) => !r.ambiguous && r.cells[0].value !== 'Rest day'), `round ${round}`)
  }
})

test('BD-21: locked, damaged and oversized files fail with fixed messages', async () => {
  const good = book({ Log: weather(3) })
  const files = xlsxFiles([{ id: 1, name: 'SECRET', rows: rowsXml(weather(3)) }])
  const sheet = (rows, extra) => makeZip(xlsxFiles([{ id: 1, name: 'SECRET', rows }], [], extra))
  const path = 'xl/worksheets/sheet1.xml'
  const locked = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600), Buffer.from('EncryptedPackage', 'utf16le')])
  const long = '<row r="1"><c r="A1" t="str"><v>'
  for (const [name, bytes, message, limits] of [
    ['locked', locked, 'unsupported encrypted document'],
    ['no archive', Buffer.from('SECRET plain text that is long enough'), 'invalid zip archive'],
    ['cut off', good.subarray(0, 700), 'invalid zip archive'],
    ['wrong checksum', makeZip(files, { patch: { [path]: { crc: 1 } } }), 'invalid zip archive'],
    ['more bytes than declared', makeZip(files, { patch: { [path]: { size: 10 } } }), 'invalid zip archive'],
    ['fewer bytes than declared', makeZip(files, { patch: { [path]: { size: 9999 } } }), 'invalid zip archive'],
    ['bomb', makeZip({ ...files, big: 'a'.repeat(3_000_000) }), 'document exceeds maxCompressionRatio'],
    ['too large unpacked', good, 'document exceeds maxUncompressedBytes', { maxUncompressedBytes: 100 }],
    ['too large packed', good, 'document exceeds maxBytes', { maxBytes: 100 }],
    ['too many cells', good, 'document exceeds maxCells', { maxCells: 14 }],
    ['too many sheets', book({ A: [], B: [] }), 'document exceeds maxSheets', { maxSheets: 1 }],
    ['Word file', makeZip({ ...files, 'xl/workbook.xml': '<document/>' }), 'unexpected document format'],
    ['another file', makeZip({ ...files, 'xl/workbook.xml': '<other/>' }), 'unsupported document format'],
    ['missing sheet', makeZip({ ...files, 'xl/_rels/workbook.xml.rels': rels([]) }), 'invalid office document'],
    ['entity', makeZip({ ...files, [path]: '<!DOCTYPE x [<!ENTITY a "SECRET">]><x>&a;</x>' }), 'unsupported xml declaration'],
    ['unknown entity', sheet('<row r="1"><c r="A1" t="str"><v>&SECRET;</v></c></row>'), 'invalid xml'],
    ['bad nesting', sheet('<row r="1"><c r="A1"></row></c>'), 'invalid xml'],
    ['bad attribute', sheet('<row r="1"><c r="A1" t=SECRET><v>1</v></c></row>'), 'invalid xml'],
    ['repeated attribute', sheet('<row r="1"><c r="A1" r="A2"><v>1</v></c></row>'), 'invalid xml'],
    ['never closed', makeZip({ ...files, [path]: '<worksheet><sheetData>' }), 'invalid xml'],
    ['text after the end', makeZip({ ...files, [path]: '<worksheet/>SECRET' }), 'invalid xml'],
    ['invalid text encoding', makeZip({ ...files, [path]: Buffer.from('<worksheet>\xff</worksheet>', 'latin1') }), 'invalid xml'],
    ['empty part', makeZip({ ...files, [path]: '' }), 'invalid xml'],
    ['deep nesting', sheet('<row>'.repeat(300) + '</row>'.repeat(300)), 'document exceeds nesting limit'],
    ['one endless text', sheet(`${long}${Array.from({ length: 700_000 }, (_, i) => i).join('')}</v></c></row>`), 'document exceeds text limit'],
    ['rows out of order', sheet('<row r="2"><c r="A2"><v>1</v></c></row><row r="1"><c r="A1"><v>1</v></c></row>'), 'invalid office document'],
    ['a cell twice', sheet('<row r="1"><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row>'), 'invalid office document'],
    ['a cell of another row', sheet('<row r="1"><c r="A2"><v>1</v></c></row>'), 'invalid office document'],
    ['a cell out of range', sheet('<row r="1"><c r="XFE1"><v>1</v></c></row>'), 'invalid office document'],
    ['unknown string', sheet('<row r="1"><c r="A1" t="s"><v>5</v></c></row>'), 'invalid office document'],
    ['unknown type', sheet('<row r="1"><c r="A1" t="SECRET"><v>5</v></c></row>'), 'invalid office document'],
  ]) {
    await assert.rejects(diff(bytes, good, { limits }), { message }, name)
    await assert.rejects(diff(good, bytes, { limits }), { message }, name)
  }
  for (const options of [null, 1, { typo: 1 }, { maxChanges: 0 }, { maxChanges: 1.5 }, { limits: 1 }, { limits: { typo: 1 } }, { limits: { maxCells: 0 } }, { signal: {} }]) {
    await assert.rejects(diff(good, good, options), { message: 'invalid options' })
  }
  await assert.rejects(diff('SECRET', good), { message: 'invalid document input' })
})

test('BD-21: an aborted comparison stops', async () => {
  const good = book({ Log: weather(3) })
  const reason = new Error('stopped by the caller')
  await assert.rejects(diff(good, good, { signal: AbortSignal.abort(reason) }), reason)
  const controller = new AbortController()
  const running = diff(book({ Log: weather(20_000) }), book({ Log: weather(20_000) }), { signal: controller.signal })
  setImmediate(() => controller.abort(reason))
  await assert.rejects(running, reason)
})

test('BD-21: rows across chunk borders, UTF-16 parts and prefixes read the same', async () => {
  const rows = Array.from({ length: 3000 }, (_, i) => [`naïve ☂ \u{1F327} ${'é'.repeat(i % 17)} ${i}`, i, `>"'&< ${i}`])
  const files = xlsxFiles([{ id: 1, name: 'Log', rows: rowsXml(rows) }])
  const path = 'xl/worksheets/sheet1.xml'
  const plain = makeZip(files)
  nothing(await diff(plain, book({ Log: rows }, { shared: true })))
  nothing(await diff(plain, makeZip({ ...files, [path]: Buffer.from(`\ufeff${files[path]}`, 'utf16le') })))
  nothing(await diff(plain, makeZip({ ...files, [path]: Buffer.from(`\ufeff${files[path]}`) })))
  nothing(await diff(plain, makeZip(files, { patch: { [path]: { method: 0 } } })))
  const prefixed = files[path].replace(/<(\/?)(?=\w)/g, '<$1x:').replace('xmlns=', 'xmlns:x=')
  nothing(await diff(plain, makeZip({ ...files, [path]: prefixed })))
  const edited = await diff(plain, book({ Log: withCell(rows, 2500, 0, 'naïve ☂') }, { shared: true }))
  assert.deepEqual(cellsOf(edited), [['value', 'A2501', 'A2501', rows[2500][0], 'naïve ☂']])
})

test('BD-21: workbooks from other tools read without a change against themselves', async () => {
  const file = (name) => readFileSync(new URL(`../fixtures/documents/files/${name}`, import.meta.url))
  for (const name of ['exceljs-stock.xlsx', 'openpyxl-prices-1.xlsx', 'xlsxwriter-visits.xlsm']) {
    const result = await diff(file(name), file(name))
    nothing(result)
    assert.ok(result.stats.unchangedCells > 0 && result.stats.unchangedCells === result.stats.beforeCells, name)
  }
  const prices = await diff(file('openpyxl-prices-1.xlsx'), file('openpyxl-prices-2.xlsx'))
  assert.ok(prices.cells.length > 0)
  assert.deepEqual([prices.rows, prices.sheets], [[], []])
  await assert.rejects(diff(file('msoffcrypto-locked.xlsx'), file('exceljs-stock.xlsx')), { message: 'unsupported encrypted document' })
})

test('BD-21: chunks are inflated in small steps and never past the declared size', async () => {
  const data = Buffer.from(Array.from({ length: 60_000 }, (_, i) => `line ${i}`).join('\n'))
  const read = async (raw, size) => {
    const chunks = []
    for await (const chunk of inflateRawChunks(raw, { size })) chunks.push(chunk)
    return chunks
  }
  const chunks = await read(deflateRawSync(data), data.length)
  assert.ok(Buffer.concat(chunks).equals(data))
  assert.ok(chunks.length > 5 && chunks.every((chunk) => chunk.length <= 128 * 1024))
  await assert.rejects(read(deflateRawSync(data), data.length - 1), { message: 'invalid zip archive' })
  await assert.rejects(read(deflateRawSync(data).subarray(0, 900), data.length), { message: 'invalid zip archive' })
  await assert.rejects(read(Buffer.from([7, 7, 7, 7]), 10), { message: 'invalid zip archive' })
})

test('BD-21 alignment: exported steps keep order and use each row once', () => {
  const row = (...keys) => ({ cols: keys.map((_, i) => i + 1), keys })
  const pairs = pairRows([row('a', 'b', 'c'), row('d', 'e', 'f')], [row('x', 'y', 'z'), row('a', 'b', '!'), row('d', '?', 'f')], [], false)
  assert.deepEqual(pairs, [[0, 1, 'sameRow'], [1, 2, 'sameRow']])
  assert.equal(typeof alignRows, 'function')
})

test('BD-21: implicit columns skip empty styled cells and moved-up formulas resolve cleanly', async () => {
  const raw = (xml) => book({ Log: `<row r="1">${xml}</row>` })
  nothing(await diff(raw('<c><v>1</v></c><c s="3"/><c><v>2</v></c>'), raw('<c r="A1"><v>1</v></c><c r="C1"><v>2</v></c>')))
  const base = weather(10).map((cells, i) => [...cells, { f: `B${i + 1}*2`, v: cells[1] * 2 }])
  const up = [...base.slice(0, 2), base[8], ...base.slice(2, 8), ...base.slice(9)]
  const movedUp = up.map((cells, i) => [...cells.slice(0, 5), { f: `B${i + 1}*2`, v: cells[1] * 2 }])
  const result = await diff(book({ Log: base }, { shared: true }), book({ Log: movedUp }, { shared: true }))
  assert.deepEqual([result.cells, rowsOf(result)], [[], [['moved', 9, 3, false]]])
  assert.equal(result.rows[0].cells[0].value, 'Day 9')
  const edited = movedUp.map((cells, i) => (i === 2 ? [...cells.slice(0, 5), { f: 'B1*2', v: cells[1] * 2 }] : cells))
  const withEdit = await diff(book({ Log: base }, { shared: true }), book({ Log: edited }, { shared: true }))
  assert.deepEqual(withEdit.cells.map((c) => [c.kind, c.beforeRef, c.afterRef]), [['formula', 'F9', 'F3']])
})

test('BD-21: fast formula skeleton, lowercase column ranges and >16 XML attributes stay exact', async () => {
  const samples = [
    'SUM(A1:$B$20)', 'LOG10(A1)', '"A1"&B1', 'Table1[Day 1]', 'T1[A1]', '1E5+A1', '1.5e-2+a1',
    'rate_2024*2', '_A1+foo.A1', 'A1B2', 'A01', 'XFD1048576', 'XFE1', 'A1048577',
    'SUM(1:3)', 'SUM($1:$3)', 'SUM(a:b)', 'SUM(B:$C)', 'Data2!B$2', 'Sheet1:Sheet3!A1',
    "'My ''log'' 3'!A1+Data2!B$2", '#REF!+A1', '', "'", '[', '\\A1',
  ]
  for (const s of samples) assert.equal(formulaSkeletonText(s), formulaSkeleton(parseFormula(s)), s)
  const ctx = { sheet: () => ({ name: null, matches: (x, y) => y === x + 1 }) }
  assert.equal(sameFormula('SUM(a:b)+A1', 'SUM(A:B)+a2', ctx), true)
  assert.equal(sameFormula('1E5+A1', '1E6+A2', ctx), false)
  assert.equal(sameFormula('_A1+A1', '_A2+A2', ctx), false)
  assert.equal(sameFormula('foo+A1', 'FOO+A2', ctx), false)

  const manyAttrs = Array.from({ length: 20 }, (_, i) => `xmlns:x${i}="urn:${i}"`).join(' ')
  const xml = `<worksheet ${manyAttrs}><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`
  const files = xlsxFiles([{ id: 1, name: 'Log', rows: '' }])
  const ok = makeZip({ ...files, 'xl/worksheets/sheet1.xml': xml })
  nothing(await diff(ok, ok))
  const dup = makeZip({ ...files, 'xl/worksheets/sheet1.xml': xml.replace('urn:19"', 'urn:19" xmlns:x0="urn:dup"') })
  await assert.rejects(diff(dup, ok), { message: 'invalid xml' })
})

test('BD-21: large shared formulas hash to a fixed digest and obey an expanded-formula budget', async () => {
  const pad = '"'.concat('x'.repeat(20_000), '"')
  const master = `<f t="shared" ref="B1:B600" si="0">IF(A1=0,0,LEN(${pad})+A1)</f>`
  const rows = (editRow) => {
    const out = []
    for (let r = 1; r <= 600; r += 1) {
      const f = r === 1 ? master : '<f t="shared" si="0"/>'
      const v = r === editRow ? r + 1 : r
      out.push(`<row r="${r}"><c r="A${r}"><v>${r}</v></c><c r="B${r}">${f}<v>${20_000 + v}</v></c></row>`)
    }
    return out.join('')
  }
  const before = book({ Log: rows(0) })
  const after = book({ Log: rows(300) })
  // Within budget (~12 MB expanded per side): finds the single cached-value edit without blowing up rowWriter.
  const result = await diff(before, after, { limits: { maxUncompressedBytes: 32 * 1024 * 1024 } })
  assert.deepEqual(cellsOf(result), [['value', 'B300', 'B300', 20_300, 20_301]])
  // Tight budget catches shared-formula expansion amplification in Pass 2 and across columns in Pass 1.
  await assert.rejects(diff(before, after, { limits: { maxUncompressedBytes: 1_000_000 } }), { message: 'document exceeds maxUncompressedBytes' })
  const wideRow = ['<row r="1">']
  for (let c = 1; c <= 100; c += 1) {
    wideRow.push(`<c r="${letters(c)}1">${c === 1 ? `<f t="shared" ref="A1:CV1" si="0">LEN(${pad})</f>` : '<f t="shared" si="0"/>'}<v>20000</v></c>`)
  }
  wideRow.push('</row>')
  const wideBook = book({ Log: wideRow.join('') })
  await assert.rejects(diff(wideBook, wideBook, { limits: { maxUncompressedBytes: 1_000_000 } }), { message: 'document exceeds maxUncompressedBytes' })
})

test('BD-21: a large renamed sheet rescanned after pairing is not charged against maxCells twice', async () => {
  const count = 55_000
  const make = (edit) => {
    const parts = new Array(count)
    for (let r = 1; r <= count; r += 1) parts[r - 1] = `<row r="${r}"><c r="A${r}"><v>${r === edit ? 999_999 : r}</v></c></row>`
    return parts.join('')
  }
  const before = book([['Old', 1, make(0)]])
  const after = book([['New', 1, make(25_000)]])
  const result = await diff(before, after, { limits: { maxCells: count } })
  assert.deepEqual(result.sheets, [{ kind: 'renamed', beforeName: 'Old', afterName: 'New', sheetId: '1', cellCount: count }])
  assert.deepEqual(cellsOf(result), [['value', 'A25000', 'A25000', 25_000, 999_999]])
  await assert.rejects(diff(before, after, { limits: { maxCells: count - 1 } }), { message: 'document exceeds maxCells' })
})

test('BD-21: chartsheets are ignored and non-worksheet relationships or roots are rejected', async () => {
  const good = book({ Log: [['Day', 'Rain'], ['Mon', 2]] })
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const withChart = makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${S}" xmlns:r="${REL}"><sheets><sheet name="Log" sheetId="1" r:id="rId1"/><sheet name="Chart1" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'chartsheet', 'chartsheets/sheet1.xml']]),
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${S}"><sheetData>${rowsXml([['Day', 'Rain'], ['Mon', 2]])}</sheetData></worksheet>`,
    'xl/chartsheets/sheet1.xml': `<chartsheet xmlns="${S}"><drawing/></chartsheet>`,
  })
  nothing(await diff(good, withChart))

  const badRel = makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${S}" xmlns:r="${REL}"><sheets><sheet name="Styles" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([['rId1', 'styles', 'styles.xml']]),
    'xl/styles.xml': `<styleSheet xmlns="${S}"/>`,
  })
  await assert.rejects(diff(badRel, good), { message: 'invalid office document' })

  const badRoot = makeZip({
    ...xlsxFiles([{ id: 1, name: 'Log', rows: '' }]),
    'xl/worksheets/sheet1.xml': `<styleSheet xmlns="${S}"/>`,
  })
  await assert.rejects(diff(badRoot, good), { message: 'invalid office document' })
})

test('BD-21: unquoted renamed sheets, spill operator, whole-row ranges and external refs', async () => {
  const ctx = {
    sheet: (name) =>
      name === null
        ? { name: null, matches: (x, y) => y === x + 1 }
        : name === 'OldSheet'
          ? { name: 'NewSheet', matches: (x, y) => y === x + 1 }
          : { name, matches: (x, y) => x === y },
  }
  assert.equal(sameFormula('OldSheet!A1', 'NewSheet!A2', ctx), true)
  assert.equal(sameFormula('OldSheet!A1', 'NewSheet!A5', ctx), false)
  assert.equal(sameFormula('A1#+B1', 'A2#+B2', ctx), true)
  assert.equal(sameFormula('A1#+B1', 'A2+B2', ctx), false)
  assert.equal(expandFormula(parseFormula('A1#+B1'), 2, 1), 'B3#+C3')
  assert.equal(sameFormula('SUM(10:15)', 'SUM(11:16)', ctx), true)
  assert.equal(sameFormula('SUM(10:15)', 'SUM(11:17)', ctx), false)
  assert.equal(sameFormula('SUM($10:$15)', 'SUM($11:$16)', ctx), true)
  assert.equal(sameFormula('[1]OldSheet!A1+A1', '[1]OldSheet!A1+A2', ctx), true)
  assert.equal(sameFormula('[1]OldSheet!A1', '[1]OldSheet!A2', ctx), false)
  // End-to-end unquoted renamed-sheet cross-reference with shift and external ref.
  const before = book([
    ['OldSheet', 1, weather(5)],
    ['Summary', 2, [[{ f: 'OldSheet!B4+[1]OldSheet!B4', v: 1 }, 'x', 'y']]],
  ])
  const after = book([
    ['NewSheet', 1, insertAt(weather(5), 1, ['Extra', 99, 'fog', 9, 'n'])],
    ['Summary', 2, [[{ f: 'NewSheet!B5+[1]OldSheet!B4', v: 1 }, 'x', 'y']]],
  ])
  const res = await diff(before, after)
  assert.deepEqual(res.cells, [])
  assert.deepEqual(res.sheets.map((s) => [s.kind, s.beforeName, s.afterName]), [['renamed', 'OldSheet', 'NewSheet']])
})

test('BD-21: sparse ambiguous duplicate runs, pairRows bounds, duplicate sheet names and strict numbers', async () => {
  // Sparse duplicate rows at 2, 10, 20 -> 2, 5, 10, 20: x=2 may map to 2 or 5 (not 3 or 10).
  const dupRow = (r) => `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>Rest</t></is></c><c r="B${r}"><v>0</v></c></row>`
  const fRow = (r, ref) => `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>Total</t></is></c><c r="B${r}"><f>${ref}</f><v>0</v></c></row>`
  const sb = book({ Log: dupRow(2) + dupRow(10) + dupRow(20) + fRow(30, 'B2+B20') })
  const saOk = book({ Log: dupRow(2) + dupRow(5) + dupRow(10) + dupRow(20) + fRow(30, 'B5+B20') })
  const saBad = book({ Log: dupRow(2) + dupRow(5) + dupRow(10) + dupRow(20) + fRow(30, 'B3+B20') })
  assert.deepEqual((await diff(sb, saOk)).cells, [])
  assert.deepEqual((await diff(sb, saBad)).cells.map((c) => c.kind), ['formula'])

  // pairRows rejects oversized gaps directly without allocating a DP table.
  const row = { cols: [1], keys: ['k'] }
  assert.deepEqual(pairRows(Array(2001).fill(row), Array(2001).fill(row)), [])
  const bigRow = { cols: new Int32Array(2000), keys: Array(2000).fill('k') }
  assert.deepEqual(pairRows(Array(100).fill(bigRow), Array(100).fill(bigRow)), [])

  // Duplicate case-insensitive sheet names and JS-only numeric literals are rejected.
  const good = book({ Log: [[1]] })
  await assert.rejects(diff(book([['Log', 1, [[1]]], ['log', 2, [[2]]]]), good), { message: 'invalid office document' })
  for (const lit of ['0x10', '0b10', '0o10', '1_000', 'NaN', 'Infinity', '1e999']) {
    const bad = book({ Log: `<row r="1"><c r="A1"><v>${lit}</v></c></row>` })
    await assert.rejects(diff(bad, good), { message: 'invalid office document' }, lit)
  }
})

test('BD-21 xml-stream: large multi-chunk tag is linear, CDATA shares text limit and self-closing obeys depth', () => {
  const parser = createXmlParser({ onOpen() {}, onClose() {}, onText() {} })
  const enc = new TextEncoder()
  parser.pushBytes(enc.encode('<root a="'))
  const chunk = enc.encode('x'.repeat(32_768))
  for (let i = 0; i < 60; i += 1) parser.pushBytes(chunk)
  parser.pushBytes(enc.encode('"/>'))
  parser.end()

  // Text + CDATA exceeding 4M combined fails immediately.
  const pText = createXmlParser({ onOpen() {}, onClose() {}, onText() {} })
  pText.pushBytes(enc.encode('<root>'))
  assert.throws(() => {
    for (let i = 0; i < 65; i += 1) pText.pushBytes(chunk)
    pText.pushBytes(enc.encode('<![CDATA['))
    for (let i = 0; i < 65; i += 1) pText.pushBytes(chunk)
    pText.pushBytes(enc.encode(']]></root>'))
  }, { message: 'document exceeds text limit' })

  // 256 open parents + 1 self-closing child (depth 257 > 256) throws nesting limit.
  const pDepth = createXmlParser({ onOpen() {}, onClose() {}, onText() {} })
  assert.throws(() => {
    pDepth.pushBytes(enc.encode('<a>'.repeat(256) + '<b/>' + '</a>'.repeat(256)))
    pDepth.end()
  }, { message: 'document exceeds nesting limit' })
})
