// Seeded benchmark workloads and strict input validation for BD-14.
// Kept free of node:inspector so scripts/bench-perf.mjs can run timing suites at full V8 speed
// before running V8 precise block coverage checks in an isolated worker.
import assert from 'node:assert/strict'

export const BD14_SEED = 20261223

export function assertPositiveSafeInt(value, label) {
  assert.ok(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
    `${label} must be a positive safe integer, got ${String(value)}`,
  )
}

export function assertValidScalingSizes(sizes, label = 'sizes') {
  assert.ok(Array.isArray(sizes) && sizes.length === 3, `${label} must have 3 values [N, 2N, 4N]`)
  for (let i = 0; i < 3; i += 1) {
    assertPositiveSafeInt(sizes[i], `${label}[${i}]`)
  }
  assert.equal(sizes[1], sizes[0] * 2, `${label} second value must be 2N`)
  assert.equal(sizes[2], sizes[0] * 4, `${label} third value must be 4N`)
}

export function makeSeededRng(seed = BD14_SEED) {
  assert.ok(Number.isSafeInteger(seed), `seed must be a safe integer, got ${String(seed)}`)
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
  assert.ok(Number.isSafeInteger(n) && n >= 0, `n must be a non-negative safe integer, got ${String(n)}`)
  const rng = makeSeededRng(seed)
  const indices = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    ;[indices[i], indices[j]] = [indices[j], indices[i]]
  }

  const beforeParts = []
  const afterParts = []
  for (let k = 0; k < indices.length; k += 1) {
    const i = indices[k]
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
