// 1M-cell check of `compareXlsxCells(..., { alignColumns: true })`: exact columns, exact cell edits, <= 256 MiB Max RSS.
// Takes the frozen oracle pair of scripts/bench-xlsx.mjs and adds columns to it on either side. A column added to the
// earlier file reads as a removed one. Formulas and expected references move along.
//
// Usage: node scripts/bench-xlsx-columns.mjs [--cells 1000000] [--rounds 3]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { compareXlsxCells } from '../src/adapters.js'
import { makeRawZip } from '../test/oracle-helpers.js'
import { buildMillionCellOracle, scoreXlsxOracle } from '../test/xlsx-cell-oracle.js'

const MAX_RSS_MIB = 256
// Sheet number -> columns (counted from 0, by their final place) that only this side has.
const EXTRA = {
  before: { 2: [0], 3: [1] },
  after: { 1: [2, 21], 3: [4], 4: [10] },
}
const letters = (col) => (col > 25 ? letters(Math.floor(col / 26) - 1) : '') + String.fromCharCode(65 + (col % 26))
const number = (text) => [...text].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
const shift = (extra, col) => extra.reduce((at, x) => (x <= at ? at + 1 : at), col)
const shiftText = (extra, text) => text.replace(/(\$?)\b([A-Z]{1,2})(\$?\d+)\b/g, (_, abs, col, row) => abs + letters(shift(extra, number(col))) + row)

/** Entry name -> bytes of a ZIP made by `makeRawZip`. */
function readZip(zip) {
  const files = []
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
    const size = zip.readUInt32LE(at + 18)
    const name = zip.readUInt16LE(at + 26)
    const start = at + 30 + name + zip.readUInt16LE(at + 28)
    const raw = zip.subarray(start, start + size)
    files.push({ name: zip.toString('utf8', at + 30, at + 30 + name), data: zip.readUInt16LE(at + 8) === 8 ? inflateRawSync(raw) : raw })
    at = start + size
  }
  return files
}

function addColumns(zip, extras) {
  return makeRawZip(readZip(zip).map(({ name, data }) => {
    const sheet = /sheet(\d)\.xml$/.exec(name)?.[1]
    const extra = extras[sheet]
    if (!extra) return { name, data }
    const rows = data.toString().split('</row>').map((row) => {
      const r = /<row r="(\d+)">/.exec(row)?.[1]
      if (!r) return row
      const cells = row.slice(row.indexOf('<c ')).split(/(?=<c )/).map((cell) =>
        cell.replace(/r="([A-Z]+)/, (_, col) => `r="${letters(shift(extra, number(col)))}`).replace(/<f>([^<]*)/, (_, f) => `<f>${shiftText(extra, f)}`))
      const key = /<t>([^<]*)/.exec(row)?.[1] ?? 'title'
      for (const x of extra) {
        const text = r === '1' ? `added_${x}` : `extra ${x} ${key}`
        cells.splice(x, 0, `<c r="${letters(x)}${r}" t="inlineStr"><is><t>${text}</t></is></c>`)
      }
      return row.slice(0, row.indexOf('<c ')) + cells.join('')
    })
    return { name, data: rows.join('</row>') }
  }), { deflateLevel: 1 })
}

const args = process.argv.slice(2)
const flag = (name, fallback) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback)

if (args[0] === '--child') {
  const result = await compareXlsxCells(readFileSync(args[1]), readFileSync(args[2]), { alignColumns: true })
  assert.ok(result.columns.length > 0)
  // Kibibytes on Linux and macOS.
  console.log(process.resourceUsage().maxRSS)
  process.exit()
}

const cells = flag('--cells', 1_000_000)
const oracle = buildMillionCellOracle({ totalCells: cells })
const before = addColumns(oracle.before, EXTRA.before)
const after = addColumns(oracle.after, EXTRA.after)
const names = new Map(oracle.groundTruth.sheets.map((s) => [s.name, s.sheetId]))
const move = (side, sheet, text) => shiftText(EXTRA[side][names.get(sheet)] ?? [], text)
const moveCell = (side, sheet, cell) => (cell?.formula ? { ...cell, formula: move(side, sheet, cell.formula) } : cell)
const truth = {
  cellEdits: oracle.groundTruth.cellEdits.map((e) => ({
    ...e,
    beforeRef: move('before', e.sheet, e.beforeRef),
    afterRef: move('after', e.sheet, e.afterRef),
    before: moveCell('before', e.sheet, e.before),
    after: moveCell('after', e.sheet, e.after),
  })),
  shiftedFormulas: oracle.groundTruth.shiftedFormulas.map((e) => ({ ...e, beforeRef: move('before', e.sheet, e.beforeRef), afterRef: move('after', e.sheet, e.afterRef) })),
}
const expectedColumns = oracle.groundTruth.sheets.flatMap((s) => [
  ...(EXTRA.before[s.sheetId] ?? []).map((x) => `${s.name} removed ${letters(x)}`),
  ...(EXTRA.after[s.sheetId] ?? []).map((x) => `${s.name} inserted ${letters(x)}`),
]).sort()

const walls = []
let result = null
for (let i = 0; i < flag('--rounds', 3); i += 1) {
  const start = performance.now()
  result = await compareXlsxCells(before, after, { alignColumns: true })
  walls.push(Math.round(performance.now() - start))
}
const score = scoreXlsxOracle({ cellEdits: result.cells.map((c) => ({ ...c, sheet: c.sheetName })) }, truth)
const columns = result.columns.map((c) => `${c.sheetName} ${c.kind} ${c.beforeCol ?? c.afterCol}`).sort()
const rows = { inserted: result.rows.filter((r) => r.kind === 'inserted').length, removed: result.rows.filter((r) => r.kind === 'removed').length }

const dir = mkdtempSync(path.join(os.tmpdir(), 'odbd-xlsx-columns-'))
let rssMib = null
try {
  writeFileSync(path.join(dir, 'before.xlsx'), before)
  writeFileSync(path.join(dir, 'after.xlsx'), after)
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child', path.join(dir, 'before.xlsx'), path.join(dir, 'after.xlsx')], { encoding: 'utf8' })
  if (child.status === 0) rssMib = Number((Number(child.stdout) / 1024).toFixed(2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const checks = {
  columns: JSON.stringify(columns) === JSON.stringify(expectedColumns) && result.columns.every((c) => !c.ambiguous),
  cells: score.passed,
  rows: rows.inserted === oracle.groundTruth.insertedRowsCount && rows.removed === oracle.groundTruth.deletedRowsCount && result.changesOmitted === 0,
  rss: rssMib !== null && rssMib <= MAX_RSS_MIB,
}
const passed = Object.values(checks).every(Boolean)
console.log(JSON.stringify({
  passed, checks, isolatedMaxRssMib: rssMib, wallMs: walls, stats: result.stats, columns, expectedColumns, rows,
  cells: { expected: score.expectedEdits, found: score.detectedEdits, precision: score.precision, recall: score.recall, falsePositives: score.falsePositives.slice(0, 3), missed: score.missed.slice(0, 3) },
}, null, 2))
if (!passed) process.exitCode = 1
