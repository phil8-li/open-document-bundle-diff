import test from 'node:test'
import assert from 'node:assert/strict'
import {
  comparePartitions,
  importManifestJsonl,
  summarizeVersionChain,
} from '../index.js'

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(arr, rand) {
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

// Independent oracle for complete partitioned snapshots
function naiveCompletePartitionOracle(before, after) {
  const left = new Map()
  for (const p of before.partitions) {
    for (const item of p.items) left.set(item.id, { ...item, partition: p.id })
  }
  const right = new Map()
  for (const p of after.partitions) {
    for (const item of p.items) right.set(item.id, { ...item, partition: p.id })
  }
  const ids = [...new Set([...left.keys(), ...right.keys()])].sort()
  const changes = []
  for (const id of ids) {
    const l = left.get(id)
    const r = right.get(id)
    if (!l) changes.push({ id, kind: 'added', partition: r.partition })
    else if (!r) changes.push({ id, kind: 'removed', partition: l.partition })
    else {
      if (l.content !== r.content) changes.push({ id, kind: 'replaced', partition: r.partition })
      if (l.label !== r.label) changes.push({ id, kind: 'renamed', partition: r.partition })
      if (l.partition !== r.partition) {
        changes.push({ id, kind: 'moved', fromPartition: l.partition, toPartition: r.partition })
      }
    }
  }
  return changes
}

test('Property + oracle (BD-05): permutation invariance and soundness against hidden items in incomplete partitions', () => {
  const rand = mulberry32(202605)
  const partIds = ['p-alpha', 'p-beta', 'p-gamma']
  const itemPool = ['i-0', 'i-1', 'i-2', 'i-3', 'i-4', 'i-5']

  for (let trial = 0; trial < 50; trial += 1) {
    const allowCrossPartitionMoves = rand() > 0.35
    const beforeListingComplete = rand() > 0.15
    const afterListingComplete = rand() > 0.15

    const sealedFlags = new Map(partIds.map((pid) => [pid, rand() > 0.7]))
    const beforeCompleteFlags = new Map(partIds.map((pid) => [pid, rand() > 0.3]))
    const afterCompleteFlags = new Map(partIds.map((pid) => [pid, rand() > 0.3]))

    const beforeBuckets = new Map(partIds.map((pid) => [pid, []]))
    const afterBuckets = new Map(partIds.map((pid) => [pid, []]))

    for (const id of itemPool) {
      const inBefore = rand() > 0.35
      const inAfter = rand() > 0.35
      const pBefore = partIds[Math.floor(rand() * partIds.length)]
      let pAfter = pBefore
      if (allowCrossPartitionMoves && !sealedFlags.get(pBefore) && rand() > 0.5) {
        const unsealed = partIds.filter((pid) => !sealedFlags.get(pid))
        if (unsealed.length > 0) pAfter = unsealed[Math.floor(rand() * unsealed.length)]
      }
      if (inBefore) {
        beforeBuckets.get(pBefore).push({
          id,
          label: rand() > 0.5 ? 'L1' : 'L2',
          content: rand() > 0.5 ? 'C1' : 'C2',
        })
      }
      if (inAfter) {
        afterBuckets.get(pAfter).push({
          id,
          label: rand() > 0.5 ? 'L1' : 'L2',
          content: rand() > 0.5 ? 'C1' : 'C2',
        })
      }
    }

    const before = {
      scope: 'prop',
      bundle: 'b',
      version: '1',
      complete: beforeListingComplete,
      partitions: partIds.map((pid) => ({
        id: pid,
        complete: beforeCompleteFlags.get(pid),
        sealed: sealedFlags.get(pid),
        items: beforeBuckets.get(pid),
      })),
    }
    const after = {
      scope: 'prop',
      bundle: 'b',
      version: '2',
      complete: afterListingComplete,
      partitions: partIds.map((pid) => ({
        id: pid,
        complete: afterCompleteFlags.get(pid),
        sealed: sealedFlags.get(pid),
        items: afterBuckets.get(pid),
      })),
    }

    const res = comparePartitions(before, after, { allowCrossPartitionMoves })

    // 1. Permutation invariance
    const shuffledBefore = {
      ...before,
      partitions: shuffle(
        before.partitions.map((p) => ({ ...p, items: shuffle(p.items, rand) })),
        rand,
      ),
    }
    const shuffledAfter = {
      ...after,
      partitions: shuffle(
        after.partitions.map((p) => ({ ...p, items: shuffle(p.items, rand) })),
        rand,
      ),
    }
    assert.deepEqual(
      comparePartitions(shuffledBefore, shuffledAfter, { allowCrossPartitionMoves }),
      res,
    )

    // 2. Soundness oracle: if 'removed' is emitted, NO valid hidden placement in after's incomplete partitions is possible
    for (const change of res.changes) {
      if (change.kind === 'removed') {
        assert.equal(afterCompleteFlags.get(change.partition), true)
        if (allowCrossPartitionMoves && !sealedFlags.get(change.partition)) {
          assert.equal(afterListingComplete, true)
          for (const pid of partIds) {
            if (pid !== change.partition && !sealedFlags.get(pid)) {
              assert.equal(afterCompleteFlags.get(pid), true)
            }
          }
        }
      }
      if (change.kind === 'added') {
        assert.equal(beforeCompleteFlags.get(change.partition), true)
        if (allowCrossPartitionMoves && !sealedFlags.get(change.partition)) {
          assert.equal(beforeListingComplete, true)
          for (const pid of partIds) {
            if (pid !== change.partition && !sealedFlags.get(pid)) {
              assert.equal(beforeCompleteFlags.get(pid), true)
            }
          }
        }
      }
    }

    // 3. Complete-case exact match against naive oracle
    if (res.complete) {
      assert.deepEqual(res.changes, naiveCompletePartitionOracle(before, after))
    }
  }
})

test('Property + oracle (BD-06): row shuffling and random byte chunking always match canonical batch oracle', () => {
  const rand = mulberry32(202606)
  for (let trial = 0; trial < 40; trial += 1) {
    const partitioned = rand() > 0.5
    const pages = 1 + Math.floor(rand() * 4)
    const itemCount = Math.floor(rand() * 35)
    const partNames = ['p-1', 'p-2', 'p-3']

    const rawItems = []
    for (let i = 0; i < itemCount; i += 1) {
      rawItems.push({
        id: `id-${(i * 17 + trial) % 97}-${i}`,
        label: `Label-${i}-日本語`,
        content: `rev-${i % 5}`,
        partition: partNames[Math.floor(rand() * partNames.length)],
        pageIndex: i % pages,
      })
    }

    const header = {
      type: 'header',
      scope: 'prop-jsonl',
      bundle: 'b',
      version: `v${trial}`,
      revision: `r${trial}`,
      parentRevision: trial === 0 ? null : `r${trial - 1}`,
      partitioned,
      expectedPages: pages,
    }
    const pageCounts = new Array(pages).fill(0)
    for (const it of rawItems) pageCounts[it.pageIndex] += 1
    const pageRows = Array.from({ length: pages }, (_, p) => ({
      type: 'page',
      revision: header.revision,
      pageIndex: p,
      itemCount: pageCounts[p],
      complete: true,
    }))
    const partitionRows = partitioned
      ? partNames.map((pid) => ({
          type: 'partition',
          revision: header.revision,
          id: pid,
          complete: true,
        }))
      : []
    const itemRows = rawItems.map((it) => {
      const row = {
        type: 'item',
        revision: header.revision,
        pageIndex: it.pageIndex,
        id: it.id,
        label: it.label,
        content: it.content,
      }
      if (partitioned) row.partition = it.partition
      return row
    })
    const end = {
      type: 'end',
      revision: header.revision,
      complete: true,
      totalPages: pages,
      totalItems: itemCount,
    }

    const shuffledBody = shuffle([...pageRows, ...partitionRows, ...itemRows], rand)
    const text = [header, ...shuffledBody, end].map((r) => JSON.stringify(r)).join('\n') + '\n'
    const bytes = new TextEncoder().encode(text)

    // Random byte chunking
    const chunks = []
    let pos = 0
    while (pos < bytes.length) {
      const len = 1 + Math.floor(rand() * 23)
      chunks.push(bytes.subarray(pos, Math.min(bytes.length, pos + len)))
      pos += len
    }

    const imported = importManifestJsonl(chunks)

    // Independent oracle
    if (!partitioned) {
      const expectedItems = rawItems
        .map(({ id, label, content }) => ({ id, label, content }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      assert.deepEqual(imported, {
        scope: header.scope,
        bundle: header.bundle,
        version: header.version,
        revision: header.revision,
        parentRevision: header.parentRevision,
        complete: true,
        items: expectedItems,
      })
    } else {
      const expectedPartitions = partNames
        .slice()
        .sort()
        .map((pid) => ({
          id: pid,
          complete: true,
          items: rawItems
            .filter((it) => it.partition === pid)
            .map(({ id, label, content }) => ({ id, label, content }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        }))
      assert.deepEqual(imported, {
        scope: header.scope,
        bundle: header.bundle,
        version: header.version,
        revision: header.revision,
        parentRevision: header.parentRevision,
        complete: true,
        partitions: expectedPartitions,
      })
    }
  }
})

test('Property + oracle (BD-07): random version chains satisfy timeline soundness invariants', () => {
  const rand = mulberry32(202607)
  const itemPool = ['a', 'b', 'c', 'd']

  for (let trial = 0; trial < 60; trial += 1) {
    const chainLen = 2 + Math.floor(rand() * 5) // 2..6 snapshots
    const snapshots = []
    for (let s = 0; s < chainLen; s += 1) {
      const complete = rand() > 0.35
      const items = []
      for (const id of itemPool) {
        if (rand() > 0.45) {
          items.push({
            id,
            label: rand() > 0.5 ? 'L1' : 'L2',
            content: rand() > 0.5 ? 'C1' : 'C2',
          })
        }
      }
      snapshots.push({
        scope: 'prop-chain',
        bundle: 'b',
        version: `v${s + 1}`,
        complete,
        items: shuffle(items, rand),
      })
    }

    const summary = summarizeVersionChain(snapshots)
    assert.equal(summary.steps.length, chainLen - 1)
    assert.equal(summary.complete, snapshots.every((s) => s.complete))

    // Independent per-item invariant oracle
    for (const timeline of summary.items) {
      assert.equal(timeline.observations.length, chainLen)
      assert.equal(timeline.continuousPresence, timeline.observedRemovalCount === 0)

      // Check unknownVersions matches observations
      const expectedUnknowns = timeline.observations
        .filter((o) => o.state === 'unknown')
        .map((o) => o.version)
      assert.deepEqual(timeline.unknownVersions, expectedUnknowns)

      // No removed event may occur on an incomplete snapshot
      for (const ev of timeline.events) {
        const obs = timeline.observations.find((o) => o.version === ev.version)
        if (ev.kind === 'removed') {
          assert.equal(obs.state, 'absent')
        }
        if (ev.kind === 'accessRecovered') {
          assert.equal(obs.state, 'present')
        }
      }

      // Every reappeared must be preceded by at least one removed
      let removalsSoFar = 0
      for (const ev of timeline.events) {
        if (ev.kind === 'removed') removalsSoFar += 1
        if (ev.kind === 'reappeared') {
          assert.ok(removalsSoFar > 0, 'reappeared without prior observed removal')
        }
      }

      // If no snapshot had state === 'absent' between firstSeen and lastSeen, observedRemovalCount must be 0
      const firstIdx = timeline.observations.findIndex((o) => o.version === timeline.firstSeenVersion)
      const lastIdx = timeline.observations.findIndex((o) => o.version === timeline.lastSeenVersion)
      const anyAbsentAfterFirst = timeline.observations
        .slice(firstIdx + 1)
        .some((o) => o.state === 'absent')
      assert.equal(timeline.observedRemovalCount > 0, anyAbsentAfterFirst)
      assert.ok(firstIdx <= lastIdx)
    }

    // Order-independence across snapshots
    const shuffledSnapshots = snapshots.map((s) => ({ ...s, items: shuffle(s.items, rand) }))
    assert.deepEqual(summarizeVersionChain(shuffledSnapshots), summary)
  }
})

test('Property + ground-truth oracle (BD-07 partitioned): per-snapshot sealed/complete/listing fuzz never invents removal or addition while item truly exists', () => {
  const rand = mulberry32(20260799)
  const partIds = ['P0', 'P1', 'P2', 'P3']
  const itemIds = ['x0', 'x1', 'x2']

  const isSealedAcross = (pid, snapA, snapB) => {
    const a = snapA.get(pid)
    const b = snapB.get(pid)
    if (a && b) return a.sealed && b.sealed
    if (a) return a.sealed
    if (b) return b.sealed
    return false
  }

  let verifiedAbsentClaims = 0
  let verifiedRemovedClaims = 0
  let verifiedAddedClaims = 0

  for (let trial = 0; trial < 1500; trial += 1) {
    const k = 3 + Math.floor(rand() * 4) // 3..6 snapshots
    const allowCrossPartitionMoves = rand() > 0.25

    // Per-snapshot listing completeness and per-partition metadata (complete, sealed, listed)
    const listingCompletes = []
    const partMetaBySnap = []
    for (let j = 0; j < k; j += 1) {
      const listingComplete = rand() > 0.2
      listingCompletes.push(listingComplete)
      const meta = new Map()
      for (const pid of partIds) {
        // When listingComplete is false, a partition may be omitted from the listing
        if (!listingComplete && rand() < 0.25) continue
        meta.set(pid, {
          complete: rand() > 0.4,
          sealed: rand() > 0.55,
        })
      }
      partMetaBySnap.push(meta)
    }

    // Generate ground-truth trajectories that obey transition boundary rules
    // (an item never crosses a sealed boundary across an adjacent step, and under the model never deletes+recreates in another partition)
    const truth = new Map()
    const observedBuckets = Array.from({ length: k }, () => new Map(partIds.map((p) => [p, []])))

    for (const id of itemIds) {
      const traj = new Array(k).fill(null) // null = truly absent, string = true partition ID
      // Choose an initial state (absent or in a partition)
      let currentPart = rand() > 0.35 ? partIds[Math.floor(rand() * partIds.length)] : null
      let lastPart = currentPart

      for (let j = 0; j < k; j += 1) {
        if (j > 0) {
          if (currentPart !== null) {
            const action = rand()
            if (action < 0.2) {
              // Truly deleted
              currentPart = null
            } else if (action < 0.65 && allowCrossPartitionMoves) {
              // Legal move to any partition unsealed across (j-1, j), if currentPart is also unsealed across (j-1, j)
              if (!isSealedAcross(currentPart, partMetaBySnap[j - 1], partMetaBySnap[j])) {
                const candidates = partIds.filter(
                  (pid) => !isSealedAcross(pid, partMetaBySnap[j - 1], partMetaBySnap[j]),
                )
                if (candidates.length > 0) {
                  currentPart = candidates[Math.floor(rand() * candidates.length)]
                  lastPart = currentPart
                }
              }
            }
          } else if (rand() < 0.35) {
            // Born (if never existed) or re-created in its last partition (model assumption: stable ID stays in partition trajectory)
            if (lastPart === null) {
              currentPart = partIds[Math.floor(rand() * partIds.length)]
              lastPart = currentPart
            } else {
              currentPart = lastPart
            }
          }
        }

        traj[j] = currentPart

        // Observe item at snapshot j:
        // - If partition is listed & complete: MUST be observed
        // - If partition is listed & incomplete: observed with 30% probability, else hidden
        // - If partition is unlisted (when listingComplete === false): hidden
        if (currentPart !== null) {
          const meta = partMetaBySnap[j].get(currentPart)
          if (meta && (meta.complete || rand() < 0.3)) {
            observedBuckets[j].get(currentPart).push({
              id,
              label: 'Doc.pdf',
              content: 'rev-1',
            })
          }
        }
      }

      truth.set(id, traj)
    }

    const snapshots = []
    for (let j = 0; j < k; j += 1) {
      const partitions = []
      for (const [pid, meta] of partMetaBySnap[j]) {
        partitions.push({
          id: pid,
          complete: meta.complete,
          sealed: meta.sealed,
          items: observedBuckets[j].get(pid),
        })
      }
      snapshots.push({
        scope: 'fuzz-part-chain',
        bundle: 'b',
        version: `v${j + 1}`,
        complete: listingCompletes[j],
        partitions,
      })
    }

    // Legal ground-truth trajectories must NEVER throw partition boundary violation
    const summary = summarizeVersionChain(snapshots, { allowCrossPartitionMoves })

    for (const timeline of summary.items) {
      const traj = truth.get(timeline.id)
      for (let j = 0; j < k; j += 1) {
        const obs = timeline.observations[j]
        if (obs.state === 'absent') {
          verifiedAbsentClaims += 1
          assert.equal(
            traj[j],
            null,
            `trial ${trial} item ${timeline.id} snap ${j}: claimed absent while truly in ${traj[j]}`,
          )
        }
      }

      for (const ev of timeline.events) {
        const idx = Number(ev.version.slice(1)) - 1
        if (ev.kind === 'removed') {
          verifiedRemovedClaims += 1
          assert.equal(
            traj[idx],
            null,
            `trial ${trial} item ${timeline.id} snap ${idx}: claimed removed while truly in ${traj[idx]}`,
          )
        }
        if (ev.kind === 'added') {
          verifiedAddedClaims += 1
          // Must have been truly absent at least once before idx (specifically at lastAbsentVersion or fromVersion)
          const refVer = ev.lastAbsentVersion ?? ev.fromVersion
          const refIdx = Number(refVer.slice(1)) - 1
          assert.equal(
            traj[refIdx],
            null,
            `trial ${trial} item ${timeline.id}: claimed added after v${refIdx + 1} while truly in ${traj[refIdx]}`,
          )
        }
      }
    }
  }

  // Ensure the fuzz test actually exercised non-trivial numbers of claims
  assert.ok(verifiedAbsentClaims > 200, `expected >200 absent claims, got ${verifiedAbsentClaims}`)
  assert.ok(verifiedRemovedClaims > 50, `expected >50 removed claims, got ${verifiedRemovedClaims}`)
  assert.ok(verifiedAddedClaims > 50, `expected >50 added claims, got ${verifiedAddedClaims}`)
})
