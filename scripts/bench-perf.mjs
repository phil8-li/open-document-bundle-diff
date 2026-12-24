// Repeatable serial performance suite for BD-14:
// Measures N, 2N, 4N medians of wall time and CPU time in an uninstrumented main isolate,
// runs API operation + V8 precise block execution + V8 sampled allocation scaling in a fresh
// Worker isolate, enforces growth ratios and absolute wall/CPU limits with stated rationale,
// and verifies quadratic negative controls are rejected.
//   node --expose-gc scripts/bench-perf.mjs [--out perf-report.json] [--rounds 9] [--sizes 2500,5000,10000]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'
import { comparePartitions, summarizeVersionChain } from '../index.js'
import {
  comparePartitionsQuadraticIndexedLoop,
  comparePartitionsQuadraticMapScan,
  summarizeVersionChainQuadraticReachability,
} from '../test/perf-controls.js'
import {
  assertValidScalingSizes,
  BD14_SEED,
  buildSeededPartitionedPair,
} from '../test/perf-workload.js'

function parseStrictInt(raw, label) {
  assert.ok(typeof raw === 'string' && /^-?\d+$/.test(raw.trim()), `${label} must be an integer, got ${String(raw)}`)
  const value = Number(raw.trim())
  assert.ok(Number.isSafeInteger(value), `${label} must be a safe integer, got ${raw}`)
  return value
}

function parseSizeTriple(raw, label) {
  assert.ok(typeof raw === 'string' && raw.trim().length > 0, `${label} must have 3 positive integers (N,2N,4N)`)
  const parts = raw.split(',')
  assert.equal(parts.length, 3, `${label} must have 3 values (N,2N,4N)`)
  const sizes = parts.map((p, idx) => parseStrictInt(p, `${label}[${idx}]`))
  assertValidScalingSizes(sizes, label)
  return sizes
}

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
    else if (arg === '--rounds') opts.rounds = parseStrictInt(next(), '--rounds')
    else if (arg === '--warmup') opts.warmup = parseStrictInt(next(), '--warmup')
    else if (arg === '--seed') opts.seed = parseStrictInt(next(), '--seed')
    else if (arg === '--sizes') opts.sizes = parseSizeTriple(next(), '--sizes')
    else if (arg === '--control-sizes') opts.controlSizes = parseSizeTriple(next(), '--control-sizes')
    else throw new Error(`unknown argument: ${arg}`)
  }
  assert.ok(opts.rounds >= 3, '--rounds must be an integer >= 3')
  assert.ok(opts.warmup >= 0, '--warmup must be an integer >= 0')
  assert.ok(opts.seed >= 0, '--seed must be a non-negative integer')
  assertValidScalingSizes(opts.sizes, '--sizes')
  assertValidScalingSizes(opts.controlSizes, '--control-sizes')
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

/**
 * Run deterministic API operation + V8 precise block execution scaling in an isolated Worker
 * thread so the main timing isolate stays free of node:inspector coverage overhead and the
 * worker compiles every measured function cleanly under Profiler.startPreciseCoverage.
 */
function measureDeterministicScalingInWorker(seed) {
  const indexUrl = new URL('../index.js', import.meta.url).href
  const harnessUrl = new URL('../test/perf-harness.js', import.meta.url).href
  const workerSource = `
    import { parentPort, workerData } from 'node:worker_threads'
    const { comparePartitions, summarizeVersionChain } = await import(${JSON.stringify(indexUrl)})
    const {
      assertNearLinearOpScaling,
      comparePartitionsQuadraticIndexedLoop,
      comparePartitionsQuadraticMapScan,
      measureOperationScaling,
      summarizeVersionChainQuadraticReachability,
    } = await import(${JSON.stringify(harnessUrl)})

    const sizes = [250, 500, 1000]
    const evalOne = (label, fn, bounds) => {
      const m = measureOperationScaling(fn, sizes, workerData.seed)
      let passed = true
      let message = 'ratios=' + JSON.stringify(m.ratios)
      try {
        assertNearLinearOpScaling(m, { ...bounds, label })
      } catch (err) {
        passed = false
        message = err.message
      }
      return {
        sizes: m.sizes,
        runs: m.runs,
        ratios: m.ratios,
        passed,
        message,
      }
    }

    parentPort.postMessage({
      comparePartitions: evalOne('comparePartitions', (b, a) => comparePartitions(b, a), {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 10,
        maxBlocksPerNLogN: 10,
      }),
      summarizeVersionChain: evalOne('summarizeVersionChain', (b, a) => summarizeVersionChain([b, a]), {
        maxDoubleRatio: 2.5,
        maxQuadrupleRatio: 5.5,
        maxOpsPerNLogN: 15,
        maxBlocksPerNLogN: 15,
      }),
      comparePartitionsQuadraticMapScan: evalOne(
        'comparePartitionsQuadraticMapScan',
        (b, a) => comparePartitionsQuadraticMapScan(b, a),
        { maxDoubleRatio: 2.5, maxQuadrupleRatio: 5.5, maxOpsPerNLogN: 10, maxBlocksPerNLogN: 10 },
      ),
      comparePartitionsQuadraticIndexedLoop: evalOne(
        'comparePartitionsQuadraticIndexedLoop',
        (b, a) => comparePartitionsQuadraticIndexedLoop(b, a),
        { maxDoubleRatio: 2.5, maxQuadrupleRatio: 5.5, maxOpsPerNLogN: 10, maxBlocksPerNLogN: 10 },
      ),
      summarizeVersionChainQuadraticReachability: evalOne(
        'summarizeVersionChainQuadraticReachability',
        (b, a) => summarizeVersionChainQuadraticReachability([b, a]),
        { maxDoubleRatio: 2.5, maxQuadrupleRatio: 5.5, maxOpsPerNLogN: 15, maxBlocksPerNLogN: 15 },
      ),
    })
  `
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerSource, { eval: true, workerData: { seed } })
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
        reject(new Error(`deterministic scaling worker exited with code ${code}`))
      }
    })
  })
}

const LIMITS = {
  comparePartitions: {
    maxMedianWallMsAt4N: 250,
    maxMedianCpuMsAt4N: 200,
    maxCpu4NOverN: 7.0,
    maxOpDoubleRatio: 2.5,
    maxOpQuadrupleRatio: 5.5,
    maxAllocQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 10,
    maxBlocksPerNLogN: 10,
    rationale:
      'Retains the original BD-05 250 ms wall budget on 10,000 one-item partitions, evaluated on the median of 9 warmed serial rounds (~15x over Linux EPYC 16.8 ms baseline, well below ~410 ms quadratic). CPU cap (200 ms) and 4N/N CPU growth <= 7.0 (O(n log n) theory 4.71x plus ~1.5x GC/allocation headroom, tightened back from a temporary 7.5 after 12/12 repeats stayed <= 6.08x) separate compute scaling from OS scheduling noise.',
  },
  summarizeVersionChain: {
    maxMedianWallMsAt4N: 300,
    maxMedianCpuMsAt4N: 250,
    maxCpu4NOverN: 7.0,
    maxOpDoubleRatio: 2.5,
    maxOpQuadrupleRatio: 5.5,
    maxAllocQuadrupleRatio: 5.5,
    maxOpsPerNLogN: 15,
    maxBlocksPerNLogN: 15,
    rationale:
      'Retains the original BD-07 300 ms wall budget on 10,000 one-item partitions, evaluated on the median of 9 warmed serial rounds (~6.4x over Linux EPYC 46.7 ms baseline, well below ~810 ms quadratic). CPU cap (250 ms) and 4N/N CPU growth <= 7.0 (O(n log n) theory 4.71x plus ~1.5x GC/allocation headroom, vs quadratic >= 9.0x) separate compute scaling from OS scheduling noise.',
  },
  quadraticControls: {
    minWorkQuadrupleRatio: 10.0,
    minCpu4NOverN: 9.0,
    rationale:
      'Quadratic O(n^2) negative controls over [1000, 2000, 4000] must match functional output and fail both the op/block/alloc scaling gate (max of API op, V8 block, and V8 sampled alloc 4N/N >= 10.0 vs <= 5.5 limit) and the empirical CPU scaling gate (4N/N >= 9.0 vs <= 7.0 limit).',
  },
}

const opts = parseArgs(process.argv.slice(2))
const report = {
  schemaVersion: 2,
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
  // 1. Run serial timing suites first in an uninstrumented V8 isolate.
  const cpTiming = measureTimingSuite(opts.sizes, opts.seed, opts.rounds, opts.warmup, (b, a) =>
    comparePartitions(b, a),
  )
  const vcTiming = measureTimingSuite(opts.sizes, opts.seed, opts.rounds, opts.warmup, (b, a) =>
    summarizeVersionChain([b, a]),
  )

  // Functional parity check on quadratic negative controls.
  const [parityBefore, parityAfter] = buildSeededPartitionedPair(opts.controlSizes[0], opts.seed + opts.controlSizes[0])
  const expectedCp = comparePartitions(parityBefore, parityAfter)
  assert.deepEqual(comparePartitionsQuadraticMapScan(parityBefore, parityAfter), expectedCp)
  assert.deepEqual(comparePartitionsQuadraticIndexedLoop(parityBefore, parityAfter), expectedCp)
  assert.deepEqual(
    summarizeVersionChainQuadraticReachability([parityBefore, parityAfter]),
    summarizeVersionChain([parityBefore, parityAfter]),
  )

  const controlTimings = {
    comparePartitionsQuadraticMapScan: measureTimingSuite(
      opts.controlSizes,
      opts.seed,
      opts.rounds,
      opts.warmup,
      (b, a) => comparePartitionsQuadraticMapScan(b, a),
    ),
    comparePartitionsQuadraticIndexedLoop: measureTimingSuite(
      opts.controlSizes,
      opts.seed,
      opts.rounds,
      opts.warmup,
      (b, a) => comparePartitionsQuadraticIndexedLoop(b, a),
    ),
    summarizeVersionChainQuadraticReachability: measureTimingSuite(
      opts.controlSizes,
      opts.seed,
      opts.rounds,
      opts.warmup,
      (b, a) => summarizeVersionChainQuadraticReachability([b, a]),
    ),
  }

  // 2. Run deterministic API op + V8 precise block scaling in a fresh Worker isolate.
  const det = await measureDeterministicScalingInWorker(opts.seed)

  // Record BD-05 comparePartitions results.
  const cp4N = cpTiming.bySize[String(opts.sizes[2])]
  report.benchmarks.comparePartitions = {
    timing: cpTiming,
    deterministicOps: {
      sizes: det.comparePartitions.sizes,
      runs: det.comparePartitions.runs,
      ratios: det.comparePartitions.ratios,
    },
  }
  check('comparePartitions: op, block and alloc scaling', det.comparePartitions.passed, det.comparePartitions.message)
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

  // Record BD-07 summarizeVersionChain results.
  const vc4N = vcTiming.bySize[String(opts.sizes[2])]
  report.benchmarks.summarizeVersionChain = {
    timing: vcTiming,
    deterministicOps: {
      sizes: det.summarizeVersionChain.sizes,
      runs: det.summarizeVersionChain.runs,
      ratios: det.summarizeVersionChain.ratios,
    },
  }
  check(
    'summarizeVersionChain: op, block and alloc scaling',
    det.summarizeVersionChain.passed,
    det.summarizeVersionChain.message,
  )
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

  // Record quadratic negative controls.
  for (const name of [
    'comparePartitionsQuadraticMapScan',
    'comparePartitionsQuadraticIndexedLoop',
    'summarizeVersionChainQuadraticReachability',
  ]) {
    const timing = controlTimings[name]
    const ops = det[name]
    const rejectedByBound = !ops.passed
    const peakDet4N = Math.max(ops.ratios.total_4N_over_N, ops.ratios.block_4N_over_N, ops.ratios.alloc_4N_over_N)
    report.quadraticControls[name] = {
      timing,
      deterministicOps: { sizes: ops.sizes, runs: ops.runs, ratios: ops.ratios },
      rejectedByOpBound: rejectedByBound,
      rejectionMessage: rejectedByBound ? ops.message : '',
    }
    check(
      `${name}: rejected by deterministic op/block/alloc scaling`,
      rejectedByBound && peakDet4N >= LIMITS.quadraticControls.minWorkQuadrupleRatio,
      `rejected=${rejectedByBound}, ops 4N/N=${ops.ratios.total_4N_over_N}, blocks 4N/N=${ops.ratios.block_4N_over_N}, alloc 4N/N=${ops.ratios.alloc_4N_over_N} (max ${peakDet4N} >= ${LIMITS.quadraticControls.minWorkQuadrupleRatio})`,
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
  console.log('| Benchmark | Sizes (N, 2N, 4N) | Median wall at 4N | Median CPU at 4N | CPU 4N/N | Ops 4N/N | Blocks 4N/N | Alloc 4N/N |')
  console.log('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const [name, entry] of Object.entries(report.benchmarks)) {
    const n4 = String(entry.timing.sizes[2])
    const s4 = entry.timing.bySize[n4]
    console.log(
      `| \`${name}\` | ${entry.timing.sizes.join(', ')} | ${s4.medianWallMs} ms | ${s4.medianCpuMs} ms | ${entry.timing.growth.cpu_4N_over_N}x | ${entry.deterministicOps.ratios.total_4N_over_N}x | ${entry.deterministicOps.ratios.block_4N_over_N}x | ${entry.deterministicOps.ratios.alloc_4N_over_N}x |`,
    )
  }
  for (const [name, entry] of Object.entries(report.quadraticControls)) {
    const n4 = String(entry.timing.sizes[2])
    const s4 = entry.timing.bySize[n4]
    console.log(
      `| \`${name}\` (negative control) | ${entry.timing.sizes.join(', ')} | ${s4.medianWallMs} ms | ${s4.medianCpuMs} ms | ${entry.timing.growth.cpu_4N_over_N}x | ${entry.deterministicOps.ratios.total_4N_over_N}x | ${entry.deterministicOps.ratios.block_4N_over_N}x | ${entry.deterministicOps.ratios.alloc_4N_over_N}x |`,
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
