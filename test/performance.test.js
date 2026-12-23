import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { comparePartitions, summarizeVersionChain } from '../index.js'
import { extractXlsx } from '../src/adapters.js'
import { makeZip, xlsxFiles } from './document-fixtures.js'
import {
  assertNearLinearOpScaling,
  BD14_SEED,
  comparePartitionsQuadraticInputScan,
  comparePartitionsQuadraticMapScan,
  countHashedBytes,
  measureOperationScaling,
  summarizeVersionChainQuadratic,
} from './perf-harness.js'

test('BD-14: deterministic operation-count bounds are exact and repeatable across runs', () => {
  const sizes = [250, 500, 1000]
  const firstCp = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  const secondCp = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  assert.deepEqual(firstCp.runs, secondCp.runs)
  assert.deepEqual(firstCp.ratios, secondCp.ratios)
  assertNearLinearOpScaling(firstCp, {
    maxDoubleRatio: 2.5,
    maxQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 10,
    label: 'comparePartitions',
  })

  const firstVc = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), sizes, BD14_SEED)
  const secondVc = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), sizes, BD14_SEED)
  assert.deepEqual(firstVc.runs, secondVc.runs)
  assert.deepEqual(firstVc.ratios, secondVc.ratios)
  assertNearLinearOpScaling(firstVc, {
    maxDoubleRatio: 2.5,
    maxQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 15,
    label: 'summarizeVersionChain',
  })
})

test('BD-14 negative control: quadratic comparePartitions variants match functionally and fail the deterministic scaling bound', () => {
  const sizes = [250, 500, 1000]
  const real = measureOperationScaling((before, after) => comparePartitions(before, after), sizes, BD14_SEED)
  const quadInput = measureOperationScaling(
    (before, after) => comparePartitionsQuadraticInputScan(before, after),
    sizes,
    BD14_SEED,
  )
  const quadMap = measureOperationScaling(
    (before, after) => comparePartitionsQuadraticMapScan(before, after),
    sizes,
    BD14_SEED,
  )

  // Both quadratic variants produce identical functional results to the real implementation.
  for (let i = 0; i < sizes.length; i += 1) {
    assert.deepEqual(quadInput.results[i], real.results[i])
    assert.deepEqual(quadMap.results[i], real.results[i])
  }

  // Input-scan quadratic variant trips both Proxy inputReads and totalOps scaling.
  assert.ok(quadInput.ratios.input_4N_over_N > 10, `expected quadratic inputReads 4N/N > 10, got ${quadInput.ratios.input_4N_over_N}`)
  assert.ok(quadInput.ratios.total_4N_over_N > 10, `expected quadratic totalOps 4N/N > 10, got ${quadInput.ratios.total_4N_over_N}`)
  assert.throws(
    () =>
      assertNearLinearOpScaling(quadInput, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 10,
        label: 'comparePartitionsQuadraticInputScan',
      }),
    /expected 2N\/N op ratio <= 2\.5/,
  )

  // Internal-Map-scan quadratic variant keeps caller inputReads O(n) (~4x) yet still trips mapOps + totalOps.
  assert.ok(quadMap.ratios.input_4N_over_N < 5, `expected O(n) inputReads 4N/N < 5, got ${quadMap.ratios.input_4N_over_N}`)
  assert.ok(quadMap.ratios.map_4N_over_N > 10, `expected quadratic mapOps 4N/N > 10, got ${quadMap.ratios.map_4N_over_N}`)
  assert.throws(
    () =>
      assertNearLinearOpScaling(quadMap, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 10,
        label: 'comparePartitionsQuadraticMapScan',
      }),
    /expected 2N\/N op ratio <= 2\.5/,
  )
})

test('BD-14 negative control: quadratic summarizeVersionChain variant matches functionally and fails the deterministic scaling bound', () => {
  const sizes = [250, 500, 1000]
  const real = measureOperationScaling((before, after) => summarizeVersionChain([before, after]), sizes, BD14_SEED)
  const quad = measureOperationScaling(
    (before, after) => summarizeVersionChainQuadratic([before, after]),
    sizes,
    BD14_SEED,
  )

  for (let i = 0; i < sizes.length; i += 1) {
    assert.deepEqual(quad.results[i], real.results[i])
  }

  assert.ok(quad.ratios.total_4N_over_N > 10, `expected quadratic totalOps 4N/N > 10, got ${quad.ratios.total_4N_over_N}`)
  assert.throws(
    () =>
      assertNearLinearOpScaling(quad, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 15,
        label: 'summarizeVersionChainQuadratic',
      }),
    /expected 2N\/N op ratio <= 2\.5/,
  )
})

test('BD-14 negative control: unhashed XLSX shared-string expansion fails the deterministic hashed-bytes bound', () => {
  const long = 'x'.repeat(50_000)
  const cell = (ref) => `<c r="${ref}" t="s"><v>0</v></c>`
  const rows = Array.from({ length: 250 }, (_, i) => cell(`A${i + 1}`)).join('')
  const zip = makeZip(xlsxFiles([{ id: 1, name: 'S', rows }], [long]))

  const real = countHashedBytes(() => extractXlsx(zip, { scope: 's', bundle: 'f', version: '1' }))
  assert.equal(real.result.sheets[0].cellCount, 250)
  assert.ok(real.hashedBytes < 250_000, `expected pre-hashed bytes < 250 KB, got ${real.hashedBytes}`)

  // Negative control: hashing the raw 50 KB shared string per cell multiplies to 12.5 MB (> 10 MB bound)
  const naive = countHashedBytes(() => {
    const hash = createHash('sha256')
    for (let i = 0; i < 250; i += 1) hash.update(long)
    return hash.digest('hex')
  })
  assert.ok(naive.hashedBytes > 10_000_000, `expected naive expansion > 10 MB, got ${naive.hashedBytes}`)
})
