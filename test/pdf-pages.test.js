import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePdfPages } from '../index.js'

const page = (index, content, extra = {}) => Object.freeze({ index, content, ...extra })
const set = (version, contents, extra = {}) => Object.freeze({
  document: 'd', version, complete: true,
  pages: Object.freeze(contents.map((c, i) => (typeof c === 'string' ? page(i, c) : page(i, c.content, c)))),
  ...extra,
})
const diff = (a, b, extraA, extraB) => comparePdfPages(set('1', a, extraA), set('2', b, extraB))
const brief = (rows) => rows.map((r) => [r.kind, r.beforeIndex, r.afterIndex, r.ambiguous])

test('BD-10: an inserted page is one content change, and later pages do not look moved or edited', () => {
  const result = diff(['a', 'b', 'c'], ['a', 'new', 'b', 'c'])
  assert.deepEqual(brief(result.contentChanges), [['inserted', null, 1, false]])
  assert.deepEqual(result.layoutChanges, [])
  assert.deepEqual(result.extractionChanges, [])
  assert.deepEqual(result.alignment.map((p) => [p.beforeIndex, p.afterIndex]), [[0, 0], [1, 2], [2, 3]])
  assert.equal(result.beforePageCount, 3)
  assert.equal(result.afterPageCount, 4)
})

test('BD-10: reordering, rotation and page size are layout changes only', () => {
  const result = diff(
    ['a', 'b', { content: 'c', width: 612, height: 792 }, 'd'],
    ['d', 'a', { content: 'b', rotation: 450 }, { content: 'c', width: 792, height: 612 }],
  )
  assert.deepEqual(brief(result.layoutChanges).sort(), [
    ['moved', 3, 0, false],
    ['resized', 2, 3, false],
    ['rotated', 1, 2, false],
  ])
  assert.equal(result.layoutChanges.find((c) => c.kind === 'rotated').afterRotation, 90)
  assert.deepEqual(result.contentChanges, [])
  assert.deepEqual(result.extractionChanges, [])
})

test('BD-10: new OCR output on an unchanged page is never a content change', () => {
  const scan = (text, extractor) => [{ content: 'scan', text, extractor }]
  for (const [before, after, kind] of [
    [scan('teh', 'ocr@1'), scan('the', 'ocr@2'), 'textChanged'],
    [scan(null), scan('the', 'ocr@2'), 'textRecovered'],
    [scan('the', 'ocr@1'), scan(null), 'textLost'],
    [scan('the', 'ocr@1'), scan('the', 'ocr@2'), 'extractorChanged'],
  ]) {
    const result = diff(before, after)
    assert.deepEqual(brief(result.extractionChanges), [[kind, 0, 0, false]])
    assert.deepEqual(result.contentChanges, [])
    assert.deepEqual(result.layoutChanges, [])
  }
  // The reverse: a page whose content changed is not reported as an extraction change.
  const edited = diff([{ content: 'x', text: 'same' }], [{ content: 'y', text: 'same' }])
  assert.deepEqual(edited.contentChanges, [
    { kind: 'replaced', beforeIndex: 0, afterIndex: 0, ambiguous: false, basis: 'samePosition' },
  ])
  assert.deepEqual(edited.extractionChanges, [])
})

test('BD-10: repeated pages keep their count exact and their identity ambiguous', () => {
  const removed = diff(['blank', 'a', 'blank', 'blank'], ['blank', 'a', 'blank'])
  assert.deepEqual(brief(removed.contentChanges).map(([k, , , amb]) => [k, amb]), [['removed', true]])
  assert.deepEqual(removed.layoutChanges, [])

  const added = diff(['a', 'blank'], ['blank', 'a', 'blank'])
  assert.deepEqual(brief(added.contentChanges), [['inserted', null, 0, true]])
  assert.deepEqual(added.layoutChanges, [])

  const all = diff(['a', 'blank', 'blank'], ['a'])
  assert.deepEqual(brief(all.contentChanges), [['removed', 1, null, false], ['removed', 2, null, false]])
})

test('BD-10: an incomplete or unreadable side never proves that a page was removed or added', () => {
  const partial = comparePdfPages(set('1', ['a', 'b']), {
    document: 'd', version: '2', complete: false, pages: [page(1, 'a')],
  })
  assert.deepEqual(brief(partial.contentChanges), [['unknownAfter', 1, null, false]])
  assert.equal(partial.complete, false)
  assert.equal(partial.afterPageCount, null)
  assert.equal(partial.alignment[0].ambiguous, true)

  const unreadable = diff(['a', 'b'], ['a', { content: null }])
  assert.deepEqual(brief(unreadable.contentChanges), [['unknownAfter', 1, null, false]])
  assert.deepEqual(unreadable.unreadablePages, { before: [], after: [1] })
  assert.equal(unreadable.complete, false)
  assert.equal(diff([{ content: null }], ['a']).contentChanges[0].kind, 'unknownBefore')
})

test('BD-10: rejects malformed page sets with fixed messages', () => {
  const ok = set('1', ['a'])
  const bad = (patch) => ({ ...ok, version: '2', ...patch })
  for (const [after, message] of [
    [null, 'invalid page set'],
    [bad({ complete: undefined }), 'invalid page set'],
    [bad({ pages: [page(1, 'SECRET')] }), 'invalid page set'],
    [bad({ pages: [page(0, 'a'), page(0, 'b')] }), 'duplicate page index'],
    [bad({ pages: [page(0, '')] }), 'invalid page'],
    [bad({ pages: [page(0, 'a', { rotation: 45 })] }), 'invalid page'],
    [bad({ pages: [page(0, 'a', { width: -1 })] }), 'invalid page'],
    [bad({ pages: [page(0, 'a', { text: 5 })] }), 'invalid page'],
    [bad({ document: 'SECRET' }), 'incompatible manifests'],
    [bad({ version: '1' }), 'incompatible manifests'],
  ]) {
    assert.throws(() => comparePdfPages(ok, after), { message })
  }
})

test('BD-10 property: page counts always reconcile, over 500 random edits', () => {
  let seed = 77
  const rand = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  const pages = () => Array.from({ length: rand(9) }, () => `p${rand(6)}`)
  const count = (list) => list.reduce((map, c) => map.set(c, (map.get(c) ?? 0) + 1), new Map())
  for (let trial = 0; trial < 500; trial += 1) {
    const a = pages()
    const b = pages()
    const result = diff(a, b)
    // The number of shared pages must equal the multiset intersection.
    const ca = count(a)
    const cb = count(b)
    const shared = [...ca].reduce((sum, [c, n]) => sum + Math.min(n, cb.get(c) ?? 0), 0)
    assert.equal(result.alignment.length, shared)
    for (const pair of result.alignment) assert.equal(a[pair.beforeIndex], b[pair.afterIndex])
    const kinds = result.contentChanges.map((c) => c.kind)
    const n = (kind) => kinds.filter((k) => k === kind).length
    assert.equal(shared + n('removed') + n('replaced'), a.length)
    assert.equal(shared + n('inserted') + n('replaced'), b.length)
    // Unmoved pages keep their order.
    const moved = new Set(result.layoutChanges.filter((c) => c.kind === 'moved').map((c) => c.beforeIndex))
    const kept = result.alignment.filter((p) => !moved.has(p.beforeIndex)).map((p) => p.afterIndex)
    assert.deepEqual(kept, [...kept].sort((x, y) => x - y))
    assert.deepEqual(diff(a, b), result)
  }
})

test('BD-10: a long document of identical pages finishes quickly', () => {
  const many = Array(4000).fill('blank')
  const result = diff(many, [...many, 'end'])
  assert.deepEqual(brief(result.contentChanges), [['inserted', null, 4000, false]])
  assert.equal(result.alignment.length, 4000)
})
