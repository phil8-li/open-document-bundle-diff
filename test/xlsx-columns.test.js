import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { compareXlsxCells } from '../src/adapters.js'
import { formulaSkeleton, parseFormula, sameFormula } from '../src/adapters/xlsx-formula.js'
import { makeZip, xlsxFiles } from './document-fixtures.js'
import { buildSmallXlsxOracleCases, scoreXlsxOracle } from './xlsx-cell-oracle.js'

const letters = (col) => (col > 26 ? letters(Math.floor((col - 1) / 26)) : '') + String.fromCharCode(65 + ((col - 1) % 26))
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function cellXml(ref, value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`
  if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`
  if (typeof value === 'string') return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
  if (value.xml) return value.xml.replaceAll('REF', ref)
  return `<c r="${ref}"${typeof value.v === 'string' ? ' t="str"' : ''}><f>${escape(value.f)}</f>${value.v === undefined ? '' : `<v>${value.v}</v>`}</c>`
}
const rowsXml = (rows) => rows.map((cells, r) => `<row r="${r + 1}">${cells.map((v, c) => cellXml(`${letters(c + 1)}${r + 1}`, v)).join('')}</row>`).join('')

/** `sheets` is `{ Name: rows }`, or a list of `[name, id, rows]`. */
function book(sheets) {
  const list = Array.isArray(sheets) ? sheets : Object.entries(sheets).map(([name, rows], i) => [name, i + 1, rows])
  return makeZip(xlsxFiles(list.map(([name, id, rows]) => ({ name, id, rows: typeof rows === 'string' ? rows : rowsXml(rows) }))))
}
const diff = (before, after, options) => compareXlsxCells(before, after, { alignColumns: true, ...options })
const one = (before, after, options) => diff(book({ Log: before }), book({ Log: after }), options)

const HEAD = ['Day', 'Pages', 'Sky', 'Rain', 'Note']
const weather = (n) => [
  HEAD,
  ...Array.from({ length: n }, (_, i) => [`Day ${i + 1}`, 10 + ((i * 7) % 13), ['sun', 'rain', 'wind'][(i * i) % 3], i * 1.5 + 0.25, `station note ${i * 31}`]),
]
const wind = (n) => ['Wind', ...Array.from({ length: n }, (_, i) => `gust ${i * 3}`)]
const withColumn = (rows, at, column) => rows.map((cells, r) => [...cells.slice(0, at), column[r] ?? null, ...cells.slice(at)])
const withoutColumn = (rows, at) => rows.map((cells) => cells.filter((_, c) => c !== at))
const withCell = (rows, row, col, value) => rows.map((cells, r) => (r === row ? cells.map((old, c) => (c === col ? value : old)) : cells))
const insertRow = (rows, at, ...added) => [...rows.slice(0, at), ...added, ...rows.slice(at)]

const columnsOf = (result) => result.columns.map((c) => [c.kind, c.beforeCol, c.afterCol, c.header, c.cellCount, c.ambiguous])
const cellsOf = (result) => result.cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.beforeValue, c.afterValue])
const formulasOf = (result) => result.cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.beforeFormula, c.afterFormula])
const rowsOf = (result) => result.rows.map((r) => [r.kind, r.beforeRow, r.afterRow])

test('columns: an inserted column at the start, in the middle or at the end is one entry', async () => {
  const base = weather(40)
  for (const [at, letter] of [[0, 'A'], [2, 'C'], [4, 'E'], [5, 'F']]) {
    const after = withColumn(base, at, wind(40))
    const result = await one(base, after)
    assert.deepEqual(result.columns, [
      { kind: 'inserted', sheetId: '1', sheetName: 'Log', beforeCol: null, afterCol: letter, header: 'Wind', cellCount: 41, ambiguous: false },
    ], letter)
    assert.deepEqual([result.sheets, result.rows, result.cells, result.changesOmitted], [[], [], [], 0], letter)
    assert.deepEqual(result.stats, { beforeCells: 205, afterCells: 246, unchangedCells: 205 })
    // The same edit under its true reference on each side.
    for (let col = 0; col < 5; col += 1) {
      const moved = col < at ? col : col + 1
      const edited = await one(base, withCell(after, 20, moved, 'edited'))
      assert.deepEqual(cellsOf(edited), [['value', `${letters(col + 1)}21`, `${letters(moved + 1)}21`, base[20][col], 'edited']], `${letter} ${col}`)
      assert.equal(edited.cells[0].col, moved + 1)
      assert.equal(edited.columns.length, 1)
    }
  }
})

test('columns: a removed column at the start, in the middle or at the end is one entry', async () => {
  const base = weather(40)
  for (let at = 0; at < 5; at += 1) {
    const after = withoutColumn(base, at)
    const result = await one(base, after)
    assert.deepEqual(columnsOf(result), [['removed', letters(at + 1), null, HEAD[at], 41, false]])
    assert.deepEqual([result.sheets, result.rows, result.cells, result.changesOmitted], [[], [], [], 0], `${at}`)
    const col = at === 0 ? 0 : 3
    const real = col < at ? col : col + 1
    const edited = await one(base, withCell(after, 9, col, 'edited'))
    assert.deepEqual(cellsOf(edited), [['value', `${letters(real + 1)}10`, `${letters(col + 1)}10`, base[9][real], 'edited']])
  }
})

test('columns: cells added to and removed from a shifted column keep the true reference on both sides', async () => {
  const base = withCell(weather(30), 5, 3, null)
  const after = withCell(withCell(withColumn(base, 1, wind(30)), 5, 4, 77), 8, 5, null)
  const result = await one(base, after)
  assert.deepEqual(cellsOf(result), [['added', 'D6', 'E6', null, 77], ['removed', 'E9', 'F9', 'station note 217', null]])
  assert.deepEqual(result.cells.map((c) => [c.row, c.col]), [[6, 5], [9, 6]])
})

test('columns: a column, rows and a cell can change together', async () => {
  const base = weather(60)
  let after = withCell(base, 50, 3, 1234)
  after = withColumn(after, 1, wind(60))
  after = insertRow(after, 20, ['Visit', 'calm', 1, 'fog', 2, 'x'])
  after = after.filter((_, i) => i !== 5)
  const result = await one(base, after)
  assert.deepEqual(columnsOf(result), [['inserted', null, 'B', 'Wind', 61, false]])
  assert.deepEqual(rowsOf(result), [['removed', 6, null], ['inserted', null, 20]])
  assert.deepEqual(result.rows[1].cells.map((c) => [c.col, c.value]), [[1, 'Visit'], [2, 'calm'], [3, 1], [4, 'fog'], [5, 2], [6, 'x']])
  assert.equal(result.rows[1].cellCount, 6)
  assert.deepEqual(cellsOf(result), [['value', 'D51', 'E51', base[50][3], 1234]])

  // Backwards: the column is removed and the rows trade places.
  const back = await one(after, base)
  assert.deepEqual(columnsOf(back), [['removed', 'B', null, 'Wind', 61, false]])
  assert.deepEqual(rowsOf(back), [['inserted', null, 6], ['removed', 20, null]])
  assert.deepEqual(cellsOf(back), [['value', 'E51', 'D51', 1234, base[50][3]]])

  // One column in, another out, and one at the end.
  const mixed = withColumn(withColumn(withoutColumn(base, 1), 2, wind(60)), 5, ['Moon', ...Array.from({ length: 60 }, (_, i) => i * 100)])
  const both = await one(base, mixed)
  assert.deepEqual(columnsOf(both), [['removed', 'B', null, 'Pages', 61, false], ['inserted', null, 'C', 'Wind', 61, false], ['inserted', null, 'F', 'Moon', 61, false]])
  assert.deepEqual([both.rows, both.cells], [[], []])
})

test('columns: a moved row with a formula follows its columns', async () => {
  const make = (order, wide) => order.map((id, i) => {
    const cells = [`Day ${id}`, id * 7, `note ${id * 31}`]
    return [...cells.slice(0, 1), ...(wide ? [`w${id}`] : []), ...cells.slice(1), { f: `${wide ? 'C' : 'B'}${i + 1}*2`, v: id * 14 }]
  })
  const order = Array.from({ length: 12 }, (_, i) => i)
  const result = await one(make(order, false), make([...order.slice(0, 2), ...order.slice(3, 9), 2, ...order.slice(9)], true))
  assert.deepEqual([columnsOf(result), rowsOf(result), result.cells], [[['inserted', null, 'B', 'w0', 12, false]], [['moved', 3, 9]], []])
  assert.equal(result.rows[0].cellCount, 5)
  assert.equal(result.stats.unchangedCells, 48)
})

test('columns: two-letter columns past Z', async () => {
  const wide = Array.from({ length: 12 }, (_, r) => Array.from({ length: 60 }, (_, c) => (r === 0 ? `H${c + 1}` : (r * 1009 + c * 7919) % 10007)))
  const extra = ['New', ...Array.from({ length: 11 }, (_, i) => `n${i}`)]
  for (const [at, letter] of [[25, 'Z'], [26, 'AA'], [27, 'AB'], [51, 'AZ'], [52, 'BA'], [60, 'BI']]) {
    const after = withColumn(wide, at, extra)
    const result = await one(wide, after)
    assert.deepEqual([columnsOf(result), result.cells], [[['inserted', null, letter, 'New', 12, false]], []], letter)
    const back = await one(after, wide)
    assert.deepEqual([columnsOf(back), back.cells], [[['removed', letter, null, 'New', 12, false]], []], letter)
  }
  const edited = await one(wide, withCell(withColumn(wide, 26, extra), 7, 30, 'x'))
  assert.deepEqual(cellsOf(edited), [['value', 'AD8', 'AE8', wide[7][29], 'x']])
})

test('columns: equal neighbours are ambiguous, and formulas over them stay equal', async () => {
  const same = ['ok', ...Array(20).fill('yes')]
  const base = withColumn(weather(20), 2, same)
  for (const at of [2, 3]) {
    const grown = await one(base, withColumn(base, at, same))
    assert.deepEqual(grown.columns.map((c) => [c.kind, c.header, c.ambiguous]), [['inserted', 'ok', true]])
    assert.ok(['C', 'D'].includes(grown.columns[0].afterCol))
    assert.deepEqual([grown.rows, grown.cells], [[], []])
  }
  const shrunk = await one(withColumn(base, 2, same), base)
  assert.deepEqual([shrunk.columns.map((c) => [c.kind, c.ambiguous]), shrunk.cells], [[['removed', true]], []])
  // Next to a different column the same insertion is certain, also for two new equal columns.
  const certain = await one(weather(20), withColumn(withColumn(weather(20), 2, same), 2, same))
  assert.deepEqual(columnsOf(certain), [['inserted', null, 'C', 'ok', 21, false], ['inserted', null, 'D', 'ok', 21, false]])
  // Whichever copy a formula follows, it is no change. A reference outside the run is one.
  const total = (rows, ref) => rows.map((cells, r) => [...cells, r === 0 ? 'Sum' : { f: `COUNTA(${ref}${r + 1})`, v: 1 }])
  for (const [ref, changed] of [['C', 0], ['D', 0], ['E', 20]]) {
    const result = await one(total(base, 'C'), total(withColumn(base, 2, same), ref))
    assert.equal(result.cells.length, changed, ref)
  }
})

test('columns: reordered columns are never a single insertion', async () => {
  const base = weather(30)
  const order = (...list) => base.map((cells) => list.map((c) => cells[c]))
  // Two neighbours that trade places read as changed cells, as without the option.
  for (const list of [[0, 2, 1, 3, 4], [1, 0, 2, 3, 4], [0, 1, 2, 4, 3]]) {
    const after = order(...list)
    const result = await one(base, after)
    assert.deepEqual(result.columns, [], `${list}`)
    const { columns, ...rest } = result
    assert.deepEqual(rest, await compareXlsxCells(book({ Log: base }), book({ Log: after })))
  }
  // A column that moved further is one removal and one insertion of the same column, marked as uncertain.
  const far = await one(base, order(0, 2, 3, 4, 1))
  assert.deepEqual([columnsOf(far), far.cells], [[['removed', 'B', null, 'Pages', 31, true], ['inserted', null, 'E', 'Pages', 31, true]], []])
  const reversed = await one(base, order(4, 3, 2, 1, 0))
  assert.notEqual(reversed.columns.length, 1)
  assert.equal(reversed.columns.filter((c) => c.kind === 'inserted').length, reversed.columns.filter((c) => c.kind === 'removed').length)
})

test('columns: without a better alignment the result is the one without the option', async () => {
  const base = weather(25)
  const plain = async (before, after, name) => {
    const { columns, ...rest } = await one(before, after)
    assert.deepEqual(columns, [], name)
    assert.deepEqual(rest, await compareXlsxCells(book({ Log: before }), book({ Log: after })), name)
  }
  await plain(base, base, 'equal')
  await plain([], base, 'filled')
  await plain(base, [], 'emptied')
  await plain(base, base.map((cells, r) => cells.map((v, c) => (c === 2 ? `new ${r}` : v))), 'one column rewritten')
  await plain(base, base.map((cells, r) => cells.map((_, c) => `other ${r * 7 + c}`)), 'all rewritten')
  await plain(base, base.map((cells, r) => Array.from({ length: 9 }, (_, c) => r * 100 + c)), 'another, wider table')
  await plain(withCell(base, 9, 4, null), withCell(base, 9, 4, 'x'), 'one cell filled')
  // Filling a blank column shifts nothing, and a stray cell beside the table is a cell.
  const blank = withColumn(base, 2, [])
  await plain(blank, withColumn(base, 2, wind(25)), 'blank column filled')
  await plain(base, base.map((cells, r) => (r === 7 ? [...cells, 'stray'] : cells)), 'one cell at the end')
  await plain([['a', null], [null, 'x']], [['a', null], [null, null, 'x']], 'one cell moved')
})

test('columns: a blank column that pushes others aside is listed', async () => {
  const base = weather(25)
  const result = await one(base, withColumn(base, 2, []))
  assert.deepEqual([columnsOf(result), result.cells], [[['inserted', null, 'C', null, 0, false]], []])
  const back = await one(withColumn(base, 2, []), base)
  assert.deepEqual([columnsOf(back), back.cells], [[['removed', 'C', null, null, 0, false]], []])
  const second = await one(withColumn(base, 2, []), withColumn(withColumn(base, 2, []), 2, []))
  assert.deepEqual([second.columns.map((c) => [c.kind, c.cellCount, c.ambiguous]), second.cells], [[['inserted', 0, true]], []])
})

test('columns: a rewritten column beside an insertion is found by its title', async () => {
  const base = weather(25)
  const priced = withColumn(base.map((cells, r) => cells.map((v, c) => (c === 1 && r > 0 ? v + 1000 : v))), 1, wind(25))
  const result = await one(base, priced)
  assert.deepEqual(columnsOf(result), [['inserted', null, 'B', 'Wind', 26, false]])
  assert.equal(result.cells.length, 25)
  assert.ok(result.cells.every((c) => c.beforeRef.startsWith('B') && c.afterRef.startsWith('C') && c.afterValue === c.beforeValue + 1000))
  // A renamed title is an edit of the title.
  const renamed = await one(base, withCell(withColumn(base, 1, wind(25)), 0, 2, 'Sheets'))
  assert.deepEqual(cellsOf(renamed), [['value', 'B1', 'C1', 'Pages', 'Sheets']])
})

test('columns: tables without titles, with numbers only or with a single row', async () => {
  const numbers = Array.from({ length: 30 }, (_, r) => Array.from({ length: 6 }, (_, c) => (r * 31 + c * 17 + r * c) % 97))
  const digits = await one(numbers, withColumn(numbers, 3, Array.from({ length: 30 }, (_, i) => 500 + i)))
  assert.deepEqual([columnsOf(digits), digits.cells], [[['inserted', null, 'D', '500', 30, false]], []])
  const flags = Array.from({ length: 80 }, (_, r) => Array.from({ length: 8 }, (_, c) => ((r * r * 13 + c * c * 7 + r * c * 5) % 11 < 5 ? 1 : 0)))
  const binary = await one(flags, withCell(withColumn(flags, 4, Array.from({ length: 80 }, (_, i) => (i * i) % 3 % 2)), 12, 6, 9))
  assert.deepEqual([binary.columns.map((c) => [c.kind, c.afterCol]), cellsOf(binary)], [[['inserted', 'E']], [['value', 'F13', 'G13', flags[12][5], 9]]])
  const row = await one([['a', 'b', 'c', 'd']], [['z', 'a', 'b', 'c', 'd']])
  assert.deepEqual([columnsOf(row), row.cells], [[['inserted', null, 'A', 'z', 1, false]], []])
})

test('columns: many new rows do not hide an inserted column', async () => {
  const base = weather(10)
  const long = weather(200)
  const result = await one(base, withColumn(long, 1, wind(200)))
  assert.deepEqual([columnsOf(result), result.cells, result.rows.length], [[['inserted', null, 'B', 'Wind', 201, false]], [], 190])
})

test('columns: references follow their columns, growing and shrinking sums included', async () => {
  const table = (cols, { sum = (r) => `SUM(B${r}:${letters(cols.length + 1)}${r})`, v = 9 } = {}) => [
    ['Name', ...cols, 'Total', 'Share'],
    ...Array.from({ length: 12 }, (_, i) => [
      `Item ${i}`, ...cols.map((name) => (name.charCodeAt(0) * (i + 3)) % 101),
      { f: sum(i + 2), v },
      { f: `${letters(cols.length + 2)}${i + 2}/$${letters(cols.length + 2)}$14`, v: 1 },
    ]),
    ['All', ...cols.map((_, c) => ({ f: `SUM(${letters(c + 2)}2:${letters(c + 2)}13)`, v: 5 })), { f: `SUM(${letters(cols.length + 2)}:${letters(cols.length + 2)})`, v: 1 }],
  ]
  const base = table(['Jan', 'Mar', 'May', 'Jun'])
  for (const [cols, kind, col] of [
    [['Jan', 'Feb', 'Mar', 'May', 'Jun'], 'inserted', 'C'],
    [['Jan', 'Mar', 'Apr', 'May', 'Jun'], 'inserted', 'D'],
    [['Mar', 'May', 'Jun'], 'removed', 'B'],
    [['Jan', 'May', 'Jun'], 'removed', 'C'],
    [['Jan', 'Mar', 'May'], 'removed', 'E'],
  ]) {
    const result = await one(base, table(cols))
    assert.deepEqual([result.columns.map((c) => [c.kind, c.beforeCol ?? c.afterCol, c.ambiguous]), result.rows, result.cells], [[[kind, col, false]], [], []], `${cols}`)
  }
  // A sum that misses the last month, or reads another column, is a change.
  const wider = ['Jan', 'Feb', 'Mar', 'May', 'Jun']
  const short = await one(base, table(wider, { sum: (r) => (r === 4 ? 'SUM(B4:D4)' : `SUM(B${r}:F${r})`) }))
  assert.deepEqual(formulasOf(short), [['formula', 'F4', 'G4', 'SUM(B4:E4)', 'SUM(B4:D4)']])
  const value = await one(base, table(wider, { v: 10 }))
  assert.deepEqual([value.cells.length, value.cells[0].kind, value.cells[0].beforeRef, value.cells[0].afterRef], [12, 'value', 'F2', 'G2'])
})

test('columns: a formula that reads another column is still a change', async () => {
  const make = (wide, pick) => [
    ['Name', ...(wide ? ['Code'] : []), 'Price', 'Count', 'Cost'],
    ...Array.from({ length: 15 }, (_, i) => {
      const [p, c] = wide ? ['C', 'D'] : ['B', 'C']
      return [`Item ${i}`, ...(wide ? [`code ${i * 3}`] : []), i + 2, 3 * i + 1, { f: pick?.(i + 2) ?? `${p}${i + 2}*${c}${i + 2}`, v: 7 }]
    }),
  ]
  assert.deepEqual((await one(make(false), make(true))).cells, [])
  const result = await one(make(false), make(true, (r) => (r === 6 ? 'C6*C6' : r === 9 ? 'B9*D9' : r === 11 ? '$C11*D11' : null)))
  assert.deepEqual(formulasOf(result), [
    ['formula', 'D6', 'E6', 'B6*C6', 'C6*C6'],
    ['formula', 'D9', 'E9', 'B9*C9', 'B9*D9'],
    ['formula', 'D11', 'E11', 'B11*C11', '$C11*D11'],
  ])
  // Text that stayed the same letter for letter counts as unchanged, as it does for rows.
  assert.deepEqual((await one(make(false), make(true, (r) => (r === 6 ? 'B6*C6' : null)))).cells, [])
  // A reference to a removed column does not match the column that took its place.
  const gone = await one(make(true, () => 'C2+B2'), make(false, (r) => (r === 3 ? 'B2+A2' : 'B2+#REF!')))
  assert.equal(gone.cells.length, 15)
})

test('columns: shared formulas are read at their own place on each side', async () => {
  const sheet = (wide) => {
    const [a, b] = wide ? ['C', 'D'] : ['B', 'C']
    const f = wide ? 5 : 4
    return Array.from({ length: 14 }, (_, i) => {
      const r = i + 1
      const at = (c, v) => cellXml(`${letters(c)}${r}`, v)
      const shared = (c, si) => `<c r="${letters(c)}${r}">${r === 1 ? `<f t="shared" ref="${letters(c)}1:${letters(c)}14" si="${si}">${a}1*2+$${b}$1</f>` : `<f t="shared" si="${si}"/>`}<v>${r * 3}</v></c>`
      return `<row r="${r}">${at(1, `Item ${r}`)}${wide ? at(2, `extra ${r}`) : ''}${at(f - 2, r * 5)}${at(f - 1, r * 11)}${shared(f, 0)}</row>`
    }).join('')
  }
  const result = await diff(book({ Log: sheet(false) }), book({ Log: sheet(true) }))
  assert.deepEqual([columnsOf(result), result.rows, result.cells], [[['inserted', null, 'B', 'extra 1', 14, false]], [], []])
  // Written out on one side, and shared along a row so that a column is added inside the shared range.
  const plain = sheet(true).split('</row>').map((row, i) => row.replace(/<f t="shared"[^>]*\/>|<f t="shared"[^>]*>[^<]*<\/f>/, `<f>C${i + 1}*2+$D$1</f>`)).join('</row>')
  assert.deepEqual((await diff(book({ Log: sheet(false) }), book({ Log: plain }))).cells, [])
  const edited = await diff(book({ Log: sheet(false) }), book({ Log: plain.replace('C7*2', 'B7*2') }))
  assert.deepEqual(formulasOf(edited), [['formula', 'D7', 'E7', 'B7*2+$C$1', 'B7*2+$D$1']])
})

test('columns: references into and out of other sheets follow the columns there', async () => {
  const data = weather(20)
  const wide = withColumn(data, 1, wind(20))
  const sums = (name, col, row = 5) => [
    ['Label', 'Sum', 'Edge'],
    ['pages', { f: `SUM(${name}!${col}2:${col}21)`, v: 1 }, { f: `${name}!$${col}$${row}&"B5"`, v: 'x' }],
    ['whole', { f: `SUM(${name}!${col}:${col})`, v: 1 }, 'text'],
    ['range', { f: `SUM(${name}!A${row}:${col === 'B' ? 'D' : 'E'}${row})`, v: 1 }, 'more'],
  ]
  const before = book([['Sums', 1, sums('Log', 'B')], ['Log', 2, data], ['Next', 3, sums('Log', 'B')]])
  const good = await diff(before, book([['Sums', 1, sums('Log', 'C')], ['Log', 2, wide], ['Next', 3, sums('Log', 'C')]]))
  assert.deepEqual([good.columns.map((c) => [c.sheetId, c.sheetName, c.afterCol]), good.rows, good.cells], [[['2', 'Log', 'B']], [], []])
  // The sheet is renamed too, with a new row above.
  const renamed = await diff(before, book([['Sums', 1, sums("'My log'", 'C')], ['My log', 2, wide], ['Next', 3, sums("'My log'", 'C')]]))
  assert.deepEqual([renamed.columns.length, renamed.cells, renamed.sheets.length], [1, [], 1])
  const wrong = await diff(before, book([['Sums', 1, sums('Log', 'D')], ['Log', 2, wide], ['Next', 3, sums('Log', 'C', 6)]]))
  assert.deepEqual(wrong.cells.map((c) => [c.sheetName, c.afterRef, c.kind]), [
    ['Sums', 'B2', 'formula'], ['Sums', 'C2', 'formula'], ['Sums', 'B3', 'formula'],
    ['Next', 'C2', 'formula'], ['Next', 'B4', 'formula'],
  ])
  // An unqualified reference on a sheet without a new column does not follow the other sheet.
  const own = (col) => [['a', 1, 2], ['b', { f: `${col}1+Log!B2`, v: 1 }, 'x']]
  const local = await diff(book({ Own: own('B'), Log: data }), book({ Own: [own('C')[0], ['b', { f: 'C1+Log!C2', v: 1 }, 'x']], Log: wide }))
  assert.deepEqual(formulasOf(local), [['formula', 'B2', 'B2', 'B1+Log!B2', 'C1+Log!C2']])
})

test('columns: formula tokens compare by column map, and range ends by what is left', () => {
  const plusOne = { name: null, matches: (x, y) => x === y, matchesCol: (x, y) => y === x + 1 }
  const context = { columns: true, sheet: (name) => (name === null ? plusOne : { name, matches: (x, y) => x === y }) }
  assert.equal(sameFormula('A1+$B2', 'B1+$C2', context), true)
  assert.equal(sameFormula('A1+B2', 'B1+B2', context), false)
  assert.equal(sameFormula('A1', '$B1', context), false)
  assert.equal(sameFormula('SUM(A:C)', 'SUM(B:D)', context), true)
  assert.equal(sameFormula('SUM(A:C)', 'SUM(B:E)', context), false)
  assert.equal(sameFormula('Other!A1+A1', 'Other!A1+B1', context), true)
  assert.equal(sameFormula('Other!A1:B2', 'Other!A1:C2', context), false)
  assert.equal(sameFormula('SUM(2:3)', 'SUM(2:3)+0', context), false)
  assert.equal(formulaSkeleton(parseFormula('A1:$B$2+C:D')), 'A#:$B$#+C:D')
})

test('columns: several sheets are listed in order, and maxChanges bounds the list', async () => {
  const base = weather(10)
  const before = book({ One: base, Two: base, Three: base })
  const after = book({ One: withColumn(base, 4, wind(10)), Two: base, Three: withColumn(withoutColumn(base, 1), 0, wind(10)) })
  const result = await diff(before, after)
  assert.deepEqual(result.columns.map((c) => [c.sheetName, c.kind, c.beforeCol, c.afterCol]), [
    ['One', 'inserted', null, 'E'], ['Three', 'inserted', null, 'A'], ['Three', 'removed', 'B', null],
  ])
  assert.deepEqual([result.cells, result.rows], [[], []])
  const short = await diff(before, after, { maxChanges: 2 })
  assert.deepEqual([short.columns.length, short.changesOmitted], [2, 1])
})

test('columns: titles come from shared strings, numbers and long text', async () => {
  const strings = ['Day', 'Pages', 'Sky', 'New title', 'x'.repeat(5000)]
  const row = (r, cells) => `<row r="${r}">${cells.map((c, i) => `<c r="${letters(i + 1)}${r}"${typeof c === 'string' ? ` t="s"><v>${strings.indexOf(c)}</v>` : `><v>${c}</v>`}</c>`).join('')}</row>`
  const make = (...extra) => makeZip(xlsxFiles([{ id: 1, name: 'Log', rows: row(1, ['Day', ...extra, 'Pages', 'Sky']) + [2, 3, 4, 5].map((r) => row(r, [r, ...extra.map(() => r * 100), r * 7, r * 11])).join('') }], strings))
  assert.equal((await diff(make(), make('New title'))).columns[0].header, 'New title')
  assert.equal((await diff(make(), make(2027))).columns[0].header, '2027')
  assert.equal((await diff(make(), make(strings[4]))).columns[0].header, 'x'.repeat(1000))
})

test('columns: without the option every answer is the frozen one', async () => {
  // Digests of JSON.stringify(result), taken from commit 313d4f7, before the option existed.
  const frozen = JSON.parse(readFileSync(new URL('./xlsx-columns-default.json', import.meta.url), 'utf8'))
  const digest = (result) => createHash('sha256').update(JSON.stringify(result)).digest('hex')
  const pairs = buildSmallXlsxOracleCases().map((c) => [c.id, c.before, c.after])
  const base = weather(30)
  pairs.push(['columns-insert', book({ Log: base }), book({ Log: withColumn(base, 2, wind(30)) })])
  pairs.push(['columns-remove', book({ Log: base }), book({ Log: withoutColumn(base, 0) })])
  assert.deepEqual(pairs.map(([id]) => id), Object.keys(frozen))
  for (const [id, before, after] of pairs) {
    for (const options of [undefined, {}, { alignColumns: false }, { alignColumns: undefined }]) {
      const result = await compareXlsxCells(before, after, options)
      assert.deepEqual(Object.keys(result), ['sheets', 'rows', 'cells', 'changesOmitted', 'stats'])
      assert.equal(digest(result), frozen[id], id)
    }
  }
})

test('columns: with the option the frozen cell oracles score the same', async () => {
  for (const c of buildSmallXlsxOracleCases()) {
    const { columns, ...rest } = await diff(c.before, c.after)
    assert.deepEqual(columns, [], c.id)
    assert.deepEqual(rest, await compareXlsxCells(c.before, c.after), c.id)
    const cellEdits = rest.cells.map((x) => ({ ...x, sheet: x.sheetName }))
    assert.equal(scoreXlsxOracle({ cellEdits }, { cellEdits: c.expectedEdits, shiftedFormulas: c.groundTruth?.shiftedFormulas }).passed, true, c.id)
  }
})

test('columns: a wrong option and wrong files fail with fixed messages', async () => {
  const good = book({ Log: weather(3) })
  for (const alignColumns of [null, 0, 1, 'true', 'SECRET', {}, [], () => true]) {
    await assert.rejects(compareXlsxCells(good, good, { alignColumns }), { message: 'invalid options' })
  }
  const sheet = (rows) => book({ Log: rows })
  for (const [rows, message, limits] of [
    ['<row r="1"><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row>', 'invalid office document'],
    ['<row r="1"><c r="B1"><v>1</v></c><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>', 'invalid office document'],
    ['<row r="1"><c r="A1" t="s"><v>5</v></c></row>', 'invalid office document'],
    ['<row r="1"><c r="A1"><f t="shared" si="3"/></c></row>', 'invalid office document'],
    ['<row r="1"><c r="A1"><v>SECRET</v></c></row>', 'invalid office document'],
  ]) {
    await assert.rejects(diff(sheet(rows), good, { limits }), { message })
    await assert.rejects(diff(good, sheet(rows), { limits }), { message })
  }
  // The extra pass is not charged against maxCells twice.
  assert.deepEqual((await diff(good, good, { limits: { maxCells: 20 } })).columns, [])
  await assert.rejects(diff(good, good, { limits: { maxCells: 19 } }), { message: 'document exceeds maxCells' })
  const reason = new Error('stopped by the caller')
  await assert.rejects(diff(good, good, { signal: AbortSignal.abort(reason) }), reason)
})

test('columns: very wide sheets stay within bounded work', async () => {
  const cols = 3000
  const wide = [0, 1, 2].map((r) => Array.from({ length: cols }, (_, c) => (r === 0 ? `H${c}` : (c * 7 + r) % 1000)))
  const after = withColumn(withoutColumn(wide, 2500), 1000, ['new', 5, 6])
  const result = await one(wide, after)
  assert.deepEqual([columnsOf(result), result.cells], [[['inserted', null, letters(1001), 'new', 3, false], ['removed', letters(2501), null, 'H2500', 3, false]], []])
  // A single cell in the last column costs nothing.
  const corner = (value) => `<row r="1"><c r="A1"><v>1</v></c><c r="XFD1"><v>${value}</v></c></row>`
  const last = await diff(book({ Log: corner(1) }), book({ Log: corner(2) }))
  assert.deepEqual([last.columns, cellsOf(last)], [[], [['value', 'XFD1', 'XFD1', 1, 2]]])
})

/**
 * Independent truth: a table is a set of logical rows and columns. A formula refers to logical cells and
 * is written out for each side by looking up their places, the way a spreadsheet program does it.
 */
function randomWorkbook(seed) {
  let state = seed * 2654435761 >>> 0
  const random = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
  const makeColumn = (id, title) => {
    const kind = random(6)
    const base = random(1e6)
    return {
      id, title: title ? `Title ${id}` : null, kind,
      value: (row) => {
        const h = (Math.imul(row * 7919 + base, 2654435761) ^ (row * 104729 + id)) >>> 0
        if (kind === 0) return `text ${h % 1e6}`
        if (kind === 1) return h % 100
        if (kind === 2) return ['open', 'done', 'late'][(h >>> 7) % 3]
        if (kind === 3) return h % 1e5 / 100
        if (kind === 4) return (h >>> 9) % 5 === 0 ? null : `s${h % 40}`
        return (h >>> 5) % 2 === 0
      },
    }
  }
  const titled = random(3) > 0
  const width = 5 + random(random(4) === 0 ? 40 : 8)
  const height = 25 + random(50)
  let nextCol = 1
  let nextRow = 1
  const keyCol = { id: nextCol++, title: titled ? 'Key' : null, kind: 9, value: (row) => `Row ${row * 37 + seed}` }
  const cols = [keyCol, ...Array.from({ length: width - 1 }, () => makeColumn(nextCol++, titled))]
  // Move the key column to a random place, so that it is not always the first.
  if (random(2)) cols.splice(1 + random(width - 1), 0, cols.shift())
  const rows = [0, ...Array.from({ length: height }, () => nextRow++)]
  const formulaCols = new Map() // column id -> (row) => parts
  const numbers = cols.filter((c) => c.kind === 1 || c.kind === 3)
  if (numbers.length > 0) {
    const target = numbers[random(numbers.length)]
    const from = random(cols.length)
    const to = from + random(cols.length - from)
    const edge = [cols[from].id, cols[to].id]
    const twice = { id: nextCol++, title: titled ? 'Twice' : null, kind: 8 }
    const total = { id: nextCol++, title: titled ? 'Total' : null, kind: 8 }
    formulaCols.set(twice.id, (row) => [{ row, col: target.id }, `*2+${row % 7}`])
    formulaCols.set(total.id, (row) => ['COUNTA(', { row, from: edge[0], to: edge[1] }, ')'])
    cols.push(twice, total)
  }

  const removable = cols.filter((c) => c !== keyCol && !formulaCols.has(c.id))
  const removedCols = new Set()
  const afterCols = [...cols]
  const what = random(4)
  if (what !== 0) {
    for (let n = 1 + random(2); n > 0; n -= 1) {
      const c = makeColumn(nextCol++, titled)
      c.kindNew = true
      const place = random(5)
      afterCols.splice(place === 0 ? 0 : place === 1 ? afterCols.length : random(afterCols.length + 1), 0, c)
    }
  }
  if (what === 0 || what === 3) {
    const usedByFormula = new Set()
    for (const make of formulaCols.values()) for (const part of make(1)) if (part.col) usedByFormula.add(part.col)
    // A column or row replaced on the spot looks like one that was rewritten, so nothing is added right beside a gap.
    const beside = (c) => [-1, 1].some((d) => afterCols[afterCols.indexOf(c) + d]?.kindNew)
    const choices = removable.filter((c) => !usedByFormula.has(c.id) && !beside(c))
    if (choices.length > 0) {
      const c = choices[random(choices.length)]
      removedCols.add(c.id)
      afterCols.splice(afterCols.indexOf(c), 1)
    }
  }
  const afterRows = []
  const removedRows = new Set()
  let lastChange = -2
  for (const row of rows) {
    const what = row > 1 && row > lastChange + 1 ? random(20) : 9
    if (what < 2) lastChange = row
    if (what === 0) afterRows.push(1000 + nextRow++)
    if (what === 1) removedRows.add(row)
    else afterRows.push(row)
  }

  const edits = new Map()
  const common = cols.filter((c) => !removedCols.has(c.id) && !formulaCols.has(c.id) && c !== keyCol)
  for (const row of rows) {
    if (row === 0 || removedRows.has(row) || random(8) !== 0 || common.length === 0) continue
    edits.set(`${row}:${common[random(common.length)].id}`, `edited ${row}`)
  }

  const content = (row, col, edited) => {
    if (row === 0 && titled) return col.title
    if (formulaCols.has(col.id)) return { parts: formulaCols.get(col.id)(row), v: row % 11 }
    return (edited ? edits.get(`${row}:${col.id}`) : undefined) ?? col.value(row)
  }
  const render = (rowList, colList, edited) => {
    const rowAt = new Map(rowList.map((r, i) => [r, i + 1]))
    const colAt = new Map(colList.map((c, i) => [c.id, i + 1]))
    const place = cols.map((c) => c.id)
    return rowList.map((row) => colList.map((col) => {
      const value = content(row, col, edited)
      if (!value?.parts) return value
      const text = value.parts.map((p) => {
        if (typeof p === 'string') return p
        const r = rowAt.get(p.row)
        if (p.col) return `${letters(colAt.get(p.col))}${r}`
        const left = place.slice(place.indexOf(p.from), place.indexOf(p.to) + 1).filter((id) => colAt.has(id))
        if (left.length === 0) return '#REF!'
        return `${letters(colAt.get(left[0]))}${r}:${letters(colAt.get(left.at(-1)))}${r}`
      }).join('')
      return { f: text, v: value.v }
    }))
  }

  const where = (rowList, colList) => (row, id) => `${letters(colList.findIndex((c) => c.id === id) + 1)}${rowList.indexOf(row) + 1}`
  const beforeRef = where(rows, cols)
  const afterRef = where(afterRows, afterCols)
  const lost = new Set()
  for (const [id, make] of formulaCols) {
    const part = make(1).find((p) => p.from)
    if (!part) continue
    const place = cols.map((c) => c.id)
    if (place.slice(place.indexOf(part.from), place.indexOf(part.to) + 1).every((x) => removedCols.has(x))) lost.add(id)
  }
  const truth = {
    columns: [
      ...cols.flatMap((c, i) => (removedCols.has(c.id) ? [`removed ${letters(i + 1)}`] : [])),
      ...afterCols.flatMap((c, i) => (c.kindNew ? [`inserted ${letters(i + 1)}`] : [])),
    ].sort(),
    rows: [
      ...rows.flatMap((r, i) => (removedRows.has(r) ? [`removed ${i + 1}`] : [])),
      ...afterRows.flatMap((r, i) => (r > 1000 ? [`inserted ${i + 1}`] : [])),
    ].sort(),
    cells: [
      ...[...edits.keys()].map((key) => key.split(':').map(Number)),
      // A range whose every column was removed became #REF!.
      ...[...lost].flatMap((id) => rows.filter((r) => !removedRows.has(r) && !(r === 0 && titled)).map((r) => [r, id])),
    ].map(([row, id]) => `${beforeRef(row, id)} ${afterRef(row, id)}`).sort(),
  }
  return { before: book({ Log: render(rows, cols, false) }), after: book({ Log: render(afterRows, afterCols, true) }), truth }
}

test('columns: 120 random workbooks with known columns, rows and edits', async (t) => {
  const tally = { columns: [0, 0, 0], rows: [0, 0, 0], cells: [0, 0, 0] } // hits, reported, expected
  const wrong = []
  for (let seed = 1; seed <= 120; seed += 1) {
    const { before, after, truth } = randomWorkbook(seed)
    const result = await diff(before, after)
    const got = {
      columns: result.columns.map((c) => `${c.kind} ${c.beforeCol ?? c.afterCol}`).sort(),
      rows: result.rows.map((r) => `${r.kind} ${r.beforeRow ?? r.afterRow}`).sort(),
      cells: result.cells.map((c) => `${c.beforeRef} ${c.afterRef}`).sort(),
    }
    // Every filled cell is unchanged, listed, or part of an added or removed row or column.
    for (const [kind, skip, total] of [['removed', 'added', result.stats.beforeCells], ['inserted', 'removed', result.stats.afterCells]]) {
      const cols = result.columns.filter((c) => c.kind === kind)
      const gone = new Set(cols.map((c) => c.beforeCol ?? c.afterCol))
      const rows = result.rows.filter((r) => r.kind === kind)
      const sum = result.stats.unchangedCells + result.cells.filter((c) => c.kind !== skip).length +
        cols.reduce((n, c) => n + c.cellCount, 0) + rows.reduce((n, r) => n + r.cells.filter((c) => !gone.has(letters(c.col))).length, 0)
      assert.equal(sum, total, `seed ${seed} ${kind}`)
    }
    for (const key of Object.keys(tally)) {
      const expected = new Set(truth[key])
      tally[key][0] += got[key].filter((x) => expected.has(x)).length
      tally[key][1] += got[key].length
      tally[key][2] += truth[key].length
      if (JSON.stringify(got[key]) !== JSON.stringify(truth[key])) wrong.push({ seed, key, got: got[key].slice(0, 6), want: truth[key].slice(0, 6) })
    }
  }
  for (const [key, [hits, reported, expected]] of Object.entries(tally)) {
    t.diagnostic(`${key}: precision ${hits}/${reported}, recall ${hits}/${expected}`)
  }
  assert.deepEqual(wrong, [])
})

// Review round 1. `Calc` is the last column. `edit` gives its formula in row r, or a formula text for all rows.
const COLUMN_VALUES = {
  Key: (r) => `key ${r * 37}`, Dup: (r) => 100 + ((r * 7) % 13), MoveMe: (r) => `move ${r * 31}`, Secret: (r) => 9000 + r * 17,
  Mar: (r) => (r * 1009) % 997, May: (r) => (r * 7919) % 991, Jun: (r) => r * 1.5 + 0.25,
}
const ROWS = 20
const calcTable = (names, formula) => [
  [...names, 'Calc'],
  ...Array.from({ length: ROWS }, (_, i) => [
    ...names.map((name) => COLUMN_VALUES[name](i + 1)),
    { f: (typeof formula === 'function' ? formula(i + 2) : formula).replaceAll('#', i + 2), v: i },
  ]),
]
const calcEdits = async (beforeNames, beforeFormula, afterNames, afterFormula) => {
  const result = await one(calcTable(beforeNames, beforeFormula), calcTable(afterNames, afterFormula))
  return { result, formulas: result.cells.filter((c) => c.kind === 'formula').map((c) => c.beforeRef) }
}
const allRows = (col) => Array.from({ length: ROWS }, (_, i) => `${col}${i + 2}`)

test('columns: a removed or rewritten column between two equal ones is never one of them', async () => {
  // MoveMe is removed from between equal columns, and the formula that read it reads one of those now.
  const moved = await calcEdits(['Key', 'Dup', 'Dup', 'MoveMe', 'Dup'], 'D#*10', ['MoveMe', 'Key', 'Dup', 'Dup', 'Dup', 'Dup'], 'E#*10')
  assert.deepEqual(columnsOf(moved.result), [
    ['inserted', null, 'A', 'MoveMe', 21, true], ['removed', 'D', null, 'MoveMe', 21, true], ['inserted', null, 'F', 'Dup', 21, true],
  ])
  assert.deepEqual(formulasOf(moved.result), allRows('F').map((ref, i) => ['formula', ref, `G${i + 2}`, `D${i + 2}*10`, `E${i + 2}*10`]))
  // Secret is rewritten in place as one more copy.
  const secret = await calcEdits(['Key', 'Dup', 'Secret', 'Dup'], 'C#*10', ['Key', 'Dup', 'Dup', 'Dup', 'Dup'], 'D#*10')
  assert.deepEqual(secret.formulas, allRows('E'))
  assert.equal(secret.result.cells.filter((c) => c.kind === 'value').length, 21)
  // The same backwards: a formula that read a copy reads the other column now.
  assert.deepEqual((await calcEdits(['MoveMe', 'Key', 'Dup', 'Dup', 'Dup', 'Dup'], 'E#*10', ['Key', 'Dup', 'Dup', 'MoveMe', 'Dup'], 'D#*10')).formulas, allRows('G'))
  assert.deepEqual((await calcEdits(['Key', 'Dup', 'Dup', 'Dup', 'Dup'], 'D#*10', ['Key', 'Dup', 'Secret', 'Dup'], 'C#*10')).formulas, allRows('F'))
  // The copies themselves still stand for each other.
  for (const ref of ['E', 'F']) {
    assert.deepEqual((await calcEdits(['Key', 'Dup', 'Dup', 'MoveMe', 'Dup'], 'E#*10', ['MoveMe', 'Key', 'Dup', 'Dup', 'Dup', 'Dup'], `${ref}#*10`)).formulas, [], ref)
  }
})

test('columns: every reference among equal, removed and added columns, against a direct count', async () => {
  // Independent truth: a reference may only follow to a column with the same values, or to its own column.
  let state = 7
  const random = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
  const names = ['Dup', 'Dup', 'Dup', 'Dup', 'Dup', 'Dup', 'Secret', 'MoveMe', 'Mar']
  let checked = 0
  for (let round = 0; round < 150; round += 1) {
    const before = ['Key', ...Array.from({ length: 4 + random(3) }, () => names[random(names.length)]), 'Jun']
    const after = [...before]
    for (let n = 2 + random(3); n > 0; n -= 1) {
      const what = random(3)
      if (what === 0) after.splice(random(after.length), 0, names[random(names.length)])
      else if (what === 1 || after.length < 5) after.splice(1 + random(after.length - 1), 0, 'Dup')
      else after.splice(1 + random(after.length - 2), 1, ...(random(2) ? ['Dup'] : []))
    }
    const plain = await one(calcTable(before, '1'), calcTable(after, '1'))
    if (plain.columns.length === 0) continue
    const gone = new Set(plain.columns.map((c) => c.beforeCol))
    const pairs = Array.from({ length: ROWS }, () => [random(before.length), random(after.length)])
    const result = await one(calcTable(before, (r) => `(${letters(pairs[r - 2][0] + 1)}#)*10`), calcTable(after, (r) => `(${letters(pairs[r - 2][1] + 1)}#)*10`))
    const reported = new Set(result.cells.filter((c) => c.kind === 'formula').map((c) => Number(/\d+/.exec(c.beforeRef)[0]) - 2))
    pairs.forEach(([x, y], i) => {
      // An identical text counts as unchanged, and a rewritten column keeps its partner.
      const paired = !gone.has(letters(x + 1)) && plain.cells.some((c) => c.beforeRef === `${letters(x + 1)}2` && c.afterRef === `${letters(y + 1)}2`)
      if (before[x] === after[y] || x === y || paired) return
      checked += 1
      assert.ok(reported.has(i), `${before} -> ${after}: ${letters(x + 1)} ${letters(y + 1)}`)
    })
  }
  assert.ok(checked > 300, `${checked}`)
})

test('columns: a range whose every column was removed never equals an inverted one', async () => {
  const after = ['Key', 'Mar', 'May', 'Jun']
  for (const [names, from, to] of [
    [['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM(B2:B2)', 'SUM(B2:A2)'],
    [['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM(B2:B10)', 'SUM(B2:A10)'],
    [['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM(B:B)', 'SUM(B:A)'],
    [['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM(B:B)', 'SUM(A:B)'],
    [['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM($B:$B)', 'SUM($B:$A)'],
    [['Key', 'Dup', 'Secret', 'Mar', 'May', 'Jun'], 'SUM(B2:C2)', 'SUM(B2:A2)'],
    [['Key', 'Dup', 'Secret', 'Mar', 'May', 'Jun'], 'SUM(C2:B2)', 'SUM(A2:B2)'],
    [['Key', 'Dup', 'Secret', 'Mar', 'May', 'Jun'], 'SUM(B:C)', 'SUM(B:A)'],
    [['Key', 'Dup', 'Secret', 'Mar', 'May', 'Jun'], 'SUM(B2:C2)', 'SUM(B2:B2)'],
    [['Key', 'Dup', 'Secret', 'Mar', 'May', 'Jun'], 'SUM(B2:C2)', 'SUM(#REF!)'],
  ]) {
    const { formulas } = await calcEdits(names, from, after, to.replace('#REF!', 'REF'))
    assert.deepEqual(formulas, allRows(letters(names.length + 1)), `${from} ${to}`)
  }
  // The first column of a sheet has no column to its left.
  assert.equal((await calcEdits(['Dup', 'Key', 'Mar', 'May'], 'SUM(A2:A2)', ['Key', 'Mar', 'May'], 'SUM(A2:B2)')).formulas.length, ROWS)
  // Also in a range on another sheet.
  const list = (formula) => [['Label', 'Sum'], ['x', { f: formula, v: 1 }]]
  const other = (names, formula) => book([['Sums', 1, list(formula)], ['Log', 2, calcTable(names, '1')]])
  for (const [from, to, count] of [['SUM(Log!B2:B9)', 'SUM(Log!B2:A9)', 1], ['SUM(Log!B:B)', 'SUM(Log!B:A)', 1], ['SUM(Log!B2:D9)', 'SUM(Log!B2:C9)', 0], ['SUM(Log!B2:Log!D9)', 'SUM(Log!B2:Log!C9)', 0]]) {
    assert.equal((await diff(other(['Key', 'Dup', 'Mar', 'May', 'Jun'], from), other(after, to))).cells.length, count, from)
  }
})

test('columns: ranges written from right to left shrink and grow like others', async () => {
  const wide = ['Key', 'Dup', 'Mar', 'May', 'Jun']
  const same = async (before, from, after, to) => assert.deepEqual((await calcEdits(before, from, after, to)).formulas, [], `${from} ${to}`)
  const differs = async (before, from, after, to) => assert.equal((await calcEdits(before, from, after, to)).formulas.length, ROWS, `${from} ${to}`)
  for (const gone of ['Dup', 'Mar', 'Jun']) {
    const left = wide.filter((name) => name !== gone)
    await same(wide, 'SUM(E2:B2)', left, 'SUM(D2:B2)')
    await same(wide, 'SUM(E2:B2)', left, 'SUM(B2:D2)')
    await same(wide, 'SUM(B2:E2)', left, 'SUM(B2:D2)')
    await same(wide, 'SUM($E2:B$2)', left, 'SUM($D2:B$2)')
    await same(wide, 'SUM($E:B)', left, 'SUM(B:$D)')
    await same(left, 'SUM(D:B)', wide, gone === 'Mar' ? 'SUM(E:B)' : gone === 'Dup' ? 'SUM(E:C)' : 'SUM(B:D)')
    await differs(wide, 'SUM(E2:B2)', left, 'SUM(C2:B2)')
    await differs(wide, 'SUM(E2:B2)', left, 'SUM(D2:A2)')
    await differs(wide, 'SUM($E2:B2)', left, 'SUM(D2:$B2)')
  }
  // From the lower right corner to the upper left one, and from the upper right to the lower left.
  await same(wide, 'SUM(E9:B2)', ['Key', 'Mar', 'May', 'Jun'], 'SUM(B2:D9)')
  await same(wide, 'SUM(E2:B$9)', ['Key', 'Mar', 'May', 'Jun'], 'SUM(B2:D$9)')
  await differs(wide, 'SUM(E9:B2)', ['Key', 'Mar', 'May', 'Jun'], 'SUM(B2:D8)')
  await differs(wide, 'SUM(E9:B2)', ['Key', 'Mar', 'May', 'Jun'], 'SUM(B2:D$9)')
  // One column is left, so both ends name it.
  await same(['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM($C2:B2)', ['Key', 'Mar', 'May', 'Jun'], 'SUM($B2:B2)')
  // Without a moved column on the sheet the order of the ends is part of the text, as without the option.
  assert.equal((await one(calcTable(wide, 'SUM(E2:B2)'), calcTable(wide, 'SUM(B2:E2)'))).cells.length, ROWS)
})

test('columns: a range over equal columns grows only from inside', async () => {
  const same = async (from, to, count, after = ['Key', 'Dup', 'Dup', 'Dup', 'Mar']) =>
    assert.equal((await calcEdits(['Key', 'Dup', 'Dup', 'Mar'], from, after, to)).formulas.length, count, `${from} ${to}`)
  // A copy added beside a single column is not part of its range. Between two it is.
  await same('SUM(B2:B2)', 'SUM(C2:C2)', 0)
  await same('SUM(B2:B2)', 'SUM(B2:C2)', ROWS)
  await same('SUM(B:B)', 'SUM(B:C)', ROWS)
  for (const to of ['B2:C2', 'C2:D2', 'B2:D2', 'D2:B2']) await same('SUM(B2:C2) ', `SUM(${to}) `, 0)
  await same('SUM(B2:C2)', 'SUM(C2:C2)', ROWS)
  await same('SUM(B2:C2)', 'SUM(B2:E2)', ROWS)
  // One of two copies goes: a range over the second one starts at the first copy or behind it.
  const less = ['Key', 'Dup', 'Mar']
  await same('SUM(B2:C2)', 'SUM(B2:B2)', 0, less)
  await same('SUM(C2:D2)', 'SUM(B2:C2)', 0, less)
  await same('SUM(C2:D2)', 'SUM(C2:C2)', 0, less)
  await same('SUM(A2:B2)', 'SUM(A2:A2)', 0, less)
  await same('SUM(C2:C2)', 'SUM(B2:B2)', 0, less)
  await same('SUM(C2:C2)', 'SUM(B2:C2)', ROWS, less)
  await same('SUM(B2:C2)', 'SUM(B2:A2)', ROWS, less)
})

test('columns: random ranges only equal what some removal and insertion of columns makes of them', async (t) => {
  // Independent truth: try every way to keep columns with equal values in order. The range becomes the outermost kept ones.
  const outcomes = (before, after, x1, x2) => {
    const found = new Set()
    const walk = (x, y, first, last) => {
      if (x > x2) {
        if (first !== -1) found.add(`${first}:${last}`)
        return
      }
      walk(x + 1, y, first, last)
      for (let k = y; k < after.length; k += 1) {
        if (after[k] === before[x]) walk(x + 1, k + 1, x < x1 ? first : first === -1 ? k : first, x < x1 ? last : k)
      }
    }
    walk(0, 0, -1, -1)
    return found
  }
  let state = 11
  const random = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
  const names = ['Dup', 'Dup', 'Dup', 'Secret', 'MoveMe', 'Mar']
  let equal = 0
  let changed = 0
  for (let round = 0; round < 150; round += 1) {
    const before = ['Key', ...Array.from({ length: 3 + random(3) }, () => names[random(names.length)]), 'Jun']
    const after = [...before]
    for (let n = 1 + random(3); n > 0; n -= 1) {
      if (random(2) || after.length < 4) after.splice(random(after.length), 0, names[random(names.length)])
      else after.splice(1 + random(after.length - 2), 1)
    }
    const plain = await one(calcTable(before, '1'), calcTable(after, '1'))
    // A column that was rewritten in place keeps its partner, which this count does not know.
    if (plain.columns.length === 0 || plain.cells.length > 0) continue
    const shape = Array.from({ length: ROWS }, () => [[random(before.length), random(before.length)], [random(after.length), random(after.length)]])
    const texts = shape.map(([from, to], i) => {
      const row = random(2) ? i + 2 : ''
      const write = (x) => letters(x + 1) + row
      return [from, to].map(([x, y]) => `SUM(${write(x)}:${write(y)})`)
    })
    const result = await one(calcTable(before, (r) => texts[r - 2][0]), calcTable(after, (r) => texts[r - 2][1]))
    const reported = new Set(result.cells.map((c) => Number(/\d+/.exec(c.beforeRef)[0]) - 2))
    shape.forEach(([from, to], i) => {
      if (texts[i][0] === texts[i][1]) return
      if (reported.has(i)) {
        changed += 1
        return
      }
      equal += 1
      const [x1, x2] = from[0] < from[1] ? from : [from[1], from[0]]
      const [y1, y2] = to[0] < to[1] ? to : [to[1], to[0]]
      assert.ok(outcomes(before, after, x1, x2).has(`${y1}:${y2}`), `${before} -> ${after}: ${texts[i]}`)
    })
  }
  t.diagnostic(`${equal} ranges equal, ${changed} changed`)
  assert.ok(equal > 100 && changed > 500, `${equal} ${changed}`)
})

test('columns: a long title is cut between characters, however it is stored', async () => {
  const table = (title, shared) => {
    const strings = ['Day', 'Pages', 'Sky', title ?? '']
    const names = title === null ? ['Day', 'Pages', 'Sky'] : ['Day', title, 'Pages', 'Sky']
    const text = (ref, value) => (shared ? `<c r="${ref}" t="s"><v>${strings.indexOf(value)}</v></c>` : cellXml(ref, value))
    const rows = `<row r="1">${names.map((name, i) => text(`${letters(i + 1)}1`, name)).join('')}</row>` +
      [2, 3, 4, 5].map((r) => `<row r="${r}">${names.map((name, i) => cellXml(`${letters(i + 1)}${r}`, name === 'Day' ? r : name === 'Pages' ? r * 7 : name === 'Sky' ? r * 11 : r * 100)).join('')}</row>`).join('')
    return makeZip(xlsxFiles([{ id: 1, name: 'Log', rows }], shared ? strings : undefined))
  }
  for (const [title, header] of [
    ['a'.repeat(999) + '😀' + 'b', 'a'.repeat(999)],
    ['a'.repeat(998) + '😀' + 'b', 'a'.repeat(998) + '😀'],
    ['a'.repeat(998) + '😀', 'a'.repeat(998) + '😀'],
    ['a'.repeat(1000) + '😀', 'a'.repeat(1000)],
    ['😀'.repeat(600), '😀'.repeat(500)],
    ['a' + '😀'.repeat(600), 'a' + '😀'.repeat(499)],
  ]) {
    for (const [from, to] of [[null, title], [title, null]]) {
      const got = []
      for (const shared of [false, true]) got.push((await diff(table(from, shared), table(to, shared))).columns.map((c) => c.header))
      assert.deepEqual(got, [[header], [header]])
      assert.equal(got.flat().every((text) => text.isWellFormed() && !text.includes('\ufffd')), true)
    }
  }
})

test('columns: a cell pushed past the last column of a sheet keeps a real column number', async () => {
  const rows = (wide, last) => [1, 2, 3, 4, 5, 6].map((r) => {
    const cells = [`k${r}`, ...(wide ? [`new ${r}`] : []), r * 7, r * 11].map((v, i) => cellXml(`${letters(i + 1)}${r}`, v)).join('')
    return `<row r="${r}">${cells}${r === 1 && last ? cellXml('XFD1', 5) : ''}</row>`
  }).join('')
  const gone = await diff(book({ Log: rows(false, true) }), book({ Log: rows(true, false) }))
  assert.deepEqual(columnsOf(gone), [['inserted', null, 'B', 'new 1', 6, false]])
  assert.deepEqual(gone.cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.row, c.col]), [['removed', 'XFD1', null, 1, 16384]])
  const back = await diff(book({ Log: rows(true, false) }), book({ Log: rows(false, true) }))
  assert.deepEqual(back.cells.map((c) => [c.kind, c.beforeRef, c.afterRef, c.row, c.col]), [['added', null, 'XFD1', 1, 16384]])
  // A range up to the last column stops there.
  assert.deepEqual((await calcEdits(['Key', 'Mar', 'May', 'Jun'], 'SUM(B:XFD)', ['Key', 'Dup', 'Mar', 'May', 'Jun'], 'SUM(C:XFD)')).formulas, [])
})
