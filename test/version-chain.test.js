import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeVersionChain } from '../index.js'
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

const manualV1 = { id: 'manual', label: 'Manual.pdf', content: 'rev-1' }

test('BD-07 acceptance: complete -> incomplete -> complete classifies as access recovery, NEVER delete + recreate', () => {
  const snapshots = deepFreeze([
    {
      scope: 'demo',
      bundle: 'release',
      version: '1',
      revision: 'r1',
      parentRevision: null,
      complete: true,
      items: [manualV1],
    },
    {
      scope: 'demo',
      bundle: 'release',
      version: '2',
      revision: 'r2',
      parentRevision: 'r1',
      complete: false,
      items: [],
    },
    {
      scope: 'demo',
      bundle: 'release',
      version: '3',
      revision: 'r3',
      parentRevision: 'r2',
      complete: true,
      items: [manualV1],
    },
  ])

  const summary = summarizeVersionChain(snapshots)
  assert.equal(summary.complete, false)
  assert.deepEqual(summary.versions, ['1', '2', '3'])

  // Pairwise steps preserve intermediate unknowns
  assert.deepEqual(summary.steps, [
    {
      fromVersion: '1',
      toVersion: '2',
      complete: false,
      changes: [{ id: 'manual', kind: 'unknownAfter' }],
    },
    {
      fromVersion: '2',
      toVersion: '3',
      complete: false,
      changes: [{ id: 'manual', kind: 'unknownBefore' }],
    },
  ])

  // Item timeline classifies as access recovery with continuous presence
  assert.deepEqual(summary.items, [
    {
      id: 'manual',
      firstSeenVersion: '1',
      lastSeenVersion: '3',
      finalStatus: 'present',
      continuousPresence: true,
      observedRemovalCount: 0,
      reappearanceCount: 0,
      accessRecoveryCount: 1,
      unknownVersions: ['2'],
      observations: [
        { version: '1', state: 'present' },
        { version: '2', state: 'unknown' },
        { version: '3', state: 'present' },
      ],
      events: [
        { kind: 'unknownAfter', version: '2', fromVersion: '1' },
        { kind: 'accessRecovered', version: '3', fromVersion: '2', lastSeenVersion: '1' },
      ],
    },
  ])
})

test('BD-07 acceptance: complete (present) -> complete (absent) -> complete (present) records removal then reappearance', () => {
  const snapshots = deepFreeze([
    { scope: 'demo', bundle: 'release', version: '1', complete: true, items: [manualV1] },
    { scope: 'demo', bundle: 'release', version: '2', complete: true, items: [] },
    {
      scope: 'demo',
      bundle: 'release',
      version: '3',
      complete: true,
      items: [{ id: 'manual', label: 'Manual-Restored.pdf', content: 'rev-2' }],
    },
  ])

  const summary = summarizeVersionChain(snapshots)
  assert.equal(summary.complete, true)
  assert.equal(summary.items.length, 1)
  const item = summary.items[0]
  assert.equal(item.finalStatus, 'present')
  assert.equal(item.continuousPresence, false)
  assert.equal(item.observedRemovalCount, 1)
  assert.equal(item.reappearanceCount, 1)
  assert.equal(item.accessRecoveryCount, 0)
  assert.deepEqual(item.unknownVersions, [])
  assert.deepEqual(item.events, [
    { kind: 'removed', version: '2', fromVersion: '1' },
    { kind: 'reappeared', version: '3', fromVersion: '2', lastSeenVersion: '1' },
    { kind: 'replaced', version: '3', fromVersion: '1' },
    { kind: 'renamed', version: '3', fromVersion: '1' },
  ])
})

test('BD-07 acceptance story: complete (present) -> incomplete (unseen) -> complete (absent) confirms removal at v3', () => {
  const snapshots = [
    { scope: 'demo', bundle: 'release', version: '1', complete: true, items: [manualV1] },
    { scope: 'demo', bundle: 'release', version: '2', complete: false, items: [] },
    { scope: 'demo', bundle: 'release', version: '3', complete: true, items: [] },
  ]

  const summary = summarizeVersionChain(snapshots)
  assert.equal(summary.complete, false)
  const item = summary.items[0]
  assert.equal(item.finalStatus, 'removed')
  assert.equal(item.continuousPresence, false)
  assert.equal(item.observedRemovalCount, 1)
  assert.equal(item.reappearanceCount, 0)
  assert.equal(item.accessRecoveryCount, 0)
  assert.deepEqual(item.unknownVersions, ['2'])
  assert.deepEqual(item.events, [
    { kind: 'unknownAfter', version: '2', fromVersion: '1' },
    { kind: 'removed', version: '3', fromVersion: '2', lastSeenVersion: '1' },
  ])
})

test('BD-07: edits during unreadable gap report accessRecovered plus replaced and renamed without deletion', () => {
  const snapshots = [
    { scope: 'demo', bundle: 'release', version: '1', complete: true, items: [manualV1] },
    { scope: 'demo', bundle: 'release', version: '2', complete: false, items: [] },
    { scope: 'demo', bundle: 'release', version: '3', complete: false, items: [] },
    {
      scope: 'demo',
      bundle: 'release',
      version: '4',
      complete: true,
      items: [{ id: 'manual', label: 'Manual-v4.pdf', content: 'rev-4' }],
    },
  ]

  const summary = summarizeVersionChain(snapshots)
  const item = summary.items[0]
  assert.equal(item.continuousPresence, true)
  assert.equal(item.observedRemovalCount, 0)
  assert.equal(item.accessRecoveryCount, 1)
  assert.deepEqual(item.unknownVersions, ['2', '3'])
  assert.deepEqual(item.events, [
    { kind: 'unknownAfter', version: '2', fromVersion: '1' },
    { kind: 'unknownAfter', version: '3', fromVersion: '2' },
    { kind: 'accessRecovered', version: '4', fromVersion: '3', lastSeenVersion: '1' },
    { kind: 'replaced', version: '4', fromVersion: '1' },
    { kind: 'renamed', version: '4', fromVersion: '1' },
  ])
})

test('BD-07: partitioned chain tracks move across unreadable gap as accessRecovered + moved, vs isolated removal + reappearance', () => {
  const chainWithMove = [
    {
      scope: 'demo',
      bundle: 'docs',
      version: '1',
      complete: true,
      partitions: [
        { id: 'folder-a', complete: true, items: [] },
        { id: 'folder-b', complete: true, items: [manualV1] },
      ],
    },
    {
      scope: 'demo',
      bundle: 'docs',
      version: '2',
      complete: true,
      partitions: [
        { id: 'folder-a', complete: false, items: [] },
        { id: 'folder-b', complete: true, items: [] },
      ],
    },
    {
      scope: 'demo',
      bundle: 'docs',
      version: '3',
      complete: true,
      partitions: [
        { id: 'folder-a', complete: true, items: [manualV1] },
        { id: 'folder-b', complete: true, items: [] },
      ],
    },
  ]

  const summaryMove = summarizeVersionChain(chainWithMove)
  assert.equal(summaryMove.items[0].observedRemovalCount, 0)
  assert.equal(summaryMove.items[0].accessRecoveryCount, 1)
  assert.deepEqual(summaryMove.items[0].events, [
    { kind: 'unknownAfter', version: '2', fromVersion: '1' },
    { kind: 'accessRecovered', version: '3', fromVersion: '2', lastSeenVersion: '1' },
    {
      kind: 'moved',
      version: '3',
      fromVersion: '1',
      fromPartition: 'folder-b',
      toPartition: 'folder-a',
    },
  ])

  // Isolated partitions (allowCrossPartitionMoves: false): absent in complete B at v2 IS removal, returning to B at v3 IS reappearance
  const chainIsolated = [
    chainWithMove[0],
    chainWithMove[1],
    {
      scope: 'demo',
      bundle: 'docs',
      version: '3',
      complete: true,
      partitions: [
        { id: 'folder-a', complete: true, items: [] },
        { id: 'folder-b', complete: true, items: [manualV1] },
      ],
    },
  ]
  const summaryIsolated = summarizeVersionChain(chainIsolated, {
    allowCrossPartitionMoves: false,
  })
  assert.equal(summaryIsolated.items[0].observedRemovalCount, 1)
  assert.equal(summaryIsolated.items[0].reappearanceCount, 1)
  assert.equal(summaryIsolated.items[0].accessRecoveryCount, 0)
  assert.deepEqual(summaryIsolated.items[0].events, [
    { kind: 'removed', version: '2', fromVersion: '1' },
    { kind: 'reappeared', version: '3', fromVersion: '2', lastSeenVersion: '1' },
  ])
})

test('BD-07: no automatic ID reassignment when equal label and content switch IDs', () => {
  const snapshots = [
    { scope: 'demo', bundle: 'docs', version: '1', complete: true, items: [manualV1] },
    {
      scope: 'demo',
      bundle: 'docs',
      version: '2',
      complete: true,
      items: [{ ...manualV1, id: 'manual-copy' }],
    },
  ]

  const summary = summarizeVersionChain(snapshots)
  assert.equal(summary.items.length, 2)
  assert.deepEqual(summary.items[0].id, 'manual')
  assert.deepEqual(summary.items[0].events, [{ kind: 'removed', version: '2', fromVersion: '1' }])
  assert.deepEqual(summary.items[1].id, 'manual-copy')
  assert.deepEqual(summary.items[1].events, [{ kind: 'added', version: '2', fromVersion: '1' }])
})

test('BD-07: initial incomplete emits unknownBefore rather than added; trailing incomplete after removal ends unknown', () => {
  const snapshots = [
    { scope: 'demo', bundle: 'docs', version: '1', complete: false, items: [] },
    { scope: 'demo', bundle: 'docs', version: '2', complete: true, items: [manualV1] },
    { scope: 'demo', bundle: 'docs', version: '3', complete: true, items: [] },
    { scope: 'demo', bundle: 'docs', version: '4', complete: false, items: [] },
  ]

  const summary = summarizeVersionChain(snapshots)
  const item = summary.items[0]
  assert.equal(item.finalStatus, 'unknown')
  assert.equal(item.observedRemovalCount, 1)
  assert.deepEqual(item.unknownVersions, ['1', '4'])
  assert.deepEqual(item.events, [
    { kind: 'unknownBefore', version: '2', fromVersion: '1' },
    { kind: 'removed', version: '3', fromVersion: '2' },
  ])
})

test('BD-07 negative: reject short chains, duplicate versions, mixed modes, broken lineage, boundary violations without leaking IDs', () => {
  const secret = 'CONFIDENTIAL-CHAIN-ID'
  const v1 = { scope: secret, bundle: 'b', version: '1', complete: true, items: [] }
  const v2 = { scope: secret, bundle: 'b', version: '2', complete: true, items: [] }

  const assertSafeThrow = (fn) => {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message.includes(secret), false)
      return true
    })
  }

  assertSafeThrow(() => summarizeVersionChain([]))
  assertSafeThrow(() => summarizeVersionChain([v1]))
  assertSafeThrow(() => summarizeVersionChain([v1, v2, { ...v1 }])) // non-adjacent duplicate version
  assertSafeThrow(() => summarizeVersionChain([v1, { ...v2, scope: 'other' }]))
  assertSafeThrow(() => summarizeVersionChain([v1, { ...v2, bundle: 'other' }]))
  // Mixed flat and partitioned
  assertSafeThrow(() =>
    summarizeVersionChain([
      v1,
      { scope: secret, bundle: 'b', version: '2', complete: true, partitions: [] },
    ]),
  )
  // Broken revision lineage
  assertSafeThrow(() =>
    summarizeVersionChain([
      { ...v1, revision: 'r1', parentRevision: null },
      { ...v2, revision: 'r2', parentRevision: 'wrong-parent' },
    ]),
  )
  // Duplicate revision across chain
  assertSafeThrow(() =>
    summarizeVersionChain([
      { ...v1, revision: 'r1', parentRevision: null },
      { ...v2, revision: 'r1', parentRevision: null },
    ]),
  )
  // Cross-chain partition boundary violation (moved across versions while allowCrossPartitionMoves: false)
  assertSafeThrow(() =>
    summarizeVersionChain(
      [
        {
          scope: secret,
          bundle: 'b',
          version: '1',
          complete: true,
          partitions: [
            { id: 'p1', complete: true, items: [{ id: secret, label: 'L', content: 'C' }] },
            { id: 'p2', complete: true, items: [] },
          ],
        },
        {
          scope: secret,
          bundle: 'b',
          version: '2',
          complete: true,
          partitions: [
            { id: 'p1', complete: true, items: [] },
            { id: 'p2', complete: true, items: [] },
          ],
        },
        {
          scope: secret,
          bundle: 'b',
          version: '3',
          complete: true,
          partitions: [
            { id: 'p1', complete: true, items: [] },
            { id: 'p2', complete: true, items: [{ id: secret, label: 'L', content: 'C' }] },
          ],
        },
      ],
      { allowCrossPartitionMoves: false },
    ),
  )
})

test('BD-07 regression (critical): source partition A sealed only at endpoints (unsealed at v2) while B is unreadable never invents deletion', () => {
  const S = { scope: 's', bundle: 'b', complete: true }
  const chain = [
    {
      ...S,
      version: '1',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [manualV1] },
        { id: 'B', complete: true, items: [] },
      ],
    },
    {
      ...S,
      version: '2',
      partitions: [
        { id: 'A', complete: true, sealed: false, items: [] },
        { id: 'B', complete: false, items: [] },
      ],
    },
    {
      ...S,
      version: '3',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [] },
        { id: 'B', complete: false, items: [] },
      ],
    },
  ]

  const summary = summarizeVersionChain(chain)
  const timeline = summary.items[0]
  assert.equal(timeline.finalStatus, 'unknown')
  assert.equal(timeline.observedRemovalCount, 0)
  assert.deepEqual(
    timeline.observations.map((o) => o.state),
    ['present', 'unknown', 'unknown'],
  )
  assert.deepEqual(
    timeline.events.map((e) => e.kind),
    ['unknownAfter', 'unknownAfter'],
  )
})

test('BD-07 regression (critical): target partition B sealed only at endpoints (unsealed+incomplete at v2) never invents deletion', () => {
  const S = { scope: 's', bundle: 'b', complete: true }
  const chain = [
    {
      ...S,
      version: '1',
      partitions: [
        { id: 'A', complete: true, sealed: false, items: [manualV1] },
        { id: 'B', complete: true, sealed: true, items: [] },
      ],
    },
    {
      ...S,
      version: '2',
      partitions: [
        { id: 'A', complete: true, sealed: false, items: [] },
        { id: 'B', complete: false, sealed: false, items: [] },
      ],
    },
    {
      ...S,
      version: '3',
      partitions: [
        { id: 'A', complete: true, sealed: false, items: [] },
        { id: 'B', complete: false, sealed: true, items: [] },
      ],
    },
  ]

  const summary = summarizeVersionChain(chain)
  const timeline = summary.items[0]
  assert.equal(timeline.finalStatus, 'unknown')
  assert.equal(timeline.observedRemovalCount, 0)
  assert.deepEqual(
    timeline.observations.map((o) => o.state),
    ['present', 'unknown', 'unknown'],
  )
})

test('BD-07 regression (critical): backward direction — item hidden in unreadable B before first sighting never invents added', () => {
  const S = { scope: 's', bundle: 'b', complete: true }
  const chain = [
    {
      ...S,
      version: '1',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [] },
        { id: 'B', complete: false, sealed: false, items: [] },
      ],
    },
    {
      ...S,
      version: '2',
      partitions: [
        { id: 'A', complete: false, sealed: false, items: [] },
        { id: 'B', complete: false, sealed: false, items: [] },
      ],
    },
    {
      ...S,
      version: '3',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [manualV1] },
        { id: 'B', complete: true, sealed: false, items: [] },
      ],
    },
  ]

  const summary = summarizeVersionChain(chain)
  const timeline = summary.items[0]
  assert.deepEqual(
    timeline.observations.map((o) => o.state),
    ['unknown', 'unknown', 'present'],
  )
  assert.deepEqual(
    timeline.events.map((e) => e.kind),
    ['unknownBefore'],
  )
})

test('BD-07 regression: legal move through unsealed intermediate snapshot succeeds; truly sealed path still throws boundary violation', () => {
  const S = { scope: 's', bundle: 'b', complete: true }
  const legalChain = [
    {
      ...S,
      version: '1',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [manualV1] },
        { id: 'B', complete: true, items: [] },
      ],
    },
    {
      ...S,
      version: '2',
      partitions: [
        { id: 'A', complete: true, sealed: false, items: [] },
        { id: 'B', complete: false, items: [] },
      ],
    },
    {
      ...S,
      version: '3',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [] },
        { id: 'B', complete: true, items: [manualV1] },
      ],
    },
  ]

  const summary = summarizeVersionChain(legalChain)
  const timeline = summary.items[0]
  assert.equal(timeline.observedRemovalCount, 0)
  assert.equal(timeline.accessRecoveryCount, 1)
  assert.deepEqual(timeline.events, [
    { kind: 'unknownAfter', version: '2', fromVersion: '1' },
    { kind: 'accessRecovered', version: '3', fromVersion: '2', lastSeenVersion: '1' },
    { kind: 'moved', version: '3', fromVersion: '1', fromPartition: 'A', toPartition: 'B' },
  ])

  // If A stays sealed at v2 as well, NO legal transition path exists from A to B
  const illegalChain = [
    legalChain[0],
    {
      ...S,
      version: '2',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [] },
        { id: 'B', complete: false, items: [] },
      ],
    },
    legalChain[2],
  ]
  assert.throws(() => summarizeVersionChain(illegalChain), {
    message: 'partition boundary violation',
  })

  // Staggered seals with no intermediate unsealed partition: A unsealed at v1->v2 while B sealed; A sealed at v2->v3 while B unsealed
  const staggeredIllegal = [
    {
      ...S,
      version: '1',
      partitions: [
        { id: 'A', complete: true, sealed: false, items: [manualV1] },
        { id: 'B', complete: true, sealed: true, items: [] },
      ],
    },
    {
      ...S,
      version: '2',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [] },
        { id: 'B', complete: true, sealed: true, items: [] },
      ],
    },
    {
      ...S,
      version: '3',
      partitions: [
        { id: 'A', complete: true, sealed: true, items: [] },
        { id: 'B', complete: true, sealed: false, items: [manualV1] },
      ],
    },
  ]
  assert.throws(() => summarizeVersionChain(staggeredIllegal), {
    message: 'partition boundary violation',
  })
})

test('BD-07 regression: omitting parentRevision (or revision) after a revisioned snapshot throws broken revision lineage', () => {
  const f = (version) => ({ scope: 's', bundle: 'b', version, complete: true, items: [] })

  assert.throws(
    () =>
      summarizeVersionChain([
        { ...f('1'), revision: 'r1', parentRevision: null },
        { ...f('2'), revision: 'r9' },
      ]),
    { message: 'broken revision lineage' },
  )

  assert.throws(
    () =>
      summarizeVersionChain([
        { ...f('1'), revision: 'r1', parentRevision: null },
        f('2'),
      ]),
    { message: 'broken revision lineage' },
  )
})

test('BD-07 regression: added after intermediate unknown includes lastAbsentVersion mirroring removed.lastSeenVersion', () => {
  const summary = summarizeVersionChain([
    { scope: 's', bundle: 'b', version: '1', complete: true, items: [] },
    { scope: 's', bundle: 'b', version: '2', complete: false, items: [] },
    { scope: 's', bundle: 'b', version: '3', complete: true, items: [manualV1] },
  ])
  assert.deepEqual(summary.items[0].events, [
    { kind: 'added', version: '3', fromVersion: '2', lastAbsentVersion: '1' },
  ])
})

test('BD-07 regression: summarizeVersionChain over 10,000 one-item partitions all removed completes without quadratic blowup', () => {
  const n = 10000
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
  const chain = [
    { scope: 'perf', bundle: 'b', version: '1', complete: true, partitions: beforeParts },
    { scope: 'perf', bundle: 'b', version: '2', complete: true, partitions: afterParts },
  ]

  const inputCounter = { inputReads: 0 }
  const wrappedChain = chain.map((snap) => instrumentManifest(snap, inputCounter))
  const { result: summary, counts } = countDeterministicOps(
    () => summarizeVersionChain(wrappedChain),
    { inputCounter },
  )

  assert.equal(summary.complete, true)
  assert.equal(summary.items.length, n)
  assert.equal(summary.items[0].finalStatus, 'removed')
  // Deterministic bound replacing load-sensitive wall-clock check (< 300 ms); see BD-14.
  assert.ok(
    counts.inputReads <= 30 * n,
    `expected O(n) caller property reads <= ${30 * n}, got ${counts.inputReads}`,
  )
  assert.ok(
    counts.totalOps <= 15 * n * Math.log2(n),
    `expected O(k * (p + n) + n log n) total ops <= ${Math.floor(15 * n * Math.log2(n))}, got ${counts.totalOps}`,
  )
  assert.ok(
    counts.blockExecs > 0 && counts.blockExecs <= 15 * n * Math.log2(n),
    `expected O(k * (p + n) + n log n) V8 block executions <= ${Math.floor(15 * n * Math.log2(n))}, got ${counts.blockExecs}`,
  )
  assert.ok(
    counts.allocatedBytes > 0 && counts.allocatedBytes <= 1536 * n * Math.log2(n),
    `expected O(k * (p + n) + n log n) V8 sampled allocated bytes <= ${Math.floor(1536 * n * Math.log2(n))}, got ${counts.allocatedBytes}`,
  )

  const scaling = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), [250, 500, 1000])
  assertNearLinearOpScaling(scaling, {
    maxDoubleRatio: 2.5,
    maxQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 15,
    maxBlocksPerNLogN: 15,
    label: 'summarizeVersionChain',
  })
})

test('BD-07 regression: a revision loop is rejected instead of being summarized as history', () => {
  const snap = (n, parentRevision, items = []) => ({
    scope: 's', bundle: 'b', version: `${n}`, revision: `r${n}`, parentRevision, complete: true, items,
  })
  const x = [{ id: 'x', label: 'X', content: 'c' }]
  const broken = { message: 'broken revision lineage' }
  assert.throws(() => summarizeVersionChain([snap(1, 'r2', x), snap(2, 'r1')]), broken)
  assert.throws(() => summarizeVersionChain([snap(1, 'r3', x), snap(2, 'r1'), snap(3, 'r2')]), broken)
  // The loop may also start after an unrevisioned snapshot.
  const { revision: _r, parentRevision: _p, ...plain } = snap(0, null, x)
  assert.throws(() => summarizeVersionChain([plain, snap(1, 'r2'), snap(2, 'r1')]), broken)
  // A first parent outside the chain is an ordinary partial history.
  assert.equal(summarizeVersionChain([snap(1, 'r0', x), snap(2, 'r1')]).items[0].observedRemovalCount, 1)
})
