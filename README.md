# Open Document Bundle Diff

Compare versioned manifests by stable item identity while preserving uncertainty about incomplete listings, partition boundaries, paginated JSONL imports, and multi-version timelines.

Release managers compare build attachments. Editors compare publishing packages where names recur, items move across folders, exports paginate in chunks, and access can disappear and recover between exports.

## Run locally

Node.js 22.12+ or 24. No accounts, paid APIs, model calls, or required runtime dependencies. The `private` npm flag prevents accidental registry publication.

```sh
npm test
node example.mjs
node bench.mjs
npm pack
```

Install the resulting tarball in a separate ESM project with `npm install /absolute/path/to/open-document-bundle-diff-0.2.0.tgz`. Import using the package name. No npm registry availability is implied.

```js
import {
  compare,
  comparePartitions,
  importManifestJsonl,
  summarizeVersionChain,
} from 'open-document-bundle-diff'

// Flat manifest comparison (BD-01..BD-04)
const before = {
  scope: 'demo',
  bundle: 'release',
  version: '1',
  complete: true,
  items: [{ id: 'manual', label: 'Manual.pdf', content: 'revision-a' }],
}
console.log(compare(before, { ...before, version: '2', complete: false, items: [] }))

// Partition-aware comparison (BD-05)
const pDiff = comparePartitions(
  {
    scope: 'demo',
    bundle: 'release',
    version: '1',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: true, items: [{ id: 'a1', label: 'A.pdf', content: 'r1' }] },
      { id: 'folder-b', complete: true, sealed: true, items: [{ id: 'b1', label: 'B.pdf', content: 'r1' }] },
    ],
  },
  {
    scope: 'demo',
    bundle: 'release',
    version: '2',
    complete: true,
    partitions: [
      { id: 'folder-a', complete: false, items: [] },
      { id: 'folder-b', complete: true, sealed: true, items: [] },
    ],
  },
)
console.log(pDiff)

// Deterministic JSONL import with explicit revision lineage (BD-06)
const v3 = importManifestJsonl(
  [
    { type: 'header', scope: 'demo', bundle: 'release', version: '3', revision: 'r3', parentRevision: 'r2', expectedPages: 1 },
    { type: 'page', revision: 'r3', pageIndex: 0, itemCount: 1, complete: true },
    { type: 'item', revision: 'r3', pageIndex: 0, id: 'manual', label: 'Manual.pdf', content: 'revision-a' },
    { type: 'end', revision: 'r3', complete: true, totalPages: 1, totalItems: 1 },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n') + '\n',
)

// Version chain timeline summary (BD-07)
const summary = summarizeVersionChain([
  { ...before, revision: 'r1', parentRevision: null },
  { ...before, version: '2', revision: 'r2', parentRevision: 'r1', complete: false, items: [] },
  v3,
])
console.log(summary.items)
```

## Public API

See [index.d.ts](index.d.ts) and [manifest.schema.json](manifest.schema.json) for full type and schema contracts.

- **`compare(before, after)`** — Indexes flat manifests by caller-assigned stable IDs in UTF-16 code-unit sort order. Emits `replaced` before `renamed` when both changed. Maps absence on an incomplete side to `unknownBefore` or `unknownAfter`. Exposes `complete: before.complete && after.complete` even when `changes` is empty.
- **`comparePartitions(before, after, options?)`** — Compares `PartitionedManifest` snapshots requiring an explicit top-level `complete: boolean` (whether the partition listing itself is complete) plus per-partition `complete` flags and optional `sealed` boundaries. Defaults to `allowCrossPartitionMoves: true` so missing items in a complete partition fall back conservatively to `unknownAfter` (`reason: 'possibleCrossPartitionMove'`) whenever an unsealed partition (or the partition list itself) is incomplete. Confirms deletion only when cross-partition moves into an incomplete partition are impossible (`allowCrossPartitionMoves: false` or `sealed: true` boundary). Emits `replaced`, `renamed`, then `moved` for doubly/triply changed IDs.
- **`compareAdjacent(before, after, options?)`** — Compares a snapshot with its direct child revision. Accepts two flat or two partitioned manifests (`compareAdjacentPartitions` accepts only the latter). Requires a `revision` on both and `after.parentRevision === before.revision`, and throws on a skipped, reversed, sibling, repeated or malformed revision. Returns the raw `changes` plus `transitions`: exactly one entry per changed ID, with both observed identities, ordered `reasons`, and `contentChanged`.
- **`groupTransitions(diff, { before, after }?)`** — Groups the raw rows from `compare` or `comparePartitions` into one entry per ID. Pass the manifests to attach identities and versions; without them, the result holds only what the raw rows prove.
- **`importManifestJsonl(input, options?)`** and **`importManifestJsonlStream(input, options?)`** — Deterministic, atomic JSON Lines importers accepting strings, `Uint8Array`s, sync iterables, or async streams (`importManifestJsonlStream` requires an `AsyncIterable` or object `Iterable`, rejecting raw primitive strings). Enforce `maxRowBytes` (UTF-8 byte length before `JSON.parse`), `maxItems`, `maxPages`, `maxPartitions`, explicit revision lineage (`revision`, `parentRevision`), contiguous pagination (`0..N-1`) with required per-page `itemCount` and item `pageIndex`, required `totalItems` on complete `end` markers, homogeneous `scope`/`bundle`/`version`/`revision`, and consistent rejection of UTF-8 BOMs across both byte and string inputs. Pass `{ partitioned: false }` or `{ partitioned: true }` to validate format at runtime and narrow the TypeScript return type directly to `ImportedFlatManifest` or `ImportedPartitionedManifest`. Fail atomically with zero caller identifiers in error messages.
- **`isPartitionedManifest(manifest)`** — Runtime type guard validating the full `PartitionedManifest` structure (required `complete: boolean`, valid partitions and items, no `items` field).
- **`summarizeVersionChain(snapshots, options?)`** — Summarizes an ordered chain of 2+ flat or partitioned snapshots into pairwise `steps` and per-ID `items` timelines. Evaluates partitioned reachability across every adjacent transition (never endpoint-only checks), separates `removed` + `reappeared` from `unknownAfter` + `accessRecovered`, records `lastSeenVersion` on delayed removals and `lastAbsentVersion` on additions after unknown gaps, enforces linear revision lineage once any snapshot carries a `revision`, and never performs automatic ID reassignment.
- **`open-document-bundle-diff/manifest.schema.json`** — Exported JSON Schema (Draft 2020-12) defining the strict canonical JSON interchange format (`additionalProperties: false`) for flat manifests, partitioned manifests, and JSONL record rows. In-memory JS APIs (`compare`, `comparePartitions`, `summarizeVersionChain`) remain structurally open to extra properties on caller objects for `0.1.0` compatibility.
- **`open-document-bundle-diff/package.json`** — Exported package metadata.

### Endpoint or adjacent?

`compare` and `comparePartitions` answer "how do these two snapshots differ?" They never look at `revision` or `parentRevision`, so the pair may have any number of revisions between them. `compareAdjacent` answers "what did this one revision change?" and refuses a pair that cannot support that claim. Use it whenever the answer feeds an audit trail or a dependency graph.

When feeding a graph, read `transitions`, not `changes`. A file that was replaced and renamed has two raw rows but is one new version. `contentChanged` is `true` when the content key changed, `false` for a rename or move alone, and `null` when one side is absent or was not observed. Treat `null` as "check `status`", never as "unchanged".

## Guarantees and constraints

- Expected `O(n log n)` time and `O(n)` space for `compare`, `comparePartitions` (including partition-heavy snapshots via `O(p)` precomputation), and `importManifestJsonl`; `O(k * (p + n) + n log n)` for a chain of `k` snapshots.
- `content` is a provider-supplied stable content revision key, not file bytes or a filename. Equal keys never merge distinct IDs.
- Caller inputs are never mutated (verified with deep `Object.freeze`). Internal indexing uses prototype-safe `Map`/`Set` structures.
- Error messages never echo caller text, raw JSON, or item identifiers.

## Benchmarks (observed)

Reproduce locally with `node --expose-gc bench.mjs` (or `npm run bench`). Measured on macOS (`darwin arm64`, Apple M5 Pro, 15 CPUs), Node.js `v26.8.2`, warmed-up GC-baselined runs over synthetic fixtures in [bench.mjs](bench.mjs):

| Operation | Input size | Wall time | Heap delta | RSS |
| --- | --- | ---: | ---: | ---: |
| `compare` | 10,000 items (10% changed) | 2.55 ms | +6.70 MB | 109.6 MB |
| `comparePartitions` | 10,000 items across 20 partitions | 3.50 ms | +7.52 MB | 109.8 MB |
| `comparePartitions (partition-heavy)` | 10,000 one-item partitions (all removed) | 4.03 ms | +16.72 MB | 110.3 MB |
| `importManifestJsonl` | 10,000 shuffled rows, 10 pages (~1.09 MB UTF-8) | 6.06 ms | +5.19 MB | 109.0 MB |
| `summarizeVersionChain` | 5 versions x 2,000 items (10,000 observations) | 2.91 ms | +6.51 MB | 109.0 MB |
| `summarizeVersionChain (partition-heavy)` | 2 versions x 10,000 one-item partitions (all removed) | 11.01 ms | +33.27 MB | 115.1 MB |

**Limitations:** All operations hold the indexed snapshot map in RAM (`O(n)` memory, bounded during JSONL import by `maxRowBytes`, `maxItems`, `maxPages`, and `maxPartitions`). Multi-gigabyte out-of-core snapshots are out of scope. Timing varies with CPU, V8 tier-up, and Node version; local measurements above are from Node `v26.8.2` only (Node `22.12.0`, `22`, and `24` are configured in `.github/workflows/ci.yml` and not locally benchmarked on this host).

## Migration notes

- `compare(before, after)` is backward-compatible with `0.1.0` (`BD-01`..`BD-04`) for plain objects, class instances, cross-realm objects, and `0.1.0` error precedence (`incompatible manifests` before duplicate `invalid item`). Invalid non-object inputs (`null`, primitives, arrays) now throw a clean `Error('invalid manifest')` instead of a raw `TypeError`.
- Existing callers do not need to change anything to adopt `comparePartitions`, `importManifestJsonl`, `importManifestJsonlStream`, `isPartitionedManifest`, or `summarizeVersionChain`; all new APIs are additive exports introduced in `0.2.0`.
- `PartitionedManifest` requires an explicit top-level `complete: boolean` (whether the partition listing itself is complete) so an omitted listing flag can never silently confirm deletion of an unreadable, unlisted partition.
- Imported manifests carry `revision` and `parentRevision` alongside `scope`, `bundle`, `version`, and `complete`. Pass `ImportedManifest` directly into `summarizeVersionChain`, or pass `{ partitioned: false }` / `{ partitioned: true }` to `importManifestJsonl` (or narrow with `isPartitionedManifest`) to pass directly into `compare` / `comparePartitions` under strict TypeScript.

## Start contributing

Read [AGENTS.md](AGENTS.md), [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), [testing](docs/TESTING.md), and [roadmap](docs/ROADMAP.md). See the [API](index.d.ts) and [JSON Schema](manifest.schema.json). [MIT](LICENSE).
