import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, comparePartitions, compareAdjacent, compareAdjacentPartitions } from '../index.js'

const items = ['z', 'c', 'b', 'a'].map((id) => ({ id, label: 'chapter', content: 'old' }))
const first = { scope: 'book', bundle: 'notes', version: '1', revision: 'one', complete: false, items }
const second = { ...first, version: '2', revision: 'two', parentRevision: 'one', complete: true,
  items: [items[3], { ...items[1], label: 'revised' }, { ...items[2], content: 'new' }, items[0]] }
const partition = (id, items) => ({ id, items, complete: true })
const { items: left, ...a } = first
const { items: right, ...b } = second
const partA = { ...a, partitions: [partition('main', left)] }
const partB = { ...b, partitions: [partition('extra', right.slice(3)), partition('main', right.slice(0, 3))] }
const yes = { includeUnchanged: true }

test('unchanged is opt-in, ordered by ID and separate from changes, even with partial coverage', () => {
  const original = compare(first, second)
  assert.deepEqual(compare(first, second, yes), { ...original, unchanged: [{ id: 'a' }, { id: 'z' }] })
  assert.deepEqual(compare(first, second, { includeUnchanged: false }), original)
  assert.deepEqual(compare(first, { ...second, items: [] }, yes).unchanged, [])
})

test('an otherwise identical item that moved is not unchanged', () => {
  const original = comparePartitions(partA, partB)
  assert.deepEqual(comparePartitions(partA, partB, { ...yes, allowCrossPartitionMoves: true }), {
    ...original, unchanged: [{ id: 'a', partition: 'main' }],
  })
  assert.deepEqual(comparePartitions(partA, partB, { includeUnchanged: false }), original)
})

test('includeUnchanged accepts booleans only; shared options remain strict', () => {
  for (const bad of [null, [], { includeUnchanged: 1 }, { includeUnchanged: null }, { extra: true }]) {
    assert.throws(() => compare(first, first, bad), /invalid options/)
    assert.throws(() => comparePartitions(partA, partB, bad), /invalid options/)
  }
  assert.throws(() => compare(null, second, null), /invalid manifest/)
  assert.throws(() => compare(first, second, { allowCrossPartitionMoves: true }), /invalid options/)
  assert.throws(() => compareAdjacent(first, second, {}), /invalid options/)
  assert.throws(() => compareAdjacentPartitions(partA, partB, yes), /invalid options/)
})
