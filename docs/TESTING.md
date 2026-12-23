# Verification

Run these commands in a disposable clean clone with Node.js 22.12+ or 24. No installation is needed to test the core.

```sh
npm test
node example.mjs
node bench.mjs
npm pack --dry-run
npm pack
```

Install the tarball in an empty ESM project (`npm init -y && npm pkg set type=module && npm install /abs/path/to/open-document-bundle-diff-0.2.0.tgz`). Copy the package-name import example from `README.md` to `smoke.mjs` and run `node smoke.mjs` from there. Confirm that it runs without the source checkout, verify `open-document-bundle-diff/manifest.schema.json` and `open-document-bundle-diff/package.json` resolve cleanly, validate `manifest.schema.json` with Ajv 8 (`ajv/dist/2020`, strict mode), and verify declarations (including the verbatim `README.md` example) with a strict `NodeNext` TypeScript consumer (`tsc --noEmit`). Inspect packed files for unintended data, absolute paths, temp files, or private imports.

Continuous integration (`.github/workflows/ci.yml`) runs this entire workflow on Node `22.12.0`, `22`, and `24` (including `npm ci`, `npm test`, `node example.mjs`, `node bench.mjs`, exact packed allow-list assertion, packed ESM smoke test, strict TypeScript `NodeNext` check with pinned `typescript@5.8.3`, and strict Draft 2020-12 validation with pinned `ajv@8.20.0`).

## Acceptance cases

- **BD-01..BD-04:** Next listing omits a manual because coverage is incomplete (`complete: false`) → `unknownAfter`. Identical labels/content with different IDs never merge. Doubly changed ID emits `replaced` before `renamed`. Incomplete coverage is exposed even with zero changes. `compare` preserves `0.1.0` compatibility for class instances, cross-realm objects, and error precedence.
- **BD-05:** Folder A is unreadable (`complete: false`) and folder B is complete (`complete: true`). Top-level `complete: boolean` is required (omitted `complete` is rejected; `complete: false` with omitted folder A reports `unknownAfter`, never `removed`). Default `comparePartitions` marks omissions in both A (`partitionIncomplete`) and B (`possibleCrossPartitionMove`) as `unknownAfter`. Confirm B deletion only when movement into A is impossible (`allowCrossPartitionMoves: false` or `sealed: true` boundary). Combined move + rename + replace emits `replaced`, `renamed`, `moved`. Scales near-linearly (`O(p + n log n)`) on partition-heavy inputs.
- **BD-06:** `manifest.schema.json` validates Draft 2020-12 structure in strict Ajv 8 mode. Shuffled 10,000-row paginated JSONL fixture split into irregular UTF-8 byte chunks produces deep-equal output to batch manifests and batch `compare`. Duplicate IDs across chunks, interrupted pagination (missing `end`, missing page index, missing page `itemCount`, lost page items, missing item `pageIndex`, missing `totalItems` on complete `end`), mixed revisions/scopes/bundles/versions, oversized UTF-8 rows (`maxRowBytes`), `maxItems`/`maxPartitions` overflow, UTF-8 BOMs (both bytes and strings), split code points across mixed `Uint8Array`/`string` chunks, and malformed JSON all fail atomically without leaking caller text.
- **BD-07:** `complete (present) -> incomplete (unseen) -> complete (present)` classifies as `accessRecovered` with `continuousPresence: true`, `observedRemovalCount: 0`, and intermediate unknowns preserved in both `steps` and `observations`. `complete (present) -> complete (absent) -> complete (present)` records `removed` then `reappeared`. `complete (present) -> incomplete (unseen) -> complete (absent)` confirms `removed` at v3 with `lastSeenVersion`. `complete (absent) -> incomplete (unseen) -> complete (present)` records `added` with `lastAbsentVersion`. Partitioned chains evaluate reachability across every adjacent transition (never endpoint-only seal checks). Linear revision lineage is enforced once started. No automatic ID reassignment.

## Negative test requirements

- Reject duplicate IDs, mismatched scope or bundle, same revision comparisons, and empty content identifiers without leaking caller text.
- Compare independently of input order. Equal labels or content must never merge different IDs.
- Emit `added`, `removed`, `replaced`, and `renamed` where justified. Return both `replaced` and `renamed` when both changed.
- If the absent side is incomplete, use `unknownBefore` or `unknownAfter`. Expose incomplete coverage even when no changes were found.

## Before a release

Replay previous examples. Compare expected JSON outputs and errors, including unknown states. Test frozen input and repeated calls. Report operating system, Node version, and test count. Mark untested environments explicitly. Run at least one independent oracle or property test for each new algorithm. Include one minimized regression for every bug found.

## Test suite inventory

- `index.test.js`: 9 tests covering BD-01..BD-04 (original 6 reference tests preserved verbatim + frozen-input/non-leakage hardening + 2 `0.1.0` compatibility regressions for class/cross-realm inputs and error precedence) and orchestrating all modular suites below.
- `test/partitions.test.js`: 14 tests covering BD-05 acceptance scenarios, sealed boundaries, mid-transition unsealing, symmetric `unknownBefore`, top-level incomplete listings, combined moves, prototype-safe IDs, negative rejections, required `complete` regression, 10,000-partition near-linear scaling regression, and `isPartitionedManifest` guard regression.
- `test/jsonl.test.js`: 11 tests covering BD-06 JSON Schema structure and contract parity, CRLF and split multi-byte UTF-8 streaming (sync + async), partitioned manifest import, shuffled 10,000-row paginated parity against batch output, 14+ atomic negative failure modes, interrupted-page/per-page `itemCount`/`pageIndex`/`totalItems` regressions, `maxPartitions` regression, `partitioned` format option regression, mixed `string`/`Uint8Array` + cross-realm `Uint8Array` regression, and consistent BOM rejection regression.
- `test/version-chain.test.js`: 15 tests covering BD-07 access recovery, removal + reappearance, delayed removal confirmation, edits during gaps, partitioned chain moves vs isolated removals, no ID reassignment, initial/trailing unknowns, negative rejections, critical endpoint-sealed source/target/backward regressions, legal unsealed-middle move vs truly sealed boundary violation regressions, omitted `parentRevision` lineage regression, `added.lastAbsentVersion` regression, and 10,000-partition near-linear scaling regression.
- `test/properties.test.js`: 4 seeded property + independent oracle suites covering BD-05 (50 random partitioned pairs vs soundness & naive complete oracle), BD-06 (40 random shuffled/chunked flat & partitioned streams vs canonical batch oracle), BD-07 flat (60 random multi-version chains vs timeline soundness invariants), and BD-07 partitioned ground-truth fuzz (1,500 random chains with per-snapshot `sealed`, `complete`, and listing-completeness flags vs hidden ground-truth trajectories).

- `test/transitions.test.js`: 10 tests covering BD-08: the endpoint/adjacent regression, 17 lineage and shape rejections on both manifest forms, single-read getters, replace plus rename, metadata-only changes, unknown sides, contradictory rows, and a 400-pair oracle.

**Total:** 63 tests across all 6 files (`npm test`).

## Local verification environment & untested environments

- **Tested locally:** macOS (`darwin arm64`, Apple M5 Pro), Node.js `v26.8.2` — `npm test` (53/53 pass), `node example.mjs`, `node --expose-gc bench.mjs`, `npm pack --dry-run` (16 files), packed ESM consumer smoke test, strict TypeScript `NodeNext` check (`typescript@5.8.3`, including verbatim `README.md` example), and strict Draft 2020-12 schema check (`ajv@8.20.0`).
- **Untested locally (configured in CI):** Linux (`ubuntu-latest`) runners for Node `22.12.0`, `22`, and `24` via `.github/workflows/ci.yml` — must pass on GitHub Actions before any release.
