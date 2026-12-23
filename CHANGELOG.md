# Changelog

## Unreleased (BD-14, version remains 0.3.0)

No public API or package version change.

### Changed

- Replaced load-sensitive wall-clock assertions in `npm test` (BD-05 10,000-partition `< 250 ms`, BD-07 10,000-partition `< 300 ms`, and BD-11 pathological adapter `< 20,000 ms`) with exact API operation counts (including `Array` iterators/shifts and `Object` enumeration/copy methods), exact V8 precise bytecode inner basic-block counts (`Profiler.startPreciseCoverage`, summing `ranges[1..]` to exclude inlining-sensitive function-entry `ranges[0]`), V8 sampled allocated bytes (`HeapProfiler.startSampling`), regex-scan counts, and hashed-byte bounds over seeded inputs while keeping all functional assertions. Pure non-allocating native C++ scans (such as `String.prototype.includes`) remain covered by the serial `performance` job.
- Updated documentation to reflect the 2026-12-23 passing GitHub Actions push workflow on `ubuntu-latest` at `a994670` and the new repeatable performance suite.

### Added

- In-process API operation, V8 precise block, and V8 sampled allocation scaling harness (`test/perf-harness.js`, `test/perf-workload.js`) and deliberately quadratic negative controls (`test/perf-controls.js`, `test/performance.test.js`) covering Proxy scans, Map scans, `for...of`, indexed loops, `reduce`, `map().includes()`, array spread/concat copying accumulators, object spread/assign/keys/values, `values()` spread, quadratic version-chain reachability, and unhashed XLSX shared-string expansion (BD-14).
- Separate repeatable performance script `scripts/bench-perf.mjs` (`npm run bench:perf`) with strict CLI argument validation and dedicated serial `performance` CI job on `ubuntu-24.04` with fixed Node.js `24.22.3`, multi-round medians, CPU time, `N / 2N / 4N` growth ratios (`<= 7.0x`), quadratic negative controls, stated wall/CPU limits, and pinned-SHA raw JSON artifact upload (BD-14).

## 0.3.0

Nothing was removed. Results from 0.2.0 calls are unchanged, except that a looped revision history is now rejected. See [upgrading](docs/MIGRATION.md).

### Added

- `compareAdjacent` and `compareAdjacentPartitions` compare a snapshot with its direct child revision and reject any other lineage (BD-08).
- `groupTransitions`, and `transitions` on adjacent results, give one entry per ID with both observed identities (BD-08).
- `compareJsonlStreams` compares JSONL listings larger than memory. `open-document-bundle-diff/spill` stores its temporary files (BD-09).
- `comparePdfPages` reports layout, content and extraction changes separately (BD-10).
- `open-document-bundle-diff/adapters` reads PDF, Word and Excel files into manifests with provenance and a list of unsupported content (BD-11).
- `proposeIdentityCandidates` and `adjudicateCandidates` suggest matches for files that lost their IDs and record a person's decisions (BD-12).
- A revision explorer in `demo/`, and `open-document-bundle-diff/browser` (BD-13).

### Changed

- The core no longer imports any Node module.
- The schema `$id` points to the `main` branch, because the `v0.2.0` tag it named was never created.

### Fixed

- `summarizeVersionChain` rejects a history whose first parent is a later revision in the same chain. It used to report removals from it (BD-07).
- Links in the README and docs that were broken in the installed package.

## 0.2.0

- `comparePartitions` (BD-05), `importManifestJsonl` and `importManifestJsonlStream` with a JSON Schema (BD-06), and `summarizeVersionChain` (BD-07).

## 0.1.0

- `compare` for flat manifests (BD-01 to BD-04).
