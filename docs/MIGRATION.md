# Upgrading

## Unreleased (BD-14, version remains 0.3.0)

No public API, TypeScript declaration, schema, or runtime behavior changed. Downstream callers do not need to change any code.

Test suite assertions changed to eliminate wall-clock flakiness under CPU contention (BD-14):

- `test/partitions.test.js` — `BD-05 regression: comparePartitions scales near-linearly across 10,000 one-item partitions (no quadratic scan)`: replaced `assert.ok(elapsedMs < 250, ...)` with Proxy/collection/Object operation-count, V8 precise bytecode block execution, and V8 `HeapProfiler` sampled allocation bounds at 10,000 partitions and over seeded `N, 2N, 4N` (`250, 500, 1000`) growth ratios (`2N/N <= 2.5`, `4N/2N <= 2.5`, `4N/N <= 5.5` for ops/blocks; `4N/N <= 5.5` for sampled allocations). All functional assertions remain unchanged.
- `test/version-chain.test.js` — `BD-07 regression: summarizeVersionChain over 10,000 one-item partitions all removed completes without quadratic blowup`: replaced `assert.ok(elapsedMs < 300, ...)` with Proxy/collection/Object operation-count, V8 precise bytecode block execution, and V8 `HeapProfiler` sampled allocation bounds at 10,000 partitions and over seeded `N, 2N, 4N` (`250, 500, 1000`) growth ratios (`2N/N <= 2.5`, `4N/2N <= 2.5`, `4N/N <= 5.5` for ops/blocks; `4N/N <= 5.5` for sampled allocations). All functional assertions remain unchanged.
- `test/adapters.test.js` — `BD-11: small files built to waste time are refused or finish quickly`: replaced `assert.ok(performance.now() - started < 20_000)` with deterministic bounds on PDF `RegExp.prototype.exec` calls (`<= 32` per unclosed-token fixture) and XLSX SHA-256 bytes hashed (`< 10_000_000` bytes). All functional assertions remain unchanged.

Absolute wall-clock limits (`< 250 ms` for `comparePartitions` and `< 300 ms` for `summarizeVersionChain` at 10,000 partitions) now live in the dedicated serial performance job (`npm run bench:perf`, `scripts/bench-perf.mjs`).

## 0.2.0 to 0.3.0

You don't need to change valid calls. Every 0.2.0 export keeps its result shape and error messages. One invalid input is newly rejected: `summarizeVersionChain` throws `broken revision lineage` when the first snapshot's parent is a later snapshot in the chain, because that history is a loop.

Consider these changes:

- **Audit trails and graphs:** `compare` never checked `revision` or `parentRevision`, so it may span several revisions. Switch to `compareAdjacent` where the result must describe one step. It throws `broken revision lineage`, `reversed revision lineage`, `duplicate revision in chain` or `invalid revision lineage` when the pair doesn't qualify.
- **One entry per file:** replace your own grouping of `changes` with `transitions` or `groupTransitions`. Read `contentChanged === null` as "not comparable", not as "unchanged".
- **Large listings:** replace two `importManifestJsonlStream` calls and `compare` with `compareJsonlStreams`. Set `maxItems`; its default is still 100,000. With `onRow`, act on rows only after the promise resolves. When a listing has several faults, the two may report a different one first.
- **Schema `$id`:** it now ends in `/main/manifest.schema.json`. Update any validator that registers the schema by `$id`. The rules are the same.

## 0.1.0 to 0.2.0

- `compare` works as before. Values that are not objects now throw `invalid manifest` instead of a `TypeError`.
- `PartitionedManifest` needs a top-level `complete`, so a missing flag can't confirm a deletion.
- Imported manifests carry `revision` and `parentRevision`. Pass `{ partitioned: false }` or `{ partitioned: true }` to narrow the TypeScript result for `compare` or `comparePartitions`.
