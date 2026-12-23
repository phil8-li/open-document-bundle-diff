# Architecture

## Contract and module layout

[index.d.ts](../index.d.ts) defines all public TypeScript contracts (strict `NodeNext`), and [manifest.schema.json](../manifest.schema.json) publishes the strict canonical JSON Schema (Draft 2020-12) exported as `open-document-bundle-diff/manifest.schema.json`. Start with [example.mjs](../example.mjs).

- **[index.js](../index.js)**: Pure ESM entry point exporting `compare`, `comparePartitions`, `importManifestJsonl`, `importManifestJsonlStream`, `isPartitionedManifest`, and `summarizeVersionChain`.
- **[src/validation.js](../src/validation.js)**: Structural object checks (`isRecordObject` for `0.1.0`-compatible class/cross-realm inputs; `isPlainObject` for JSONL/options), non-empty string validation, UTF-16 code-unit comparator, flat manifest indexing, pair compatibility checks, option parsers, and full `isPartitionedManifest` guard.
- **[src/partitions.js](../src/partitions.js)**: BD-05 `comparePartitions` implementation with required top-level `complete: boolean`, reusable partition-indexing / boundary helpers, and `O(p)` unsealed-incomplete precomputation.
- **[src/jsonl.js](../src/jsonl.js)**: BD-06 stateful `JsonlManifestAccumulator` (~600 LOC), `importManifestJsonl` (sync string / `Uint8Array` / `Iterable`), and `importManifestJsonlStream` (`AsyncIterable` / object `Iterable`).
- **[src/flat.js](../src/flat.js)**: The flat diff shared by `compare`, `compareAdjacent` and `summarizeVersionChain`.
- **[src/adjacent.js](../src/adjacent.js)**: BD-08 lineage checks and `compareAdjacent` / `compareAdjacentPartitions`.
- **[src/transitions.js](../src/transitions.js)**: BD-08 single-read snapshot capture and `groupTransitions`.
- **[src/version-chain.js](../src/version-chain.js)**: BD-07 `summarizeVersionChain` multi-snapshot state machine supporting both flat and partitioned chains via memoized adjacent-transition reachability plus linear revision-lineage verification.

### Core algorithmic guarantees

1. **Flat diff (`compare`)**: Checks pair compatibility first (preserving `0.1.0` error precedence), indexes both snapshots into `Map`s by caller-assigned stable IDs, iterates the union in UTF-16 code-unit order, and emits `replaced` before `renamed` for doubly changed IDs. Completeness of the missing side controls whether absence is `added`/`removed` vs `unknownBefore`/`unknownAfter`.
2. **Partition-aware diff (`comparePartitions`)**:
   - Requires explicit top-level `complete: boolean` (whether the partition listing itself is complete) so an omitted field can never silently confirm deletion of an unlisted partition.
   - Indexes partitions and items into prototype-safe `Map`s, rejecting duplicate partition IDs and duplicate item IDs across partitions.
   - Precomputes `O(p)` sets of unsealed incomplete partitions per side so every absent item evaluates cross-partition uncertainty in `O(1)`.
   - An item present in `before` (partition `P`) and absent in `after` is marked `removed` **only if**:
     1. `P` is completely observed in `after` (either `after` has `P` with `complete: true`, or `P` is absent from an `after` snapshot whose top-level `complete === true`), **and**
     2. The item cannot have moved into any incomplete partition in `after` — which holds only when `allowCrossPartitionMoves === false`, `P` is `sealed: true` across the transition, or no unsealed incomplete partition (and no `complete: false` top-level partition listing) exists in `after`.
   - Otherwise, absence is reported conservatively as `unknownAfter` with `reason: 'partitionIncomplete'` or `'possibleCrossPartitionMove'`. Symmetric logic governs `added` vs `unknownBefore`.
   - Observed moves across partitions emit `replaced`, `renamed`, then `moved` (`fromPartition`, `toPartition`), and reject any move that violates `allowCrossPartitionMoves: false` or a `sealed: true` boundary.
3. **JSONL manifest import (`importManifestJsonl` / `importManifestJsonlStream`)**:
   - Streams UTF-8 decoding with `{ fatal: true, ignoreBOM: true }` across arbitrary chunk boundaries (including cross-realm `Uint8Array` via `node:util` `types.isUint8Array`), strips `\r\n` / `\n`, flushes pending bytes before string chunks so mixed chunk types never reorder text, and rejects UTF-8 BOMs identically for both byte and string inputs.
   - Enforces `maxRowBytes` on raw UTF-8 byte lengths *before* `JSON.parse` (including unterminated line buffers across chunks), plus `maxItems`, `maxPages`, and `maxPartitions`.
   - Requires a `header` first (with explicit `revision` and `parentRevision: string | null`), homogeneous `revision`/`scope`/`bundle`/`version` on every row, contiguous page markers `0..totalPages-1` with required per-page `itemCount` and item `pageIndex` whenever pagination is active, required `totalItems` on `complete: true` `end` markers, and no trailing lines after `end`.
   - Supports optional `{ partitioned: true | false }` runtime format verification (narrowing the TypeScript return type directly). Fails atomically on any violation (returning no partial output) and sorts finalized `items` and `partitions` by UTF-16 code-unit order.
4. **Version chain (`summarizeVersionChain`)**:
   - Accepts 2+ ordered flat or partitioned snapshots with matching `scope`/`bundle`, distinct `version`s, and linear `revision`/`parentRevision` lineage (once any snapshot carries `revision`, every subsequent snapshot must carry both `revision` and `parentRevision === prev.revision`).
   - Computes pairwise `steps` (preserving all intermediate `unknownBefore`/`unknownAfter`) and per-ID `items` timelines with `observations` (`present` | `absent` | `unknown`), `unknownVersions`, and `events`.
   - For partitioned chains, evaluates reachability across **every adjacent transition** using memoized symbolic unsealed pools (never endpoint-only checks), both for observation soundness (`absent` vs `unknown`) and for cross-chain move boundary validation.
   - Distinguishes `unknownAfter` → `accessRecovered` (continuous presence across an incomplete gap, never inventing deletion) from `removed` → `reappeared` (proven absence followed by later presence), confirms delayed `removed` (with `lastSeenVersion`) and delayed `added` after an unknown gap (with `lastAbsentVersion`), and never reassigns IDs based on equal labels or content keys.

5. **Adjacent comparison (`compareAdjacent`)**: Reads each manifest field once, so the lineage that was checked is the lineage that is reported. A `sealed` boundary only proves a removal when no revision happened in between, which is why the partitioned form needs adjacency too. Manifests have no branch field: a sibling revision is rejected because its `parentRevision` differs from `before.revision`.
6. **Grouped transitions**: Reasons sort as `replaced`, `renamed`, `moved`. Every other reason stands alone, and contradictory rows are rejected. `before` and `after` are copied from the manifests, so an unobserved or absent side is `null` rather than a placeholder version.

### Schema vs runtime contract

`manifest.schema.json` defines the **strict canonical JSON interchange format** (`additionalProperties: false`) for JSONL rows and serialized manifests, and matches every output of `importManifestJsonl` / `importManifestJsonlStream`. The JSONL importer strictly enforces `additionalProperties: false` on every row. In-memory JS APIs (`compare`, `comparePartitions`, `summarizeVersionChain`) remain structurally open to extra properties on caller objects (and accept class instances and cross-realm objects) to preserve `0.1.0` compatibility and TypeScript structural typing.

Expected complexity: `O(n log n)` time and `O(n)` space for `compare`, `comparePartitions` (`O(p + n log n)`), and `importManifestJsonl`; `O(k * (p + n) + n log n)` time and `O(k * (p + n))` space for `summarizeVersionChain` over `k` snapshots.

## Reuse assessment

Evaluated real open-source packages directly against the public npm registry (`https://registry.npmjs.org/<pkg>`, queried `2026-12-22`; publish dates taken from the public registry `time[latest]` field) against this repository's synthetic acceptance story (incomplete coverage, partition move boundaries, paginated JSONL with atomic lineage checks, multi-version access recovery, and zero-dependency offline installability):

| Package | Latest version (2026-12-22) | License | Homepage / Repository | Public registry `time[latest]` | Fit against acceptance story & integration tradeoff |
| --- | --- | --- | --- | --- | --- |
| `diff` (`jsdiff`) | `9.0.0` | `BSD-3-Clause` | https://github.com/kpdecker/jsdiff | `2026-04-13` | Compares text/token/array sequences by positional LCS. No stable item IDs, no partial-coverage uncertainty (`unknownBefore`/`unknownAfter`), no partition move soundness. **Tradeoff:** Optional downstream complement for showing line/word diffs *after* this library establishes item identity and `replaced` status. |
| `jsondiffpatch` | `0.7.7` | `MIT` | https://github.com/benjamine/jsondiffpatch | `2026-10-29` | Structural JSON object/array diff with optional `objectHash` matching. Assumes complete snapshots (omission always means delete) and has no partition completeness or version-chain access-recovery semantics. **Tradeoff:** Good alone for complete generic JSON documents; unsuitable for partial-access bundle manifests. |
| `fast-json-patch` | `3.2.0` | `MIT` | https://starcounter-jack.github.io/JSON-Patch/ | `2026-12-17` | Generates/applies RFC 6902 JSON Patch operations (`add`/`remove`/`replace`/`move`). Assumes closed-world complete trees; cannot express `unknownAfter` or conservative cross-partition uncertainty. **Tradeoff:** Useful only if a consumer explicitly wants RFC 6902 patches over complete snapshots. |
| `rfc6902` | `6.0.0` | `MIT` | https://github.com/chbrown/rfc6902 | `2026-12-14` | Another RFC 6902 diff/patch library with similar closed-world JSON pointer assumptions. Cannot distinguish unreadable partitions from deletions. **Tradeoff:** Same closed-world limitation as `fast-json-patch`. |
| `microdiff` | `1.6.0` | `MIT` | https://github.com/AsyncBanana/microdiff#readme | `2026-08-02` | Lightweight structural object diff. Fast for complete plain objects, but no stable-ID map semantics, no partial coverage, no partition boundaries, and no multi-version state machine. **Tradeoff:** Not a fit for uncertainty-preserving bundle diffs. |
| `ajv` | `8.20.0` | `MIT` | https://ajv.js.org | `2026-04-24` | General JSON Schema validator (`ajv >= 8` via `ajv/dist/2020` supports Draft 2020-12). Strong fit as an **optional** consumer-side validator for `manifest.schema.json` (and used in CI dev verification), but adds runtime dependencies and code-gen/compilation overhead and still cannot enforce cross-row stream invariants (unique IDs across chunks, contiguous pagination, per-page item counts, pre-parse `maxRowBytes` limits). **Tradeoff:** Export standard Draft 2020-12 `manifest.schema.json` so consumers can validate with `ajv` (`ajv/dist/2020`) optionally while keeping the core zero-dependency. |
| `jsonlines` | `0.1.1` | `MIT` | https://github.com/LinusU/node-jsonlines#readme | `2017-06-14` | Node stream transform for JSON Lines. Stale (`0.1.1`, last published `2017-06-14`), no built-in `maxRowBytes` pre-parse guard, emits rows incrementally (breaking atomic all-or-nothing failure on corrupt trailing rows), and relies on legacy Node streams. **Tradeoff:** A self-contained (~600 LOC) zero-dependency `TextDecoder` + bounded-buffer accumulator in `src/jsonl.js` gives atomic failure, strict UTF-8 validation, pre-parse `maxRowBytes`, per-page count verification, and sync + `AsyncIterable` support with zero external deps. |
| `ndjson` | `2.0.0` | `BSD-3-Clause` | https://github.com/ndjson/ndjson.js | `2020-08-15` | Legacy Node stream NDJSON parser (`through2`/`split2` dependency chain). Emits partial rows before EOF, lacks pre-parse UTF-8 byte limits and pagination/lineage invariants. **Tradeoff:** Rejected for core to preserve zero runtime dependencies and atomic failure semantics. |

**Decision:** Keep the core 100% zero-dependency and offline-installable. Export standard `manifest.schema.json` (Draft 2020-12) so downstream hosts can optionally validate it with `ajv >= 8` (`ajv/dist/2020`) and pair diff results with `diff`/`jsondiffpatch` for content-level display after identity and coverage are established.

## Trust boundary

Accept plain JSON, structural JS objects, or UTF-8 JSONL streams from a caller that has authorized the input and chosen its revision ordering. Never resolve network locations, touch the filesystem, or assume an ID proves access. Scope/bundle/revision equality is an integrity check only. The host owns permissions, persistence, evidence collection, human decisions, and redaction.

- **No identifier leakage:** Every thrown `Error` uses a static, generic message describing only the structural fault (e.g., `'invalid manifest'`, `'malformed jsonl row'`, `'partition boundary violation'`). `JSON.parse` `SyntaxError` messages are caught and replaced so V8 never echoes raw caller JSON snippets.
- **Atomic failure:** Invalid input, duplicate IDs, boundary violations, or truncated/corrupted streams fail the entire call with zero partial results and zero mutation of caller inputs.
- **Optional adapters:** Any future transport or storage adapters must live behind optional entry points and keep core tests passing with zero dependencies.

## Residual risks and explicit model assumptions

1. **GitHub Actions runtime coverage:** CI (`.github/workflows/ci.yml`) targets Node `22.12.0`, `22`, and `24` on `ubuntu-latest`, but has not yet executed on GitHub Actions; local verification ran on macOS `darwin arm64` with Node `v26.8.2`.
2. **Partitioned-chain delete/re-create model:** The partitioned version-chain model assumes a stable item ID is never deleted in one partition and re-created in a different partition across a sealed boundary (it may be deleted and re-created within its reachable partition trajectory). Under a looser model where deleted IDs can re-materialize behind sealed boundaries, more absences would be unprovable.
3. **One-sided sealed partitions:** When a partition ID is listed on only one side of an adjacent transition (e.g. present in `before` with `sealed: true` and absent in `after`), `isPartitionSealedAcross` takes the listed side's `sealed` flag. Callers that change a partition's seal status while omitting it from a listing must represent it explicitly.
4. **Getter/Proxy inputs (TOCTOU):** Passing hostile JS objects with stateful getters or `Proxy` traps that return different values across property reads (e.g. between `compare`'s `assertCompatiblePair` check and `indexFlatManifest`) is outside the trust boundary; callers handling untrusted JS objects should pass plain deserialized JSON or import via `importManifestJsonl`.
5. **Regex portability across JSON Schema validators:** `manifest.schema.json` was verified in strict Draft 2020-12 mode with Ajv 8 (`ajv/dist/2020`). The `nonEmptyString` `pattern: "\\S"` follows ECMA-262 regex semantics; non-ECMA validators may classify Unicode whitespace differently.
6. **Very large in-memory heaps (`10^6+` partitions/items):** All operations index snapshots in RAM (`O(n)` space). While `importManifestJsonl` bounds memory via `maxRowBytes`, `maxItems`, `maxPages`, and `maxPartitions`, end-to-end heap growth for `10^6+` partition rows was not measured and out-of-core snapshots remain out of scope.
