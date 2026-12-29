# Open Document Bundle Diff

Compare two versions of a document bundle by stable item ID, without mistaking a file you couldn't read for a file that was deleted.

Use it for release attachments, publishing packages, shared folders and any other set of files where names repeat, files move, and access comes and goes. It has no runtime dependencies and works offline in Node.js 22.12+ or 24. The core also runs in browsers.

## Run locally

```sh
git clone https://github.com/phil8-li/open-document-bundle-diff.git
cd open-document-bundle-diff
npm test
node example.mjs
npm run bench:perf  # serial N/2N/4N scaling and quadratic control checks
npm run demo        # side-by-side revision explorer at http://127.0.0.1:4173
npm pack
```

The package is not published to npm (`"private": true` prevents accidental publishing). Install the packed tarball in your own ESM project with `npm install /absolute/path/to/open-document-bundle-diff-0.5.0.tgz`.

You can also open [demo/index.html](demo/index.html) directly from disk. It uses the same library code and sends nothing anywhere. A static documentation and landing site is staged in the repository (`site/`) targeting `https://phil8-li.github.io/open-document-bundle-diff/` once GitHub Pages is enabled.

## Compare two versions

```js
import { compare, compareAdjacent } from 'open-document-bundle-diff'

const march = {
  scope: 'school',
  bundle: 'packet',
  version: '1',
  revision: 'r1',
  parentRevision: null,
  complete: true,
  items: [
    { id: 'form', label: 'Form.pdf', content: 'sha256:aaa' },
    { id: 'map', label: 'Map.pdf', content: 'sha256:bbb' },
  ],
}
const april = {
  ...march,
  version: '2',
  revision: 'r2',
  parentRevision: 'r1',
  complete: false, // one folder could not be read
  items: [{ id: 'form', label: 'Form 2026.pdf', content: 'sha256:ccc' }],
}

console.log(compare(march, april).changes)
// form: replaced, form: renamed, map: unknownAfter (not "removed")

const { transitions } = compareAdjacent(march, april)
console.log(transitions.map((t) => [t.id, t.status, t.reasons, t.contentChanged]))
// [['form', 'changed', ['replaced', 'renamed'], true], ['map', 'unknown', ['unknownAfter'], null]]
```

`content` is a key you supply that changes whenever the contents change, such as a file hash. `complete` says whether the listing is known to be full.

### Endpoint or adjacent?

| | `compare`, `comparePartitions` | `compareAdjacent` |
| --- | --- | --- |
| Question | How do these two snapshots differ? | What did this one revision change? |
| Lineage | Ignored. Other revisions may sit between. | `after.parentRevision` must equal `before.revision`. Anything else throws. |
| Use for | Showing a difference | Audit trails and dependency graphs |

When feeding a graph, read `transitions`, not `changes`. A file that was replaced and renamed has two raw rows but is one new version. `contentChanged` is `true` when the content key changed, `false` for a rename or move alone, and `null` when one side is absent or was not observed. Treat `null` as "check `status`", never as "unchanged".

## Folders that can't all be read

```js
import { comparePartitions } from 'open-document-bundle-diff'

const folder = (id, complete, items, sealed = false) => ({ id, complete, sealed, items })
const base = { scope: 'school', bundle: 'packet', complete: true }
const doc = (id) => ({ id, label: `${id}.pdf`, content: `${id}-v1` })

const diff = comparePartitions(
  { ...base, version: '1', partitions: [folder('staff', true, [doc('contacts')]), folder('policies', true, [doc('conduct')], true)] },
  { ...base, version: '2', partitions: [folder('staff', false, []), folder('policies', true, [], true)] },
)
console.log(diff.changes)
// conduct: removed. contacts: unknownAfter, because the staff folder was not fully read.
```

A file missing from a fully read folder may have moved to one that was not read, so it stays unknown too. It counts as removed only when the folder is `sealed` (nothing moves in or out) or you pass `allowCrossPartitionMoves: false`.

## Lists too large for memory

```js
import { compareJsonlStreams } from 'open-document-bundle-diff'
import { createTempDirSpill } from 'open-document-bundle-diff/spill'

// Pass file streams in practice, for example createReadStream('before.jsonl').
const list = (version, parentRevision, items) => [
  { type: 'header', scope: 'school', bundle: 'packet', version, revision: `r${version}`, parentRevision },
  ...items.map((item) => ({ type: 'item', revision: `r${version}`, ...item })),
  { type: 'end', revision: `r${version}`, complete: true, totalItems: items.length },
].map((row) => `${JSON.stringify(row)}\n`)

const { counts, stats } = await compareJsonlStreams(
  list('1', null, [{ id: 'form', label: 'Form.pdf', content: 'aaa' }]),
  list('2', 'r1', []),
  { maxItems: 1_000_000, spill: createTempDirSpill(), onRow: (row) => console.log(row) },
)
console.log(counts, stats)
```

Comparing 1,000,000 rows per side peaked near 195 MB of memory, against 736 MB in memory. `onRow` is called only after the whole comparison has succeeded, so bad input never delivers a row. Delivery can still stop early if `onRow` throws or the disk fails, so act on the rows only after the promise resolves. Temporary files are deleted on success and on failure; `storageReleased: false` in the result means that cleanup failed. See [benchmarks](docs/BENCHMARKS.md).

## PDF pages

```js
import { comparePdfPages } from 'open-document-bundle-diff'

const pages = (version, list) => ({ document: 'handbook', version, complete: true, pages: list.map((page, index) => ({ index, ...page })) })
const result = comparePdfPages(
  pages('1', [{ content: 'welcome' }, { content: 'scan', text: 'Dear farnilies' }]),
  pages('2', [{ content: 'cover' }, { content: 'welcome', rotation: 90 }, { content: 'scan', text: 'Dear families' }]),
)
console.log(result.contentChanges) // page 0 inserted
console.log(result.layoutChanges) // welcome rotated
console.log(result.extractionChanges) // OCR read the same scan differently
```

Pages are matched by content key, so inserting a page does not make every later page look changed. When identical pages repeat, the count is exact and the row says `ambiguous: true`.

A printed page number is part of what a page shows. Insert a page in a report with `Page 3 of 20` at the foot, and no key matches any more. Pass `matchEdited: true` to also pair such pages by their words. Your own extractor must supply `text`.

```js
import { comparePdfPages } from 'open-document-bundle-diff'

const topics = ['Opening hours and holidays', 'Buses leave from the north gate', 'Lunch is served in the hall', 'Lost items are kept in the office']
const report = (version, list) => ({
  document: 'report', version, complete: true,
  pages: list.map((topic, index) => {
    const text = `${topic}\nPage ${index + 1} of ${list.length}`
    return { index, content: `key of ${text}`, text }
  }),
})
const [hours, buses, lunch, lost] = topics
const edited = comparePdfPages(
  report('1', topics),
  report('2', ['Welcome to the school', hours, buses, 'Lunch is served in the gym', lost]),
  { matchEdited: true },
)
for (const change of edited.contentChanges) {
  if (change.kind === 'replaced' && change.basis === 'similarText') console.log(change.beforeIndex, change.afterIndex, change.similarity, change.numberingOnly)
}
// The page about lunch has numberingOnly: false. The other three only got a new page number.
```

A pair is a proposal from the text. It never says that a page is unchanged, and `ambiguous: true` means that another page fits about as well. A page with the same words is found wherever it went, but a page that moved and was edited stays unpaired. `numberingOnly` is `true` only when every difference is proven to be a printed page number, which needs three pages or more and no unread page. It says nothing about pictures.

## Which words changed

```js
import { compareText } from 'open-document-bundle-diff'

const before = 'Pay 1,240.50 by 10:30.'
const after = 'Pay 1,340.50 by 10:30 on Friday.'
const { hunks } = compareText(before, after)
const cut = (text, { start, end }) => Array.from(text).slice(start, end).join('')
console.log(hunks.map((hunk) => [cut(before, hunk.before), cut(after, hunk.after)]))
// [['1,240.50', '1,340.50'], ['', 'on Friday']]
```

Offsets count Unicode code points, not UTF-16 units. A number with separators is one word, each Chinese or Japanese character is one, and white space is never a change. If the texts are too different, `aligned` is `false` and one hunk covers the whole difference.

## Read PDF, Word and Excel files

```js
import { extractDocument } from 'open-document-bundle-diff/adapters'

const bytes = new TextEncoder().encode(
  '%PDF-1.4 1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj 2 0 obj <</Type/Pages/Count 1/Kids[3 0 R]>> endobj ' +
    '3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>> endobj trailer <</Root 1 0 R>>',
)
const manifest = extractDocument(bytes, { scope: 'school', bundle: 'form.pdf', version: '1' })
console.log(manifest.provenance, manifest.items, manifest.unsupportedContent)
```

The Node-only adapters turn a file into a manifest you can pass to `compare` or `compareAdjacent`, plus:

- `provenance`: format, parser version, size and SHA-256.
- `unsupportedContent`: macros, embedded files, formulas, external links, scripts, encryption, damage and other things that were not interpreted. `coverage` says what was still compared: its `content`, only its `address`, only its stored `bytes`, or `none`.
- `outcome`: `full`, `partial` or `unsupported`. When anything has coverage `none`, `complete` is `false`, so a page or part that couldn't be read never counts as removed. Office parts without a kind of their own, such as styles and cell comments, are compared by their stored bytes but not listed.
- `pageSet` for PDF, `paragraphs` for Word and `sheets` for Excel.

Nothing in a file is run, recalculated or fetched. Input size, unpacked size, compression ratio, and page, sheet, cell and entry counts are limited. PDF text is not extracted, so a PDF is `partial` at best; add `text` to the pages from your own extractor.

Most tools embed one font subset for a whole PDF, so the first `ü` on page 9 changes the font of every page, and by default the key of every page. `extractPdf(bytes, { ...options, fontKeys: 'glyphs' })` compares only the characters that a page draws, so page 9 is the only one that changes. Use the same `fontKeys` for both versions: keys of different kinds are never equal. `manifest.fontKeys` says how many fonts and pages were still compared by their bytes.

## Files that lost their IDs

```js
import { adjudicateCandidates, proposeIdentityCandidates } from 'open-document-bundle-diff'

const list = (version, items) => ({ scope: 'school', bundle: 'packet', version, complete: true, items })
const proposal = proposeIdentityCandidates(
  list('1', [{ id: '101', label: 'Form.pdf', content: 'aaa' }]),
  list('2', [{ id: 'doc-7', label: 'Form (final).pdf', content: 'aaa' }]),
)
const [candidate] = proposal.candidates
console.log(candidate.strength, candidate.signals)

const { accepted } = adjudicateCandidates(proposal, [
  { candidateId: candidate.candidateId, decision: 'accept', decidedBy: 'Dana' },
])
console.log(accepted)
```

Every suggestion lists its evidence and waits for a named person. Duplicates are marked `ambiguous` and need `acknowledgeAmbiguity: true`. Two accepted pairs can never share a file, so files are never merged. If the versions or the evidence change, an old decision is refused and the pair needs a new look.

## API

Full contracts are in [index.d.ts](index.d.ts), [adapters.d.ts](adapters.d.ts), [spill.d.ts](spill.d.ts) and [manifest.schema.json](manifest.schema.json).

| Import | Exports |
| --- | --- |
| `open-document-bundle-diff` | `compare`, `comparePartitions`, `compareAdjacent`, `compareAdjacentPartitions`, `groupTransitions`, `summarizeVersionChain`, `importManifestJsonl`, `importManifestJsonlStream`, `compareJsonlStreams`, `isPartitionedManifest`, `comparePdfPages`, `compareText`, `proposeIdentityCandidates`, `adjudicateCandidates` |
| `open-document-bundle-diff/browser` | The same, for browsers |
| `open-document-bundle-diff/adapters` | `extractDocument`, `extractPdf`, `extractDocx`, `extractXlsx` (Node only) |
| `open-document-bundle-diff/spill` | `createTempDirSpill`, `removeStaleSpillDirs` (Node only) |
| `open-document-bundle-diff/manifest.schema.json` | JSON Schema (Draft 2020-12) for manifests and JSONL rows |

`summarizeVersionChain` follows two or more versions and tells a real removal from access that was lost and came back. `importManifestJsonl` reads a JSONL listing and fails as a whole if any row, page count or revision is wrong.

## Guarantees

- The same input always gives the same output, in UTF-16 code-unit order by ID.
- Inputs are never changed, and equal names or contents never merge two IDs.
- Every call either returns a full result or throws. Error messages have fixed text and never quote your data.
- Nothing here decides that an action is safe. An unknown result means someone needs to look.

## Maturity and limitations

Version `0.5.0` is a reference implementation with 0 runtime dependencies (`v0.1.0` tagged, BD-01 to BD-18 implemented on `main`, `"private": true`). Run `npm test` for all 213 tests across 18 files.

- PDF text is not extracted (only Word paragraphs); PDF manifests are `partial` at best and need host-supplied page `text` for `matchEdited: true`.
- The PDF adapter decodes Flate streams only (other filters compare encoded bytes), and password-protected PDF or Office files return incomplete manifests.
- Cross-language translated page matching is not shipped (BD-15 prototype evaluated and omitted).
- Every function except `compareJsonlStreams` holds both manifests in memory.
- With `matchEdited: true`, a page that both moved and was edited stays unpaired; `numberingOnly` requires at least 3 pages and zero unread pages, and does not inspect images.

## Documentation map

| Document | Purpose |
| --- | --- |
| [docs/ABOUT.md](docs/ABOUT.md) | Problem statement, scope, and non-goals |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Ticket contracts BD-01 through BD-18 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Design decisions, boundaries, and reuse assessment |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | 1M-row JSONL spill, in-memory, and scaling measurements |
| [docs/TESTING.md](docs/TESTING.md) | Verification suites and performance controls |
| [docs/MIGRATION.md](docs/MIGRATION.md) | Version upgrade notes |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Completed tickets and possible next work |
| [docs/HANDOFF.md](docs/HANDOFF.md) | Maintainer handoff notes |
| [CHANGELOG.md](CHANGELOG.md) | Release history |
| [AGENTS.md](https://github.com/phil8-li/open-document-bundle-diff/blob/main/AGENTS.md) | Contributor contract |
| [LICENSE](LICENSE) | MIT license (demo vendored tokens/icons license: [demo/vendor/LICENSE-design-tokens.txt](demo/vendor/LICENSE-design-tokens.txt)) |
