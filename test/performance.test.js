import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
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
  comparePartitionsQuadraticReduce,
  comparePartitionsQuadraticSpreadAccumulator,
  countHashedBytes,
  extractXlsxQuadraticSharedStrings,
  measureOperationScaling,
  summarizeVersionChainQuadraticConcatAccumulator,
  summarizeVersionChainQuadraticReachability,
} from './perf-harness.js'

const BENCH_PERF_SCRIPT = fileURLToPath(new URL('../scripts/bench-perf.mjs', import.meta.url))

function exactApiCounts(report) {
  return report.runs.map(({ n, counts, opsPerNLogN }) => ({
    n,
    inputReads: counts.inputReads,
    mapOps: counts.mapOps,
    setOps: counts.setOps,
    arrayOps: counts.arrayOps,
    totalOps: counts.totalOps,
    opsPerNLogN,
  }))
}

test('BD-14: deterministic API counts repeat identically and V8 block counts satisfy near-linear ratio bounds', () => {
  const sizes = [250, 500, 1000]
  const firstCp = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  const secondCp = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  // Prototype/Proxy API counts are exact across repeats; V8 block counts are checked via ratio bounds
  // because V8 inlining can shift absolute block totals slightly between cold and warm repeats.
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

test('BD-14 negative controls: quadratic comparePartitions variants (Proxy, Map, for...of, indexed for, reduce, map+includes, spread copy) match functionally and fail the scaling bound', () => {
  const sizes = [250, 500, 1000]
  const real = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)

  const variants = [
    {
      name: 'comparePartitionsQuadraticInputScan',
      fn: (before, after) => comparePartitionsQuadraticInputScan(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      extraAssert: (m) => {
        assert.ok(m.ratios.input_4N_over_N > 10, `expected quadratic inputReads 4N/N > 10, got ${m.ratios.input_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticMapScan',
      fn: (before, after) => comparePartitionsQuadraticMapScan(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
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
      extraAssert: (m) => {
        assert.ok(m.ratios.total_4N_over_N < 5.5, `expected O(n log n) API ops for plain indexed loop, got ${m.ratios.total_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticReduce',
      fn: (before, after) => comparePartitionsQuadraticReduce(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticMapIncludes',
      fn: (before, after) => comparePartitionsQuadraticMapIncludes(before, after),
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: 10,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
    {
      name: 'comparePartitionsQuadraticSpreadAccumulator',
      fn: (before, after) => comparePartitionsQuadraticSpreadAccumulator(before, after),
      // Native array spread copying stays O(n) in JS bytecode blocks, so arrayOps catches the quadratic element copies.
      expectOpRatioAbove: 10,
      expectBlockRatioAbove: null,
      extraAssert: (m) => {
        assert.ok(m.ratios.array_4N_over_N > 10, `expected quadratic spread copy arrayOps 4N/N > 10, got ${m.ratios.array_4N_over_N}`)
      },
    },
  ]

  for (const variant of variants) {
    const measured = measureOperationScaling(variant.fn, sizes, BD14_SEED)
    for (let i = 0; i < sizes.length; i += 1) {
      assert.deepEqual(measured.results[i], real.results[i], `${variant.name} must match comparePartitions functionally`)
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
      /expected 2N\/N (?:op|block) ratio <= 2\.5/,
    )
  }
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
