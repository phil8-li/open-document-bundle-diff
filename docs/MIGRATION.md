# Upgrading

## `fontKeys: 'glyphs'`

Nothing changes until you pass the option. To start with it, read the older version of each file again with `fontKeys: 'glyphs'`, because its keys never equal stored keys of the default kind. If you compare the two kinds, every page shows as changed, and none as the same. To go back, leave the option out and read the files again, or use the manifests you stored before.

## 0.3.0 to 0.4.0

You don't need to change valid calls. Only `open-document-bundle-diff/adapters` behaves differently (BD-15).

- **More manifests are `complete: false`.** This happens when a listed Office part is missing from the file, or when a PDF page refers to an object that is missing or to a font, picture or annotation stream that is damaged, when a page's size or rotation is missing or malformed, when a page uses a stream whose data is in another file, when a stream's length is missing or wrong, or when damage in the file could hide one object behind another. Before, the first gave a false `removed` and the others looked like an edited or blank page. If you treat `complete: false` as an error, expect it on such files: 6 of 528 PDFs that come with macOS changed from complete to incomplete. Read `unsupportedContent` entries with `coverage: 'none'` for the reason and get the file again.
- **New fields.** `outcome` on the manifest and `coverage` on each `unsupportedContent` entry. Code that compares a whole manifest with a stored one must allow for them. The JSON Schema describes manifests without adapter fields, as before.
- **New kinds** in `unsupportedContent`. A TypeScript `switch` over `UnsupportedKind` that must be exhaustive needs cases for `damagedStream`, `damagedStructure`, `externalStream`, `image` and `missingPart`. A PDF page with a JPEG picture now also has a `streamFilter` entry at `page N resources`.
- **More Office files open.** Part names now match in any case and when percent-encoded, as the format allows. A workbook with such a name used to throw `invalid office document`. Headers, footers, notes and comments are found by what the document says about them, so `paragraphs` can hold text that was left out before.
- **Content keys are unchanged** for files that were read completely, with three exceptions. In each, the old key left something out, so an edit could go unseen. A page gets a new key when its resources or annotations refer to each other in a loop, when it uses a font or picture whose name in the file is `P`, `Parent`, `StructParent` or `StructParents`, or when its content has filters that are not decoded, in a form other than one filter without settings or ASCII85 around Flate. ASCII85 alone also gets a new key. Such a page counts as changed once, when you compare a stored 0.3.0 manifest with a new one. No page in the 23 fixtures is affected. `provenance.parserVersion` is `0.4.0`.
- An unread `outcome` never means "reviewed". Even `full` only says that everything was read and compared.

No assertion from 0.3.0 in `npm test` was changed for BD-15. One that was new in this version was: in `test/unread.test.js`, `BD-15 regression: a negative stream length does not send the reader back` first expected `complete: true` and now expects `complete: false` with `damagedStructure`, because a stream with a wrong length may have been cut short. In `scripts/browser-check.mjs`, new in this version, the check "matches by keyboard" now expects the names of the files after `Marked as the same file` and `Decision cleared`, because the bare words were not read out a second time. BD-14 changed these test assertions and nothing at run time. Test suite assertions changed to eliminate wall-clock flakiness under CPU contention (BD-14):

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
