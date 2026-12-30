// Integrity, determinism, format-validity, and scorer tests for the three frozen independent oracles.
// Ground truth is never derived from implementation output; existing adapters are used only to verify
// that generated synthetic OOXML/PDF/ZIP containers are structurally valid.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compare, comparePdfPages } from '../index.js'
import { extractDocument, extractPdf } from '../src/adapters.js'
import {
  buildAcceptanceCorpus,
  buildOraclePredictions as buildAcceptanceOracle,
  loadFrozenAcceptance,
  materializeAcceptanceCorpus,
  scoreAcceptancePredictions,
  verifyFrozenAcceptance,
} from './acceptance-bundle-oracle.js'
import {
  XLSX_ORACLE_SEED,
  buildMillionCellOracle,
  buildSmallXlsxOracleCases,
  scoreXlsxOracle,
} from './xlsx-cell-oracle.js'
import {
  buildOraclePredictions as buildReorgOracle,
  loadExpected as loadReorgExpected,
  runExactHashBaseline,
  runMatchEverythingBaseline,
  scoreReorg,
  verifyFrozenReorg,
} from '../fixtures/reorg/evaluate.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const opt = (version) => ({ scope: 'oracle', bundle: 'check', version })

test('BD-19 oracle: FROZEN.json matches deterministic 100-pair + unread + security manifest', () => {
  const { expected } = verifyFrozenAcceptance()
  assert.equal(expected.counts.pairs, 100)
  assert.deepEqual(expected.counts.byCategory, { text: 25, docx: 25, xlsx: 25, pdf: 25 })
  assert.equal(expected.counts.unreadCases, 20)
  assert.equal(expected.counts.securityZips, 16)

  const oracle = scoreAcceptancePredictions(buildAcceptanceOracle(expected), expected)
  assert.equal(oracle.passed, true)
  assert.equal(oracle.changeDetection.recall, 1)
  assert.equal(oracle.changeDetection.precision, 1)
  assert.equal(oracle.falseRemovals, 0)
  assert.equal(oracle.unreadClassification.recall, 1)
  assert.equal(oracle.unreadClassification.precision, 1)
  assert.equal(oracle.securityZips.rate, 1)

  // Empty predictions ("reject all") and all-changed predictions must fail.
  assert.equal(scoreAcceptancePredictions({}, expected).passed, false)
  const allChanged = scoreAcceptancePredictions({
    pairs: expected.pairs.map((p) => ({ id: p.id, changed: true })),
    unread: [],
    securityZips: [],
  }, expected)
  assert.equal(allChanged.passed, false)
  assert.ok(allChanged.changeDetection.precision < 0.95)
})

test('BD-19 oracle: synthetic DOCX, XLSX, and PDF pairs parse cleanly and materializer writes folders + ZIPs', () => {
  const corpus = buildAcceptanceCorpus({ includeBytes: true })
  for (const p of corpus.pairs) {
    if (p.format === 'docx' || p.format === 'xlsx') {
      const b = extractDocument(p.beforeBytes, opt('1'))
      const a = extractDocument(p.afterBytes, opt('2'))
      assert.equal(b.complete, true, `${p.id} before incomplete`)
      assert.equal(a.complete, true, `${p.id} after incomplete`)
      if (p.meta?.bundleOnlyUnchanged) {
        const changes = compare(b, a).changes
        assert.deepEqual(changes.map((c) => c.id), [p.meta.ignoredPart], `${p.id} should only differ in ignored part`)
      } else if (p.subkind.startsWith('unchanged') || p.subkind === 'rename' || p.subkind === 'rename-rsid' || p.subkind === 'move-rename' || p.subkind === 'shared-strings-reordered') {
        assert.deepEqual(compare(b, a).changes, [], `${p.id} should have 0 content changes`)
      } else {
        assert.ok(compare(b, a).changes.length > 0, `${p.id} should have >= 1 change`)
      }
    } else if (p.format === 'pdf') {
      const fontKeys = p.subkind.startsWith('font-subset') ? 'glyphs' : 'bytes'
      const b = extractPdf(p.beforeBytes, { ...opt('1'), fontKeys })
      const a = extractPdf(p.afterBytes, { ...opt('2'), fontKeys })
      assert.equal(b.complete, true, `${p.id} before incomplete`)
      assert.equal(a.complete, true, `${p.id} after incomplete`)
      const diff = comparePdfPages(b.pageSet, a.pageSet)
      if (p.subkind === 'font-subset-unchanged' || p.subkind === 'unchanged-renumbered' || p.subkind === 'rename') {
        assert.equal(diff.contentChanges.length + diff.layoutChanges.length, 0, `${p.id} should be unchanged`)
      } else {
        assert.ok(diff.contentChanges.length + diff.layoutChanges.length > 0, `${p.id} should have >= 1 page change`)
      }
      if (p.meta?.unchangedUnderGlyphKeys) {
        const alignedBefore = new Set(diff.alignment.map((x) => x.beforeIndex))
        for (const idx of p.meta.unchangedUnderGlyphKeys) {
          assert.ok(alignedBefore.has(idx), `${p.id} page ${idx} should stay aligned under fontKeys:glyphs`)
        }
      }
    }
  }

  // Materialize once into a temp directory and verify ZIPs exist.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odbd-oracle-test-'))
  try {
    const mat = materializeAcceptanceCorpus(dir, corpus)
    assert.ok(existsSync(mat.beforeZip))
    assert.ok(existsSync(mat.afterZip))
    assert.equal(Object.keys(mat.securityPaths).length, 16)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BD-19 oracle: unread fixtures never report removed pages/parts', () => {
  const corpus = buildAcceptanceCorpus({ includeBytes: true })
  for (const u of corpus.unreadCases) {
    if (u.kind === 'scanned-image-only') {
      // Scanned image-only PDFs contain image XObjects and zero text operators.
      const pdf = extractPdf(u.afterBytes, opt('2'))
      assert.equal(pdf.outcome, 'partial', u.id)
      continue
    }
    checkUnread(u, extractDocument)
  }
})

test('BD-21 oracle: scaled workbook & 13 small edge-case workbooks are deterministic and valid XLSX', () => {
  const a = buildMillionCellOracle({ seed: XLSX_ORACLE_SEED, totalCells: 10_000 })
  const b = buildMillionCellOracle({ seed: XLSX_ORACLE_SEED, totalCells: 10_000 })
  assert.equal(a.beforeSha256, b.beforeSha256)
  assert.equal(a.afterSha256, b.afterSha256)
  assert.equal(a.groundTruth.beforeTotalCells, 10_000)
  assert.equal(a.groundTruth.afterTotalCells, 10_000)
  assert.equal(a.groundTruth.cellEdits.length, 80)
  assert.ok(a.groundTruth.insertedRowsCount >= 16)
  assert.ok(a.groundTruth.deletedRowsCount >= 16)
  assert.ok(a.groundTruth.shiftedFormulas.length > 0)
  for (const sf of a.groundTruth.shiftedFormulas) {
    assert.notEqual(sf.beforeRow, sf.afterRow)
    assert.notEqual(sf.beforeFormula, sf.afterFormula)
  }

  // Verify existing XLSX adapter parses the generated workbooks with exact cell counts.
  const mb = extractDocument(a.before, opt('1'))
  const ma = extractDocument(a.after, opt('2'))
  assert.equal(mb.complete, true)
  assert.equal(ma.complete, true)
  assert.equal(mb.sheets.reduce((s, sh) => s + sh.cellCount, 0), 10_000)
  assert.equal(ma.sheets.reduce((s, sh) => s + sh.cellCount, 0), 10_000)

  // Scorer checks.
  assert.equal(scoreXlsxOracle({ cellEdits: a.groundTruth.cellEdits }, a.groundTruth).passed, true)
  assert.equal(scoreXlsxOracle({ cellEdits: [] }, a.groundTruth).passed, false)
  assert.equal(
    scoreXlsxOracle({ cellEdits: [...a.groundTruth.cellEdits, { sheet: 'WeatherLogs', beforeRef: 'A1', afterRef: 'A1' }] }, a.groundTruth).passed,
    false,
  )

  // All 13 small edge-case workbooks parse cleanly.
  const small = buildSmallXlsxOracleCases()
  assert.equal(small.length, 13)
  for (const c of small) {
    const sb = extractDocument(c.before, opt('1'))
    const sa = extractDocument(c.after, opt('2'))
    assert.equal(sb.complete, true, `${c.id} before incomplete`)
    assert.equal(sa.complete, true, `${c.id} after incomplete`)
    if (c.id === 'small-02-shared-strings-permuted') {
      assert.deepEqual(compare(sb, sa).changes, [])
    }
  }
})

test('BD-23 oracle: fixtures/reorg FROZEN.json matches committed files and >= 40 events', () => {
  const verified = verifyFrozenReorg()
  assert.equal(verified.verified, true)
  const expected = loadReorgExpected()
  assert.equal(expected.counts.totalEvents, 62)
  assert.ok(expected.counts.totalEvents >= 40)

  // Check regeneration separately from the committed file hashes.
  execFileSync(process.execPath, [path.join(ROOT, 'fixtures/reorg/generate.mjs'), '--check'], { stdio: 'pipe' })

  // Oracle passes 100%; rejectAll and matchEverything fail; exactHashOnly achieves 100% precision & identical ambiguity but misses non-exact events.
  const oracle = scoreReorg(buildReorgOracle(expected), expected)
  assert.equal(oracle.passed, true)
  assert.equal(oracle.precision, 1)
  assert.equal(oracle.recall, 1)
  assert.equal(oracle.ambiguity.accuracy, 1)

  const rejectAll = scoreReorg({}, expected)
  assert.equal(rejectAll.passed, false)
  assert.equal(rejectAll.rejectedAll, true)

  const matchAll = scoreReorg(runMatchEverythingBaseline(expected), expected)
  assert.equal(matchAll.passed, false)
  assert.ok(matchAll.negativeControlFalseMatches > 0)

  const exactHash = scoreReorg(runExactHashBaseline(expected), expected)
  assert.equal(exactHash.precision, 1)
  assert.equal(exactHash.ambiguity.identicalAccuracy, 1)
  assert.equal(exactHash.passed, false) // misses rename+modify, splits, merges, move+edit, pdf moved+edited
})

test('Public-repo hygiene: frozen manifests contain no local paths, emails, or internal markers', () => {
  const files = [
    path.join(ROOT, 'fixtures/bundle-eval/expected.json'),
    path.join(ROOT, 'fixtures/bundle-eval/fingerprints.json'),
    path.join(ROOT, 'fixtures/bundle-eval/FROZEN.json'),
    path.join(ROOT, 'fixtures/reorg/FROZEN.json'),
    path.join(ROOT, 'fixtures/reorg/expected.json'),
    path.join(ROOT, 'fixtures/reorg/README.md'),
    path.join(ROOT, 'fixtures/bundle-eval/README.md'),
  ]
  const forbidden = [/\/usr\/local\//, /\/Users\//, /\/home\/[a-z]/, /@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, /corp\./i, /confidential/i]
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of forbidden) {
      assert.doesNotMatch(text, pattern, `${file} matched forbidden pattern ${pattern}`)
    }
  }
})

function checkUnread(u, read) {
  for (const side of ['before', 'after']) {
    if (u.expectUnreadSide !== side && u.expectUnreadSide !== 'both') continue
    let doc
    try {
      doc = read(u[side + 'Bytes'], opt(side))
    } catch (error) {
      assert.match(error.message, /^(unsupported document format|invalid zip archive|invalid office document)$/)
      continue
    }
    assert.equal(doc.complete, false, `${u.id} expected incomplete ${side}`)
  }
}

test('unread assertions reject a complete corrupt document', () => {
  assert.throws(() => checkUnread({ kind: 'corrupt', expectUnreadSide: 'after' }, () => ({ complete: true })), assert.AssertionError)
})

test('sentence scoring rejects missing details and missing controls', () => {
  const { expected } = loadFrozenAcceptance()
  const pred = buildAcceptanceOracle(expected)
  pred.pairs[0].textChanges[0].after = 'Wrong sentence.'
  const score = scoreAcceptancePredictions(pred, expected).sentenceDetection
  assert.deepEqual([score.tp, score.fp, score.fn], [67, 1, 1])
  const extra = { kind: 'removed', path: expected.pairs[0].beforePath, suggestedBy: 'split' }
  assert.equal(scoreAcceptancePredictions({ ...pred, controls: [...pred.controls, extra] }, expected).falseRemovals, 1)
  for (const p of pred.pairs) p.textChanges = []
  assert.equal(scoreAcceptancePredictions(pred, expected).passed, false)
  assert.equal(scoreAcceptancePredictions({ ...buildAcceptanceOracle(expected), controls: [] }, expected).passed, false)
})

test('cell scores reject wrong values and formulas at correct coordinates', () => {
  const edit = { sheet: 'March', beforeRef: 'C5', afterRef: 'C5', before: 12.5, after: 13.5 }
  for (const wrong of [{ after: 999 }, { afterFormula: 'A1+B1' }]) {
    const result = scoreXlsxOracle({ cellEdits: [{ ...edit, ...wrong }] }, { cellEdits: [edit] })
    assert.deepEqual([result.passed, result.recall, result.falsePositivesCount], [false, 0, 1])
  }
})

test('reorganization rejects wrong events at correct paths', () => {
  const expected = loadReorgExpected()
  const mislabeled = buildReorgOracle(expected)
  const first = Object.values(mislabeled).flatMap((c) => c.candidates).find((c) => c.kind === 'renamed' && !c.contentChanged)
  first.kind = 'renameAndModify'
  assert.equal(scoreReorg(mislabeled, expected).fp, 1)
  for (const field of ['kind', 'contentChanged']) {
    const pred = buildReorgOracle(expected)
    for (const { candidates } of Object.values(pred)) {
      for (const c of candidates) c[field] = field === 'kind' ? 'moved' : !c.contentChanged
    }
    assert.equal(scoreReorg(pred, expected).passed, false)
  }
})

test('README runs folder, ZIP and PDF sentence examples', () => {
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  const blocks = [...readme.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1])
  for (const name of ['openFolderBundle', 'openZipBundle', 'createPdftotextExtractor']) {
    const code = blocks.find((block) => block.includes(name + '('))
    assert.ok(code, name)
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8' })
    assert.match(out, /last five routes.*last ten routes/s)
  }
})

test('PDF experiment scores ten file pairs', () => {
  const result = JSON.parse(execFileSync(process.execPath, ['scripts/bench-pdf.mjs'], { cwd: ROOT, encoding: 'utf8' }))
  assert.equal(result.pairs, 10)
  assert.equal(result.builtin.tp + result.builtin.fn, 15)
  assert.equal(result.builtin.passed, result.builtin.precision >= 0.95 && result.builtin.recall >= 0.95 && !result.builtin.unread)
  assert.ok(result.builtin.tp > 0)
  assert.ok(result.pdftotext.skipped || result.pdftotext.tp > 0)
})

test('unmeasured RSS cannot pass the memory limit', () => {
  const result = spawnSync(process.execPath, ['scripts/bench-xlsx.mjs', '--cells', '10000', '--rounds', '1', '--warmup', '0', '--no-kernel-rss'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(JSON.parse(result.stdout).checks.at(-1).passed, false)
  assert.equal(result.status, 1)
})

test('control predictions and answers are independent', () => {
  const { expected } = loadFrozenAcceptance()
  for (let i = 0; i < 12; i++) {
    for (const changeAnswer of [true, false]) {
      const truth = structuredClone(expected)
      const pred = buildAcceptanceOracle(truth)
      const rows = changeAnswer ? truth.bundleControls : pred.controls
      const index = i % rows.length
      if (i < 4) rows.splice(index, 1)
      else rows[index].path = 'wrong/' + i + '.txt'
      assert.equal(scoreAcceptancePredictions(pred, truth).passed, false)
      if (changeAnswer) assert.deepEqual(buildAcceptanceOracle(truth).controls, pred.controls)
    }
  }
})

test('only reported moves count', async () => {
  const { runRepositoryImplementation } = await import('../fixtures/reorg/evaluate.mjs')
  const expected = loadReorgExpected()
  expected.cases = expected.cases.filter((c) => c.isPdfPageCase)
  const original = (await runRepositoryImplementation(expected)).predictions
  for (let i = 0; i < 12; i++) {
    const altered = structuredClone(expected)
    altered.cases[0].events[i % altered.cases[0].events.length].afterPage = 100 + i
    assert.deepEqual((await runRepositoryImplementation(altered)).predictions, original)
    const { predictions } = await runRepositoryImplementation(expected, (...args) => {
      const output = comparePdfPages(...args)
      for (const row of output.contentChanges) {
        if (i === 0 || row.beforeIndex % 11 === i - 1) delete row.moved
      }
      return output
    })
    const links = Object.values(predictions).flatMap((p) => p.pdfPageLinks)
    assert.ok(links.every((l) => i && l.beforePage % 11 !== i - 1 || l.moved !== true))
    if (!i) assert.equal(scoreReorg(predictions, expected).tp, 0)
  }
})

test('unread scoring compares observed reasons and sides against answers', () => {
  const { expected } = loadFrozenAcceptance()
  const pred = buildAcceptanceOracle(expected)
  for (const [i, u] of expected.unreadCases.entries()) {
    const row = pred.unread[i]
    const prior = u.expectUnreadSide
    u.expectUnreadSide = prior === 'after' ? 'before' : 'after'
    assert.equal(scoreAcceptancePredictions(pred, expected).unreadClassification.tp, 19)
    u.expectUnreadSide = prior
    const reason = row.reason
    row.reason = 'unexpected'
    assert.equal(scoreAcceptancePredictions(pred, expected).unreadClassification.tp, 19)
    row.reason = reason
  }
  assert.equal(scoreAcceptancePredictions(pred, expected).unreadClassification.tp, 20)
})

for (const field of ['type', 'kind']) {
  test('cell scores require matching ' + field, () => {
    for (let i = 0; i < 12; i++) {
      const error = i % 2 === 0
      const type = error ? 'error' : 'number'
      const edit = { sheet: 'Grid', beforeRef: 'C' + (i + 1), afterRef: 'C' + (i + 1), kind: 'value',
        beforeType: type, afterType: type, beforeValue: error ? '#N/A' : 11.5 + i, afterValue: error ? '#REF!' : 12.5 + i }
      const score = (p) => scoreXlsxOracle({ cellEdits: [p] }, { cellEdits: [edit] })
      assert.equal(score(edit).passed, true)
      const wrong = field === 'kind' ? { kind: 'formula' } : { [i % 3 ? 'beforeType' : 'afterType']: 'text' }
      const result = score({ ...edit, ...wrong })
      assert.deepEqual([result.passed, result.precision, result.recall], [false, 0, 0])
    }
  })
}

test('cell scores reject incomplete predictions', () => {
  for (let i = 1; i <= 12; i++) {
    const edit = { sheet: 'Grid', beforeRef: 'B' + i, afterRef: 'B' + i, kind: 'value',
      beforeType: 'number', afterType: 'number', beforeValue: i, afterValue: i + 1 }
    for (const field of ['beforeType', 'afterType', 'kind']) {
      const prediction = { ...edit }
      delete prediction[field]
      assert.equal(scoreXlsxOracle({ cellEdits: [prediction] }, { cellEdits: [edit] }).passed, false, field)
    }
  }
})
