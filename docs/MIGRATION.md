# Upgrading

## 0.6.0 to the next version

No export was removed. `compare`, `comparePartitions`, `comparePdfPages`, `extractPdf`, `extractDocx`, `extractXlsx` and `compareXlsxCells` give the same results without new options, and all stored keys stay valid, also those of `fontKeys: 'glyphs'`.

- **Excel columns in `compareBundles`:** an added or removed column is one entry in `details.columns`, and the cells beside it are no longer listed as changed. Pass `alignColumns: false`, or `--no-align-columns` to the command, for the old result.
- **PDF notes and form fields:** `details.annotations` and `details.formFields` are new, and `details.pages[].kind` can be `annotations`. Code that lists every kind needs a case for it. An `edited` or `renumbered` page can have `alsoChanged`, a list of `images` and `links`. A file whose form values changed only on a parent field was `unchanged` before and is `changed` now.
- **`normalizeOffsets`:** pass it with `fontKeys: 'glyphs'` for new page sets only. Don't compare them with glyph keys that were stored without it.

## 0.5.0 to 0.6.0

No existing export was removed, and existing calls without the new options return the same bytes as 0.5.0 (except `provenance.parserVersion`, which changes from `0.5.0` to `0.6.0`). Stored PDF page keys, Word paragraph keys, and Excel sheet keys are unchanged.

- **Folders and ZIP archives (`open-document-bundle-diff/bundle`, `bundle-diff` CLI):** Instead of writing your own directory walker, SHA-256 hasher, ZIP validator, PDF text extractor, and report formatter before calling `compare`, call `compareBundles(before, after)` or run `node bin/bundle-diff.mjs <before> <after>`.
- **Opt-in PDF text (`pdfText`):** `extractPdf` and `extractDocument` keep `text: null` by default. Pass `pdfText: 'builtin'` or `pdfText: createPdftotextExtractor()` (or a custom synchronous callback) to extract per-page text and `textStatus` (`text`, `blank`, `image`, `drawing`, `undecoded`, `unread`).
- **Opt-in unchanged items (`includeUnchanged`):** `compare(before, after, { includeUnchanged: true })` and `comparePartitions(before, after, { includeUnchanged: true })` return an extra `unchanged` list alongside `changes`. Omitting the option keeps the 0.5.0 result shape unchanged; `compareAdjacent` still rejects options on flat manifests.
- **Spreadsheet cell diffs (`compareXlsxCells`):** Exported from `open-document-bundle-diff/adapters` for streaming cell, row, formula, and sheet diffs. `extractXlsx` still produces sheet-level manifests as before.
- **Moved and edited PDF pages (`matchMovedEdited`):** `comparePdfPages(before, after, { matchEdited: true })` keeps 0.5.0 ordering behavior. Pass `{ matchEdited: true, matchMovedEdited: true }` to pair pages that both moved and were edited and add `moved: boolean` to `similarText` rows.
- **Reorganization proposals (`proposeBundleReorganization`, `adjudicateReorganization`):** Exported from the core and browser entry points for rename+edit, split, merge, and move suggestions with ambiguity explanations; `proposeIdentityCandidates` and `adjudicateCandidates` remain unchanged.
- **Package contents:** `docs/HANDOFF.md` is no longer packed into the npm tarball. Read it in the Git repository instead.

## 0.4.0 to 0.5.0

You don't need to change calls. `comparePdfPages` without a third argument gives the same bytes as before, with one exception: a document with more than 2,000,000 possible pairs of equal pages, such as 1,415 blank pages on each side. There, most pages looked `moved` after one insertion, and no longer do.

**New rows, only if you ask for them.** With `matchEdited: true`, `contentChanges` can hold `replaced` rows with `basis: 'similarText'`. In TypeScript the type of `basis` is now `'samePosition' | 'similarText'`, also for callers that don't use the option. Code that assigns it to the literal type `'samePosition'` needs a check first.

**Page keys by glyph, only if you ask for them (`fontKeys: 'glyphs'`).** Nothing changes until you pass the option. To start with it, read the older version of each file again with `fontKeys: 'glyphs'`, because its keys never equal stored keys of the default kind. If you compare the two kinds, every page shows as changed, and none as the same. To go back, leave the option out and read the files again, or use the manifests you stored before. If you stored glyph keys with a build of 0.5.0 before its release, make them again: a page whose font or picture has a whole number with a decimal point, such as `1.0`, now has another key.

**Stored PDF page keys.** A key changes once, and the page then reads as `replaced` when you compare a stored manifest with a new one, if:

- the box that the page shows doesn't start at `0 0`, or lies next to the media box, or the page has a `UserUnit` other than 1;
- the page uses a layer that the document hides, shows only in some views, or gives another purpose than viewing;
- the page uses objects that refer to each other in a loop, and one of them also names itself;
- the page has several content streams of which one is not decoded, or one with a filter that the PDF standard doesn't define;
- its content holds a line that starts with the name of a filter;
- it links to a page whose type is stored as another object.

No page in the 23 fixtures is affected.

**Stored PDF page sizes.** When a crop box goes over the edge of the media box, `width` and `height` are now those of the part on the sheet, as viewers show it. Such a page reads as `resized` once.

**More PDF pages are unread** (`content: null`, and the manifest is `complete: false`): pages with a malformed filter setting or media box, pages that use a layer when the layer settings are damaged, malformed or missing, and pages whose content may have been cut short. That is every page before a left-over `endstream`, unless the content has a checksum. The word in a comment between two objects counts too, because a `%` there may be data. Fewer are unread, too: pictures with TIFF predictor 2, and files with an older stream whose length was changed later.

**Word text.** `paragraphs[].text` now has `-` for a no-break hyphen and a tab for one that is set from the margin. It no longer has tabs for tab stops, or tabs and breaks from tracked deletions. Compare stored text with new text only after reading both files again. `style` is the current style, also when the change of style is tracked. Page numbers and dates that Word fills in (`pgNum`, `yearLong` and similar) are listed as `textNotExtracted`, so such a file is `partial` instead of `full`.

**Office parts.**

- The manifest is also incomplete, with `missingPart`, when the list of content types names a part that isn't in the file, or when a part refers to an ID that no relationship describes. In the second case `location` is the relationship part.
- `[Content_Types].xml` is now read, so a file where it isn't well-formed is refused with `invalid xml`.
- The content key of a Word header, footer or note part with an unusual name, such as `word/Header1.XML` or `word/parts/top.xml`, changes once.
- As before, a workbook without a listed worksheet or string table is refused with `invalid office document`. It gives no incomplete manifest, because there is no sheet to compare.

**`extractDocument`** looks for a password-protected or ZIP file before it looks for a PDF header. A file that starts like a ZIP and also holds `%PDF-` is now read as an Office file, or refused. To read it as a PDF, call `extractPdf`.

**To go back,** install 0.4.0 again and keep manifests of the two versions apart: `provenance.parserVersion` says which one made a manifest. Don't compare a stored 0.5.0 manifest with a 0.4.0 one, because the keys and sizes above differ. Rows with `basis: 'similarText'` are new in 0.5.0, so an older reader of stored results has to skip them. Nothing else is stored.

No assertion that passed in 0.4.0 was changed.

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
