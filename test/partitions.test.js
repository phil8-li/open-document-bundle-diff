import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePartitions, isPartitionedManifest } from '../index.js'
import {
  assertNearLinearOpScaling,
  countDeterministicOps,
  instrumentManifest,
  measureOperationScaling,
} from './perf-harness.js'

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj)
    for (const val of Object.values(obj)) deepFreeze(val)
  }
  return obj
}

const docA = { id: 'doc-a', label: 'FolderA-Manual.pdf', content: 'rev-a1' }
const docB = { id: 'doc-b', label: 'FolderB-Spec.pdf', content: 'rev-b1' }

test('BD-05 acceptance: unreadable A causes conservative unknownAfter for both A and B by default', () => {
  const before = deepFreeze({
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [docA] },
      { id: 'folder-b', complete: true, items: [docB] },
    ],
  })
  const after = deepFreeze({
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [] },
      { id: 'folder-b', complete: true, items: [] },
    ],
  })

  const result = comparePartitions(before, after)
  assert.deepEqual(result, {
    complete: false,
    partitions: [
      { id: 'folder-a', beforeComplete: true, afterComplete: false, complete: false },
      { id: 'folder-b', beforeComplete: true, afterComplete: true, complete: true },
    ],
    changes: [
      {
        id: 'doc-a',
        kind: 'unknownAfter',
        partition: 'folder-a',
        reason: 'partitionIncomplete',
      },
      {
        id: 'doc-b',
        kind: 'unknownAfter',
        partition: 'folder-b',
        reason: 'possibleCrossPartitionMove',
      },
    ],
  })
})

test('BD-05 acceptance: confirm B deletion when allowCrossPartitionMoves is false', () => {
  const before = deepFreeze({
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [docA] },
      { id: 'folder-b', complete: true, items: [docB] },
    ],
  })
  const after = deepFreeze({
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [] },
      { id: 'folder-b', complete: true, items: [] },
    ],
  })

  const result = comparePartitions(before, after, deepFreeze({ allowCrossPartitionMoves: false }))
  assert.deepEqual(result.changes, [
    {
      id: 'doc-a',
      kind: 'unknownAfter',
      partition: 'folder-a',
      reason: 'partitionIncomplete',
    },
    {
      id: 'doc-b',
      kind: 'removed',
      partition: 'folder-b',
    },
  ])
  assert.equal(result.complete, false)
})

test('BD-05 acceptance: confirm B deletion when B is sealed across both snapshots', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [docA] },
      { id: 'folder-b', complete: true, sealed: true, items: [docB] },
    ],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [] },
      { id: 'folder-b', complete: true, sealed: true, items: [] },
    ],
  }

  const result = comparePartitions(before, after)
  assert.deepEqual(result.changes, [
    {
      id: 'doc-a',
      kind: 'unknownAfter',
      partition: 'folder-a',
      reason: 'partitionIncomplete',
    },
    {
      id: 'doc-b',
      kind: 'removed',
      partition: 'folder-b',
    },
  ])
})

test('BD-05 acceptance: confirm B deletion when unreadable A is sealed against incoming moves', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, sealed: true, items: [docA] },
      { id: 'folder-b', complete: true, items: [docB] },
    ],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, sealed: true, items: [] },
      { id: 'folder-b', complete: true, items: [] },
    ],
  }

  const result = comparePartitions(before, after)
  assert.deepEqual(result.changes, [
    {
      id: 'doc-a',
      kind: 'unknownAfter',
      partition: 'folder-a',
      reason: 'partitionIncomplete',
    },
    {
      id: 'doc-b',
      kind: 'removed',
      partition: 'folder-b',
    },
  ])
})

test('BD-05: unsealing B mid-transition falls back conservatively to unknownAfter', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [] },
      { id: 'folder-b', complete: true, sealed: true, items: [docB] },
    ],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [] },
      { id: 'folder-b', complete: true, sealed: false, items: [] },
    ],
  }

  const result = comparePartitions(before, after)
  assert.deepEqual(result.changes, [
    {
      id: 'doc-b',
      kind: 'unknownAfter',
      partition: 'folder-b',
      reason: 'possibleCrossPartitionMove',
    },
  ])
})

test('BD-05: symmetric unknownBefore when before partition A is incomplete', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [] },
      { id: 'folder-b', complete: true, items: [] },
    ],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [docA] },
      { id: 'folder-b', complete: true, items: [docB] },
    ],
  }

  const conservative = comparePartitions(before, after)
  assert.deepEqual(conservative.changes, [
    { id: 'doc-a', kind: 'unknownBefore', partition: 'folder-a', reason: 'partitionIncomplete' },
    {
      id: 'doc-b',
      kind: 'unknownBefore',
      partition: 'folder-b',
      reason: 'possibleCrossPartitionMove',
    },
  ])

  const isolated = comparePartitions(before, after, { allowCrossPartitionMoves: false })
  assert.deepEqual(isolated.changes, [
    { id: 'doc-a', kind: 'unknownBefore', partition: 'folder-a', reason: 'partitionIncomplete' },
    { id: 'doc-b', kind: 'added', partition: 'folder-b' },
  ])
})

test('BD-05: top-level incomplete partition listing prevents false deletion', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [{ id: 'folder-b', complete: true, items: [docB] }],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: false,
    partitions: [{ id: 'folder-b', complete: true, items: [] }],
  }

  const result = comparePartitions(before, after)
  assert.equal(result.complete, false)
  assert.deepEqual(result.changes, [
    {
      id: 'doc-b',
      kind: 'unknownAfter',
      partition: 'folder-b',
      reason: 'possibleCrossPartitionMove',
    },
  ])
})

test('BD-05: moves across partitions with combined replace + rename + move in deterministic order', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-b', complete: true, items: [docB, docA] },
      { id: 'folder-a', complete: true, items: [] },
    ],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      {
        id: 'folder-a',
        complete: true,
        items: [
          { id: 'doc-b', label: 'Renamed.pdf', content: 'rev-b2' },
          { id: 'doc-a', label: docA.label, content: docA.content },
        ],
      },
      { id: 'folder-b', complete: true, items: [] },
    ],
  }

  const result = comparePartitions(before, after)
  assert.equal(result.complete, true)
  assert.deepEqual(result.changes, [
    { id: 'doc-a', kind: 'moved', fromPartition: 'folder-b', toPartition: 'folder-a' },
    { id: 'doc-b', kind: 'replaced', partition: 'folder-a' },
    { id: 'doc-b', kind: 'renamed', partition: 'folder-a' },
    { id: 'doc-b', kind: 'moved', fromPartition: 'folder-b', toPartition: 'folder-a' },
  ])
})

test('BD-05: item observed moved into an incomplete partition still emits moved', () => {
  const before = {
    scope: 'release',
    bundle: 'docs',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [] },
      { id: 'folder-b', complete: true, items: [docB] },
    ],
  }
  const after = {
    scope: 'release',
    bundle: 'docs',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [docB] },
      { id: 'folder-b', complete: true, items: [] },
    ],
  }

  const result = comparePartitions(before, after)
  assert.equal(result.complete, false)
  assert.deepEqual(result.changes, [
    { id: 'doc-b', kind: 'moved', fromPartition: 'folder-b', toPartition: 'folder-a' },
  ])
})

test('BD-05: order-independence and prototype-safe partition and item IDs', () => {
  const p1 = {
    id: '__proto__',
    complete: true,
    items: [
      { id: 'constructor', label: 'A', content: 'c1' },
      { id: 'toString', label: 'B', content: 'c2' },
    ],
  }
  const p2 = {
    id: 'hasOwnProperty',
    complete: true,
    items: [{ id: '__proto__', label: 'C', content: 'c3' }],
  }

  const before = { scope: 's', bundle: 'b', version: '1', complete: true, partitions: [p1, p2] }
  const after = {
    scope: 's',
    bundle: 'b',
    version: '2',
    complete: true,
    partitions: [
      p2,
      { ...p1, items: p1.items.slice().reverse() },
    ],
  }

  const result = comparePartitions(before, after)
  assert.equal(result.complete, true)
  assert.deepEqual(result.changes, [])
  assert.deepEqual(
    result.partitions.map((p) => p.id),
    ['__proto__', 'hasOwnProperty'],
  )
})

test('BD-05 negative: reject boundary violations, duplicates, invalid structures without leaking IDs', () => {
  const secret = 'SECRET-IDENTIFIER-999'
  const baseBefore = {
    scope: secret,
    bundle: 'bundle-x',
    version: '1',
    complete: true,
    partitions: [
      { id: 'part-1', complete: true, items: [{ id: secret, label: 'L', content: 'C' }] },
      { id: 'part-2', complete: true, items: [] },
    ],
  }
  const movedAfter = {
    scope: secret,
    bundle: 'bundle-x',
    version: '2',
    complete: true,
    partitions: [
      { id: 'part-1', complete: true, items: [] },
      { id: 'part-2', complete: true, items: [{ id: secret, label: 'L', content: 'C' }] },
    ],
  }

  const assertSafeThrow = (fn) => {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message.includes(secret), false)
      return true
    })
  }

  // Move violates allowCrossPartitionMoves: false
  assertSafeThrow(() => comparePartitions(baseBefore, movedAfter, { allowCrossPartitionMoves: false }))

  // Move violates sealed partition
  const sealedBefore = {
    ...baseBefore,
    partitions: [
      { ...baseBefore.partitions[0], sealed: true },
      baseBefore.partitions[1],
    ],
  }
  const sealedAfter = {
    ...movedAfter,
    partitions: [
      { ...movedAfter.partitions[0], sealed: true },
      movedAfter.partitions[1],
    ],
  }
  assertSafeThrow(() => comparePartitions(sealedBefore, sealedAfter))

  // Duplicate item ID across partitions in the same snapshot
  assertSafeThrow(() =>
    comparePartitions(
      {
        ...baseBefore,
        partitions: [
          { id: 'part-1', complete: true, items: [{ id: secret, label: 'L', content: 'C' }] },
          { id: 'part-2', complete: true, items: [{ id: secret, label: 'L2', content: 'C2' }] },
        ],
      },
      movedAfter,
    ),
  )

  // Duplicate partition ID
  assertSafeThrow(() =>
    comparePartitions(
      {
        ...baseBefore,
        partitions: [
          { id: secret, complete: true, items: [] },
          { id: secret, complete: true, items: [] },
        ],
      },
      movedAfter,
    ),
  )

  // Same version, wrong scope, wrong bundle, invalid options, null inputs
  assertSafeThrow(() => comparePartitions(baseBefore, { ...movedAfter, version: '1' }))
  assertSafeThrow(() => comparePartitions(baseBefore, { ...movedAfter, scope: 'other' }))
  assertSafeThrow(() => comparePartitions(baseBefore, { ...movedAfter, bundle: 'other' }))
  assertSafeThrow(() => comparePartitions(baseBefore, movedAfter, { allowCrossPartitionMoves: 'yes' }))
  assertSafeThrow(() => comparePartitions(baseBefore, movedAfter, { unknownFlag: true }))
  assertSafeThrow(() => comparePartitions(null, movedAfter))
})

test('BD-05 regression: omitted top-level complete is rejected; unreadable partition omitted with complete:false never confirms deletion', () => {
  const omittedBefore = {
    scope: 's',
    bundle: 'b',
    version: '1',
    partitions: [
      { id: 'A', complete: true, items: [{ id: 'manual', label: 'M', content: 'c' }] },
      { id: 'B', complete: true, items: [] },
    ],
  }
  const omittedAfter = {
    scope: 's',
    bundle: 'b',
    version: '2',
    partitions: [{ id: 'B', complete: true, items: [] }],
  }
  assert.throws(() => comparePartitions(omittedBefore, omittedAfter), {
    message: 'invalid manifest',
  })

  // With explicit complete: false on after (unreadable partition A dropped from listing)
  const safeResult = comparePartitions(
    { ...omittedBefore, complete: true },
    { ...omittedAfter, complete: false },
  )
  assert.equal(safeResult.complete, false)
  assert.deepEqual(safeResult.changes, [
    {
      id: 'manual',
      kind: 'unknownAfter',
      partition: 'A',
      reason: 'partitionIncomplete',
    },
  ])
})

test('BD-05 regression: comparePartitions scales near-linearly across 10,000 one-item partitions (no quadratic scan)', () => {
  const build = (n) => {
    const beforeParts = []
    const afterParts = []
    for (let i = 0; i < n; i += 1) {
      const pid = `p-${String(i).padStart(5, '0')}`
      beforeParts.push({
        id: pid,
        complete: true,
        items: [{ id: `i-${String(i).padStart(5, '0')}`, label: 'L', content: 'c' }],
      })
      afterParts.push({ id: pid, complete: true, items: [] })
    }
    return [
      { scope: 'perf', bundle: 'b', version: '1', complete: true, partitions: beforeParts },
      { scope: 'perf', bundle: 'b', version: '2', complete: true, partitions: afterParts },
    ]
  }

  const [b10k, a10k] = build(10000)
  const inputCounter = { inputReads: 0 }
  const wrappedBefore = instrumentManifest(b10k, inputCounter)
  const wrappedAfter = instrumentManifest(a10k, inputCounter)
  const { result: res, counts } = countDeterministicOps(
    () => comparePartitions(wrappedBefore, wrappedAfter),
    { inputCounter },
  )

  assert.equal(res.complete, true)
  assert.equal(res.changes.length, 10000)
  assert.equal(res.changes[0].kind, 'removed')
  // Deterministic bound replacing load-sensitive wall-clock check (< 250 ms); see BD-14.
  assert.ok(
    counts.inputReads <= 30 * 10000,
    `expected O(n) caller property reads <= ${30 * 10000}, got ${counts.inputReads}`,
  )
  assert.ok(
    counts.totalOps <= 10 * 10000 * Math.log2(10000),
    `expected O(n log n) total ops <= ${Math.floor(10 * 10000 * Math.log2(10000))}, got ${counts.totalOps}`,
  )
  assert.ok(
    counts.blockExecs > 0 && counts.blockExecs <= 10 * 10000 * Math.log2(10000),
    `expected O(n log n) V8 block executions <= ${Math.floor(10 * 10000 * Math.log2(10000))}, got ${counts.blockExecs}`,
  )
  assert.ok(
    counts.allocatedBytes > 0 && counts.allocatedBytes <= 1024 * 10000 * Math.log2(10000),
    `expected O(n log n) V8 sampled allocated bytes <= ${Math.floor(1024 * 10000 * Math.log2(10000))}, got ${counts.allocatedBytes}`,
  )

  const scaling = measureOperationScaling((before, after) => comparePartitions(before, after), [250, 500, 1000])
  assertNearLinearOpScaling(scaling, {
    maxDoubleRatio: 2.5,
    maxQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 10,
    maxBlocksPerNLogN: 10,
    label: 'comparePartitions',
  })
})

test('BD-06/BD-05 regression: isPartitionedManifest validates complete PartitionedManifest structure', () => {
  assert.equal(isPartitionedManifest({ partitions: [] }), false)
  assert.equal(isPartitionedManifest(null), false)
  assert.equal(
    isPartitionedManifest({
      scope: 's',
      bundle: 'b',
      version: '1',
      partitions: [],
    }),
    false,
  )
  assert.equal(
    isPartitionedManifest({
      scope: 's',
      bundle: 'b',
      version: '1',
      complete: true,
      partitions: [{ id: 'p', complete: true, items: [null] }],
    }),
    false,
  )
  assert.equal(
    isPartitionedManifest({
      scope: 's',
      bundle: 'b',
      version: '1',
      complete: true,
      partitions: [{ id: 'p', complete: true, items: [{ id: 'a', label: 'A', content: 'c' }] }],
    }),
    true,
  )
})
