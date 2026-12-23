import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compare,
  compareAdjacent,
  compareAdjacentPartitions,
  comparePartitions,
  groupTransitions,
  summarizeVersionChain,
} from '../index.js'

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(deepFreeze)
  }
  return value
}

const A = { id: 'A', label: 'A.pdf', content: 'content-1' }
const r1 = deepFreeze({
  scope: 'demo',
  bundle: 'release',
  version: '1',
  revision: 'r1',
  parentRevision: null,
  complete: true,
  items: [A],
})
const r2 = deepFreeze({ ...r1, version: '2', revision: 'r2', parentRevision: 'r1', items: [] })

const part = (id, items, extra = {}) => ({ id, complete: true, items, ...extra })
const p1 = deepFreeze({
  scope: 'demo',
  bundle: 'release',
  version: '1',
  revision: 'r1',
  parentRevision: null,
  complete: true,
  partitions: [part('folder-a', [A], { sealed: true }), part('folder-b', [])],
})
const p2 = deepFreeze({
  ...p1,
  version: '2',
  revision: 'r2',
  parentRevision: 'r1',
  partitions: [part('folder-a', [], { sealed: true }), part('folder-b', [], { complete: false })],
})

test('BD-08 Gate 1: endpoint compare accepts unrelated lineage, adjacent comparison rejects it', () => {
  const unrelated = { ...r2, parentRevision: 'other' }

  // Endpoint comparison is legitimate and unchanged: it says nothing about history.
  assert.deepEqual(compare(r1, unrelated), { complete: true, changes: [{ id: 'A', kind: 'removed' }] })
  assert.deepEqual(compare(r1, unrelated), compare(r1, r2))

  assert.throws(() => summarizeVersionChain([r1, unrelated]), { message: 'broken revision lineage' })
  assert.throws(() => compareAdjacent(r1, unrelated), { message: 'broken revision lineage' })

  assert.deepEqual(compareAdjacent(r1, r2), {
    relation: 'adjacent',
    scope: 'demo',
    bundle: 'release',
    fromVersion: '1',
    toVersion: '2',
    fromRevision: 'r1',
    toRevision: 'r2',
    complete: true,
    changes: [{ id: 'A', kind: 'removed' }],
    transitions: [
      {
        relation: 'adjacent',
        scope: 'demo',
        bundle: 'release',
        id: 'A',
        fromVersion: '1',
        toVersion: '2',
        fromRevision: 'r1',
        toRevision: 'r2',
        before: { content: 'content-1', label: 'A.pdf', partition: null },
        after: null,
        status: 'removed',
        reasons: ['removed'],
        contentChanged: null,
        metadataOnly: false,
        unknownCause: null,
      },
    ],
  })
})

test('BD-08: a seal only holds across an adjacent pair, so partitioned adjacency rejects gaps', () => {
  const unrelated = { ...p2, parentRevision: 'other' }
  assert.deepEqual(comparePartitions(p1, unrelated).changes, [
    { id: 'A', kind: 'removed', partition: 'folder-a' },
  ])
  assert.throws(() => compareAdjacent(p1, unrelated), { message: 'broken revision lineage' })
  assert.throws(() => compareAdjacentPartitions(p1, unrelated), { message: 'broken revision lineage' })

  const result = compareAdjacent(p1, p2)
  assert.deepEqual(result, compareAdjacentPartitions(p1, p2))
  assert.deepEqual(result.partitions, comparePartitions(p1, p2).partitions)
  assert.equal(result.transitions[0].status, 'removed')
})

test('BD-08: every non-adjacent or malformed lineage is rejected for both manifest shapes', () => {
  const cases = [
    ['skipped revision', {}, { parentRevision: 'r0' }, 'broken revision lineage'],
    ['new root', {}, { parentRevision: null }, 'broken revision lineage'],
    ['undeclared parent', {}, { parentRevision: undefined }, 'broken revision lineage'],
    ['sibling branch', { parentRevision: 'base' }, { parentRevision: 'base' }, 'broken revision lineage'],
    ['reversed', { parentRevision: 'r2' }, { parentRevision: null }, 'reversed revision lineage'],
    ['cycle', { parentRevision: 'r2' }, {}, 'reversed revision lineage'],
    ['same revision', {}, { revision: 'r1', parentRevision: 'r0' }, 'duplicate revision in chain'],
    ['self parent', {}, { parentRevision: 'r2' }, 'invalid revision lineage'],
    ['missing before revision', { revision: undefined }, {}, 'invalid revision lineage'],
    ['missing after revision', {}, { revision: undefined }, 'invalid revision lineage'],
    ['blank revision', { revision: '  ' }, { parentRevision: '  ' }, 'invalid revision lineage'],
    ['numeric revision', { revision: 1 }, { parentRevision: 1 }, 'invalid revision lineage'],
    ['blank parent', {}, { parentRevision: '' }, 'invalid revision lineage'],
    ['wrong scope', {}, { scope: 'SECRET' }, 'incompatible manifests'],
    ['wrong bundle', {}, { bundle: 'SECRET' }, 'incompatible manifests'],
    ['same version', {}, { version: '1' }, 'incompatible manifests'],
    ['missing complete', {}, { complete: undefined }, 'invalid manifest'],
  ]
  for (const [name, left, right, message] of cases) {
    assert.throws(() => compareAdjacent({ ...r1, ...left }, { ...r2, ...right }), { message }, `flat: ${name}`)
    assert.throws(() => compareAdjacent({ ...p1, ...left }, { ...p2, ...right }), { message }, `partitioned: ${name}`)
  }
  assert.throws(() => compareAdjacent(r2, r1), { message: 'reversed revision lineage' })
  assert.throws(() => compareAdjacent(r1, p2), { message: 'incompatible manifests' })
  assert.throws(() => compareAdjacentPartitions(r1, r2), { message: 'invalid manifest' })
  assert.throws(() => compareAdjacent({ ...r1, partitions: [] }, r2), { message: 'invalid manifest' })
  assert.throws(() => compareAdjacent(null, r2), { message: 'invalid manifest' })
  assert.throws(() => compareAdjacent(r1, r2, {}), { message: 'invalid options' })
  assert.throws(() => compareAdjacent(p1, p2, { typo: true }), { message: 'invalid options' })
  assert.throws(() => compareAdjacent({ ...r1, items: [A, A] }, r2), { message: 'invalid item' })
})

test('BD-08: a stateful getter cannot pass the lineage check and report a different revision', () => {
  let reads = 0
  const shifty = {
    ...r2,
    get parentRevision() {
      reads += 1
      return reads === 1 ? 'r1' : 'other'
    },
  }
  assert.equal(compareAdjacent(r1, shifty).transitions.length, 1)
  assert.equal(reads, 1)
})

test('BD-08: replace plus rename keeps two raw reasons and one version transition', () => {
  const after = { ...r2, items: [{ ...A, label: 'Manual.pdf', content: 'content-2' }] }
  const result = compareAdjacent(r1, after)
  assert.deepEqual(result.changes, [
    { id: 'A', kind: 'replaced' },
    { id: 'A', kind: 'renamed' },
  ])
  assert.equal(result.transitions.length, 1)
  const [transition] = result.transitions
  assert.deepEqual(transition.reasons, ['replaced', 'renamed'])
  assert.deepEqual(transition.before, { content: 'content-1', label: 'A.pdf', partition: null })
  assert.deepEqual(transition.after, { content: 'content-2', label: 'Manual.pdf', partition: null })
  assert.equal(transition.contentChanged, true)
  assert.equal(transition.metadataOnly, false)
})

test('BD-08: a metadata-only rename or move never reads as a content replacement', () => {
  const renamed = compareAdjacent(r1, { ...r2, items: [{ ...A, label: 'Manual.pdf' }] }).transitions
  assert.equal(renamed.length, 1)
  assert.deepEqual(renamed[0].reasons, ['renamed'])
  assert.equal(renamed[0].contentChanged, false)
  assert.equal(renamed[0].metadataOnly, true)
  assert.equal(renamed[0].before.content, renamed[0].after.content)

  const open = { ...p1, partitions: [part('folder-a', [A]), part('folder-b', [])] }
  const moved = compareAdjacent(open, {
    ...p2,
    partitions: [part('folder-a', []), part('folder-b', [{ ...A, label: 'Manual.pdf' }])],
  }).transitions
  assert.deepEqual(moved[0].reasons, ['renamed', 'moved'])
  assert.equal(moved[0].metadataOnly, true)
  assert.equal(moved[0].before.partition, 'folder-a')
  assert.equal(moved[0].after.partition, 'folder-b')
})

test('BD-08: unobserved sides stay unknown with a cause, and never carry an invented identity', () => {
  const lost = compareAdjacent(r1, { ...r2, complete: false }).transitions[0]
  assert.equal(lost.status, 'unknown')
  assert.deepEqual(lost.reasons, ['unknownAfter'])
  assert.equal(lost.after, null)
  assert.equal(lost.contentChanged, null)
  assert.equal(lost.metadataOnly, false)
  assert.equal(lost.unknownCause, 'listingIncomplete')

  const open = { ...p1, partitions: [part('folder-a', [A]), part('folder-b', [])] }
  const gone = { ...p2, partitions: [part('folder-a', []), part('folder-b', [], { complete: false })] }
  assert.equal(compareAdjacent(open, gone).transitions[0].unknownCause, 'possibleCrossPartitionMove')
  assert.equal(
    compareAdjacent(open, gone, { allowCrossPartitionMoves: false }).transitions[0].status,
    'removed',
  )
})

test('BD-08: groupTransitions reports only what a bare diff proves, and full identities with manifests', () => {
  const unrelated = {
    ...r2,
    parentRevision: 'other',
    items: [{ ...A, label: 'Manual.pdf', content: 'content-2' }],
  }
  const diff = deepFreeze(compare(r1, unrelated))
  assert.deepEqual(groupTransitions(diff), [
    {
      id: 'A',
      status: 'changed',
      reasons: ['replaced', 'renamed'],
      contentChanged: true,
      metadataOnly: false,
      unknownCause: null,
    },
  ])

  const [endpoint] = groupTransitions(diff, { before: r1, after: unrelated })
  assert.equal(endpoint.relation, 'endpoint')
  assert.equal(endpoint.toRevision, 'r2')
  assert.equal(endpoint.after.content, 'content-2')

  const { revision: _r1, parentRevision: _p1, ...plain1 } = r1
  const { revision: _r2, parentRevision: _p2, ...plain2 } = unrelated
  const [unversioned] = groupTransitions(compare(plain1, plain2), { before: plain1, after: plain2 })
  assert.equal(unversioned.fromRevision, null)
  assert.equal(unversioned.toRevision, null)

  assert.throws(() => groupTransitions(diff, { before: r1, after: r2 }), {
    message: 'diff does not match manifests',
  })
  assert.throws(() => groupTransitions(diff, { before: r1 }), { message: 'invalid manifest' })
  assert.throws(() => groupTransitions(diff, { before: r1, after: r2, x: 1 }), { message: 'invalid options' })
})

test('BD-08: groupTransitions orders reasons deterministically and rejects contradictory rows', () => {
  const rows = [
    { id: '__proto__', kind: 'renamed' },
    { id: 'b', kind: 'moved', fromPartition: 'x', toPartition: 'y' },
    { id: '__proto__', kind: 'replaced' },
  ]
  const forward = groupTransitions({ changes: rows })
  assert.deepEqual(forward, groupTransitions({ changes: rows.slice().reverse() }))
  assert.deepEqual(forward.map((t) => [t.id, t.reasons]), [
    ['__proto__', ['replaced', 'renamed']],
    ['b', ['moved']],
  ])
  for (const changes of [
    undefined,
    [null],
    [{ id: 'SECRET', kind: 'vanished' }],
    [{ id: '', kind: 'added' }],
    [{ id: 'SECRET', kind: 'renamed' }, { id: 'SECRET', kind: 'renamed' }],
    [{ id: 'SECRET', kind: 'removed' }, { id: 'SECRET', kind: 'replaced' }],
    [{ id: 'SECRET', kind: 'replaced' }, { id: 'SECRET', kind: 'added' }],
    [{ id: 'SECRET', kind: 'unknownAfter', reason: 'because' }],
  ]) {
    assert.throws(() => groupTransitions({ changes }), { message: 'invalid diff result' })
  }
  assert.throws(() => groupTransitions(null), { message: 'invalid diff result' })
})

test('BD-08 property: transitions agree with an independent per-ID oracle over 400 random pairs', () => {
  let seed = 0x8d2c
  const rand = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  const side = (n) => {
    const items = []
    for (let i = 0; i < 12; i += 1) {
      if (rand(4) === 0) continue
      items.splice(rand(items.length + 1), 0, { id: `i${i}`, label: `L${rand(2)}`, content: `C${rand(2)}` })
    }
    return { ...r1, version: `${n}`, revision: `r${n}`, parentRevision: n === 1 ? null : 'r1', complete: rand(3) > 0, items }
  }
  for (let trial = 0; trial < 400; trial += 1) {
    const before = deepFreeze(side(1))
    const after = deepFreeze(side(2))
    const { transitions, changes } = compareAdjacent(before, after)
    assert.deepEqual(changes, compare(before, after).changes)
    assert.equal(new Set(transitions.map((t) => t.id)).size, transitions.length)
    const seen = new Map(transitions.map((t) => [t.id, t]))
    for (let i = 0; i < 12; i += 1) {
      const id = `i${i}`
      const l = before.items.find((it) => it.id === id)
      const r = after.items.find((it) => it.id === id)
      const t = seen.get(id)
      if ((!l && !r) || (l && r && l.label === r.label && l.content === r.content)) {
        assert.equal(t, undefined)
        continue
      }
      assert.equal(t.before?.content, l?.content)
      assert.equal(t.after?.label, r?.label)
      assert.equal(t.contentChanged, l && r ? l.content !== r.content : null)
      assert.equal(t.metadataOnly, Boolean(l && r && l.content === r.content))
      const expected = l && r ? 'changed' : l ? (after.complete ? 'removed' : 'unknown') : before.complete ? 'added' : 'unknown'
      assert.equal(t.status, expected)
    }
  }
})
