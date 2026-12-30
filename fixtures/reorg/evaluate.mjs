// Evaluator for the frozen public synthetic reorganization corpus (fixtures/reorg/).
// Independent scorer for the frozen BD-23 reorganization corpus.
//
// Scoring:
//   - Candidate-level: right iff event kind, edit flag and both sorted path sets
//     equal the truth.
//   - Precision: right candidates among those with `ambiguous: false`. Reject-all (0 confident) fails.
//   - Recall: known non-ambiguous positive events with a right `ambiguous: false` candidate.
//   - Ambiguity: each ambiguous truth group passes iff at least one candidate with `ambiguous: true`
//     and non-empty `ambiguity.explanation` maps a pair inside the group, AND no confident candidate
//     guesses a pair inside the group.
//
// Usage:
//   node fixtures/reorg/evaluate.mjs                 Evaluate repository implementation + baselines
//   node fixtures/reorg/evaluate.mjs --baselines     Evaluate built-in oracle & baseline controls only
//   node fixtures/reorg/evaluate.mjs --verify-frozen Verify FROZEN.json SHA-256 hashes
//   node fixtures/reorg/evaluate.mjs --out report.json
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { comparePdfPages } from '../../index.js'
import { extractDocx } from '../../src/adapters.js'

export const TARGETS = {
  minPrecision: 0.95,
  minRecall: 0.90,
  minIdenticalAmbiguityAccuracy: 1.0,
  maxNegativeControlFalseMatches: 0,
}

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const round4 = (n) => Number(n.toFixed(4))

export function loadExpected() {
  return JSON.parse(readFileSync(path.join(ROOT, 'expected.json'), 'utf8'))
}

export function verifyFrozenReorg(root = ROOT) {
  const frozen = JSON.parse(readFileSync(path.join(root, 'FROZEN.json'), 'utf8'))
  const expBytes = readFileSync(path.join(root, 'expected.json'))
  assert.equal(sha256(expBytes), frozen['expected.json'], 'expected.json SHA-256 mismatch')
  for (const [rel, expectedSha] of Object.entries(frozen.files)) {
    const actual = sha256(readFileSync(path.join(root, rel)))
    assert.equal(actual, expectedSha, `${rel} SHA-256 mismatch`)
  }
  return { verified: true, date: frozen.date, seed: frozen.seed, fileCount: Object.keys(frozen.files).length }
}

const POSITIVE_FILE_KINDS = new Set(['rename', 'renameAndModify', 'split', 'merge', 'move', 'moveAndRename', 'moveAndEdit'])

const eventKinds = new Map([
  ['rename', 'renamed'], ['renameAndModify', 'renamed'], ['move', 'moved'],
  ['moveAndEdit', 'moved'], ['moveAndRename', 'movedAndRenamed'], ['merge', 'merged'], ['split', 'split'],
])
const edited = (kind) => ['renameAndModify', 'moveAndEdit', 'merge', 'split'].includes(kind)
export function kindGroupOf(kind) {
  return eventKinds.get(kind) ?? kind
}

const candKey = (group, before, after) =>
  JSON.stringify([group, [...before].sort(), [...after].sort()])
const pageKey = (doc, b, a) => `${doc}#${b}=>${a}`

/**
 * Score candidate-level predictions against `expected.json`.
 *
 * `predictions` maps `caseId -> { candidates, pdfPageLinks }`:
 *   - `candidates`: `[{ kind, contentChanged: boolean, before: string[], after: string[], ambiguous: boolean, ambiguity?: { explanation?: string } | null }]`
 *   - `pdfPageLinks`: `[{ document, beforePage, afterPage, ambiguous?: boolean, moved?: boolean }]`
 */
export function scoreReorg(predictions, expected = loadExpected(), targets = TARGETS) {
  let tp = 0
  let fp = 0
  let fn = 0
  let ambTotal = 0
  let ambFlagged = 0
  let ambIdenticalTotal = 0
  let ambIdenticalFlagged = 0
  let ambViolations = 0
  let negFalseMatches = 0
  const byKind = {}
  const misses = []

  const bump = (kind, field) => {
    byKind[kind] ??= { tp: 0, fn: 0, total: 0 }
    byKind[kind][field] += 1
  }

  for (const c of expected.cases) {
    const pred = predictions[c.id] ?? {}
    const allCands = pred.candidates ?? []
    const confident = allCands.filter((x) => !x.ambiguous)
    const ambiguous = allCands.filter((x) => x.ambiguous)
    const predPdf = (pred.pdfPageLinks ?? []).filter((x) => !x.ambiguous)

    const positiveByKey = new Map()
    const deletedSet = new Set()
    const addedSet = new Set()
    const ambGroups = []

    for (const ev of c.events) {
      if (POSITIVE_FILE_KINDS.has(ev.kind)) {
        positiveByKey.set(candKey([kindGroupOf(ev.kind), edited(ev.kind)], ev.before, ev.after), ev)
        bump(ev.kind, 'total')
      } else if (ev.kind === 'deleted') {
        for (const b of ev.before) deletedSet.add(b)
      } else if (ev.kind === 'added') {
        for (const a of ev.after) addedSet.add(a)
      } else if (ev.kind === 'ambiguous') {
        ambGroups.push(ev)
      }
    }

    const matchedKeys = new Set()
    const seenConf = new Set()
    for (const cand of confident) {
      const before = cand.before ?? []
      const after = cand.after ?? []
      const key = candKey([cand.kind, cand.contentChanged], before, after)
      if (seenConf.has(key)) continue
      seenConf.add(key)
      const truth = positiveByKey.get(key)
      if (truth) {
        tp += 1
        matchedKeys.add(key)
        bump(truth.kind, 'tp')
      } else {
        fp += 1
        const hitsNeg = before.some((b) => deletedSet.has(b)) && after.some((a) => addedSet.has(a))
        if (hitsNeg) negFalseMatches += 1
        const hitsAmb = ambGroups.some((g) => before.some((b) => g.before.includes(b)) && after.some((a) => g.after.includes(a)))
        if (hitsAmb) ambViolations += 1
        misses.push({ caseId: c.id, type: 'fp', kind: cand.kind, before, after })
      }
    }

    for (const [key, ev] of positiveByKey) {
      if (!matchedKeys.has(key)) {
        fn += 1
        bump(ev.kind, 'fn')
        misses.push({ caseId: c.id, type: 'fn', eventId: ev.id, kind: ev.kind, before: ev.before, after: ev.after })
      }
    }

    // Score PDF moved+edited page events.
    if (c.isPdfPageCase) {
      const expectedPdf = new Map()
      for (const ev of c.events) {
        if (ev.kind === 'pdfPageMoveAndEdit') {
          expectedPdf.set(pageKey(ev.document, ev.beforePage, ev.afterPage), ev)
          bump('pdfPageMoveAndEdit', 'total')
        }
      }
      const seenPdf = new Set()
      for (const l of predPdf) {
        if (l.moved !== true || l.beforePage === l.afterPage) continue
        const key = pageKey(l.document, l.beforePage, l.afterPage)
        if (seenPdf.has(key)) continue
        seenPdf.add(key)
        if (expectedPdf.has(key)) {
          tp += 1
          bump('pdfPageMoveAndEdit', 'tp')
        } else {
          fp += 1
          misses.push({ caseId: c.id, type: 'fp-pdf', ...l })
        }
      }
      for (const [key, ev] of expectedPdf) {
        if (!seenPdf.has(key)) {
          fn += 1
          bump('pdfPageMoveAndEdit', 'fn')
          misses.push({ caseId: c.id, type: 'fn-pdf', eventId: ev.id, document: ev.document, beforePage: ev.beforePage, afterPage: ev.afterPage })
        }
      }
    }

    // Score ambiguity groups: needs `ambiguous: true`, a pair inside the group, and a non-empty explanation,
    // plus zero confident non-ambiguous guesses picking any pair inside the group.
    for (const ev of ambGroups) {
      ambTotal += 1
      if (ev.subtype === 'identical') ambIdenticalTotal += 1
      const anyConfident = confident.some((cand) =>
        (cand.before ?? []).some((b) => ev.before.includes(b)) &&
        (cand.after ?? []).some((a) => ev.after.includes(a)),
      )
      const hasExplainedAmbiguous = ambiguous.some((cand) =>
        typeof cand.ambiguity?.explanation === 'string' &&
        cand.ambiguity.explanation.trim().length > 0 &&
        (cand.before ?? []).some((b) => ev.before.includes(b)) &&
        (cand.after ?? []).some((a) => ev.after.includes(a)),
      )
      if (!anyConfident && hasExplainedAmbiguous) {
        ambFlagged += 1
        if (ev.subtype === 'identical') ambIdenticalFlagged += 1
      } else {
        misses.push({ caseId: c.id, type: anyConfident ? 'ambiguous-guessed' : 'ambiguous-missed', eventId: ev.id, subtype: ev.subtype })
      }
    }
  }

  const rejectedAll = tp === 0 && fp === 0
  const precision = tp + fp === 0 ? 0 : round4(tp / (tp + fp))
  const recall = tp + fn === 0 ? 1 : round4(tp / (tp + fn))
  const ambiguityAccuracy = ambTotal === 0 ? 1 : round4(ambFlagged / ambTotal)
  const identicalAmbiguityAccuracy = ambIdenticalTotal === 0 ? 1 : round4(ambIdenticalFlagged / ambIdenticalTotal)

  const checks = [
    { name: 'not reject-all', passed: !rejectedAll, value: !rejectedAll, target: 'true' },
    { name: 'precision', passed: !rejectedAll && precision >= targets.minPrecision, value: precision, target: `>= ${targets.minPrecision}` },
    { name: 'recall', passed: recall >= targets.minRecall, value: recall, target: `>= ${targets.minRecall}` },
    { name: 'identical ambiguity accuracy', passed: identicalAmbiguityAccuracy >= targets.minIdenticalAmbiguityAccuracy, value: identicalAmbiguityAccuracy, target: `>= ${targets.minIdenticalAmbiguityAccuracy}` },
    { name: 'negative control false matches', passed: negFalseMatches <= targets.maxNegativeControlFalseMatches, value: negFalseMatches, target: `<= ${targets.maxNegativeControlFalseMatches}` },
  ]

  return {
    passed: checks.every((c) => c.passed),
    rejectedAll,
    tp, fp, fn,
    precision,
    recall,
    ambiguity: {
      flagged: ambFlagged,
      total: ambTotal,
      accuracy: ambiguityAccuracy,
      identicalFlagged: ambIdenticalFlagged,
      identicalTotal: ambIdenticalTotal,
      identicalAccuracy: identicalAmbiguityAccuracy,
      confidentViolations: ambViolations,
    },
    negativeControlFalseMatches: negFalseMatches,
    byKind,
    checks,
    misses: misses.slice(0, 30),
  }
}

export function buildOraclePredictions(expected = loadExpected()) {
  const out = {}
  for (const c of expected.cases) {
    const candidates = []
    const pdfPageLinks = []
    for (const ev of c.events) {
      if (POSITIVE_FILE_KINDS.has(ev.kind)) {
        candidates.push({ kind: kindGroupOf(ev.kind), contentChanged: edited(ev.kind), before: [...ev.before], after: [...ev.after], ambiguous: false, ambiguity: null })
      } else if (ev.kind === 'ambiguous') {
        candidates.push({
          kind: 'renamed',
          before: [ev.before[0]],
          after: [ev.after[0]],
          ambiguous: true,
          ambiguity: {
            reason: ev.subtype === 'identical' ? 'identicalCopies' : 'similarAlternative',
            explanation: 'Multiple indistinguishable copies fit equally well.',
            alternatives: { before: ev.before.slice(1), after: ev.after.slice(1) },
          },
        })
      } else if (ev.kind === 'pdfPageMoveAndEdit') {
        pdfPageLinks.push({ document: ev.document, beforePage: ev.beforePage, afterPage: ev.afterPage, ambiguous: false, moved: true })
      }
    }
    out[c.id] = { candidates, pdfPageLinks }
  }
  return out
}

export function runExactHashBaseline(expected = loadExpected()) {
  const out = {}
  for (const c of expected.cases) {
    const base = path.join(ROOT, 'cases', c.id)
    const beforeSet = new Set(c.beforeFiles)
    const afterSet = new Set(c.afterFiles)
    const hashOf = (side, rel) => sha256(readFileSync(path.join(base, side, rel)))
    const bByHash = new Map()
    for (const b of c.beforeFiles) {
      if (afterSet.has(b) && hashOf('before', b) === hashOf('after', b)) continue
      const h = hashOf('before', b)
      ;(bByHash.get(h) ?? bByHash.set(h, []).get(h)).push(b)
    }
    const aByHash = new Map()
    for (const a of c.afterFiles) {
      if (beforeSet.has(a) && hashOf('before', a) === hashOf('after', a)) continue
      const h = hashOf('after', a)
      ;(aByHash.get(h) ?? aByHash.set(h, []).get(h)).push(a)
    }
    const candidates = []
    for (const [h, bs] of bByHash) {
      const as = aByHash.get(h) ?? []
      if (as.length === 0) continue
      if (bs.length === 1 && as.length === 1) {
        const kind = path.dirname(bs[0]) === path.dirname(as[0]) ? 'renamed'
          : path.basename(bs[0]) === path.basename(as[0]) ? 'moved' : 'movedAndRenamed'
        candidates.push({ kind, contentChanged: false, before: [bs[0]], after: [as[0]], ambiguous: false, ambiguity: null })
      } else {
        candidates.push({
          kind: 'renamed',
          before: [bs[0]],
          after: [as[0]],
          ambiguous: true,
          ambiguity: { reason: 'identicalCopies', explanation: 'Multiple files share identical bytes.', alternatives: { before: bs.slice(1), after: as.slice(1) } },
        })
      }
    }
    out[c.id] = { candidates, pdfPageLinks: [] }
  }
  return out
}

export function runMatchEverythingBaseline(expected = loadExpected()) {
  const out = {}
  for (const c of expected.cases) {
    const candidates = []
    const before = c.beforeFiles.filter((f) => !(c.unchanged ?? []).includes(f))
    const after = c.afterFiles.filter((f) => !(c.unchanged ?? []).includes(f))
    const n = Math.min(before.length, after.length)
    for (let i = 0; i < n; i += 1) {
      candidates.push({ kind: 'renamed', contentChanged: false, before: [before[i]], after: [after[i]], ambiguous: false, ambiguity: null })
    }
    out[c.id] = { candidates, pdfPageLinks: [] }
  }
  return out
}

function evaluatePdfPagesViaCore(expected, comparePages = comparePdfPages) {
  const out = {}
  let matchMovedEditedSupported = true
  for (const c of expected.cases) {
    if (!c.isPdfPageCase) continue
    const sets = JSON.parse(readFileSync(path.join(ROOT, 'cases', c.id, 'pdf-page-sets.json'), 'utf8'))
    const pdfPageLinks = []
    for (const [doc, { before, after }] of Object.entries(sets)) {
      let diff
      try {
        diff = comparePages(before, after, { matchEdited: true, matchMovedEdited: true })
      } catch (err) {
        if (err?.message === 'invalid options') {
          matchMovedEditedSupported = false
          diff = comparePages(before, after, { matchEdited: true })
        } else {
          throw err
        }
      }
      for (const ch of diff.contentChanges) {
        if (ch.kind === 'replaced' && ch.basis === 'similarText' && !ch.numberingOnly) {
          pdfPageLinks.push({
            document: doc,
            beforePage: ch.beforeIndex,
            afterPage: ch.afterIndex,
            ambiguous: Boolean(ch.ambiguous),
            moved: ch.moved === true,
          })
        }
      }
    }
    out[c.id] = { candidates: [], pdfPageLinks }
  }
  return { predictions: out, matchMovedEditedSupported }
}

/**
 * Evaluate `proposeBundleReorganization` from `index.js` and `comparePdfPages` with
 * `matchMovedEdited: true` for moved+edited PDF page pairing.
 */
export async function runRepositoryImplementation(expected = loadExpected(), comparePages) {
  const core = await import('../../index.js')
  const { predictions: out, matchMovedEditedSupported } = evaluatePdfPagesViaCore(expected, comparePages)
  if (typeof core.proposeBundleReorganization !== 'function') {
    return { available: false, matchMovedEditedSupported, predictions: out }
  }
  for (const c of expected.cases) {
    if (c.isPdfPageCase) continue
    const base = path.join(ROOT, 'cases', c.id)
    const readSide = (side, list) => ({
      complete: true,
      documents: list.map((rel) => {
        const bytes = readFileSync(path.join(base, side, rel))
        let text = null
        if (/\.(md|txt|csv|json)$/.test(rel)) {
          text = bytes.toString('utf8')
        } else if (/\.docx$/i.test(rel)) {
          const doc = extractDocx(bytes, { scope: 'reorg', bundle: c.id, version: side })
          text = (doc.paragraphs ?? []).map((p) => p.text).join('\n')
        }
        return { path: rel, content: `sha256:${sha256(bytes)}`, text }
      }),
    })
    const proposal = core.proposeBundleReorganization(readSide('before', c.beforeFiles), readSide('after', c.afterFiles))
    out[c.id] = { candidates: proposal.candidates ?? [], pdfPageLinks: [] }
  }
  return { available: true, matchMovedEditedSupported, predictions: out }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const outIdx = args.indexOf('--out')
  const outPath = outIdx !== -1 ? args[outIdx + 1] : null

  let report
  if (args.includes('--verify-frozen')) {
    report = verifyFrozenReorg()
  } else {
    const expected = loadExpected()
    const baselines = {
      oracle: scoreReorg(buildOraclePredictions(expected), expected),
      rejectAll: scoreReorg({}, expected),
      exactHashOnly: scoreReorg(runExactHashBaseline(expected), expected),
      matchEverything: scoreReorg(runMatchEverythingBaseline(expected), expected),
    }
    if (args.includes('--baselines')) {
      report = { counts: expected.counts, baselines }
    } else {
      const impl = await runRepositoryImplementation(expected)
      const pdfRun = evaluatePdfPagesViaCore(expected)
      const pdfOnly = scoreReorg(pdfRun.predictions, expected)
      report = {
        counts: expected.counts,
        implementationAvailable: impl.available,
        matchMovedEditedSupported: impl.matchMovedEditedSupported,
        implementation: impl.available ? scoreReorg(impl.predictions, expected) : null,
        pdfPagesOnly: {
          matchMovedEditedSupported: pdfRun.matchMovedEditedSupported,
          movedEditedFound: pdfOnly.byKind.pdfPageMoveAndEdit?.tp ?? 0,
          movedEditedTotal: pdfOnly.byKind.pdfPageMoveAndEdit?.total ?? 0,
          fp: pdfOnly.fp,
        },
        baselines,
      }
      if (!impl.available || !report.implementation.passed) process.exitCode = 1
    }
  }
  const text = `${JSON.stringify(report, null, 2)}\n`
  if (outPath) writeFileSync(outPath, text)
  else process.stdout.write(text)
}
