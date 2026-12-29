// Frozen BD-21 1M-cell spreadsheet diff benchmark & oracle verification suite.
// Verifies `compareXlsxCells` against deterministic ground truth and <= 256 MB Max RSS.
//
// Usage:
//   node scripts/bench-xlsx.mjs [--cells 1000000] [--rounds 5] [--warmup 1] [--out report.json]
//   node scripts/bench-xlsx.mjs --oracle-only   Verify deterministic 1M-cell generation & scorer math only
//   node scripts/bench-xlsx.mjs --verify-small  Run the 13 small fast unit-test oracle cases
//   node scripts/bench-xlsx.mjs --from-files <before.xlsx> <after.xlsx> <ground-truth.json>
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import {
  XLSX_ORACLE_SEED,
  buildMillionCellOracle,
  buildSmallXlsxOracleCases,
  scoreXlsxOracle,
} from '../test/xlsx-cell-oracle.js'

const MAX_KERNEL_RSS_MB = 256

const parseIntFlag = (raw, label) => {
  assert.ok(/^\d+$/.test(String(raw ?? '')), `${label} must be a non-negative integer`)
  return Number(raw)
}

function parseArgs(argv) {
  const opts = {
    cells: 1_000_000,
    rounds: 5,
    warmup: 1,
    seed: XLSX_ORACLE_SEED,
    out: null,
    oracleOnly: false,
    verifySmall: false,
    fromFiles: null,
    measureKernelRss: true,
    allowShiftedFormulas: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => { i += 1; if (i >= argv.length) throw new Error(`missing value for ${a}`); return argv[i] }
    if (a === '--cells') opts.cells = parseIntFlag(next(), '--cells')
    else if (a === '--rounds') opts.rounds = parseIntFlag(next(), '--rounds')
    else if (a === '--warmup') opts.warmup = parseIntFlag(next(), '--warmup')
    else if (a === '--seed') opts.seed = parseIntFlag(next(), '--seed')
    else if (a === '--out') opts.out = next()
    else if (a === '--oracle-only') opts.oracleOnly = true
    else if (a === '--verify-small') opts.verifySmall = true
    else if (a === '--from-files') opts.fromFiles = [next(), next(), next()]
    else if (a === '--no-kernel-rss') opts.measureKernelRss = false
    else if (a === '--allow-shifted') opts.allowShiftedFormulas = true
    else throw new Error(`unknown argument: ${a}`)
  }
  assert.ok(opts.rounds >= 1, '--rounds must be >= 1')
  return opts
}

const round3 = (n) => Number(n.toFixed(3))
const mb = (bytes) => Number((bytes / (1024 * 1024)).toFixed(2))
const median = (vals) => {
  const s = [...vals].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const percentile = (vals, p) => {
  const s = [...vals].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
}

/** Load `compareXlsxCells` from `src/adapters.js`. */
async function loadDiffFn() {
  const adapters = await import('../src/adapters.js')
  if (typeof adapters.compareXlsxCells !== 'function') {
    throw new Error('compareXlsxCells is not exported from src/adapters.js')
  }
  return adapters.compareXlsxCells
}

/** Normalize `XlsxCellDiff` into scorer format. */
function normalizeDiffResult(raw) {
  const cellEdits = (raw.cells ?? []).map((c) => ({
    sheet: c.sheetName ?? c.beforeSheetName,
    beforeRef: c.beforeRef ?? c.afterRef,
    afterRef: c.afterRef ?? c.beforeRef,
    kind: c.kind,
    beforeType: c.beforeType,
    afterType: c.afterType,
    beforeValue: c.beforeValue,
    afterValue: c.afterValue,
    beforeFormula: c.beforeFormula,
    afterFormula: c.afterFormula,
    basis: c.basis,
  }))
  return {
    cellEdits,
    rows: raw.rows ?? [],
    sheets: raw.sheets ?? [],
    changesOmitted: raw.changesOmitted ?? 0,
    stats: raw.stats ?? null,
  }
}

const TIME_BIN = '/usr/bin/time'

/** Parse `/usr/bin/time -v` stderr for `Maximum resident set size (kbytes)`. */
function parseKernelMaxRssKb(stderr) {
  const match = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(String(stderr ?? ''))
  return match ? Number(match[1]) : null
}

/**
 * Measure true isolated kernel Max RSS in a fresh Node process without `--max-old-space-size`.
 * Workbooks are serialized to disk first so the generator's RSS is NOT counted against `compareXlsxCells`.
 * Uses `spawnSync` so `/usr/bin/time -v`'s `stderr` is captured on exit code 0 (`execFileSync` discards it).
 */
function measureIsolatedKernelMaxRss(oracle, { allowShiftedFormulas = false } = {}) {
  const native = process.platform === 'darwin'
  if (!native && !existsSync(TIME_BIN)) return { available: false, kb: null, status: null, error: null }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odbd-xlsx-rss-'))
  try {
    const beforePath = path.join(dir, 'before.xlsx')
    const afterPath = path.join(dir, 'after.xlsx')
    const gtPath = path.join(dir, 'ground-truth.json')
    writeFileSync(beforePath, oracle.before)
    writeFileSync(afterPath, oracle.after)
    writeFileSync(gtPath, JSON.stringify({
      cellEdits: oracle.groundTruth.cellEdits,
      shiftedFormulas: oracle.groundTruth.shiftedFormulas,
    }))
    const script = fileURLToPath(import.meta.url)
    const childArgs = [script, '--from-files', beforePath, afterPath, gtPath]
    if (allowShiftedFormulas) childArgs.push('--allow-shifted')
    // macOS time lacks GNU -v. Read the isolated child's kernel high-water mark in KiB.
    const res = native
      ? spawnSync(process.execPath, childArgs, { encoding: 'utf8' })
      : spawnSync(TIME_BIN, ['-v', process.execPath, ...childArgs], { encoding: 'utf8' })
    const kb = native ? Number(res.stdout) : parseKernelMaxRssKb(res.stderr)
    return {
      available: true,
      kb: Number.isFinite(kb) && kb > 0 ? kb : null,
      status: res.status,
      error: res.error ? res.error.message : null,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const opts = parseArgs(process.argv.slice(2))

if (opts.oracleOnly) {
  const t0 = performance.now()
  const built = buildMillionCellOracle({ seed: opts.seed, totalCells: opts.cells })
  const genMs = round3(performance.now() - t0)
  const perfect = scoreXlsxOracle({ cellEdits: built.groundTruth.cellEdits }, built.groundTruth)
  const empty = scoreXlsxOracle({ cellEdits: [] }, built.groundTruth)
  assert.equal(perfect.passed, true)
  assert.equal(empty.passed, false)
  const small = buildSmallXlsxOracleCases()
  const summary = {
    mode: 'oracle-only',
    seed: opts.seed,
    generationMs: genMs,
    beforeZipBytes: built.before.length,
    afterZipBytes: built.after.length,
    beforeSha256: built.beforeSha256,
    afterSha256: built.afterSha256,
    beforeTotalCells: built.groundTruth.beforeTotalCells,
    afterTotalCells: built.groundTruth.afterTotalCells,
    expectedEdits: built.groundTruth.cellEdits.length,
    shiftedFormulas: built.groundTruth.shiftedFormulas.length,
    insertedRows: built.groundTruth.insertedRowsCount,
    deletedRows: built.groundTruth.deletedRowsCount,
    unchangedCells: built.groundTruth.unchangedCellCount,
    smallCases: small.length,
    generatorPeakRssMb: mb(process.memoryUsage.rss()),
    oracleCheckPassed: true,
  }
  const text = `${JSON.stringify(summary, null, 2)}\n`
  if (opts.out) writeFileSync(opts.out, text)
  else process.stdout.write(text)
  process.exit(0)
}

const compareXlsxCells = await loadDiffFn()

if (opts.fromFiles) {
  const [beforePath, afterPath, gtPath] = opts.fromFiles
  const before = readFileSync(beforePath)
  const after = readFileSync(afterPath)
  const gt = JSON.parse(readFileSync(gtPath, 'utf8'))
  const raw = await compareXlsxCells(before, after)
  const score = scoreXlsxOracle(normalizeDiffResult(raw), gt, { allowShiftedFormulas: opts.allowShiftedFormulas })
  if (!score.passed) {
    process.stderr.write(`${JSON.stringify(score)}\n`)
    process.exitCode = 1
  }
  if (process.platform === 'darwin') console.log(process.resourceUsage().maxRSS)
  process.exit()
}

if (opts.verifySmall) {
  const cases = buildSmallXlsxOracleCases()
  const results = []
  let allPassed = true
  for (const c of cases) {
    const raw = await compareXlsxCells(c.before, c.after)
    const norm = normalizeDiffResult(raw)
    const gt = { cellEdits: c.expectedEdits, shiftedFormulas: c.groundTruth?.shiftedFormulas ?? [] }
    const score = scoreXlsxOracle(norm, gt, { allowShiftedFormulas: opts.allowShiftedFormulas })
    const gotInserts = norm.rows.filter((r) => r.kind === 'inserted').length
    const gotDeletes = norm.rows.filter((r) => r.kind === 'removed').length
    const gotRenames = norm.sheets.filter((s) => s.kind === 'renamed').map((s) => `${s.beforeName}->${s.afterName}`).sort()
    const expRenames = c.expectedSheetRenames.map((s) => `${s.before}->${s.after}`).sort()
    const gotAdds = norm.sheets.filter((s) => s.kind === 'added').map((s) => s.afterName).sort()
    const gotRemoves = norm.sheets.filter((s) => s.kind === 'removed').map((s) => s.beforeName).sort()
    const metaOk =
      gotInserts === c.expectedRowInserts.length &&
      gotDeletes === c.expectedRowDeletes.length &&
      JSON.stringify(gotRenames) === JSON.stringify(expRenames) &&
      JSON.stringify(gotAdds) === JSON.stringify([...c.expectedSheetAdds].sort()) &&
      JSON.stringify(gotRemoves) === JSON.stringify([...c.expectedSheetRemoves].sort())
    const passed = score.passed && metaOk
    if (!passed) allPassed = false
    results.push({ id: c.id, cells: c.cells, passed, cellScore: score, rows: { gotInserts, expInserts: c.expectedRowInserts.length, gotDeletes, expDeletes: c.expectedRowDeletes.length }, sheets: { gotRenames, expRenames, gotAdds, gotRemoves } })
  }
  const out = { passed: allPassed, results }
  const text = `${JSON.stringify(out, null, 2)}\n`
  if (opts.out) writeFileSync(opts.out, text)
  else process.stdout.write(text)
  if (!allPassed) process.exitCode = 1
  process.exit()
}

const genStart = performance.now()
const oracle = buildMillionCellOracle({ seed: opts.seed, totalCells: opts.cells })
const genMs = round3(performance.now() - genStart)

if (typeof globalThis.gc === 'function') globalThis.gc()
for (let w = 0; w < opts.warmup; w += 1) {
  await compareXlsxCells(oracle.before, oracle.after)
}

const samples = []
let peakRss = process.memoryUsage.rss()
let lastRaw = null
for (let r = 0; r < opts.rounds; r += 1) {
  const cpu0 = process.cpuUsage()
  const t0 = performance.now()
  lastRaw = await compareXlsxCells(oracle.before, oracle.after)
  const wallMs = performance.now() - t0
  const cpuDelta = process.cpuUsage(cpu0)
  const rss = process.memoryUsage.rss()
  if (rss > peakRss) peakRss = rss
  samples.push({
    wallMs: round3(wallMs),
    cpuMs: round3((cpuDelta.user + cpuDelta.system) / 1000),
    rssMb: mb(rss),
    heapUsedMb: mb(process.memoryUsage().heapUsed),
  })
}

const accuracy = scoreXlsxOracle(normalizeDiffResult(lastRaw), oracle.groundTruth, {
  allowShiftedFormulas: opts.allowShiftedFormulas,
})
const kernelRss = opts.measureKernelRss
  ? measureIsolatedKernelMaxRss(oracle, { allowShiftedFormulas: opts.allowShiftedFormulas })
  : { available: false, kb: null, status: null, error: null }
const kernelMaxRssKb = kernelRss.kb
const kernelMaxRssMb = kernelMaxRssKb === null ? null : round3(kernelMaxRssKb / 1024)
const walls = samples.map((s) => s.wallMs)
const cpus = samples.map((s) => s.cpuMs)

const rssCheck = {
  name: `isolated kernel Max RSS <= ${MAX_KERNEL_RSS_MB} MB`,
  passed: opts.measureKernelRss && kernelRss.available && !kernelRss.error && kernelRss.status === 0
    && kernelMaxRssKb !== null && kernelMaxRssKb <= MAX_KERNEL_RSS_MB * 1024,
  value: kernelMaxRssMb,
}
if (!opts.measureKernelRss) rssCheck.note = 'skipped (--no-kernel-rss)'
else if (!kernelRss.available) rssCheck.note = `${TIME_BIN} not found`
else if (kernelRss.error) rssCheck.error = kernelRss.error
else if (kernelRss.status !== 0) rssCheck.childStatus = kernelRss.status
else if (kernelMaxRssMb === null) rssCheck.error = `missing isolated maximum resident set size`

const checks = [
  { name: 'recall === 1.0', passed: accuracy.recall === 1, value: accuracy.recall },
  { name: 'falsePositives === 0', passed: accuracy.falsePositivesCount === 0, value: accuracy.falsePositivesCount },
  rssCheck,
]

const report = {
  schemaVersion: 2,
  timestamp: new Date().toISOString(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    cpuCount: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    exposeGc: typeof globalThis.gc === 'function',
  },
  config: {
    seed: opts.seed,
    requestedCells: opts.cells,
    rounds: opts.rounds,
    warmup: opts.warmup,
  },
  dataset: {
    generationMs: genMs,
    beforeZipBytes: oracle.before.length,
    afterZipBytes: oracle.after.length,
    beforeTotalCells: oracle.groundTruth.beforeTotalCells,
    afterTotalCells: oracle.groundTruth.afterTotalCells,
    beforeSha256: oracle.beforeSha256,
    afterSha256: oracle.afterSha256,
    expectedEdits: oracle.groundTruth.cellEdits.length,
    shiftedFormulas: oracle.groundTruth.shiftedFormulas.length,
    insertedRows: oracle.groundTruth.insertedRowsCount,
    deletedRows: oracle.groundTruth.deletedRowsCount,
    unchangedCells: oracle.groundTruth.unchangedCellCount,
  },
  timing: {
    medianWallMs: round3(median(walls)),
    p95WallMs: round3(percentile(walls, 95)),
    minWallMs: round3(Math.min(...walls)),
    maxWallMs: round3(Math.max(...walls)),
    medianCpuMs: round3(median(cpus)),
    p95CpuMs: round3(percentile(cpus, 95)),
    samples,
  },
  memory: {
    inProcessPeakRssMb: mb(peakRss),
    isolatedKernelMaxRssMb: kernelMaxRssMb,
    isolatedKernelMaxRssKb: kernelMaxRssKb,
  },
  accuracy,
  checks,
  passed: checks.every((c) => c.passed),
}

const outText = `${JSON.stringify(report, null, 2)}\n`
if (opts.out) {
  mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true })
  writeFileSync(opts.out, outText)
} else {
  process.stdout.write(outText)
}
if (!report.passed) process.exitCode = 1
