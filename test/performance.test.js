import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { comparePartitions, summarizeVersionChain } from '../index.js'
import { extractXlsx } from '../src/adapters.js'
import { makeZip, xlsxFiles } from './document-fixtures.js'
import {
  assertNearLinearOpScaling,
  BD14_SEED,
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
  countDeterministicOps,
  countHashedBytes,
  extractXlsxQuadraticSharedStrings,
  measureOperationScaling,
  summarizeVersionChainQuadraticConcatAccumulator,
  summarizeVersionChainQuadraticReachability,
} from './perf-harness.js'

const BENCH_PERF_SCRIPT = fileURLToPath(new URL('../scripts/bench-perf.mjs', import.meta.url))

function exactApiCounts(report) {
  return report.runs.map(({ n, counts, opsPerNLogN, blocksPerNLogN }) => ({
    n,
    inputReads: counts.inputReads,
    mapOps: counts.mapOps,
    setOps: counts.setOps,
    arrayOps: counts.arrayOps,
    objectOps: counts.objectOps,
    blockExecs: counts.blockExecs,
    totalOps: counts.totalOps,
    totalWork: counts.totalWork,
    opsPerNLogN,
    blocksPerNLogN,
  }))
}

test('BD-14: deterministic API counts and V8 inner block counts repeat identically and satisfy near-linear ratio bounds', () => {
  const sizes = [250, 500, 1000]
  const firstCp = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  const secondCp = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  // Both Proxy/prototype API counts and V8 inner basic-block counts (ranges[1..], excluding
  // function-entry ranges[0] which V8 omits once small helpers are inlined) are exact across repeats.
  assert.deepEqual(exactApiCounts(firstCp), exactApiCounts(secondCp))
  for (const rep of [firstCp, secondCp]) {
    assertNearLinearOpScaling(rep, {
      maxDoubleRatio: 2.5,
      maxQuadrupleRatio: 5.5,
      maxOpsPerNLogN: 10,
      maxBlocksPerNLogN: 10,
      label: 'comparePartitions',
    })
  }

  const firstVc = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), sizes, BD14_SEED)
  const secondVc = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), sizes, BD14_SEED)
  assert.deepEqual(exactApiCounts(firstVc), exactApiCounts(secondVc))
  for (const rep of [firstVc, secondVc]) {
    assertNearLinearOpScaling(rep, {
      maxDoubleRatio: 2.5,
      maxQuadrupleRatio: 5.5,
      maxOpsPerNLogN: 15,
      maxBlocksPerNLogN: 15,
      label: 'summarizeVersionChain',
    })
  }
})

test('BD-14 regression: V8 inner block counts remain invariant across cold-to-warm inlining in a fresh isolate', async () => {
  const indexUrl = new URL('../index.js', import.meta.url).href
  const harnessUrl = new URL('./perf-harness.js', import.meta.url).href
  const workerSource = `
    import { parentPort } from 'node:worker_threads'
    const { comparePartitions, summarizeVersionChain } = await import(${JSON.stringify(indexUrl)})
    const {
      assertNearLinearOpScaling,
      BD14_SEED,
      buildSeededPartitionedPair,
      measureOperationScaling,
    } = await import(${JSON.stringify(harnessUrl)})

    const sizes = [250, 500, 1000]
    const coldCp = measureOperationScaling((b, a) => comparePartitions(b, a), sizes, BD14_SEED)
    const coldVc = measureOperationScaling((b, a) => summarizeVersionChain([b, a]), sizes, BD14_SEED)
    const [warmBefore, warmAfter] = buildSeededPartitionedPair(1000, BD14_SEED + 1000)
    // Repeated warm-up calls trigger V8 tier-up and inlining of small validation helpers.
    for (let i = 0; i < 12; i += 1) {
      comparePartitions(warmBefore, warmAfter)
      summarizeVersionChain([warmBefore, warmAfter])
    }
    const warmCp = measureOperationScaling((b, a) => comparePartitions(b, a), sizes, BD14_SEED)
    const repeatCp = measureOperationScaling((b, a) => comparePartitions(b, a), sizes, BD14_SEED)
    const warmVc = measureOperationScaling((b, a) => summarizeVersionChain([b, a]), sizes, BD14_SEED)
    const repeatVc = measureOperationScaling((b, a) => summarizeVersionChain([b, a]), sizes, BD14_SEED)

    for (const rep of [coldCp, warmCp, repeatCp]) {
      assertNearLinearOpScaling(rep, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 10,
        maxBlocksPerNLogN: 10,
        label: 'comparePartitions',
      })
    }
    for (const rep of [coldVc, warmVc, repeatVc]) {
      assertNearLinearOpScaling(rep, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 15,
        maxBlocksPerNLogN: 15,
        label: 'summarizeVersionChain',
      })
    }

    const blocksOf = (rep) => rep.runs.map((r) => r.counts.blockExecs)
    parentPort.postMessage({
      coldCpBlocks: blocksOf(coldCp),
      warmCpBlocks: blocksOf(warmCp),
      repeatCpBlocks: blocksOf(repeatCp),
      coldVcBlocks: blocksOf(coldVc),
      warmVcBlocks: blocksOf(warmVc),
      repeatVcBlocks: blocksOf(repeatVc),
    })
  `

  const out = await new Promise((resolve, reject) => {
    const worker = new Worker(workerSource, { eval: true })
    let settled = false
    worker.once('message', (msg) => {
      settled = true
      resolve(msg)
    })
    worker.once('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    worker.once('exit', (code) => {
      if (!settled) {
        settled = true
        reject(new Error(`worker exited with code ${code}`))
      }
    })
  })

  assert.deepEqual(out.coldCpBlocks, out.warmCpBlocks)
  assert.deepEqual(out.warmCpBlocks, out.repeatCpBlocks)
  assert.deepEqual(out.coldVcBlocks, out.warmVcBlocks)
  assert.deepEqual(out.warmVcBlocks, out.repeatVcBlocks)
})

test('BD-14 negative controls: quadratic comparePartitions variants (Proxy, Map, for...of, indexed for, reduce, map+includes, spread copy, object spread/assign/keys/values, values spread) match functionally and fail the scaling bound', () => {
  const sizes = [250, 500, 1000]
  const real = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)

  const variants = [
    {
      name: 'comparePartitionsQuadraticInputScan',
      fn: (before, after) => comparePartitionsQuadraticInputScan(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.input_4N_over_N > 10, `expected quadratic inputReads 4N/N > 10, got ${m.ratios.input_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticMapScan',
      fn: (before, after) => comparePartitionsQuadraticMapScan(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.input_4N_over_N < 5, `expected O(n) inputReads 4N/N < 5, got ${m.ratios.input_4N_over_N}`)
        assert.ok(m.ratios.map_4N_over_N > 10, `expected quadratic mapOps 4N/N > 10, got ${m.ratios.map_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticForOf',
      fn: (before, after) => comparePartitionsQuadraticForOf(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticIndexedLoop',
      fn: (before, after) => comparePartitionsQuadraticIndexedLoop(before, after),
      // Plain indexed loop uses no patched APIs, so API ops remain O(n log n) while V8 blockExecs catch it.
      expectOpRatioAbove: null,
      expectBlockRatioAbove: 10,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.total_4N_over_N < 5.5, `expected O(n log n) API ops for plain indexed loop, got ${m.ratios.total_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticReduce',
      fn: (before, after) => comparePartitionsQuadraticReduce(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticMapIncludes',
      fn: (before, after) => comparePartitionsQuadraticMapIncludes(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticSpreadAccumulator',
      fn: (before, after) => comparePartitionsQuadraticSpreadAccumulator(before, after),
      // Native array spread copying stays O(n) in JS bytecode blocks, so arrayOps and allocatedBytes catch it.
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: null,
      expectAllocRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic spread copy arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticObjectSpread',
      fn: (before, after) => comparePartitionsQuadraticObjectSpread(before, after),
      // Object spread `{ ...seen, [id]: true }` bypasses patched JS APIs and runs in O(n) JS blocks,
      // so V8 HeapProfiler sampled allocatedBytes catches its quadratic object copies.
      sizes: [160, 320, 640],
      expectOpRatioAbove: null,
      expectBlockRatioAbove: null,
      expectAllocRatioAbove: 10,
      extraAssert: (m) => {
        assert.ok(m.ratios.total_4N_over_N < 5.5, `expected O(n log n) API ops for object spread, got ${m.ratios.total_4N_over_N}`)
        assert.ok(m.ratios.block_4N_over_N < 5.5, `expected O(n log n) blockExecs for object spread, got ${m.ratios.block_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticObjectAssign',
      fn: (before, after) => comparePartitionsQuadraticObjectAssign(before, after),
      sizes: [160, 320, 640],
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: null,
      expectAllocRatioAbove: 10,
      extraAssert: (m) => {
        assert.ok(m.ratios.object_4N_over_N > 10, `expected quadratic Object.assign objectOps 4N/N > 10, got ${m.ratios.object_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticObjectKeys',
      fn: (before, after) => comparePartitionsQuadraticObjectKeys(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: null,
      expectAllocRatioAbove: 5.5,
      extraAssert: (m) => {
        assert.ok(m.ratios.object_4N_over_N > 10, `expected quadratic Object.keys objectOps 4N/N > 10, got ${m.ratios.object_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticObjectValues',
      fn: (before, after) => comparePartitionsQuadraticObjectValues(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: null,
      expectAllocRatioAbove: 5.5,
      extraAssert: (m) => {
        assert.ok(m.ratios.object_4N_over_N > 10, `expected quadratic Object.values objectOps 4N/N > 10, got ${m.ratios.object_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticValuesSpread',
      fn: (before, after) => comparePartitionsQuadraticValuesSpread(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: null,
      expectAllocRatioAbove: 5.5,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic values() spread arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
  ]

  const realBySizes = new Map([[sizes.join(','), real]])
  for (const variant of variants) {
    const vSizes = variant.sizes ?? sizes
    const key = vSizes.join(',')
    if (!realBySizes.has(key)) {
      realBySizes.set(key, measureOperationScaling((before, after) => comparePartitions(before, after), vSizes, BD14_SEED))
    }
    const expectedReal = realBySizes.get(key)
    const measured = measureOperationScaling(variant.fn, vSizes, BD14_SEED)
    for (let i = 0; i < vSizes.length; i += 1) {
      assert.deepEqual(measured.results[i], expectedReal.results[i], `${variant.name} must match comparePartitions functionally`)
    }
    if (variant.expectOpRatioAbove !== null) {
      assert.ok(
        measured.ratios.total_4N_over_N > variant.expectOpRatioAbove,
        `${variant.name}: expected totalOps 4N/N > ${variant.expectOpRatioAbove}, got ${measured.ratios.total_4N_over_N}`,
      )
    }
    if (variant.expectBlockRatioAbove !== null) {
      assert.ok(
        measured.ratios.block_4N_over_N > variant.expectBlockRatioAbove,
        `${variant.name}: expected blockExecs 4N/N > ${variant.expectBlockRatioAbove}, got ${measured.ratios.block_4N_over_N}`,
      )
    }
    if (variant.expectAllocRatioAbove !== null) {
      assert.ok(
        measured.ratios.alloc_4N_over_N > variant.expectAllocRatioAbove,
        `${variant.name}: expected allocatedBytes 4N/N > ${variant.expectAllocRatioAbove}, got ${measured.ratios.alloc_4N_over_N}`,
      )
    }
    variant.extraAssert(measured)
    assert.throws(
      () =>
        assertNearLinearOpScaling(measured, {
          maxDoubleRatio: 2.5,
          maxQuadrupleRatio: 5.5,
          maxOpsPerNLogN: 10,
          maxBlocksPerNLogN: 10,
          label: variant.name,
        }),
      /expected (?:2N\/N (?:op|block) ratio <= 2\.5|4N\/N alloc ratio <= 5\.5)/,
    )
  }
})

test('BD-14 regression: countDeterministicOps counts Array iterators, Object ops, unshift/shift, and object-spread allocations', () => {
  const a = Array.from({ length: 1000 }, (_, i) => i)
  const o = Object.fromEntries(a.map((i) => [`k${i}`, i]))

  for (const [label, fn, minOps] of [
    ['[...a]', () => [...a], 1001],
    ['[...a.values()]', () => [...a.values()], 1001],
    ['[...a.entries()]', () => [...a.entries()], 1001],
    ['[...a.keys()]', () => [...a.keys()], 1001],
    ['Object.assign({}, o)', () => Object.assign({}, o), 1000],
    ['Object.keys(o)', () => Object.keys(o), 1000],
    ['Object.values(o)', () => Object.values(o), 1000],
    ['Object.entries(o)', () => Object.entries(o), 1000],
    ['unshift', () => { const c = a.slice(); c.unshift(-1); return c.length }, 2001],
  ]) {
    const { counts } = countDeterministicOps(fn)
    assert.ok(counts.totalOps >= minOps, `${label}: expected totalOps >= ${minOps}, got ${counts.totalOps}`)
  }

  // Object spread bypasses JS prototype methods, so V8 HeapProfiler sampled allocatedBytes measures it.
  const spread = countDeterministicOps(() => {
    let last = null
    for (let i = 0; i < 4; i += 1) last = { ...o }
    return last
  })
  assert.ok(
    spread.counts.allocatedBytes > 10_000,
    `{...o}: expected allocatedBytes > 10000, got ${spread.counts.allocatedBytes}`,
  )
})

test('BD-14 negative controls: quadratic summarizeVersionChain reachability and concat-accumulator variants match functionally and fail the scaling bound', () => {
  const sizes = [250, 500, 1000]
  const real = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), sizes, BD14_SEED)

  const quadReach = measureOperationScaling(
    (before, after) => summarizeVersionChainQuadraticReachability([before, after]),
    sizes,
    BD14_SEED,
  )
  for (let i = 0; i < sizes.length; i += 1) {
    assert.deepEqual(quadReach.results[i], real.results[i])
  }
  assert.ok(
    quadReach.ratios.total_4N_over_N > 10,
    `expected quadratic reachability totalOps 4N/N > 10, got ${quadReach.ratios.total_4N_over_N}`,
  )
  assert.ok(
    quadReach.ratios.block_4N_over_N > 10,
    `expected quadratic reachability blockExecs 4N/N > 10, got ${quadReach.ratios.block_4N_over_N}`,
  )
  assert.throws(
    () =>
      assertNearLinearOpScaling(quadReach, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 15,
        maxBlocksPerNLogN: 15,
        label: 'summarizeVersionChainQuadraticReachability',
      }),
    /expected 2N\/N (?:op|block) ratio <= 2\.5/,
  )

  const quadConcat = measureOperationScaling(
    (before, after) => summarizeVersionChainQuadraticConcatAccumulator([before, after], undefined, summarizeVersionChain),
    sizes,
    BD14_SEED,
  )
  for (let i = 0; i < sizes.length; i += 1) {
    assert.deepEqual(quadConcat.results[i], real.results[i])
  }
  assert.ok(
    quadConcat.ratios.total_4N_over_N > 10,
    `expected quadratic concat totalOps 4N/N > 10, got ${quadConcat.ratios.total_4N_over_N}`,
  )
  assert.throws(
    () =>
      assertNearLinearOpScaling(quadConcat, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 15,
        maxBlocksPerNLogN: 15,
        label: 'summarizeVersionChainQuadraticConcatAccumulator',
      }),
    /expected 2N\/N op ratio <= 2\.5/,
  )
})

test('BD-14 negative control: real XLSX extractor variant without shared-string pre-hashing fails the deterministic hashed-bytes bound', () => {
  const long = 'x'.repeat(50_000)
  const cell = (ref) => `<c r="${ref}" t="s"><v>0</v></c>`
  const rows = Array.from({ length: 250 }, (_, i) => cell(`A${i + 1}`)).join('')
  const zip = makeZip(xlsxFiles([{ id: 1, name: 'S', rows }], [long]))
  const opts = { scope: 's', bundle: 'f', version: '1' }

  const real = countHashedBytes(() => extractXlsx(zip, opts))
  assert.equal(real.result.sheets[0].cellCount, 250)
  assert.ok(real.hashedBytes < 250_000, `expected pre-hashed bytes < 250 KB, got ${real.hashedBytes}`)

  // Real XLSX extractor variant omitting shared-string pre-hashing hashes raw 50 KB string per cell (> 12.5 MB).
  const naive = countHashedBytes(() => extractXlsxQuadraticSharedStrings(zip, opts))
  assert.deepEqual(naive.result.sheets, real.result.sheets)
  assert.deepEqual(naive.result.unsupported, real.result.unsupported)
  assert.equal(naive.result.complete, real.result.complete)
  assert.ok(naive.hashedBytes > 10_000_000, `expected naive XLSX extractor hashed bytes > 10 MB, got ${naive.hashedBytes}`)
})

test('BD-14 regression: harness and bench-perf CLI reject invalid sizes, warmup, rounds and seed', () => {
  for (const badSizes of [
    [Number.NaN, Number.NaN, Number.NaN],
    [0, 0, 0],
    [-10, -20, -40],
    [1.5, 3, 6],
    [10, 20],
    [10, 20, 30],
  ]) {
    assert.throws(() => measureOperationScaling((b, a) => comparePartitions(b, a), badSizes, BD14_SEED))
  }
  assert.throws(() => measureOperationScaling((b, a) => comparePartitions(b, a), [10, 20, 40], Number.NaN))

  for (const args of [
    ['--sizes', 'a,b,c', '--rounds', '3'],
    ['--sizes', '0,0,0', '--rounds', '3'],
    ['--sizes', '10,20,30', '--rounds', '3'],
    ['--sizes', ',20,40', '--rounds', '3'],
    ['--control-sizes', 'a,b,c', '--rounds', '3'],
    ['--control-sizes', '-5,-10,-20', '--rounds', '3'],
    ['--warmup', '-1', '--rounds', '3'],
    ['--warmup', 'abc', '--rounds', '3'],
    ['--seed', 'nope', '--rounds', '3'],
    ['--rounds', '2'],
  ]) {
    const res = spawnSync(process.execPath, [BENCH_PERF_SCRIPT, ...args], { encoding: 'utf8' })
    assert.notEqual(res.status, 0, `expected non-zero exit for args ${JSON.stringify(args)}, got 0`)
  }
})
