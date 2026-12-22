# Open Document Bundle Diff — engineering handoff

**State:** Milestones **BD-01 through BD-07** (`0.2.0`) are implemented, hardened against cross-family adversarial review, and verified locally on macOS (`darwin arm64`, Node `v26.8.2`) with **53 automated tests** (unit, acceptance, negative, frozen-input, 10,000-row shuffled parity, 10,000-partition scaling regressions, and seeded property/ground-truth fuzz oracles), reproducible benchmarks (`bench.mjs`), strict TypeScript `NodeNext` declarations (including verbatim `README.md` example compilation), strict Draft 2020-12 JSON Schema (`manifest.schema.json` verified with Ajv 8), and a hardened Node `22.12.0`/`22`/`24` CI workflow (`.github/workflows/ci.yml`). No production readiness or npm publication claim is made until human review and GitHub Actions CI pass on Node `22.12.0`, `22`, and `24`.

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), [testing](TESTING.md), and [roadmap](ROADMAP.md).

## Reproduce and verify

```sh
npm test
node example.mjs
node --expose-gc bench.mjs
npm pack --dry-run
```

Inspect [index.js](../index.js), [src/](../src/), [manifest.schema.json](../manifest.schema.json), [index.d.ts](../index.d.ts), [bench.mjs](../bench.mjs), and [index.test.js](../index.test.js).

## Delivered summary (BD-01..BD-07, hardened `0.2.0`)

- **BD-01..BD-04 (`compare`)**: Backward-compatible with `0.1.0` for plain objects, class instances, cross-realm `node:vm` objects, and error precedence (`incompatible manifests` before duplicate `invalid item`), with static non-leaking errors and deep-frozen input safety.
- **BD-05 (`comparePartitions`)**: Requires explicit top-level `complete: boolean` (preventing silent deletion confirmation when an unreadable partition is omitted from the listing), per-partition completeness, optional `sealed` boundaries, conservative `unknownAfter`/`unknownBefore` fallback (`reason: 'partitionIncomplete' | 'possibleCrossPartitionMove'`), `O(p + n log n)` scaling via `O(p)` precomputation, and combined `replaced` → `renamed` → `moved` tracking.
- **BD-06 (`manifest.schema.json`, `importManifestJsonl`, `importManifestJsonlStream`, `isPartitionedManifest`)**: Exported Draft 2020-12 JSON Schema (raw versioned `$id`) and `./package.json` export; deterministic, atomic sync and async JSONL importers enforcing UTF-8 `maxRowBytes` before `JSON.parse`, `maxItems`, `maxPages`, `maxPartitions`, explicit `revision`/`parentRevision` lineage, contiguous pagination `0..N-1` with required per-page `itemCount` + item `pageIndex` + complete `end.totalItems`, consistent BOM rejection, mixed `string`/`Uint8Array` chunk safety + cross-realm `Uint8Array` support, typed `{ partitioned: boolean }` overloads, and full-structure runtime validation in `isPartitionedManifest`.
- **BD-07 (`summarizeVersionChain`)**: Ordered multi-snapshot (2+) timeline summaries over flat or partitioned snapshots using memoized adjacent-transition reachability (never endpoint-only checks) for both observation soundness and cross-chain move boundary validation, separating observed `removed` + `reappeared` from `unknownAfter` + `accessRecovered`, recording `lastSeenVersion` on delayed removals and `lastAbsentVersion` on additions after unknown gaps, enforcing linear revision lineage once started, and preventing automatic ID reassignment.

## Residual risks and limitations

1. **Untested CI environments:** GitHub Actions CI (`.github/workflows/ci.yml`) has not yet executed on Linux Node `22.12.0`, `22`, and `24`; local runs were on macOS `darwin arm64`, Node `v26.8.2`.
2. **Partitioned-chain delete/re-create model:** Assumes a stable ID is never deleted and re-created in another partition across a sealed boundary; under a looser model more absences would be unprovable.
3. **One-sided sealed partitions:** Partitions listed on only one side of an adjacent transition inherit that side's `sealed` flag (`isPartitionSealedAcross`).
4. **Getter/Proxy inputs (TOCTOU):** Hostile objects with mutating getters or `Proxy` traps across property reads are outside the trust boundary; deserialize plain JSON or import via JSONL for untrusted sources.
5. **Validator regex portability:** `manifest.schema.json` was verified with Ajv 8 (`ajv/dist/2020`); `nonEmptyString` uses ECMA-262 `\S`, which may differ in non-ECMA JSON Schema engines.
6. **Large in-memory heaps:** All operations hold snapshots in RAM (`O(n)` space); heap growth for `10^6+` partition rows was not measured end to end, and out-of-core snapshots remain out of scope.

## Next ticket / action

- **Next unresolved milestone in `BD-01..BD-07`:** None — pending human review and GitHub Actions CI pass on Node `22.12.0`, `22`, and `24`. Future optional work (outside `BD-01..BD-07`): out-of-core external merge diffing or optional downstream adapter packages.
