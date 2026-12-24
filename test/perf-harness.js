// Test-only performance instrumentation (BD-14).
// Measures three signals inside `npm test`:
//   1. Exact API operation counts: caller Proxy reads, Map/Set ops and iterators, Array
//      callbacks/scans/copies/shifts/iterators (`values`, `entries`, `keys`, spread), and Object
//      enumeration/copy ops (`keys`, `values`, `entries`, `assign`, `fromEntries`,
//      `getOwnPropertyNames`).
//   2. V8 precise bytecode block execution counts (`Profiler.startPreciseCoverage`) across
//      repository scripts outside this harness, catching plain JS `for`/`while` loops.
//   3. V8 sampled allocated bytes (`HeapProfiler.startSampling`, including GC-collected objects),
//      catching native allocating work that bypasses patched JS APIs (such as `{ ...obj }` spread
//      accumulators, `JSON.stringify`, or native collection copies).
// Non-allocating C++ work inside O(n) JS blocks (for example scanning a string with
// `String.prototype.includes`) is not counted here and is covered by the serial CPU/wall-time
// performance job (`scripts/bench-perf.mjs`).
// Never imported by core library code or shipped in the tarball.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Session } from 'node:inspector'
import { comparePartitions } from '../index.js'
import {
  assertPositiveSafeInt,
  assertValidScalingSizes,
  BD14_SEED,
  buildSeededPartitionedPair,
  makeSeededRng,
} from './perf-workload.js'

export {
  assertPositiveSafeInt,
  assertValidScalingSizes,
  BD14_SEED,
  buildSeededPartitionedPair,
  makeSeededRng,
}

export {
  comparePartitionsQuadraticForOf,
  comparePartitionsQuadraticIndexedLoop,
  comparePartitionsQuadraticInputScan,
  comparePartitionsQuadraticMapIncludes,
  comparePartitionsQuadraticMapScan,
  comparePartitionsQuadraticObjectAssign,
  comparePartitionsQuadraticObjectKeys,
  comparePartitionsQuadraticObjectSpread,
  comparePartitionsQuadraticObjectValues,
  comparePartitionsQuadraticReduce,
  comparePartitionsQuadraticSpreadAccumulator,
  comparePartitionsQuadraticValuesSpread,
  extractXlsxQuadraticSharedStrings,
  summarizeVersionChainQuadraticConcatAccumulator,
  summarizeVersionChainQuadraticReachability,
} from './perf-controls.js'

const REPO_ROOT_URL = new URL('../', import.meta.url).href
const HARNESS_URL = new URL('./perf-harness.js', import.meta.url).href

// Keep one persistent V8 precise coverage session active from module load before any test
// executes. Stopping coverage mid-process allows V8 to compile functions without block counters,
// which would blind subsequent blockExecs measurements. An in-process inspector Session does not
// ref the event loop, so Node exits cleanly when tests finish.
const coverageSession = new Session()
coverageSession.connect()

function postInspectorSync(method, params) {
  let error = null
  let response = null
  coverageSession.post(method, params, (err, res) => {
    error = err
    response = res
  })
  if (error) throw error
  return response
}

postInspectorSync('Profiler.enable')
postInspectorSync('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
postInspectorSync('HeapProfiler.enable')

const HEAP_SAMPLING_INTERVAL = 1024

function sumProfileSelfSize(node) {
  let total = node.selfSize || 0
  const children = node.children
  if (children) {
    for (let i = 0; i < children.length; i += 1) {
      total += sumProfileSelfSize(children[i])
    }
  }
  return total
}

function sumRepoBlockExecs(coverageResult) {
  let total = 0
  for (let i = 0; i < coverageResult.length; i += 1) {
    const script = coverageResult[i]
    if (!script.url || !script.url.startsWith(REPO_ROOT_URL) || script.url === HARNESS_URL) continue
    const fns = script.functions
    for (let j = 0; j < fns.length; j += 1) {
      const ranges = fns[j].ranges
      // Start at k = 1 to sum only inner bytecode basic-block counters and skip
      // ranges[0] (the function-entry invocation count). V8 stops reporting ranges[0]
      // once a small helper is inlined and resumes reporting it on deopt, whereas inner
      // basic-block counters remain exact across cold, warm, and inlined runs.
      for (let k = 1; k < ranges.length; k += 1) {
        total += ranges[k].count
      }
    }
  }
  return total
}

/**
 * Wrap caller data in read-counting Proxies without altering values, array identity, or
 * iteration semantics. Catches any algorithm that repeatedly rescans caller objects or arrays.
 */
export function instrumentManifest(value, counter) {
  if (value === null || typeof value !== 'object') return value
  let wrapped
  if (Array.isArray(value)) {
    wrapped = new Array(value.length)
    for (let i = 0; i < value.length; i += 1) {
      wrapped[i] = instrumentManifest(value[i], counter)
    }
  } else {
    const keys = Object.keys(value)
    wrapped = {}
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i]
      wrapped[k] = instrumentManifest(value[k], counter)
    }
  }

  return new Proxy(wrapped, {
    get(target, prop) {
      counter.inputReads += 1
      return Reflect.get(target, prop, target)
    },
  })
}

/**
 * Run a synchronous function while counting:
 *   1. Exact API work: caller Proxy property reads (`inputReads`), Map/Set operations and
 *      iterator steps (`mapOps`, `setOps`), Array sort comparisons, callbacks (including
 *      `map`/`flatMap`/`reduce`/`reduceRight`/`some`/`every`/`find`/`filter`/`forEach`),
 *      linear scans (`includes`/`indexOf`/`lastIndexOf`), native element copies and shifts
 *      (`concat`/`slice`/`splice`/`flat`/`join`/`fill`/`copyWithin`/`reverse`/`toReversed`/
 *      `toSorted`/`toSpliced`/`unshift`/`shift`/`Array.from`), Array iterator steps
 *      (`values`/`entries`/`keys`/`Symbol.iterator` via `for...of` or spread), and Object
 *      enumeration/copy operations (`keys`/`values`/`entries`/`assign`/`fromEntries`/
 *      `getOwnPropertyNames`, counted in `objectOps`).
 *   2. V8 precise bytecode block execution counts (`blockExecs`) across all repository scripts
 *      outside `test/perf-harness.js`, catching plain indexed `for` / `while` loops that touch
 *      no patched APIs.
 *   3. V8 sampled allocated bytes (`allocatedBytes`) via `HeapProfiler.startSampling`
 *      (samplingInterval 1024, including minor and major GC-collected objects), catching native
 *      allocating work such as `{ ...obj }` spread accumulators, `JSON.stringify`, or collection
 *      copies that do not go through patched JS methods.
 * Non-allocating C++ scans inside O(n) JS blocks (such as `String.prototype.includes` on a
 * growing string) are not caught here and are covered by `scripts/bench-perf.mjs`.
 * Restores all prototypes and stops heap sampling unconditionally in `finally`.
 */
export function countDeterministicOps(fn, { inputCounter = null } = {}) {
  const counter = { inputReads: 0, mapOps: 0, setOps: 0, arrayOps: 0, objectOps: 0 }
  if (inputCounter) inputCounter.inputReads = 0
  const restores = []
  let active = false

  const origObjectKeys = Object.keys
  const origGetOwnPropertySymbols = Object.getOwnPropertySymbols
  const origPropertyIsEnumerable = Object.prototype.propertyIsEnumerable

  const patch = (target, key, wrap) => {
    const desc = Object.getOwnPropertyDescriptor(target, key)
    if (!desc) return
    restores.push(() => Object.defineProperty(target, key, desc))
    Object.defineProperty(target, key, { ...desc, value: wrap(desc.value) })
  }

  const wrapIterator = (iter, bucket) => {
    const origNext = iter.next
    iter.next = function next() {
      if (active) counter[bucket] += 1
      return origNext.apply(this, arguments)
    }
    return iter
  }

  const mapSimple = ['get', 'set', 'has', 'delete']
  for (let i = 0; i < mapSimple.length; i += 1) {
    patch(Map.prototype, mapSimple[i], (orig) =>
      function wrappedMapOp() {
        if (active) counter.mapOps += 1
        return orig.apply(this, arguments)
      },
    )
  }
  patch(Map.prototype, 'forEach', (orig) =>
    function wrappedMapForEach(cb, thisArg) {
      if (!active) return orig.apply(this, arguments)
      counter.mapOps += 1
      return orig.call(this, function counted(v, k, m) {
        if (active) counter.mapOps += 1
        return cb.call(thisArg, v, k, m)
      })
    },
  )
  const mapIters = ['keys', 'values', 'entries', Symbol.iterator]
  for (let i = 0; i < mapIters.length; i += 1) {
    patch(Map.prototype, mapIters[i], (orig) =>
      function wrappedMapIter() {
        const iter = orig.apply(this, arguments)
        if (!active) return iter
        counter.mapOps += 1
        return wrapIterator(iter, 'mapOps')
      },
    )
  }

  const setSimple = ['add', 'has', 'delete']
  for (let i = 0; i < setSimple.length; i += 1) {
    patch(Set.prototype, setSimple[i], (orig) =>
      function wrappedSetOp() {
        if (active) counter.setOps += 1
        return orig.apply(this, arguments)
      },
    )
  }
  patch(Set.prototype, 'forEach', (orig) =>
    function wrappedSetForEach(cb, thisArg) {
      if (!active) return orig.apply(this, arguments)
      counter.setOps += 1
      return orig.call(this, function counted(v, v2, s) {
        if (active) counter.setOps += 1
        return cb.call(thisArg, v, v2, s)
      })
    },
  )
  const setIters = ['keys', 'values', 'entries', Symbol.iterator]
  for (let i = 0; i < setIters.length; i += 1) {
    patch(Set.prototype, setIters[i], (orig) =>
      function wrappedSetIter() {
        const iter = orig.apply(this, arguments)
        if (!active) return iter
        counter.setOps += 1
        return wrapIterator(iter, 'setOps')
      },
    )
  }

  patch(Array.prototype, 'sort', (orig) =>
    function wrappedSort(cmp) {
      if (!active) return orig.apply(this, arguments)
      if (typeof cmp === 'function') {
        return orig.call(this, (a, b) => {
          if (active) counter.arrayOps += 1
          return cmp(a, b)
        })
      }
      counter.arrayOps += this.length >>> 0
      return orig.call(this)
    },
  )
  patch(Array.prototype, 'toSorted', (orig) =>
    function wrappedToSorted(cmp) {
      if (!active) return orig.apply(this, arguments)
      counter.arrayOps += this.length >>> 0
      if (typeof cmp === 'function') {
        return orig.call(this, (a, b) => {
          if (active) counter.arrayOps += 1
          return cmp(a, b)
        })
      }
      counter.arrayOps += this.length >>> 0
      return orig.call(this)
    },
  )

  const arrayCallbacks = [
    'some',
    'every',
    'find',
    'findIndex',
    'findLast',
    'findLastIndex',
    'filter',
    'forEach',
    'map',
    'flatMap',
  ]
  for (let i = 0; i < arrayCallbacks.length; i += 1) {
    patch(Array.prototype, arrayCallbacks[i], (orig) =>
      function wrappedArrayCallback(cb, thisArg) {
        if (!active) return orig.apply(this, arguments)
        return orig.call(this, function counted(val, idx, arr) {
          if (active) counter.arrayOps += 1
          return cb.call(thisArg, val, idx, arr)
        })
      },
    )
  }

  const arrayReducers = ['reduce', 'reduceRight']
  for (let i = 0; i < arrayReducers.length; i += 1) {
    patch(Array.prototype, arrayReducers[i], (orig) =>
      function wrappedArrayReduce(cb) {
        if (!active) return orig.apply(this, arguments)
        const wrappedCb = function counted(acc, val, idx, arr) {
          if (active) counter.arrayOps += 1
          return cb(acc, val, idx, arr)
        }
        if (arguments.length >= 2) {
          return orig.call(this, wrappedCb, arguments[1])
        }
        return orig.call(this, wrappedCb)
      },
    )
  }

  patch(Array.prototype, 'indexOf', (orig) =>
    function wrappedIndexOf(searchElement, fromIndex) {
      if (!active) return orig.apply(this, arguments)
      const len = this.length >>> 0
      const start = fromIndex === undefined ? 0 : Math.max(0, fromIndex < 0 ? len + fromIndex : fromIndex)
      const idx = orig.apply(this, arguments)
      counter.arrayOps += idx === -1 ? Math.max(0, len - start) : idx - start + 1
      return idx
    },
  )
  patch(Array.prototype, 'lastIndexOf', (orig) =>
    function wrappedLastIndexOf(searchElement, fromIndex) {
      if (!active) return orig.apply(this, arguments)
      const len = this.length >>> 0
      const end = fromIndex === undefined ? len - 1 : Math.min(len - 1, fromIndex < 0 ? len + fromIndex : fromIndex)
      const idx = orig.apply(this, arguments)
      counter.arrayOps += idx === -1 ? Math.max(0, end + 1) : end - idx + 1
      return idx
    },
  )
  patch(Array.prototype, 'includes', (orig) =>
    function wrappedIncludes(searchElement, fromIndex) {
      if (!active) return orig.apply(this, arguments)
      const len = this.length >>> 0
      const start = fromIndex === undefined ? 0 : Math.max(0, fromIndex < 0 ? len + fromIndex : fromIndex)
      const found = orig.apply(this, arguments)
      if (!found) {
        counter.arrayOps += Math.max(0, len - start)
      } else {
        let steps = 0
        for (let k = start; k < len; k += 1) {
          steps += 1
          const el = this[k]
          if (el === searchElement || (Number.isNaN(el) && Number.isNaN(searchElement))) break
        }
        counter.arrayOps += steps
      }
      return found
    },
  )

  const copyResultMethods = ['concat', 'slice', 'flat', 'toReversed', 'toSpliced']
  for (let i = 0; i < copyResultMethods.length; i += 1) {
    patch(Array.prototype, copyResultMethods[i], (orig) =>
      function wrappedArrayCopy() {
        const res = orig.apply(this, arguments)
        if (active) counter.arrayOps += res.length
        return res
      },
    )
  }
  patch(Array.prototype, 'splice', (orig) =>
    function wrappedArraySplice() {
      const len = this.length >>> 0
      const res = orig.apply(this, arguments)
      if (active) counter.arrayOps += Math.max(len, res.length)
      return res
    },
  )
  patch(Array.prototype, 'unshift', (orig) =>
    function wrappedArrayUnshift() {
      if (active) counter.arrayOps += (this.length >>> 0) + arguments.length
      return orig.apply(this, arguments)
    },
  )
  patch(Array.prototype, 'shift', (orig) =>
    function wrappedArrayShift() {
      if (active) counter.arrayOps += this.length >>> 0
      return orig.apply(this, arguments)
    },
  )
  const scanSelfMethods = ['join', 'fill', 'copyWithin', 'reverse']
  for (let i = 0; i < scanSelfMethods.length; i += 1) {
    patch(Array.prototype, scanSelfMethods[i], (orig) =>
      function wrappedArraySelf() {
        if (active) counter.arrayOps += this.length >>> 0
        return orig.apply(this, arguments)
      },
    )
  }
  const arrayIters = ['values', 'entries', 'keys', Symbol.iterator]
  for (let i = 0; i < arrayIters.length; i += 1) {
    patch(Array.prototype, arrayIters[i], (orig) =>
      function wrappedArrayIter() {
        const iter = orig.call(this)
        return active ? wrapIterator(iter, 'arrayOps') : iter
      },
    )
  }
  patch(Array, 'from', (orig) =>
    function wrappedArrayFrom() {
      const res = orig.apply(this, arguments)
      if (active) counter.arrayOps += res.length
      return res
    },
  )

  const objectArrayMethods = ['keys', 'values', 'entries', 'getOwnPropertyNames']
  for (let i = 0; i < objectArrayMethods.length; i += 1) {
    patch(Object, objectArrayMethods[i], (orig) =>
      function wrappedObjectEnum() {
        const res = orig.apply(this, arguments)
        if (active) counter.objectOps += res.length
        return res
      },
    )
  }
  patch(Object, 'fromEntries', (orig) =>
    function wrappedObjectFromEntries() {
      const res = orig.apply(this, arguments)
      if (active) counter.objectOps += origObjectKeys(res).length
      return res
    },
  )
  patch(Object, 'assign', (orig) =>
    function wrappedObjectAssign() {
      const res = orig.apply(this, arguments)
      if (active) {
        for (let i = 1; i < arguments.length; i += 1) {
          const src = arguments[i]
          if (src === null || src === undefined) continue
          const obj = Object(src)
          counter.objectOps += origObjectKeys(obj).length
          const syms = origGetOwnPropertySymbols(obj)
          for (let s = 0; s < syms.length; s += 1) {
            if (origPropertyIsEnumerable.call(obj, syms[s])) counter.objectOps += 1
          }
        }
      }
      return res
    },
  )

  let samplingStarted = false
  try {
    postInspectorSync('Profiler.takePreciseCoverage')
    postInspectorSync('HeapProfiler.startSampling', {
      samplingInterval: HEAP_SAMPLING_INTERVAL,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    })
    samplingStarted = true
    active = true
    const result = fn(inputCounter ?? counter)
    active = false
    const { profile } = postInspectorSync('HeapProfiler.stopSampling')
    samplingStarted = false
    const { result: cov } = postInspectorSync('Profiler.takePreciseCoverage')
    const blockExecs = sumRepoBlockExecs(cov)
    const allocatedBytes = sumProfileSelfSize(profile.head)
    const inputReads = inputCounter ? inputCounter.inputReads : counter.inputReads
    const totalOps = inputReads + counter.mapOps + counter.setOps + counter.arrayOps + counter.objectOps

    return {
      result,
      counts: {
        inputReads,
        mapOps: counter.mapOps,
        setOps: counter.setOps,
        arrayOps: counter.arrayOps,
        objectOps: counter.objectOps,
        blockExecs,
        allocatedBytes,
        totalOps,
        totalWork: totalOps + blockExecs,
      },
    }
  } finally {
    active = false
    if (samplingStarted) {
      try {
        postInspectorSync('HeapProfiler.stopSampling')
      } catch {
        // Ignore cleanup failure if fn threw after sampling stopped.
      }
    }
    for (let i = restores.length - 1; i >= 0; i -= 1) restores[i]()
  }
}

/**
 * Measure API operation counts, V8 precise block execution counts, and V8 sampled allocated
 * bytes over seeded N, 2N, 4N sizes and return growth ratios.
 */
export function measureOperationScaling(runWithInstrumentedPair, sizes = [250, 500, 1000], seed = BD14_SEED) {
  assertValidScalingSizes(sizes, 'sizes')
  assert.ok(Number.isSafeInteger(seed), `seed must be a safe integer, got ${String(seed)}`)

  const runs = sizes.map((n) => {
    const [before, after] = buildSeededPartitionedPair(n, seed + n)
    const inputCounter = { inputReads: 0 }
    const wrappedBefore = instrumentManifest(before, inputCounter)
    const wrappedAfter = instrumentManifest(after, inputCounter)
    const { result, counts } = countDeterministicOps(
      () => runWithInstrumentedPair(wrappedBefore, wrappedAfter, n),
      { inputCounter },
    )
    const denom = n * Math.log2(n)
    return {
      n,
      result,
      counts,
      opsPerNLogN: Number((counts.totalOps / denom).toFixed(3)),
      blocksPerNLogN: Number((counts.blockExecs / denom).toFixed(3)),
      bytesPerNLogN: Number((counts.allocatedBytes / denom).toFixed(1)),
    }
  })

  const ratio = (a, b) => Number((b / Math.max(1, a)).toFixed(3))
  const [r1, r2, r4] = runs
  return {
    seed,
    sizes,
    runs: runs.map(({ n, counts, opsPerNLogN, blocksPerNLogN, bytesPerNLogN }) => ({
      n,
      counts,
      opsPerNLogN,
      blocksPerNLogN,
      bytesPerNLogN,
    })),
    results: runs.map((r) => r.result),
    ratios: {
      total_2N_over_N: ratio(r1.counts.totalOps, r2.counts.totalOps),
      total_4N_over_2N: ratio(r2.counts.totalOps, r4.counts.totalOps),
      total_4N_over_N: ratio(r1.counts.totalOps, r4.counts.totalOps),
      block_2N_over_N: ratio(r1.counts.blockExecs, r2.counts.blockExecs),
      block_4N_over_2N: ratio(r2.counts.blockExecs, r4.counts.blockExecs),
      block_4N_over_N: ratio(r1.counts.blockExecs, r4.counts.blockExecs),
      alloc_2N_over_N: ratio(r1.counts.allocatedBytes, r2.counts.allocatedBytes),
      alloc_4N_over_2N: ratio(r2.counts.allocatedBytes, r4.counts.allocatedBytes),
      alloc_4N_over_N: ratio(r1.counts.allocatedBytes, r4.counts.allocatedBytes),
      work_2N_over_N: ratio(r1.counts.totalWork, r2.counts.totalWork),
      work_4N_over_2N: ratio(r2.counts.totalWork, r4.counts.totalWork),
      work_4N_over_N: ratio(r1.counts.totalWork, r4.counts.totalWork),
      input_4N_over_N: ratio(r1.counts.inputReads, r4.counts.inputReads),
      map_4N_over_N: ratio(r1.counts.mapOps, r4.counts.mapOps),
      array_4N_over_N: ratio(r1.counts.arrayOps, r4.counts.arrayOps),
      object_4N_over_N: ratio(r1.counts.objectOps, r4.counts.objectOps),
    },
  }
}

/**
 * Assert that API operation counts, V8 precise bytecode block execution counts, and V8 sampled
 * allocated bytes scale near-linearly (O(n log n)) rather than quadratically (O(n^2)).
 * For O(n log n) over [250, 500, 1000]:
 *   - 2N / N <= 2.251 (quadratic: ~4.0)
 *   - 4N / 2N <= 2.223 (quadratic: ~4.0)
 *   - 4N / N <= 5.004 (quadratic: ~16.0; object-spread allocation: ~54-60x)
 */
export function assertNearLinearOpScaling(
  report,
  {
    maxDoubleRatio = 2.5,
    maxQuadrupleRatio = 5.5,
    maxAllocQuadrupleRatio = maxQuadrupleRatio,
    maxOpsPerNLogN = 15,
    maxBlocksPerNLogN = 20,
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
  assert.ok(
    largest.counts.blockExecs > 0,
    `${label}: expected V8 block execution counts > 0 at N=${largest.n}, got ${largest.counts.blockExecs}`,
  )
  assert.ok(
    ratios.block_2N_over_N <= maxDoubleRatio,
    `${label}: expected 2N/N block ratio <= ${maxDoubleRatio}, got ${ratios.block_2N_over_N}`,
  )
  assert.ok(
    ratios.block_4N_over_2N <= maxDoubleRatio,
    `${label}: expected 4N/2N block ratio <= ${maxDoubleRatio}, got ${ratios.block_4N_over_2N}`,
  )
  assert.ok(
    ratios.block_4N_over_N <= maxQuadrupleRatio,
    `${label}: expected 4N/N block ratio <= ${maxQuadrupleRatio}, got ${ratios.block_4N_over_N}`,
  )
  assert.ok(
    largest.blocksPerNLogN <= maxBlocksPerNLogN,
    `${label}: expected blocks/(n log2 n) <= ${maxBlocksPerNLogN} at N=${largest.n}, got ${largest.blocksPerNLogN}`,
  )
  assert.ok(
    largest.counts.allocatedBytes > 0,
    `${label}: expected V8 sampled allocated bytes > 0 at N=${largest.n}, got ${largest.counts.allocatedBytes}`,
  )
  assert.ok(
    ratios.alloc_4N_over_N <= maxAllocQuadrupleRatio,
    `${label}: expected 4N/N alloc ratio <= ${maxAllocQuadrupleRatio}, got ${ratios.alloc_4N_over_N}`,
  )
}

// ---------------------------------------------------------------------------
// Deterministic work counters for BD-11 document adapters.
// ---------------------------------------------------------------------------

export function countRegexExecs(fn) {
  const origExec = RegExp.prototype.exec
  let execCalls = 0
  RegExp.prototype.exec = function countedExec() {
    execCalls += 1
    return origExec.apply(this, arguments)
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
  HashProto.update = function countedUpdate(data) {
    hashCalls += 1
    hashedBytes += typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength
    return origUpdate.apply(this, arguments)
  }
  try {
    return { result: fn(), hashCalls, hashedBytes }
  } finally {
    HashProto.update = origUpdate
  }
}

export { comparePartitions }
