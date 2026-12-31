# Benchmarks

The alignment prototype of BD-15 was scored for accuracy, not speed. Its results are [in the repository](https://github.com/phil8-li/open-document-bundle-diff/blob/main/fixtures/alignment/README.md).

Measured on a shared Linux x64 machine (AMD EPYC 7B13), Node.js v22.23.2. Times vary with load, so compare rows within one table rather than across machines.

## 1,000,000-row JSONL comparison

Two designs were built and measured before one was kept:

- **A: in-memory maps.** Import both listings, then call `compare`. This is what 0.2.0 offered.
- **B: sorted runs on disk.** Sort 16 MiB batches of items, write each to a temporary file, then merge both sides in ID order. This is `compareJsonlStreams` with `createTempDirSpill`.

Each row is a separate process, so its peak memory is its own. Version 2 of the listing removes 1% of the items, adds 1%, replaces 5% and renames 5%, in scattered order.

| Rows per side | Design | Heap limit | Time | Peak RSS | Temp disk | Result rows |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100,000 | A: in-memory maps | default | 0.86 s | 173 MB | 0 MB | 12,000 |
| 100,000 | B: sorted runs on disk | default | 1.01 s | 131 MB | 15 MB | 12,000 |
| 100,000 | A: in-memory maps | 192 MB | 1.03 s | 166 MB | 0 MB | 12,000 |
| 100,000 | B: sorted runs on disk | 192 MB | 1.04 s | 117 MB | 15 MB | 12,000 |
| 1,000,000 | A: in-memory maps | default | 11.38 s | 736 MB | 0 MB | 120,000 |
| 1,000,000 | B: sorted runs on disk | default | 8.44 s | 195 MB | 153 MB | 120,000 |
| 1,000,000 | A: in-memory maps | 192 MB | out of memory | | | |
| 1,000,000 | B: sorted runs on disk | 192 MB | 9.16 s | 139 MB | 153 MB | 120,000 |

One side is 12 MB at 100,000 rows and 125 MB at 1,000,000 rows. Both designs returned identical rows, checked by SHA-256 over every row in order.

**Kept: B.** Its memory stays near one run plus merge buffers, while A grows with the input and runs out of memory under a 192 MB heap. Their times were close at 100,000 rows, and B was faster at 1,000,000 in these runs.

**Rejected: A** for large inputs. It has two real advantages: it needs no disk, and results are available as objects. It remains the better choice when both listings fit comfortably in memory, which is why `compare` and `importManifestJsonl` stay.

B still has costs. It writes about 1.2 times the size of one listing to disk. Without `onRow`, the result array is held in memory. Without `spill`, the runs are too.

Reproduce with `npm run bench:jsonl` in a checkout. It needs about 400 MB of temporary space.

## 1,000,000-cell spreadsheet diff (BD-21)

On macOS arm64 (Apple M5 Max), Node.js v26.8.2, working tree based on `ab2e808`, `node scripts/bench-xlsx.mjs` measured 6.17 s median and 7.73 s p95 over five runs after one warm-up. The isolated child reported 141.42 MiB peak RSS via `process.resourceUsage().maxRSS`. Exact edit kinds, before/after types, values and formulas matched 80/80 edits with zero false positives (100% precision and recall). A missing or skipped memory measurement fails the limit check. No same-machine baseline was measured.

With `alignColumns: true`, `node scripts/bench-xlsx-columns.mjs` adds two columns to the earlier and four to the later workbook of the same pair (1,040,000 and 1,079,996 cells). On the same machine and Node.js version it found all 6 columns and 80/80 edits with zero false positives, took 2.9 s median over three runs, and peaked at 151.77 MiB in an isolated child. The option reads every sheet once more.

Historical coordinate-only results on Linux x64 (AMD EPYC 7B13, 64 CPUs), Node.js `v24.23.0` (no `--max-old-space-size`), commit `0.6.0` integration, via `node scripts/bench-xlsx.mjs` (seed `20261230`, 1 warm-up + 5 measured rounds, plus an isolated fresh-process `/usr/bin/time -v` Max RSS run from serialized `.xlsx` files so generator memory is excluded):

| Dataset | Cells per side | Median wall | p95 wall | Median CPU | Isolated Max RSS (`/usr/bin/time -v`) | Edit recall | Unchanged cell FPs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Frozen 4-sheet oracle (`bench-xlsx.mjs`) | 1,000,000 | 5.51 s | 6.34 s | 6.35 s | **188.48 MB** (193,008 KB) | 80 / 80 (100%) | 0 (of 999,706) |
| Wide stress (4 sheets × 25k × 10, 20k shared strings, 100 edits) | 1,000,000 | 7.16 s | 7.49 s | — | **161.80 MB** (165,688 KB) | 100 / 100 (100%) | 0 |
| Worst-case row count (1 sheet × 1,000,000 × 1, 100 edits) | 1,000,000 | 8.14 s | — | — | **180.00 MB** (184,312 KB) | 100 / 100 (100%) | 0 |

The frozen 4-sheet workbook pair (~6.67 MB ZIP each) includes 16 row insertions, 16 row deletions, duplicate row blocks, shuffled `sharedStrings.xml`, unchanged formulas, 14 Excel-shifted formulas (0 falsely reported), and 80 injected cell edits (including edits directly adjacent to row insertions).

Reproduce with `npm run bench:xlsx` (or `node scripts/bench-xlsx.mjs --verify-small` for the 13 fast edge-case workbooks).

## In-memory operations

One run each after a warm-up, with `node --expose-gc bench.mjs`.

| Operation | Input size | Time | Heap growth |
| --- | --- | ---: | ---: |
| `compare` | 10,000 items (10% changed) | 7.4 ms | 4.7 MB |
| `compareAdjacent` | 10,000 items (10% changed), with transitions | 12.3 ms | 8.0 MB |
| `comparePartitions` | 10,000 items across 20 partitions | 12.1 ms | 5.6 MB |
| `comparePartitions` | 10,000 one-item partitions, all removed | 16.8 ms | 10.2 MB |
| `importManifestJsonl` | 10,000 shuffled rows, 10 pages (1.09 MB) | 20.4 ms | 5.2 MB |
| `summarizeVersionChain` | 5 versions of 2,000 items | 7.9 ms | 5.7 MB |
| `summarizeVersionChain` | 2 versions of 10,000 one-item partitions | 46.7 ms | 14.9 MB |
| `comparePdfPages` | 2,000 pages, 200 of them blank, one inserted | 11.5 ms | 7.7 MB |
| `proposeIdentityCandidates` | 10,000 items, every ID replaced | 72.3 ms | 19.1 MB |

## Text of pages (BD-16, BD-17)

One run on macOS arm64 (Apple M5 Pro), Node.js v24.22.3, with a load average near 200 from other work. Only processor time is given, because wall time says little under such load. Every page has 300 made-up words.

| Operation | Input | Processor time |
| --- | --- | ---: |
| `comparePdfPages`, `matchEdited` | 1,000 pages, one inserted, printed page numbers moved | 0.9 s |
| `comparePdfPages`, `matchEdited` | the same, and one word edited on every 50th page | 1.6 s |
| `comparePdfPages`, `matchEdited` | the same, and one word edited on every page | 3.5 s |
| `compareText` | 1,000,000 characters each, 500 words changed | 0.3 s |
| `compareText` | 1,000,000 characters each, nothing in common | 0.3 s |

A line with many whole numbers that stands on every page, such as a row of a table, once took time and memory with the square of its length: 100 pages with 200 numbers took 10.9 s in the review that found it. Now 100 pages with 200 numbers take 0.15 s of processor time, 1,000 pages with 100 take 0.5 s, and 10,000 pages with 300 take 18 s and 2.8 GB of memory.

With 10,000 pages of 300 words each, 1.2 GB of memory was in use when 200 of them were edited, and 3 GB when all of them were.

## Reproducible scaling and load investigation (BD-14)

Concurrent local runs on Node.js v24.22.3 exceeded the original 250 ms (BD-05) and 300 ms (BD-07) wall-clock limits on 10,000 one-item partitions (561.2 ms and 629.8 ms), while isolated reruns passed. We tested load sensitivity against algorithmic scaling on Node.js v24.22.3 (darwin arm64, Apple M5 Pro, 15 CPUs, seed `20261223`, 7 warmed rounds per size) across `N = 2,500`, `2N = 5,000`, and `4N = 10,000`, comparing idle runs with 60 concurrent CPU-burner processes:

| Operation | Mode | 2,500 wall / CPU | 5,000 wall / CPU | 10,000 wall / CPU | 4N/N wall | 4N/N CPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `comparePartitions` | Idle | 2.20 / 2.09 ms | 4.62 / 4.78 ms | 8.18 / 8.01 ms | 3.73x | 3.84x |
| `comparePartitions` | Loaded (60 burners) | 3.92 / 3.01 ms | 5.62 / 5.35 ms (max 166.98 ms) | 15.68 / 10.50 ms (max 118.74 ms) | 4.00x | 3.48x |
| `summarizeVersionChain` | Idle | 3.00 / 5.19 ms | 5.93 / 5.93 ms | 13.32 / 14.22 ms | 4.45x | 2.74x |
| `summarizeVersionChain` | Loaded (60 burners) | 3.95 / 3.25 ms | 9.36 / 7.82 ms | 80.23 / 14.88 ms (max 149.01 ms) | 20.30x | 4.58x |

Under contention, CPU time stayed near-linear (`3.48x` and `4.58x` across 4× input growth) and about 31% higher than idle for `comparePartitions` (`10.50 ms` vs `8.01 ms`) and about 5% higher for `summarizeVersionChain` (`14.88 ms` vs `14.22 ms`), while wall time inflated up to 25.7× on individual samples and broke the cold single-shot BD-05 (338.7 ms, 510.3 ms) and BD-07 (307.5 ms) assertions under 120–150 burners. The defect was OS scheduler contention on single-shot wall-clock checks, not quadratic scaling.

### Deterministic checks in `npm test` vs serial performance job (`npm run bench:perf`)

- **Inside `npm test`:** Wall-clock assertions for BD-05, BD-07, and BD-11 are replaced by three in-process work signals plus regex-scan and hashed-byte bounds (`test/perf-harness.js`, `test/perf-controls.js`, `test/performance.test.js`):
  1. **Exact API operation counts:** caller Proxy property reads, `Map`/`Set` operations and iterators, `Array` callbacks (`map`, `reduce`, `flatMap`, `filter`, `some`, `every`, `find`, `forEach`), linear scans (`includes`, `indexOf`, `lastIndexOf`), element copies and shifts (`concat`, `slice`, `splice`, `unshift`, `shift`, `Array.from`), `Array` iterators (`values`, `entries`, `keys`, `Symbol.iterator` / spread), and `Object` enumeration/copy operations (`keys`, `values`, `entries`, `assign`, `fromEntries`, `getOwnPropertyNames`).
  2. **V8 precise bytecode inner block executions (`Profiler.startPreciseCoverage`):** sums inner JS basic-block counters (`ranges[1..]`, excluding function-entry `ranges[0]` which V8 stops reporting when inlining small helpers and resumes on deopt) across repository scripts outside the harness, catching plain indexed `for`/`while` loops that touch no patched APIs while staying exact across cold, warm, and inlined runs.
  3. **V8 sampled allocated bytes (`HeapProfiler.startSampling`, interval 1,024 bytes, including minor/major GC-collected objects):** catches native allocating work that bypasses patched JS methods, such as `{ ...obj }` object-spread accumulators, `JSON.stringify`, or native collection copies.
  Over seeded `N, 2N, 4N` (`250, 500, 1000`) across Node.js v22.12.0, v22.23.5, and v24.22.3, `comparePartitions` measures exact `4.217x` API op growth, exact `4.785x` V8 inner block growth (`5,064 / 11,134 / 24,232`), and `3.495x` sampled allocation growth on Node.js v24.22.3 (`<= 5.5x` bound), and `summarizeVersionChain` measures exact `4.211x` API op growth, exact `4.475x` V8 inner block growth (`12,482 / 26,462 / 55,859`), and `2.978x` sampled allocation growth on Node.js v24.22.3 (`<= 5.5x` bound), while functionally identical quadratic negative controls (including `{ ...seen, [id]: true }`, `Object.assign`, `Object.keys`, `Object.values`, and `[...list.values()]`) fail the scaling bound. Non-allocating native C++ work inside `O(n)` JS blocks (for example scanning a pre-built or growing string with `String.prototype.includes` when no allocation occurs) is not counted by the in-process harness and is covered by the serial `performance` job below.
- **Serial performance job (`npm run bench:perf`, `scripts/bench-perf.mjs`):** Runs 3 warm-up rounds plus 9 serial rounds in an uninstrumented V8 isolate on seeded `N = 2,500`, `2N = 5,000`, `4N = 10,000` (and `[1000, 2000, 4000]` for quadratic negative controls), plus API op, V8 inner block, and sampled allocation scaling in an isolated worker thread, writing a raw JSON report (`--out`). Limits and rationale:
  - `comparePartitions` at 10,000 partitions: median wall `< 250 ms` (retains the original BD-05 budget on a 9-round median, ~15× headroom over AMD EPYC 16.8 ms and well below ~410 ms quadratic), median CPU `< 200 ms`, CPU `4N/N <= 7.0x` (theoretical `O(n log n)` 4.71× plus ~1.5× GC/allocation headroom; tightened back from an interim 7.5× after repeated runs stayed `<= 6.51x`), op, block, and sampled allocation `4N/N <= 5.5x`.
  - `summarizeVersionChain` at 10,000 partitions: median wall `< 300 ms` (retains the original BD-07 budget on a 9-round median, ~6.4× headroom over AMD EPYC 46.7 ms and well below ~810 ms quadratic), median CPU `< 250 ms`, CPU `4N/N <= 7.0x`, op, block, and sampled allocation `4N/N <= 5.5x`.
  - Quadratic negative controls (`comparePartitionsQuadraticMapScan`, `comparePartitionsQuadraticIndexedLoop`, `summarizeVersionChainQuadraticReachability`): must match functionally and fail both op/block/alloc scaling (`max(ops 4N/N, blocks 4N/N, alloc 4N/N) >= 10.0x`) and CPU growth (`4N/N >= 9.0x`; observed `13.439x`, `14.786x`, and `23.3x` on Node.js v24.22.3 in `perf-report-node24.json`).
- **CI separation:** `.github/workflows/ci.yml` keeps the functional `verify` matrix (`22.12.0`, `22`, `24`) free of wall-clock checks and runs `scripts/bench-perf.mjs` in a separate serial `performance` job on fixed `ubuntu-24.04` and Node.js `24.22.3`, uploading the raw JSON report as an artifact with all workflow actions pinned to full commit SHAs.
