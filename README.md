# Open Document Bundle Diff

Drop in two folders, two ZIP archives or two single files and get one readable report showing which sentences changed, which spreadsheet cells changed, what was added, removed, or renamed, and what could not be read — without mistaking an unreadable file for a deletion.

Works locally and offline in Node.js 22.12+ or 24 with **0 runtime dependencies**. Your files stay on your device. The core and local Revision Explorer also run directly in browsers.

## Quick start: compare two sample folders

```sh
git clone https://github.com/phil8-li/open-document-bundle-diff.git
cd open-document-bundle-diff
node bin/bundle-diff.mjs examples/before examples/after
```

No `npm install` is required.

**Only have two files?** Name them. The command compares sentences in PDF, Word and text files, and cells in Excel files, even when the names differ:

```sh
node bin/bundle-diff.mjs v1.xlsx v2.xlsx
node bin/bundle-diff.mjs v1.pdf v2.pdf
node bin/bundle-diff.mjs v1.docx v2.docx
```

Two single files with different names are listed under `RENAMED` with their edits (`similarity` is `0` unless the bytes are equal, because you chose the pair and no match was scored), and `--exit-code` returns `1` for a file that could not be read even if its bytes are identical.

Output on the bundled sample folders:

```text
Compared before (6 files) with after (6 files)

3 changed, 1 added, 1 removed, 1 renamed, 1 not read, 0 unchanged

CHANGED
  reading-notes.md
    line 7
      - The second chapter takes two evenings.
      + The second chapter takes three evenings.
  release-notes.pdf
    page 1
      - The guide keeps your last five routes on this device.
      + The guide keeps your last ten routes on this device.
    page 1: edited
  weather-log.xlsx
    March!C5   12.5 -> 13.5
    March   row 9 added: 8 | Cloudy | 14

ADDED
  packing-list.txt

REMOVED
  old-checklist.txt

RENAMED
  garden-plan.txt -> plans/garden-plan.txt (inferred; please confirm)

NOT READ (may or may not have changed)
  scanned-map.pdf   the pages are pictures without text (both) (identical bytes)
    pages without readable text (before): 1
    pages without readable text (after): 1
```

Compare your own folders or ZIP archives, or write Markdown or JSON:

```sh
node bin/bundle-diff.mjs ./v1-folder ./v2-folder
node bin/bundle-diff.mjs ./v1.zip ./v2.zip --format markdown --out report.md
node bin/bundle-diff.mjs ./v1.zip ./v2.zip --format json --include-unchanged
```

- `--out` is optional. Without it, the report goes to stdout.
- `--include-unchanged` works with `text`, `markdown` and `json`.
- `examples/before.zip` and `examples/after.zip` are smaller samples than the folders: each holds one PDF only.

### CLI options and exit codes

| Option | What it does |
| --- | --- |
| `--format text\|markdown\|json` | Output format. Default `text`. |
| `--out <file>` | Write the report to a file instead of stdout. |
| `--include-unchanged` | List unchanged files too, in every format. |
| `--pdf-text builtin\|pdftotext\|none` | How to read PDF text. Default `builtin`. `pdftotext` needs that program on your machine. `none` leaves every PDF that isn't blank unread. |
| `--align-columns`, `--no-align-columns` | Match Excel columns that moved beside an added or removed one (default), or compare columns by their letter only. |
| `--no-suggest` | Skip suggestions for edited renames, splits and merges. |
| `--max-changes <n>` | Show at most `n` changes for each file in `text` or `markdown`. Default `20`. JSON is never cut by it. |
| `--exit-code` | Exit with `1` if there are differences or unread files. |
| `-h`, `--help` | Show the options. |
| `-V`, `--version` | Show the version. |

| Exit code | By default | With `--exit-code` |
| --- | --- | --- |
| `0` | The comparison finished, with or without differences. | No differences, and every file was read. |
| `1` | Never. | There are differences, or files or folders that could not be read. |
| `2` | Error: wrong options, or an input that could not be opened. | The same. |

To inspect folders, ZIPs, PDF pages, and match suggestions visually in your browser with zero uploads, open [demo/index.html](demo/index.html) directly from disk or run `npm run demo` and visit `http://127.0.0.1:4173/#bundles`.

## Install in your own project

The package is not published to npm (`"private": true` prevents accidental publishing). Check out a verified commit (such as `6aa7497`) from a local clone, pack a tarball, and install it in any ESM project. For the newer features under "Unreleased" in the [changelog](CHANGELOG.md), such as single files, skip the checkout and pack the current code:

```sh
git checkout 6aa7497
npm pack
npm install /absolute/path/to/open-document-bundle-diff-0.6.0.tgz
npx bundle-diff ./v1 ./v2
```

## Compare two folders or ZIPs in code

Replaces hand-rolled directory walkers, SHA-256 hashers, ZIP traversal/bomb checks, PDF text extraction glue, and report formatters:

```js
import { compareBundles, formatBundleReport, openFolderBundle } from 'open-document-bundle-diff/bundle'

const before = new URL('./examples/before/', import.meta.resolve('open-document-bundle-diff/package.json'))
const after = new URL('./examples/after/', import.meta.resolve('open-document-bundle-diff/package.json'))

const report = await compareBundles(await openFolderBundle(before), await openFolderBundle(after), { includeUnchanged: true })
console.log(report.changed.length, report.renamed.length, report.unread.length, report.unchangedCount)
console.log(formatBundleReport(report, { format: 'text' }))
```

### JSON report fields

`compareBundles` returns this object, and `--format json` prints it. Full types are in [bundle.d.ts](bundle.d.ts).

| Field | Contents |
| --- | --- |
| `schema` | `open-document-bundle-diff/bundle-report@1` |
| `before`, `after` | The two inputs: `name`, `kind` (`folder`, `zip`, `files`, `file`), `files`, `complete`, `root` (an ignored wrapper folder), `skipped` |
| `complete` | `true` only if every folder was listed and every file was read |
| `changed` | Files with the same path or ID and other contents, with `details` |
| `added`, `removed` | Files on one side only, with `ambiguous` and `suggestedBy` |
| `renamed` | `moved`, `contentChanged` (`null` if it could not be compared), `similarity`, `requiresConfirmation`, `ambiguous`, `ambiguity` (why other files fit too, or `null`), `candidateId` (`null` if no match was proposed), and `details` if the file was also edited |
| `unread` | Files that may or may not have changed: `reason`, `side`, `sameBytes`, `unreadPages` |
| `unchanged`, `unchangedCount` | The count is always there. The list needs `includeUnchanged`. `sameBytes` is `false` for a file that was only saved again with the same content. |
| `suggestions` | Possible splits and merges for a person to confirm |

Every file entry has `beforePath`, `afterPath`, `format` and `identity` (`basis`, and `inferred`: `false` for your own IDs and for two single files). `details` holds what applies to the format:

| Format | Fields of `details` |
| --- | --- |
| Text in any format | `textChanges`: `before`, `after`, `beforeAt`, `afterAt`, `marks`. `textChangesOmitted`, `aligned`, `coverage` |
| PDF | `pages` (`kind`, `beforePage`, `afterPage`, and `alsoChanged` if images or web links changed beside the text); `annotations` (notes); `formFields` (`name`, `beforeValue`, `afterValue`, `beforeState`, `afterState`) |
| Excel | `cells`, `rows`, `sheets`, `columns`, `notes`, `cellChangesOmitted` |
| Word and Excel | `mixedParts` and `otherParts`: what else changed, such as formatting or tracked changes |
| Plain text and RTF | `lineEndings`, `formattingChanged` |

Supports PDF, DOCX, XLSX, RTF and plain text. Content keys are computed automatically; when no caller IDs are supplied (`ids`), matches are inferred by path and content and marked `identity.inferred: true`. Encrypted files, damaged files, and image-only scans are reported under `unread` — never as `unchanged` or `removed`.

`compareBundles` also takes paths. Two single files are compared with each other even when their names differ. A path to a Word, Excel or other document is one file, not an archive of its parts. A name that ends in `.zip` always opens as an archive. A single file against a folder or an archive rejects with `code: 'MIXED_INPUTS'`.

With no `ids`, two complete folder or ZIP listings may ignore differently named single wrapper folders when relative paths match. Empty siblings prevent this. Ignored system files do not count toward roots. Both the report and the demo identify ignored roots. Supplied IDs preserve moves even when a file is unreadable. Equal bytes preserve renames. When content cannot be compared and byte equality is unconfirmed, `contentChanged` is `null`. Different unread reasons are listed separately by side. Mixed PDFs list unread page numbers under `unread` even when the bytes match. Readable edits can also appear under `changed`.

## Compare two manifest versions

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
    { id: 'notes', label: 'Notes.txt', content: 'sha256:ddd' },
  ],
}
const april = {
  ...march,
  version: '2',
  revision: 'r2',
  parentRevision: 'r1',
  complete: false, // one folder could not be read
  items: [
    { id: 'form', label: 'Form 2026.pdf', content: 'sha256:ccc' },
    { id: 'notes', label: 'Notes.txt', content: 'sha256:ddd' },
  ],
}

console.log(compare(march, april, { includeUnchanged: true }))
// changes: form replaced + renamed, map unknownAfter (not "removed"); unchanged: [{ id: 'notes' }]

const { transitions } = compareAdjacent(march, april)
console.log(transitions.map((t) => [t.id, t.status, t.reasons, t.contentChanged]))
// [['form', 'changed', ['replaced', 'renamed'], true], ['map', 'unknown', ['unknownAfter'], null]]
```

`content` is a key you supply that changes whenever the contents change, such as a file hash. `complete` says whether the listing is known to be full. Omitting `{ includeUnchanged: true }` keeps the original `{ complete, changes }` output unchanged.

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

A file missing from a fully read folder may have moved to one that was not read, so it stays unknown too. It counts as removed only when the folder is `sealed` (nothing moves in or out) or you pass `allowCrossPartitionMoves: false`. Pass `includeUnchanged: true` to also list unchanged `{ id, partition }` entries.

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

Comparing 1,000,000 rows per side peaked near 195 MB of memory, against 736 MB in memory. `onRow` is called only after the whole comparison has succeeded, so bad input never delivers a row. Temporary files are deleted on success and on failure; `storageReleased: false` in the result means that cleanup failed. See [benchmarks](docs/BENCHMARKS.md).

## Spreadsheet cells and formulas

Replaces custom ZIP/XML worksheet parsers and row-by-row diff loops that falsely flag every row below an insertion:

```js
import { readFile } from 'node:fs/promises'
import { compareXlsxCells } from 'open-document-bundle-diff/adapters'

const root = new URL('./examples/', import.meta.resolve('open-document-bundle-diff/package.json'))
const diff = await compareXlsxCells(
  await readFile(new URL('before/weather-log.xlsx', root)),
  await readFile(new URL('after/weather-log.xlsx', root)),
)
console.log(diff.rows, diff.cells)
// row 9 inserted, cell March!C5: 12.5 -> 13.5 (0 false changes on shifted rows)
```

Streams ZIP decompression and XML parsing so 1,000,000 cells per workbook compare with 100% exact edit precision and recall, and 0 false positives across row insertions, duplicate rows, reordered shared strings, and Excel-shifted formulas. Formulas are compared without evaluation. See [benchmarks](docs/BENCHMARKS.md).

Pass `{ alignColumns: true }` to also find added and removed columns. The result then has a `columns` list with column letters, titles and cell counts, the columns beside them no longer read as changed cells, and formula references follow their columns. Without the option the result is unchanged. `compareBundles` and the `bundle-diff` command turn it on by default: pass `alignColumns: false` or `--no-align-columns` to compare by letter.

## PDF pages and opt-in PDF text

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
  report('2', ['Welcome to the school', hours, 'Lunch is served in the gym', buses, lost]),
  { matchEdited: true, matchMovedEdited: true },
)
for (const change of edited.contentChanges) {
  if (change.kind === 'replaced' && change.basis === 'similarText') {
    console.log(change.beforeIndex, change.afterIndex, change.moved, change.numberingOnly)
  }
}
```

Pass `matchEdited: true` to pair renumbered and edited pages in order; add `matchMovedEdited: true` to run a second pass over remaining pages and pair pages that both moved and were edited (`moved: true`). Without `matchMovedEdited`, `matchEdited` keeps its exact 0.5.0 behavior.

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

Offsets count Unicode code points, not UTF-16 units. A number with separators is one word, each Chinese or Japanese character is one, and white space is never a change.

## Read PDF, Word and Excel files

The sample ZIPs contain two versions of the same PDF. This replaces manual unpacking and page-by-page comparison. It uses local `pdftotext` when available and the built-in reader otherwise.

```js
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createPdftotextExtractor, extractDocument, extractPdf } from 'open-document-bundle-diff/adapters'
import { compareBundles, openZipBundle } from 'open-document-bundle-diff/bundle'

const samples = new URL('./examples/', import.meta.resolve('open-document-bundle-diff/package.json'))
const before = openZipBundle(await readFile(new URL('before.zip', samples)))
const after = openZipBundle(await readFile(new URL('after.zip', samples)))
const pdfText = spawnSync('pdftotext', ['-v']).status === 0 ? createPdftotextExtractor() : 'builtin'
const bytes = await readFile(new URL('before/release-notes.pdf', samples))
const identity = { scope: 'notes', bundle: 'guide', version: '1' }
console.log(extractDocument(bytes, identity).provenance, extractPdf(bytes, { ...identity, pdfText }).textStatus)
const report = await compareBundles(before, after, { pdfText })
const [edit] = report.changed[0].details.textChanges
console.log(edit.before, '->', edit.after) // last five routes -> last ten routes
```

The Node-only adapters turn a file into a manifest you can pass to `compare` or `compareAdjacent`, plus `provenance`, `unsupportedContent` (`coverage`: `content`, `address`, `bytes`, `none`), `outcome` (`full`, `partial`, `unsupported`), and format-specific data (`pageSet`, `paragraphs`, `sheets`).

- By default, `extractPdf` leaves `page.text` as `null` (100% compatible with 0.5.0). Pass `pdfText: 'builtin'` for the zero-dependency content-stream text extractor, `pdfText: createPdftotextExtractor()` to delegate to Poppler's `pdftotext`, or pass your own synchronous callback. Scanned image-only pages are classified as `image`, never blank or unchanged.
- Pass `fontKeys: 'glyphs'` to `extractPdf` so adding a character to a shared font subset changes only the pages that draw it. Add `normalizeOffsets: true` for PDFs from Chrome, which writes the place of each page in the whole document into its content: without it, a page that only moved to another number gets a new key.
- Pass `decodeFilters: 'all'` to compare pages in ASCII85, ASCIIHex, RunLength and LZW streams by their content instead of their stored bytes.
- Pass `pageLinks: true` to list where links inside the file lead, and `annotations: true` to list notes (`annotations`) and form fields (`formFields`). Neither changes a page key.
- All of these are off by default, and stored keys stay valid. Compare only page sets that were made with the same options. `compareBundles` uses glyph keys, normalized offsets and annotations itself.

## Renames, splits, merges, and moves without IDs

Replaces custom shingle/hash matchers for bundles where files lost their IDs, were renamed and edited together, or were split and merged:

```js
import { adjudicateReorganization, proposeBundleReorganization } from 'open-document-bundle-diff'

const partA = 'Spring garden notes covering tomato sowing in cold frames, soil warmth checks, and March watering.'
const partB = 'Autumn orchard pruning notes covering apple branch thinning, mulch spreading, and winter compost.'
const proposal = proposeBundleReorganization(
  { complete: true, documents: [{ path: 'guide.md', content: 'h1', text: `${partA} ${partB}` }] },
  { complete: true, documents: [
    { path: 'spring.md', content: 'h2', text: partA },
    { path: 'autumn.md', content: 'h3', text: partB },
  ] },
)
const [split] = proposal.candidates
console.log(split.kind, split.before, split.after, split.ambiguous)
// 'split', ['guide.md'], ['autumn.md', 'spring.md'], false

const { accepted } = adjudicateReorganization(proposal, [
  { candidateId: split.candidateId, decision: 'accept', decidedBy: 'Dana' },
])
console.log(accepted.length)
```

Every proposal carries `inferred: true` and `requiresConfirmation: true`. Identical or indistinguishable templates are flagged `ambiguous: true` with an explicit explanation and require `acknowledgeAmbiguity: true` from a named human reviewer. `proposeIdentityCandidates` and `adjudicateCandidates` remain available for manifest-level ID adjudication.

## API

Full contracts are in [index.d.ts](index.d.ts), [adapters.d.ts](adapters.d.ts), [bundle.d.ts](bundle.d.ts), [spill.d.ts](spill.d.ts), and [manifest.schema.json](manifest.schema.json).

| Import | Exports |
| --- | --- |
| `open-document-bundle-diff` | `compare`, `comparePartitions`, `compareAdjacent`, `compareAdjacentPartitions`, `groupTransitions`, `summarizeVersionChain`, `importManifestJsonl`, `importManifestJsonlStream`, `compareJsonlStreams`, `isPartitionedManifest`, `comparePdfPages`, `compareText`, `proposeIdentityCandidates`, `adjudicateCandidates`, `proposeBundleReorganization`, `adjudicateReorganization` |
| `open-document-bundle-diff/browser` | The same, for browsers |
| `open-document-bundle-diff/adapters` | `extractDocument`, `extractPdf`, `extractDocx`, `extractXlsx`, `compareXlsxCells`, `createPdftotextExtractor` (Node only) |
| `open-document-bundle-diff/bundle` | `compareBundles`, `formatBundleReport`, `openFileBundle` (one document or text file), `openFolderBundle`, `openZipBundle` (Node only) |
| `open-document-bundle-diff/spill` | `createTempDirSpill`, `removeStaleSpillDirs` (Node only) |
| `open-document-bundle-diff/manifest.schema.json` | JSON Schema (Draft 2020-12) for manifests and JSONL rows |

Options that only change a result when you pass them:

| Function | Options |
| --- | --- |
| `extractPdf` | `pdfText`, `fontKeys`, `normalizeOffsets`, `decodeFilters`, `pageLinks`, `annotations`, `limits` |
| `compareXlsxCells` | `alignColumns`, `maxChanges`, `limits`, `signal` |
| `compareBundles` | `ids`, `includeUnchanged`, `pdfText`, `suggest`, `alignColumns` (default `true`), `maxTextChanges`, `limits`, `signal`, `onProgress` |

## Development checks and benchmarks

Run in a local checkout with Node.js 22.12+ or 24:

```sh
npm test
node example.mjs                # core manifest API walkthrough
npm run bench:perf              # serial N/2N/4N scaling and quadratic control checks
npm run bench:xlsx              # 1,000,000-cell XLSX memory & accuracy benchmark
node scripts/check-package.mjs  # packs, installs, verifies README quick start, types & schema
npm run demo                    # local revision explorer at http://127.0.0.1:4173
```

## Guarantees

- The same input always gives the same output, in UTF-16 code-unit order by ID or path.
- Inputs are never mutated, and equal names or contents never merge two IDs without human adjudication.
- Every call either returns a full result or throws. Error messages have fixed text and never quote your data.
- Nothing here decides that an action is safe. An `unknown` or `unread` result means someone needs to look.

## Maturity and limitations

Version `0.6.0` is a reference implementation with 0 runtime dependencies (`v0.1.0` tagged, BD-01 to BD-25 implemented on `main`, `"private": true`). Run `npm test`.

- No OCR is performed: scanned image-only PDFs, encrypted files, and damaged files are classified as `unread`, never as `unchanged` or `removed`.
- PDF page keys decode Flate streams only, unless you pass `decodeFilters: 'all'`. Text extraction always decodes ASCII85, ASCIIHex, RunLength and LZW too. Pictures (CCITT, JBIG2, JPEG) are compared by their stored bytes.
- Bundle reports list PDF notes and form fields (AcroForm). They don't say which note answers another one, don't read XFA forms, and don't list the changed links themselves. `extractPdf` gives notes and fields only with `annotations: true`, and never puts them into the text of a page.
- Beside a text edit on a PDF page, a bundle report says that `images` or web `links` also changed, but not which ones. It does not look for other changes that are not text on that page, such as drawn lines and shapes, colors, fonts, positions, highlights without a note, and links inside the file. If the text of the page is the same, any of these except the target of a link inside the file is reported as a non-text change.
- `compareXlsxCells` detects inserted, removed, and moved rows. Inserted and removed columns need `alignColumns: true`, which `compareBundles` and the command use by default. A column that moved further reads as one removed and one added. Formulas are not evaluated.
- Excel notes are compared by cell, author and text. Threaded comments are listed only as a changed part.
- Folder, ZIP and single-file reports read PDF, Word, Excel, RTF and plain text. RTF text in pictures, objects and review comments is not read. OpenDocument files (`.odt`, `.ods`, `.odp`) are listed as not read. Other formats, such as slides, are compared by their stored bytes.
- Cross-language translated page matching is not shipped (BD-15 prototype evaluated and omitted).
- With `matchEdited: true` alone, a page that both moved and was edited stays unpaired; add `matchMovedEdited: true` to pair it in a second pass. `numberingOnly` requires at least 3 complete pages and does not inspect images.

## Documentation map

| Document | Purpose |
| --- | --- |
| [docs/ABOUT.md](docs/ABOUT.md) | Problem statement, scope, and non-goals |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Ticket contracts BD-01 through BD-25 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Design decisions, boundaries, and reuse assessment |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | 1M-row JSONL, 1M-cell XLSX, and scaling measurements |
| [docs/TESTING.md](docs/TESTING.md) | Verification suites, PDF extraction study, and acceptance scores |
| [docs/MIGRATION.md](docs/MIGRATION.md) | Version upgrade notes |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Completed tickets and possible next work |
| [docs/HANDOFF.md](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/HANDOFF.md) | Maintainer handoff notes (repository only, not packed) |
| [CHANGELOG.md](CHANGELOG.md) | Release history |
| [AGENTS.md](https://github.com/phil8-li/open-document-bundle-diff/blob/main/AGENTS.md) | Contributor contract |
| [LICENSE](LICENSE) | MIT license (demo vendored tokens/icons license: [demo/vendor/LICENSE-design-tokens.txt](demo/vendor/LICENSE-design-tokens.txt)) |
