import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePdfPages } from '../index.js'

const set = (version, texts, extra) => ({
  document: 'trail-guide',
  version,
  complete: true,
  pages: texts.map((text, index) =>
    text !== null && typeof text === 'object'
      ? { index, ...text }
      : { index, content: text === null ? null : `key:${text}`, text },
  ),
  ...extra,
})

const diff = (a, b, options, extraA, extraB) =>
  comparePdfPages(set('1', a, extraA), set('2', b, extraB), options)

const similarRows = (result) => result.contentChanges.filter((row) => row.basis === 'similarText')

const WORDS =
  'acorn birch cedar trail brook ridge maple fern moss pebble summit creek pine willow clover meadow canyon valley stream lichen boulder spruce alder hazel larch'.split(
    ' ',
  )

const body = (n) =>
  Array.from(
    { length: 6 },
    (_, i) =>
      `The ${WORDS[(n * 7 + i * 3) % 25]} path passes the ${WORDS[(n * 11 + i * 5 + 1) % 25]} near marker ${String.fromCharCode(97 + (n % 26))}${n}${WORDS[(n + i) % 25]} toward ${WORDS[(n * 3 + i) % 25]}.`,
  ).join('\n')

const edit = (text) => text.replace('passes', 'follows')

test('BD-22: without matchMovedEdited, output is identical to 0.5.0 and omits moved', () => {
  const [a, b, c] = [1, 5, 9].map(body)
  const before = [a, 'Middle anchor page', b, c]
  const after = [edit(b), 'Middle anchor page', edit(a), edit(c)]
  const base = diff(before, after, { matchEdited: true })
  for (const options of [
    { matchEdited: true },
    { matchEdited: true, matchMovedEdited: false },
    { matchEdited: true, matchMovedEdited: undefined },
  ]) {
    const result = diff(before, after, options)
    assert.deepEqual(result, base)
    for (const row of result.contentChanges) {
      assert.equal('moved' in row, false)
    }
  }
  const plain = diff(before, after)
  assert.deepEqual(diff(before, after, { matchMovedEdited: false }), plain)
  assert.deepEqual(diff(before, after, { matchEdited: false, matchMovedEdited: false }), plain)
})

test('BD-22: rejects conflicting or non-boolean matchMovedEdited options', () => {
  const before = [body(1)]
  const after = [edit(body(1))]
  for (const options of [
    { matchEdited: false, matchMovedEdited: true },
    { matchMovedEdited: 'yes' },
    { matchMovedEdited: 1 },
    { matchMovedEdited: null },
    { matchMovedEdited: {} },
    { matchEdited: true, matchMovedEdited: 'true' },
    { matchMovedEdited: true, extra: true },
  ]) {
    assert.throws(() => diff(before, after, options), { message: 'invalid options' }, JSON.stringify(options))
  }
})

test('BD-22: matchMovedEdited enables matchEdited and pairs swapped edited pages around an anchor', () => {
  const [a, b, c] = [2, 6, 10].map(body)
  const before = [a, 'Trailhead map overview', b, c]
  const after = [edit(b), 'Trailhead map overview', edit(a), edit(c)]
  const result = diff(before, after, { matchMovedEdited: true })

  // Exact match stays in alignment only; similarText never enters alignment or layoutChanges.
  assert.deepEqual(result.alignment, [{ beforeIndex: 1, afterIndex: 1, ambiguous: false }])
  assert.deepEqual(result.layoutChanges, [])

  const rows = similarRows(result).sort((x, y) => x.beforeIndex - y.beforeIndex)
  assert.deepEqual(
    rows.map((r) => [r.beforeIndex, r.afterIndex, r.moved, r.ambiguous]),
    [
      [0, 2, true, false],
      [2, 0, true, false],
      [3, 3, false, false],
    ],
  )
  assert.equal(result.contentChanges.length, 3)
  assert.ok(rows.every((r) => typeof r.moved === 'boolean'))

  // Explicit { matchEdited: true, matchMovedEdited: true } produces the exact same result.
  assert.deepEqual(diff(before, after, { matchEdited: true, matchMovedEdited: true }), result)
})

test('BD-22: single page moved across multiple anchors and edited gets moved: true', () => {
  const [a, b, c, d] = [1, 2, 3, 4].map(body)
  const before = [a, 'Anchor one', 'Anchor two', b, c, d]
  const after = ['Anchor one', 'Anchor two', b, edit(c), edit(a), d]
  const result = diff(before, after, { matchMovedEdited: true })

  assert.deepEqual(result.layoutChanges, [])
  const pairs = similarRows(result).sort((x, y) => x.beforeIndex - y.beforeIndex)
  assert.deepEqual(
    pairs.map((r) => [r.beforeIndex, r.afterIndex, r.moved, r.ambiguous]),
    [
      [0, 4, true, false],
      [4, 3, false, false],
    ],
  )
})

test('BD-22: swapped pair without a middle anchor marks one in-order and one moved', () => {
  const [a, b] = [11, 22].map(body)
  const result = diff([a, b], [edit(b), edit(a)], { matchMovedEdited: true })
  const pairs = similarRows(result).sort((x, y) => x.beforeIndex - y.beforeIndex)
  assert.equal(pairs.length, 2)
  assert.deepEqual(
    pairs.map((r) => [r.beforeIndex, r.afterIndex]),
    [
      [0, 1],
      [1, 0],
    ],
  )
  assert.equal(pairs.filter((r) => r.moved).length, 1)
  assert.equal(pairs.filter((r) => !r.moved).length, 1)
  assert.ok(pairs.every((r) => !r.ambiguous))
  assert.deepEqual(result.alignment, [])
  assert.deepEqual(result.layoutChanges, [])
})

test('BD-22: copies, rivals, and incomplete sides keep moved+edited pairs ambiguous', () => {
  const [a, b, c, d] = [3, 7, 13, 19].map(body)

  // Equal copies moved across anchors (5 pages so the two copies are below half the pages and not treated as headers).
  const copiesBefore = [
    { content: 'b0', text: a },
    { content: 'b1', text: a },
    { content: 'm1', text: b },
    { content: 'm2', text: c },
    { content: 'm3', text: d },
  ]
  const copiesAfter = [
    { content: 'm1', text: b },
    { content: 'm2', text: c },
    { content: 'm3', text: d },
    { content: 'a0', text: edit(a) },
    { content: 'a1', text: edit(a) },
  ]
  const copies = diff(copiesBefore, copiesAfter, { matchMovedEdited: true })
  const copyPairs = similarRows(copies)
  assert.equal(copyPairs.length, 2)
  assert.ok(copyPairs.every((r) => r.moved === true && r.ambiguous === true))

  // Unedited equal copies (different content keys) moved across anchors also stay ambiguous.
  const sameTextCopies = diff(copiesBefore, [
    { content: 'm1', text: b },
    { content: 'm2', text: c },
    { content: 'm3', text: d },
    { content: 'a0', text: a },
    { content: 'a1', text: a },
  ], { matchMovedEdited: true })
  assert.equal(similarRows(sameTextCopies).length, 2)
  assert.ok(similarRows(sameTextCopies).every((r) => r.moved === true && r.ambiguous === true))

  // Rival near-identical page (one extra word) moved across anchors.
  const rivalBefore = [a, `${a} extra`, b, c, d]
  const rivalAfter = [b, c, d, edit(a)]
  const rival = diff(rivalBefore, rivalAfter, { matchMovedEdited: true })
  const rivalPairs = similarRows(rival)
  assert.equal(rivalPairs.length, 1)
  assert.equal(rivalPairs[0].moved, true)
  assert.equal(rivalPairs[0].ambiguous, true)

  // Incomplete side (unreadable page).
  const unread = diff([a, 'Middle marker', b], ['Middle marker', edit(a), null], { matchMovedEdited: true })
  const unreadPairs = similarRows(unread)
  assert.deepEqual(
    unreadPairs.map((r) => [r.beforeIndex, r.afterIndex, r.moved, r.ambiguous]),
    [[0, 1, true, true]],
  )

  // Incomplete page set listing.
  const partial = comparePdfPages(
    set('1', [a, 'Middle marker']),
    {
      document: 'trail-guide',
      version: '2',
      complete: false,
      pages: [
        { index: 0, content: 'key:Middle marker', text: 'Middle marker' },
        { index: 2, content: 'key:edited-a', text: edit(a) },
      ],
    },
    { matchMovedEdited: true },
  )
  assert.deepEqual(
    similarRows(partial).map((r) => [r.beforeIndex, r.afterIndex, r.moved, r.ambiguous]),
    [[0, 2, true, true]],
  )
})

test('BD-22: search-bound fallback marks moved+edited pairs ambiguous', () => {
  const shared = Array.from({ length: 60 }, (_, i) => `${WORDS[i % 25]}${WORDS[(i * 3) % 25]}`)
  const tag = (n) => Array.from(String(n), (d) => 'abcdefghij'[d]).join('')
  const make = (suffix) => (n) =>
    `${[...shared, ...Array.from({ length: 25 }, (_, i) => `${tag(n)}${WORDS[i]}`), suffix].join(' ')}\nPage ${n + 1} of 800`
  const before = Array.from({ length: 800 }, (_, n) => make('old')(n))
  const after = Array.from({ length: 800 }, (_, n) => make('new')(n))
  // Swap even-indexed pages across the middle so many pairs cross anchors.
  const swapped = [...after]
  for (let i = 0; i < 400; i += 2) {
    const tmp = swapped[i]
    swapped[i] = swapped[799 - i]
    swapped[799 - i] = tmp
  }
  const result = diff(before, swapped, { matchMovedEdited: true })
  const pairs = similarRows(result)
  assert.ok(pairs.length >= 700, `expected high recall, got ${pairs.length}`)
  assert.ok(pairs.every((r) => r.ambiguous === true))
  assert.ok(pairs.some((r) => r.moved === true))
})

test('BD-22 property: 250 random documents with moves and edits account for every page once with no sure wrong pairs', () => {
  let seed = 2201
  const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  let movedEditedTotal = 0
  let movedEditedFound = 0
  let surePairs = 0

  for (let trial = 0; trial < 250; trial += 1) {
    const count = 3 + rand(12)
    const beforePages = Array.from({ length: count }, (_, id) => ({
      id,
      text: body(trial * 20 + id),
    }))
    // Optionally inject a duplicate copy in ~15% of trials.
    const hasDup = trial % 7 === 0 && count >= 4
    if (hasDup) beforePages[1].text = beforePages[0].text

    const afterPages = []
    for (const p of beforePages) {
      const action = rand(10)
      if (action === 0) continue // removed
      const isEdited = action <= 5
      afterPages.push({
        id: p.id,
        text: isEdited ? edit(p.text) : p.text,
        edited: isEdited,
      })
    }
    if (rand(3) === 0) {
      afterPages.push({ id: -1, text: body(trial * 20 + 99), edited: false })
    }
    // Perform 1-3 random moves/swaps.
    const swaps = 1 + rand(3)
    for (let s = 0; s < swaps && afterPages.length >= 2; s += 1) {
      const x = rand(afterPages.length)
      const y = rand(afterPages.length)
      ;[afterPages[x], afterPages[y]] = [afterPages[y], afterPages[x]]
    }

    const beforeTexts = beforePages.map((p) => p.text)
    const afterTexts = afterPages.map((p) => p.text)
    const result = diff(beforeTexts, afterTexts, { matchMovedEdited: true })

    // Every page on each side is accounted for exactly once.
    const seenBefore = new Set()
    const seenAfter = new Set()
    for (const pair of result.alignment) {
      assert.equal(seenBefore.has(pair.beforeIndex), false, `trial ${trial} dup before align`)
      assert.equal(seenAfter.has(pair.afterIndex), false, `trial ${trial} dup after align`)
      seenBefore.add(pair.beforeIndex)
      seenAfter.add(pair.afterIndex)
    }
    const partner = new Map()
    for (const row of result.contentChanges) {
      if (row.beforeIndex !== null) {
        assert.equal(seenBefore.has(row.beforeIndex), false, `trial ${trial} dup before`)
        seenBefore.add(row.beforeIndex)
      }
      if (row.afterIndex !== null) {
        assert.equal(seenAfter.has(row.afterIndex), false, `trial ${trial} dup after`)
        seenAfter.add(row.afterIndex)
      }
      if (row.basis === 'similarText') {
        assert.equal(typeof row.moved, 'boolean', `trial ${trial} missing moved`)
        partner.set(row.beforeIndex, row.afterIndex)
        const sameText = beforePages[row.beforeIndex].text === beforePages[afterPages[row.afterIndex].id]?.text
        if (!row.ambiguous) {
          surePairs += 1
          assert.ok(sameText, `trial ${trial} sure wrong pair ${row.beforeIndex} -> ${row.afterIndex}`)
        }
      }
    }
    assert.equal(seenBefore.size, beforePages.length, `trial ${trial} before count`)
    assert.equal(seenAfter.size, afterPages.length, `trial ${trial} after count`)

    // Non-moved similarText pairs and alignment in-order pairs must not cross each other.
    const movedLayout = new Set(
      result.layoutChanges.filter((c) => c.kind === 'moved').map((c) => c.beforeIndex),
    )
    const nonMoved = [
      ...result.alignment.filter((p) => !movedLayout.has(p.beforeIndex)).map((p) => [p.beforeIndex, p.afterIndex]),
      ...similarRows(result).filter((r) => !r.moved).map((r) => [r.beforeIndex, r.afterIndex]),
    ].sort((x, y) => x[0] - y[0])
    for (let k = 1; k < nonMoved.length; k += 1) {
      assert.ok(nonMoved[k][1] > nonMoved[k - 1][1], `trial ${trial} crossing non-moved anchor`)
    }

    // Track recall on unique edited pages that survived.
    if (!hasDup) {
      for (let j = 0; j < afterPages.length; j += 1) {
        const p = afterPages[j]
        if (p.id >= 0 && p.edited && p.id !== j) {
          movedEditedTotal += 1
          if (partner.get(p.id) === j) movedEditedFound += 1
        }
      }
    }

    // Determinism.
    if (trial % 15 === 0) {
      assert.deepEqual(diff(beforeTexts, afterTexts, { matchMovedEdited: true }), result)
    }
  }

  assert.ok(surePairs > 300, `surePairs=${surePairs}`)
  assert.ok(
    movedEditedTotal > 100 && movedEditedFound / movedEditedTotal >= 0.95,
    `recall=${movedEditedFound}/${movedEditedTotal}`,
  )
})

test('BD-22: moved+edited pages alongside running page numbers and rotated/moved exact anchors', () => {
  const pages = [1, 2, 3, 4, 5, 6].map((n) => body(n))
  const numbered = (list) => list.map((text, i) => `${text}\nPage ${i + 1} of ${list.length}`)
  const before = numbered(pages)
  // Move page 0 to index 4 and edit it, while all other pages stay in order and only shift page numbers.
  const after = numbered([pages[1], pages[2], pages[3], pages[4], edit(pages[0]), pages[5]])
  const result = diff(before, after, { matchMovedEdited: true })
  const pairs = similarRows(result).sort((x, y) => x.beforeIndex - y.beforeIndex)
  assert.deepEqual(result.alignment, [{ beforeIndex: 5, afterIndex: 5, ambiguous: false }])
  assert.deepEqual(
    pairs.map((r) => [r.beforeIndex, r.afterIndex, r.moved, r.ambiguous, r.numberingOnly]),
    [
      [0, 4, true, false, false],
      [1, 0, false, false, true],
      [2, 1, false, false, true],
      [3, 2, false, false, true],
      [4, 3, false, false, true],
    ],
  )
})
