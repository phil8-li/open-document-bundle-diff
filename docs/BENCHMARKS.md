# Benchmarks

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
