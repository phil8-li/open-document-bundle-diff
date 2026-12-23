// Repeatable serial performance suite for BD-14:
// Measures N, 2N, 4N medians of wall time and CPU time, deterministic operation counts,
// growth ratios, absolute wall/CPU limits with stated rationale, and quadratic negative controls.
//   node --expose-gc scripts/bench-perf.mjs [--out perf-report.json] [--rounds 9] [--sizes 2500,5000,10000]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { comparePartitions, summarizeVersionChain } from '../index.js'
import {
  assertNearLinearOpScaling,
  BD14_SEED,
  buildSeededPartitionedPair,
  comparePartitionsQuadraticMapScan,
  measureOperationScaling,
  summarizeVersionChainQuadratic,
} from '../test/perf-harness.js'

function parseArgs(argv) {
  const opts = {
    out: null,
    rounds: 9,
    warmup: 3,
    sizes: [2500, 5000, 10000],
    controlSizes: [1000, 2000, 4000],
    seed: BD14_SEED,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`)
      i += 1
      return argv[i]
    }
    if (arg === '--out') opts.out = next()
    else if (arg === '--rounds') opts.rounds = Number(next())
    else if (arg === '--warmup') opts.warmup = Number(next())
    else if (arg === '--seed') opts.seed = Number(next())
    else if (arg === '--sizes') opts.sizes = next().split(',').map(Number)
    else if (arg === '--control-sizes') opts.controlSizes = next().split(',').map(Number)
    else throw new Error(`unknown argument: ${arg}`)
  }
  assert.ok(Number.isInteger(opts.rounds) && opts.rounds >= 3, '--rounds must be an integer >= 3')
  assert.equal(opts.sizes.length, 3, '--sizes must have 3 values (N,2N,4N)')
  assert.equal(opts.sizes[1], opts.sizes[0] * 2, '--sizes second value must be 2N')
  assert.equal(opts.sizes[2], opts.sizes[0] * 4, '--sizes third value must be 4N')
  assert.equal(opts.controlSizes.length, 3, '--control-sizes must have 3 values (N,2N,4N)')
  assert.equal(opts.controlSizes[1], opts.controlSizes[0] * 2, '--control-sizes second value must be 2N')
  assert.equal(opts.controlSizes[2], opts.controlSizes[0] * 4, '--control-sizes third value must be 4N')
  return opts
}

function round3(n) {
  return Number(n.toFixed(3))
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function measureSerial(fn, rounds, warmup) {
  if (typeof globalThis.gc === 'function') globalThis.gc()
  for (let w = 0; w < warmup; w += 1) {
    const out = fn()
    if (!out) throw new Error('warm-up returned empty output')
  }
  const samples = []
  for (let r = 0; r < rounds; r += 1) {
    const cpuBefore = process.cpuUsage()
    const wallBefore = performance.now()
    const out = fn()
    const wallMs = performance.now() - wallBefore
    const cpuDelta = process.cpuUsage(cpuBefore)
    const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000
    if (!out) throw new Error('benchmark returned empty output')
    samples.push({ wallMs: round3(wallMs), cpuMs: round3(cpuMs) })
  }
  const walls = samples.map((s) => s.wallMs)
  const cpus = samples.map((s) => s.cpuMs)
  const medWall = median(walls)
  const medCpu = median(cpus)
  return {
    rounds,
    warmup,
    samples,
    medianWallMs: round3(medWall),
    p95WallMs: round3(percentile(walls, 95)),
    minWallMs: round3(Math.min(...walls)),
    maxWallMs: round3(Math.max(...walls)),
    medianCpuMs: round3(medCpu),
    p95CpuMs: round3(percentile(cpus, 95)),
    minCpuMs: round3(Math.min(...cpus)),
    maxCpuMs: round3(Math.max(...cpus)),
    wallToCpuRatio: round3(medWall / Math.max(0.001, medCpu)),
  }
}

function measureTimingSuite(sizes, seed, rounds, warmup, invoke) {
  const bySize = {}
  for (const n of sizes) {
    const [before, after] = buildSeededPartitionedPair(n, seed + n)
    bySize[String(n)] = measureSerial(() => invoke(before, after), rounds, warmup)
  }
  const [n1, n2, n4] = sizes.map(String)
  const safeRatio = (a, b) => round3(b / Math.max(0.001, a))
  return {
    sizes,
    bySize,
    growth: {
      wall_2N_over_N: safeRatio(bySize[n1].medianWallMs, bySize[n2].medianWallMs),
      wall_4N_over_2N: safeRatio(bySize[n2].medianWallMs, bySize[n4].medianWallMs),
      wall_4N_over_N: safeRatio(bySize[n1].medianWallMs, bySize[n4].medianWallMs),
      cpu_2N_over_N: safeRatio(bySize[n1].medianCpuMs, bySize[n2].medianCpuMs),
      cpu_4N_over_2N: safeRatio(bySize[n2].medianCpuMs, bySize[n4].medianCpuMs),
      cpu_4N_over_N: safeRatio(bySize[n1].medianCpuMs, bySize[n4].medianCpuMs),
    },
  }
}

const LIMITS = {
  comparePartitions: {
    maxMedianWallMsAt4N: 250,
    maxMedianCpuMsAt4N: 200,
    maxCpu4NOverN: 7.5,
    maxOpDoubleRatio: 2.5,
    maxOpQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 10,
    rationale:
      'Retains the original BD-05 250 ms wall budget on 10,000 one-item partitions, evaluated on the median of 9 warmed serial rounds (~15x over Linux EPYC 16.8 ms baseline, well below ~410 ms quadratic). CPU cap (200 ms) and 4N/N CPU growth <= 7.5 (O(n log n) theory 4.71 vs quadratic 16.0) separate compute scaling from OS scheduling noise.',
  },
  summarizeVersionChain: {
    maxMedianWallMsAt4N: 300,
    maxMedianCpuMsAt4N: 250,
    maxCpu4NOverN: 7.5,
    maxOpDoubleRatio: 2.5,
    maxOpQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 15,
    rationale:
      'Retains the original BD-07 300 ms wall budget on 10,000 one-item partitions, evaluated on the median of 9 warmed serial rounds (~6.4x over Linux EPYC 46.7 ms baseline, well below ~810 ms quadratic). CPU cap (250 ms) and 4N/N CPU growth <= 7.5 separate compute scaling from OS scheduling noise.',
  },
  quadraticControls: {
    minOpQuadrupleRatio: 10.0,
    minCpu4NOverN: 9.0,
    rationale:
      'Quadratic O(n^2) negative controls over [1000, 2000, 4000] must match functional output and fail both the deterministic op-scaling gate (4N/N >= 10 vs <= 5.5 limit) and the empirical CPU scaling gate (4N/N >= 9.0 vs <= 7.5 limit).',
  },
}

const opts = parseArgs(process.argv.slice(2))
const report = {
  schemaVersion: 1,
  ticket: 'BD-14',
  timestamp: new Date().toISOString(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    cpuCount: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    exposeGc: typeof globalThis.gc === 'function',
  },
  config: {
    seed: opts.seed,
    rounds: opts.rounds,
    warmup: opts.warmup,
    sizes: opts.sizes,
    controlSizes: opts.controlSizes,
  },
  limits: LIMITS,
  benchmarks: {},
  quadraticControls: {},
  checks: [],
  passed: false,
}

const check = (name, ok, detail) => {
  report.checks.push({ name, passed: Boolean(ok), detail })
}

try {
  // 1. BD-05: comparePartitions
  const cpTiming = measureTimingSuite(opts.sizes, opts.seed, opts.rounds, opts.warmup, (b, a) =>
    comparePartitions(b, a),
  )
  const cpOps = measureOperationScaling((b, a) => comparePartitions(b, a), [250, 500, 1000], opts.seed)
  report.benchmarks.comparePartitions = {
    timing: cpTiming,
    deterministicOps: { sizes: cpOps.sizes, runs: cpOps.runs, ratios: cpOps.ratios },
  }

  const cp4N = cpTiming.bySize[String(opts.sizes[2])]
  let cpOpOk = true
  let cpOpMsg = `ratios=${JSON.stringify(cpOps.ratios)}`
  try {
    assertNearLinearOpScaling(cpOps, {
      maxDoubleRatio: LIMITS.comparePartitions.maxOpDoubleRatio,
      maxQuadrupleRatio: LIMITS.comparePartitions.maxOpQuadrupleRatio,
      maxOpsPerNLogN: LIMITS.comparePartitions.maxOpsPerNLogN,
      label: 'comparePartitions',
    })
  } catch (err) {
    cpOpOk = false
    cpOpMsg = err.message
  }
  check('comparePartitions: deterministic op scaling', cpOpOk, cpOpMsg)
  check(
    'comparePartitions: median wall time at 4N',
    cp4N.medianWallMs < LIMITS.comparePartitions.maxMedianWallMsAt4N,
    `${cp4N.medianWallMs} ms < ${LIMITS.comparePartitions.maxMedianWallMsAt4N} ms`,
  )
  check(
    'comparePartitions: median CPU time at 4N',
    cp4N.medianCpuMs < LIMITS.comparePartitions.maxMedianCpuMsAt4N,
    `${cp4N.medianCpuMs} ms < ${LIMITS.comparePartitions.maxMedianCpuMsAt4N} ms`,
  )
  check(
    'comparePartitions: CPU 4N/N growth ratio',
    cpTiming.growth.cpu_4N_over_N <= LIMITS.comparePartitions.maxCpu4NOverN,
    `${cpTiming.growth.cpu_4N_over_N} <= ${LIMITS.comparePartitions.maxCpu4NOverN}`,
  )

  // 2. BD-07: summarizeVersionChain
  const vcTiming = measureTimingSuite(opts.sizes, opts.seed, opts.rounds, opts.warmup, (b, a) =>
    summarizeVersionChain([b, a]),
  )
  const vcOps = measureOperationScaling((b, a) => summarizeVersionChain([b, a]), [250, 500, 1000], opts.seed)
  report.benchmarks.summarizeVersionChain = {
    timing: vcTiming,
    deterministicOps: { sizes: vcOps.sizes, runs: vcOps.runs, ratios: vcOps.ratios },
  }

  const vc4N = vcTiming.bySize[String(opts.sizes[2])]
  let vcOpOk = true
  let vcOpMsg = `ratios=${JSON.stringify(vcOps.ratios)}`
  try {
    assertNearLinearOpScaling(vcOps, {
      maxDoubleRatio: LIMITS.summarizeVersionChain.maxOpDoubleRatio,
      maxQuadrupleRatio: LIMITS.summarizeVersionChain.maxOpQuadrupleRatio,
      maxOpsPerNLogN: LIMITS.summarizeVersionChain.maxOpsPerNLogN,
      label: 'summarizeVersionChain',
    })
  } catch (err) {
    vcOpOk = false
    vcOpMsg = err.message
  }
  check('summarizeVersionChain: deterministic op scaling', vcOpOk, vcOpMsg)
  check(
    'summarizeVersionChain: median wall time at 4N',
    vc4N.medianWallMs < LIMITS.summarizeVersionChain.maxMedianWallMsAt4N,
    `${vc4N.medianWallMs} ms < ${LIMITS.summarizeVersionChain.maxMedianWallMsAt4N} ms`,
  )
  check(
    'summarizeVersionChain: median CPU time at 4N',
    vc4N.medianCpuMs < LIMITS.summarizeVersionChain.maxMedianCpuMsAt4N,
    `${vc4N.medianCpuMs} ms < ${LIMITS.summarizeVersionChain.maxMedianCpuMsAt4N} ms`,
  )
  check(
    'summarizeVersionChain: CPU 4N/N growth ratio',
    vcTiming.growth.cpu_4N_over_N <= LIMITS.summarizeVersionChain.maxCpu4NOverN,
    `${vcTiming.growth.cpu_4N_over_N} <= ${LIMITS.summarizeVersionChain.maxCpu4NOverN}`,
  )

  // 3. Quadratic negative controls (must match functionally and be REJECTED by both op and CPU scaling)
  const [parityBefore, parityAfter] = buildSeededPartitionedPair(opts.controlSizes[0], opts.seed + opts.controlSizes[0])
  assert.deepEqual(
    comparePartitionsQuadraticMapScan(parityBefore, parityAfter),
    comparePartitions(parityBefore, parityAfter),
  )
  assert.deepEqual(
    summarizeVersionChainQuadratic([parityBefore, parityAfter]),
    summarizeVersionChain([parityBefore, parityAfter]),
  )

  for (const [name, fn, maxOpsPerNLogN] of [
    ['comparePartitionsQuadraticMapScan', (b, a) => comparePartitionsQuadraticMapScan(b, a), 10],
    ['summarizeVersionChainQuadratic', (b, a) => summarizeVersionChainQuadratic([b, a]), 15],
  ]) {
    const timing = measureTimingSuite(opts.controlSizes, opts.seed, opts.rounds, opts.warmup, fn)
    const ops = measureOperationScaling(fn, [250, 500, 1000], opts.seed)
    let rejectedByOpBound = false
    let rejectionMessage = ''
    try {
      assertNearLinearOpScaling(ops, {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN,
        label: name,
      })
    } catch (err) {
      rejectedByOpBound = true
      rejectionMessage = err.message
    }
    report.quadraticControls[name] = {
      timing,
      deterministicOps: { sizes: ops.sizes, runs: ops.runs, ratios: ops.ratios },
      rejectedByOpBound,
      rejectionMessage,
    }
    check(
      `${name}: rejected by deterministic op scaling`,
      rejectedByOpBound && ops.ratios.total_4N_over_N >= LIMITS.quadraticControls.minOpQuadrupleRatio,
      `rejected=${rejectedByOpBound}, ops 4N/N=${ops.ratios.total_4N_over_N} >= ${LIMITS.quadraticControls.minOpQuadrupleRatio}`,
    )
    check(
      `${name}: rejected by CPU 4N/N growth ratio`,
      timing.growth.cpu_4N_over_N >= LIMITS.quadraticControls.minCpu4NOverN,
      `cpu 4N/N=${timing.growth.cpu_4N_over_N} >= ${LIMITS.quadraticControls.minCpu4NOverN}`,
    )
  }

  report.passed = report.checks.every((c) => c.passed)

  console.log(
    `BD-14 Performance Suite (${report.environment.platform} ${report.environment.arch}, ${report.environment.cpuModel}, Node.js ${report.environment.nodeVersion}, seed=${opts.seed}, rounds=${opts.rounds})`,
  )
  console.log('')
  console.log('| Benchmark | Sizes (N, 2N, 4N) | Median wall at 4N | Median CPU at 4N | CPU 4N/N | Ops 4N/N |')
  console.log('| --- | --- | ---: | ---: | ---: | ---: |')
  for (const [name, entry] of Object.entries(report.benchmarks)) {
    const n4 = String(entry.timing.sizes[2])
    const s4 = entry.timing.bySize[n4]
    console.log(
      `| \`${name}\` | ${entry.timing.sizes.join(', ')} | ${s4.medianWallMs} ms | ${s4.medianCpuMs} ms | ${entry.timing.growth.cpu_4N_over_N}x | ${entry.deterministicOps.ratios.total_4N_over_N}x |`,
    )
  }
  for (const [name, entry] of Object.entries(report.quadraticControls)) {
    const n4 = String(entry.timing.sizes[2])
    const s4 = entry.timing.bySize[n4]
    console.log(
      `| \`${name}\` (negative control) | ${entry.timing.sizes.join(', ')} | ${s4.medianWallMs} ms | ${s4.medianCpuMs} ms | ${entry.timing.growth.cpu_4N_over_N}x | ${entry.deterministicOps.ratios.total_4N_over_N}x |`,
    )
  }
  console.log('')
  for (const c of report.checks) {
    console.log(`${c.passed ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`)
  }

  if (!report.passed) {
    process.exitCode = 1
  }
} finally {
  if (opts.out) {
    mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true })
    writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`)
  }
}
