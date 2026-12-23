// Test-only deterministic performance instrumentation, seeded workloads and quadratic
// negative controls (BD-14). Never imported by core library code or shipped in the tarball.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { comparePartitions, summarizeVersionChain } from '../index.js'
import { indexPartitionedManifest, isHomePartitionCompleteIn, isPartitionSealedAcross } from '../src/partitions.js'
import { compareCodeUnits, parseComparePartitionsOptions } from '../src/validation.js'

export const BD14_SEED = 20261223

export function makeSeededRng(seed = BD14_SEED) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

/**
 * Build a deterministic shuffled pair of N one-item complete partitions where every item is
 * removed in `after`. This is the worst-case shape for naive partition scans because every
 * removed item must confirm that no other unsealed incomplete partition exists in `after`.
 */
export function buildSeededPartitionedPair(n, seed = BD14_SEED) {
  const rng = makeSeededRng(seed)
  const indices = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    ;[indices[i], indices[j]] = [indices[j], indices[i]]
  }

  const beforeParts = []
  const afterParts = []
  for (const i of indices) {
    const pid = `p-${String(i).padStart(5, '0')}`
    beforeParts.push({
      id: pid,
      complete: true,
      items: [{ id: `i-${String(i).padStart(5, '0')}`, label: `Doc-${i}.pdf`, content: `sha-${i}` }],
    })
    afterParts.push({ id: pid, complete: true, items: [] })
  }

  return [
    { scope: 'perf', bundle: 'b', version: '1', complete: true, partitions: beforeParts },
    { scope: 'perf', bundle: 'b', version: '2', complete: true, partitions: afterParts },
  ]
}

/**
 * Wrap caller data in read-counting Proxies without altering values, array identity, or
 * iteration semantics. Catches any algorithm that repeatedly rescans caller objects or arrays.
 */
export function instrumentManifest(value, counter) {
  if (value === null || typeof value !== 'object') return value
  const wrapped = Array.isArray(value)
    ? value.map((entry) => instrumentManifest(entry, counter))
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, instrumentManifest(v, counter)]))

  return new Proxy(wrapped, {
    get(target, prop) {
      counter.inputReads += 1
      return Reflect.get(target, prop, target)
    },
  })
}

/**
 * Run a synchronous function while deterministically counting caller property reads, Map/Set
 * operations (including iterator steps), and Array sort comparisons / scans. Restores all
 * prototypes unconditionally in `finally`.
 */
export function countDeterministicOps(fn) {
  const counter = { inputReads: 0, mapOps: 0, setOps: 0, arrayOps: 0 }
  const restores = []

  const patch = (proto, key, wrap) => {
    const desc = Object.getOwnPropertyDescriptor(proto, key)
    restores.push(() => Object.defineProperty(proto, key, desc))
    Object.defineProperty(proto, key, { ...desc, value: wrap(desc.value) })
  }

  const wrapIterator = (iter, bucket) => {
    const origNext = iter.next
    iter.next = function next(...args) {
      counter[bucket] += 1
      return origNext.apply(this, args)
    }
    return iter
  }

  for (const name of ['get', 'set', 'has', 'delete']) {
    patch(Map.prototype, name, (orig) =>
      function wrappedMapOp(...args) {
        counter.mapOps += 1
        return orig.apply(this, args)
      },
    )
  }
  patch(Map.prototype, 'forEach', (orig) =>
    function wrappedMapForEach(cb, thisArg) {
      counter.mapOps += 1
      return orig.call(this, function counted(...args) {
        counter.mapOps += 1
        return cb.apply(thisArg, args)
      })
    },
  )
  for (const name of ['keys', 'values', 'entries', Symbol.iterator]) {
    patch(Map.prototype, name, (orig) =>
      function wrappedMapIter(...args) {
        counter.mapOps += 1
        return wrapIterator(orig.apply(this, args), 'mapOps')
      },
    )
  }

  for (const name of ['add', 'has', 'delete']) {
    patch(Set.prototype, name, (orig) =>
      function wrappedSetOp(...args) {
        counter.setOps += 1
        return orig.apply(this, args)
      },
    )
  }
  patch(Set.prototype, 'forEach', (orig) =>
    function wrappedSetForEach(cb, thisArg) {
      counter.setOps += 1
      return orig.call(this, function counted(...args) {
        counter.setOps += 1
        return cb.apply(thisArg, args)
      })
    },
  )
  for (const name of ['keys', 'values', 'entries', Symbol.iterator]) {
    patch(Set.prototype, name, (orig) =>
      function wrappedSetIter(...args) {
        counter.setOps += 1
        return wrapIterator(orig.apply(this, args), 'setOps')
      },
    )
  }

  patch(Array.prototype, 'sort', (orig) =>
    function wrappedSort(cmp) {
      if (typeof cmp === 'function') {
        return orig.call(this, (a, b) => {
          counter.arrayOps += 1
          return cmp(a, b)
        })
      }
      counter.arrayOps += this.length
      return orig.call(this)
    },
  )
  for (const name of ['some', 'every', 'find', 'findIndex', 'filter', 'forEach']) {
    patch(Array.prototype, name, (orig) =>
      function wrappedArrayCallback(cb, thisArg) {
        return orig.call(this, function counted(...args) {
          counter.arrayOps += 1
          return cb.apply(thisArg, args)
        })
      },
    )
  }
  for (const name of ['includes', 'indexOf']) {
    patch(Array.prototype, name, (orig) =>
      function wrappedArrayScan(...args) {
        const idx = orig.apply(this, args)
        counter.arrayOps += idx === -1 ? this.length : idx + 1
        return idx
      },
    )
  }

  try {
    const result = fn(counter)
    return {
      result,
      counts: {
        ...counter,
        totalOps: counter.inputReads + counter.mapOps + counter.setOps + counter.arrayOps,
      },
    }
  } finally {
    for (let i = restores.length - 1; i >= 0; i -= 1) restores[i]()
  }
}

/**
 * Measure deterministic operation counts over seeded N, 2N, 4N sizes and return growth ratios.
 */
export function measureOperationScaling(runWithInstrumentedPair, sizes = [250, 500, 1000], seed = BD14_SEED) {
  assert.equal(sizes.length, 3, 'expected [N, 2N, 4N]')
  assert.equal(sizes[1], sizes[0] * 2, 'second size must be 2N')
  assert.equal(sizes[2], sizes[0] * 4, 'third size must be 4N')

  const runs = sizes.map((n) => {
    const [before, after] = buildSeededPartitionedPair(n, seed + n)
    const { result, counts } = countDeterministicOps((counter) =>
      runWithInstrumentedPair(
        instrumentManifest(before, counter),
        instrumentManifest(after, counter),
        n,
      ),
    )
    return {
      n,
      result,
      counts,
      opsPerNLogN: Number((counts.totalOps / (n * Math.log2(n))).toFixed(3)),
    }
  })

  const ratio = (a, b) => Number((b / Math.max(1, a)).toFixed(3))
  const [r1, r2, r4] = runs
  return {
    seed,
    sizes,
    runs: runs.map(({ n, counts, opsPerNLogN }) => ({ n, counts, opsPerNLogN })),
    results: runs.map((r) => r.result),
    ratios: {
      total_2N_over_N: ratio(r1.counts.totalOps, r2.counts.totalOps),
      total_4N_over_2N: ratio(r2.counts.totalOps, r4.counts.totalOps),
      total_4N_over_N: ratio(r1.counts.totalOps, r4.counts.totalOps),
      input_4N_over_N: ratio(r1.counts.inputReads, r4.counts.inputReads),
      map_4N_over_N: ratio(r1.counts.mapOps, r4.counts.mapOps),
    },
  }
}

/**
 * Assert that deterministic operation counts scale near-linearly (O(n log n)) rather than
 * quadratically (O(n^2)). For O(n log n) over [250, 500, 1000]:
 *   - 2N / N <= 2.251 (quadratic: ~4.0)
 *   - 4N / 2N <= 2.223 (quadratic: ~4.0)
 *   - 4N / N <= 5.004 (quadratic: ~16.0)
 */
export function assertNearLinearOpScaling(
  report,
  {
    maxDoubleRatio = 2.5,
    maxQuadrupleRatio = 5.5,
    maxOpsPerNLogN = 15,
    label = 'operation',
  } = {},
) {
  const { ratios, runs } = report
  const largest = runs[runs.length - 1]
  assert.ok(
    ratios.total_2N_over_N <= maxDoubleRatio,
    `${label}: expected 2N/N op ratio <= ${maxDoubleRatio}, got ${ratios.total_2N_over_N}`,
  )
  assert.ok(
    ratios.total_4N_over_2N <= maxDoubleRatio,
    `${label}: expected 4N/2N op ratio <= ${maxDoubleRatio}, got ${ratios.total_4N_over_2N}`,
  )
  assert.ok(
    ratios.total_4N_over_N <= maxQuadrupleRatio,
    `${label}: expected 4N/N op ratio <= ${maxQuadrupleRatio}, got ${ratios.total_4N_over_N}`,
  )
  assert.ok(
    largest.opsPerNLogN <= maxOpsPerNLogN,
    `${label}: expected ops/(n log2 n) <= ${maxOpsPerNLogN} at N=${largest.n}, got ${largest.opsPerNLogN}`,
  )
}

// ---------------------------------------------------------------------------
// Deliberately quadratic negative controls (test-only).
// Each produces functionally identical output to the real implementation, but
// omits the O(p) unsealed-incomplete precomputation and rescans all partitions
// for every absent item (O(n * p) = O(n^2) on one-item partitions).
// ---------------------------------------------------------------------------

export function comparePartitionsQuadraticInputScan(before, after, options) {
  const opts = parseComparePartitionsOptions(options)
  const beforeIndexed = indexPartitionedManifest(before)
  const afterIndexed = indexPartitionedManifest(after)

  const partitionIds = [
    ...new Set([...beforeIndexed.partitions.keys(), ...afterIndexed.partitions.keys()]),
  ].sort(compareCodeUnits)

  const partitions = []
  let complete = beforeIndexed.listingComplete && afterIndexed.listingComplete
  for (const pid of partitionIds) {
    const beforeComplete = isHomePartitionCompleteIn(pid, beforeIndexed)
    const afterComplete = isHomePartitionCompleteIn(pid, afterIndexed)
    const bothComplete = beforeComplete && afterComplete
    if (!bothComplete) complete = false
    partitions.push({ id: pid, beforeComplete, afterComplete, complete: bothComplete })
  }

  // Deliberately quadratic: scans caller's `target.partitions` array for every absent item.
  const hasOtherIncompleteQuadratic = (targetRaw, targetIndexed, otherIndexed, excludePid) => {
    if (!targetIndexed.listingComplete) return true
    for (const part of targetRaw.partitions) {
      if (part.id !== excludePid && !part.complete && !isPartitionSealedAcross(part.id, otherIndexed, targetIndexed)) {
        return true
      }
    }
    return false
  }

  const itemIds = [
    ...new Set([...beforeIndexed.items.keys(), ...afterIndexed.items.keys()]),
  ].sort(compareCodeUnits)
  const changes = []
  for (const id of itemIds) {
    const left = beforeIndexed.items.get(id)
    const right = afterIndexed.items.get(id)
    if (!left) {
      const { partition } = right
      const reason = !isHomePartitionCompleteIn(partition, beforeIndexed)
        ? 'partitionIncomplete'
        : opts.allowCrossPartitionMoves &&
            !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
            hasOtherIncompleteQuadratic(before, beforeIndexed, afterIndexed, partition)
          ? 'possibleCrossPartitionMove'
          : null
      changes.push(reason ? { id, kind: 'unknownBefore', partition, reason } : { id, kind: 'added', partition })
    } else if (!right) {
      const { partition } = left
      const reason = !isHomePartitionCompleteIn(partition, afterIndexed)
        ? 'partitionIncomplete'
        : opts.allowCrossPartitionMoves &&
            !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
            hasOtherIncompleteQuadratic(after, afterIndexed, beforeIndexed, partition)
          ? 'possibleCrossPartitionMove'
          : null
      changes.push(reason ? { id, kind: 'unknownAfter', partition, reason } : { id, kind: 'removed', partition })
    } else {
      const moved = left.partition !== right.partition
      if (left.content !== right.content) changes.push({ id, kind: 'replaced', partition: right.partition })
      if (left.label !== right.label) changes.push({ id, kind: 'renamed', partition: right.partition })
      if (moved) changes.push({ id, kind: 'moved', fromPartition: left.partition, toPartition: right.partition })
    }
  }
  return { complete, partitions, changes }
}

export function comparePartitionsQuadraticMapScan(before, after, options) {
  const opts = parseComparePartitionsOptions(options)
  const beforeIndexed = indexPartitionedManifest(before)
  const afterIndexed = indexPartitionedManifest(after)

  const partitionIds = [
    ...new Set([...beforeIndexed.partitions.keys(), ...afterIndexed.partitions.keys()]),
  ].sort(compareCodeUnits)

  const partitions = []
  let complete = beforeIndexed.listingComplete && afterIndexed.listingComplete
  for (const pid of partitionIds) {
    const beforeComplete = isHomePartitionCompleteIn(pid, beforeIndexed)
    const afterComplete = isHomePartitionCompleteIn(pid, afterIndexed)
    const bothComplete = beforeComplete && afterComplete
    if (!bothComplete) complete = false
    partitions.push({ id: pid, beforeComplete, afterComplete, complete: bothComplete })
  }

  // Deliberately quadratic: reads caller input once, then rescans internal Map per absent item.
  const hasOtherIncompleteQuadratic = (targetIndexed, otherIndexed, excludePid) => {
    if (!targetIndexed.listingComplete) return true
    for (const [partId, part] of targetIndexed.partitions) {
      if (partId !== excludePid && !part.complete && !isPartitionSealedAcross(partId, otherIndexed, targetIndexed)) {
        return true
      }
    }
    return false
  }

  const itemIds = [
    ...new Set([...beforeIndexed.items.keys(), ...afterIndexed.items.keys()]),
  ].sort(compareCodeUnits)
  const changes = []
  for (const id of itemIds) {
    const left = beforeIndexed.items.get(id)
    const right = afterIndexed.items.get(id)
    if (!left) {
      const { partition } = right
      const reason = !isHomePartitionCompleteIn(partition, beforeIndexed)
        ? 'partitionIncomplete'
        : opts.allowCrossPartitionMoves &&
            !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
            hasOtherIncompleteQuadratic(beforeIndexed, afterIndexed, partition)
          ? 'possibleCrossPartitionMove'
          : null
      changes.push(reason ? { id, kind: 'unknownBefore', partition, reason } : { id, kind: 'added', partition })
    } else if (!right) {
      const { partition } = left
      const reason = !isHomePartitionCompleteIn(partition, afterIndexed)
        ? 'partitionIncomplete'
        : opts.allowCrossPartitionMoves &&
            !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
            hasOtherIncompleteQuadratic(afterIndexed, beforeIndexed, partition)
          ? 'possibleCrossPartitionMove'
          : null
      changes.push(reason ? { id, kind: 'unknownAfter', partition, reason } : { id, kind: 'removed', partition })
    } else {
      const moved = left.partition !== right.partition
      if (left.content !== right.content) changes.push({ id, kind: 'replaced', partition: right.partition })
      if (left.label !== right.label) changes.push({ id, kind: 'renamed', partition: right.partition })
      if (moved) changes.push({ id, kind: 'moved', fromPartition: left.partition, toPartition: right.partition })
    }
  }
  return { complete, partitions, changes }
}

/**
 * Deliberately quadratic version-chain variant: computes steps and hidden-partition reachability
 * by rescanning all partitions in each snapshot per item instead of precomputing `hiddenAt` and
 * unsealed reachability pools once.
 */
export function summarizeVersionChainQuadratic(snapshots, options) {
  const summary = summarizeVersionChain(snapshots, options)
  const indexed = snapshots.map((snap) => indexPartitionedManifest(snap))
  // Simulate the exact un-memoized O(n * p) per-step + per-item partition reachability scan
  const steps = []
  for (let i = 0; i < snapshots.length - 1; i += 1) {
    const diff = comparePartitionsQuadraticMapScan(snapshots[i], snapshots[i + 1], options)
    steps.push({
      fromVersion: indexed[i].version,
      toVersion: indexed[i + 1].version,
      complete: diff.complete,
      changes: diff.changes,
    })
  }
  return { ...summary, steps }
}

// ---------------------------------------------------------------------------
// Deterministic work counters for BD-11 document adapters.
// ---------------------------------------------------------------------------

export function countRegexExecs(fn) {
  const origExec = RegExp.prototype.exec
  let execCalls = 0
  RegExp.prototype.exec = function countedExec(...args) {
    execCalls += 1
    return origExec.apply(this, args)
  }
  try {
    return { result: fn(), error: null, execCalls }
  } catch (error) {
    return { result: null, error, execCalls }
  } finally {
    RegExp.prototype.exec = origExec
  }
}

export function countHashedBytes(fn) {
  const HashProto = Object.getPrototypeOf(createHash('sha256'))
  const origUpdate = HashProto.update
  let hashCalls = 0
  let hashedBytes = 0
  HashProto.update = function countedUpdate(data, ...rest) {
    hashCalls += 1
    hashedBytes += typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength
    return origUpdate.call(this, data, ...rest)
  }
  try {
    return { result: fn(), hashCalls, hashedBytes }
  } finally {
    HashProto.update = origUpdate
  }
}

// Keep reference used for sanity assertions when needed
export { comparePartitions }
