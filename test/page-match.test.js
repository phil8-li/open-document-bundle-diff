import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as core from '../index.js'
import { adjudicatePageAlignment, parseSide, proposePageAlignment } from '../fixtures/alignment/aligner.js'
import { evaluate } from '../fixtures/alignment/evaluate.mjs'

const { adjudicateCandidates, comparePdfPages, proposeIdentityCandidates } = core
const folder = new URL('../fixtures/alignment/', import.meta.url)
const pageSet = (version, contents, extra = {}) => ({ document: 'guide', version, complete: true, pages: contents.map((c, index) => ({ index, ...(typeof c === 'string' ? { content: c } : c) })), ...extra })
const rows = (list) => list.map((c) => [c.kind, c.beforeIndex, c.afterIndex, c.ambiguous])

// --- the package: a page that looks right but is not ----------------------------------------

test('BD-15: a page with the same numbers in another language is a replaced page, never a match', () => {
  const diff = comparePdfPages(
    pageSet('1', ['cover', { content: 'en:fees', text: 'Fees: 40, 55 and 120' }]),
    pageSet('2', ['cover', { content: 'zh:fees', text: '费用：40、55 和 120' }]),
  )
  assert.deepEqual(diff.alignment.map((p) => [p.beforeIndex, p.afterIndex]), [[0, 0]])
  assert.deepEqual(diff.contentChanges, [{ kind: 'replaced', beforeIndex: 1, afterIndex: 1, ambiguous: false, basis: 'samePosition' }])
  assert.deepEqual(diff.extractionChanges, [], 'equal numbers are not reported as a different reading of one page')
})

test('BD-15: a repeated template page and two swapped pages stay visible', () => {
  // One of three identical forms is gone. Which one is not known, and the row says so.
  const fewer = comparePdfPages(pageSet('1', ['form', 'rules', 'form', 'form']), pageSet('2', ['form', 'rules', 'form']))
  assert.deepEqual(rows(fewer.contentChanges), [['removed', 3, null, true]])
  assert.ok(fewer.alignment.filter((p) => p.beforeIndex !== 1).every((p) => p.ambiguous))
  const swapped = comparePdfPages(pageSet('1', ['cover', 'north', 'south']), pageSet('2', ['cover', 'south', 'north']))
  assert.equal(rows(swapped.layoutChanges).length, 1)
  assert.equal(swapped.layoutChanges[0].kind, 'moved')
  // The right count of pages with one page from somewhere else.
  const foreign = comparePdfPages(pageSet('1', ['cover', 'form', 'terms']), pageSet('2', ['cover', 'form', 'form']))
  assert.deepEqual(rows(foreign.contentChanges), [['removed', 2, null, false], ['inserted', null, 2, true]])
})

test('BD-15: no decision on a misleading page carries over, and none exists without a named person', () => {
  // A host that lists pages as items: every page keeps its label "Page N", whatever it now shows.
  const listing = (version, contents) => ({ scope: 's', bundle: 'guide', version, complete: true, items: contents.map((content, i) => ({ id: `v${version}-p${i}`, label: `Page ${i + 1}`, content })) })
  const before = listing('1', ['cover', 'form', 'form', 'fees'])
  const proposal = proposeIdentityCandidates(before, listing('2', ['cover', 'form', 'fees-other-language', 'form']))
  assert.equal(proposal.candidates.filter((c) => c.strength === 'strong').map((c) => c.before.content).join(), 'cover')
  assert.ok(proposal.candidates.filter((c) => c.before.content === 'form').every((c) => c.ambiguous))
  assert.deepEqual(adjudicateCandidates(proposal, []).accepted, [])
  const form = proposal.candidates.find((c) => c.before.content === 'form')
  assert.throws(() => adjudicateCandidates(proposal, [{ candidateId: form.candidateId, decision: 'accept', decidedBy: 'Dana' }]), { message: 'ambiguous candidate needs acknowledgement' })
  const cover = { candidateId: proposal.candidates[0].candidateId, decision: 'accept', decidedBy: 'Dana' }
  assert.throws(() => adjudicateCandidates(proposal, [{ ...cover, decidedBy: '' }]), { message: 'invalid decision' })
  // The page behind the same label changed after the decision.
  const later = proposeIdentityCandidates(before, listing('3', ['cover-edited', 'form', 'fees-other-language', 'form']))
  assert.throws(() => adjudicateCandidates(later, [cover]), { message: 'unknown candidate' })
})

// --- the prototype, which is not in the package ---------------------------------------------

const zh = (texts, extra) => pageSet('1', texts.map((text) => ({ content: text, text })), { document: 'zh', language: 'zh', ...extra })
const en = (texts, extra) => pageSet('1', texts.map((text) => ({ content: text, text })), { document: 'en', language: 'en', ...extra })
const pairs = (proposal) => proposal.candidates.map((c) => [c.leftIndex, c.rightIndex, c.relation])
const FEES = ['费用\n报名 1,250\n教材 380\n餐费 46.5\n2026年3月5日前缴清', 'Fees\nEnrollment 1,250\nBooks 380\nMeals 46.5\nPay by March 5, 2026']
const TRIP = ['行程\n14:30 集合\n19 号车\n费用 725', 'Trip\nMeet at 2:30 p.m.\nBus 19\nThe cost is 725']

test('BD-15 prototype: the recorded results are reproduced from frozen inputs, and it stays out of the package', () => {
  const read = (name) => readFileSync(new URL(name, folder))
  const { date, ...hashes } = JSON.parse(read('FROZEN.json'))
  assert.ok(date)
  for (const [name, sha256] of Object.entries(hashes)) assert.equal(createHash('sha256').update(read(name)).digest('hex'), sha256, name)
  for (const name of ['dev', 'heldout']) assert.deepEqual(evaluate(name), JSON.parse(read(`results/${name}.json`)), name)
  const { methods, keep } = JSON.parse(read('results/heldout.json'))
  assert.equal(methods.prototype.false, 0)
  // Rule 1 of PLAN.md failed: the in-order baseline found more. So the package has no such export.
  assert.ok(methods.prototype.correct < methods.inOrder.correct)
  assert.equal(keep, false)
  assert.ok(!Object.keys(core).some((name) => /align/i.test(name)))
})

test('BD-15 prototype: numbers, dates and times match across languages, including split, moved and missing pages', () => {
  assert.deepEqual(pairs(proposePageAlignment(zh([FEES[0], TRIP[0]]), en([TRIP[1], FEES[1]]))), [[0, 1, 'single'], [1, 0, 'single']])
  const long = Array.from({ length: 8 }, (_, i) => `R${i}00 ${311 + i * 7}`)
  const split = proposePageAlignment(zh([['房间', ...long].join('\n'), FEES[0]]), en([['Rooms', ...long.slice(0, 6)].join('\n'), long.slice(6).join('\n'), FEES[1]]))
  assert.deepEqual(pairs(split), [[0, 0, 'split'], [0, 1, 'split'], [1, 2, 'single']])
  // Known weakness: two halves of equal size look like two rival pages, so there is no suggestion.
  assert.deepEqual(pairs(proposePageAlignment(zh([long.join('\n')]), en([long.slice(0, 4).join('\n'), long.slice(4).join('\n')]))), [])
  const missing = proposePageAlignment(zh([FEES[0], TRIP[0]]), en([FEES[1]]))
  assert.deepEqual(pairs(missing), [[0, 0, 'single']])
  assert.deepEqual(missing.unmatched.left, [{ index: 1, reason: 'noMatch' }])
  assert.deepEqual(adjudicatePageAlignment(missing, [{ candidateId: missing.candidates[0].candidateId, decision: 'accept', decidedBy: 'Dana' }]).open, { left: [1], right: [] })
})

test('BD-15 prototype: pages with the same numbers get no suggestion, and a decision needs a person who saw the choice', () => {
  const [other, copy] = [FEES[0].replace('费用', '往年费用'), FEES[1].replace('Fees', 'Fees last year')]
  const proposal = proposePageAlignment(zh([FEES[0], other]), en([copy, FEES[1]]))
  assert.deepEqual(proposal.candidates, [])
  assert.deepEqual(proposal.ambiguous.map((g) => [g.leftIndexes, g.rightIndexes, g.options.length]), [[[0, 1], [0, 1], 4]])
  assert.deepEqual(adjudicatePageAlignment(proposal, []), { complete: true, accepted: [], rejected: [], open: { left: [0, 1], right: [0, 1] } })
  const option = proposal.ambiguous[0].options.find((o) => o.leftIndex === 0 && o.rightIndex === 1)
  const accept = { candidateId: option.candidateId, decision: 'accept', decidedBy: 'Dana' }
  assert.throws(() => adjudicatePageAlignment(proposal, [accept]), { message: 'ambiguous candidate needs acknowledgement' })
  const settled = adjudicatePageAlignment(proposal, [{ ...accept, acknowledgeAmbiguity: true }])
  assert.deepEqual([settled.accepted.length, settled.open], [1, { left: [1], right: [0] }])
  const same = proposal.ambiguous[0].options.find((o) => o.leftIndex === 0 && o.rightIndex === 0)
  assert.throws(() => adjudicatePageAlignment(proposal, [accept, { ...accept, candidateId: same.candidateId }].map((d) => ({ ...d, acknowledgeAmbiguity: true }))), { message: 'conflicting decisions' })
  // One copy deleted: the survivor fits both, so there is still no suggestion.
  assert.deepEqual(proposePageAlignment(zh([FEES[0], other]), en([FEES[1]])).candidates, [])
})

test('BD-15 prototype: an accepted pair does not survive a changed page, and unread pages are never paired', () => {
  const first = proposePageAlignment(zh([FEES[0]]), en([FEES[1]]))
  const accept = { candidateId: first.candidates[0].candidateId, decision: 'accept', decidedBy: 'Dana' }
  assert.equal(adjudicatePageAlignment(first, [accept]).accepted.length, 1)
  for (const [left, right] of [
    [zh([FEES[0]]), en([FEES[1].replace('Books', 'Textbooks')])],
    [zh([FEES[0]]), en([FEES[1]], { version: '2' })],
    [zh([FEES[0]]), en([FEES[1]], { complete: false })],
  ]) assert.throws(() => adjudicatePageAlignment(proposePageAlignment(left, right), [accept]), { message: 'unknown candidate' })
  const edited = { ...first, candidates: first.candidates.map((c) => ({ ...c, rightIndex: 5 })) }
  assert.throws(() => adjudicatePageAlignment(edited, [accept]), { message: 'invalid adjudication' })
  for (const page of [{ index: 0, content: 'x', text: null }, { index: 0, content: null, text: FEES[1] }]) {
    const unread = proposePageAlignment(zh([FEES[0]]), { ...en([]), pages: [page] })
    assert.equal(unread.complete, false)
    assert.deepEqual([unread.candidates, unread.unmatched.right], [[], [{ index: 0, reason: 'unreadable' }]])
  }
  // Same numbers in another subject: the prototype suggests it, and only a person's decision could accept it.
  const lure = proposePageAlignment(zh([FEES[0]]), en(['Bus lines\n1250 380 465 3 5 2026']))
  assert.equal(lure.candidates.length, 1)
  assert.deepEqual(adjudicatePageAlignment(lure, []).open, { left: [0], right: [0] })
  for (const [bad, message] of [[null, 'invalid page set'], [{ ...en([]), language: 'not a tag!' }, 'invalid page set'], [{ ...en([]), pages: [{ index: 0, content: 'x', tables: [{ rows: 0, columns: 1 }] }] }, 'invalid page']]) {
    assert.throws(() => proposePageAlignment(zh([]), bad), { message })
  }
})

test('BD-15 prototype regression: pages on either side of a missing page are not neighbors, and a proposal without its lists is refused', () => {
  const blank = { zh: '说明', en: 'Notes' }
  const side = (set, texts, indexes, complete) => ({ ...set([]), complete, pages: texts.map((text, i) => ({ index: indexes[i], content: text, text })) })
  const propose = (left, right, complete) => pairs(proposePageAlignment(side(zh, [FEES[0], blank.zh, TRIP[0]], left, complete), side(en, [FEES[1], blank.en, TRIP[1]], right, complete)))
  const known = (list) => list.map(([i, j]) => [i, j, 'single'])
  assert.deepEqual(propose([0, 1, 2], [0, 1, 2], true), known([[0, 0], [1, 1], [2, 2]]))
  // The page without numbers sits between two known pairs only when no page is missing there.
  assert.deepEqual(propose([0, 5, 10], [0, 1, 2], false), known([[0, 0], [10, 2]]))
  assert.deepEqual(propose([3, 4, 5], [7, 8, 9], false), known([[3, 7], [4, 8], [5, 9]]))
  // The last page of an incomplete list may not be the last page.
  const end = (complete) => pairs(proposePageAlignment(side(zh, [FEES[0], blank.zh], [0, 1], complete), side(en, [FEES[1], blank.en], [0, 1], complete)))
  assert.deepEqual([end(true).length, end(false).length], [2, 1])
  // Running page numbers count from the page's own number, not from its place in the list.
  const numbered = (index) => ({ index, content: `p${index}`, text: `x ${index * 7}\n${index + 1}` })
  assert.deepEqual(parseSide({ ...en([]), complete: false, pages: [0, 5, 10].map(numbered) }).pages.map((page) => page.facts.size), [1, 1, 1])
  const proposal = proposePageAlignment(zh([FEES[0]]), en([FEES[1]]))
  for (const patch of [{ unmatched: null }, { unmatched: undefined }, { unmatched: { left: [] } }, { unmatched: { left: [null], right: [] } }, { ambiguous: [{}] }]) {
    assert.throws(() => adjudicatePageAlignment({ ...proposal, ...patch }, []), { message: 'invalid adjudication' })
  }
})
