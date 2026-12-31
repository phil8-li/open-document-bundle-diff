# Changelog

## Unreleased

### Added

- **PDF notes and form fields in bundle reports:** `details.annotations` lists notes that were added, removed or edited, by page, kind, author and text. `details.formFields` lists fields whose value or checkbox changed, also when only the parent field holds the value. Reports print `page 2 note added: …` and `page 1 field berth: Pending -> Cleared`. A page where that is all that changed has the new kind `annotations`. If something else about the page or its annotations changed too, it is still called a non-text change.
- **Images and web links beside a text edit:** a PDF page whose text was edited also says when its pictures or web addresses changed: `alsoChanged` in `details.pages`, printed as `page 1: edited (images also changed)`. A text edit hid them before.
- **`alignColumns` in `compareBundles`, `--align-columns` and `--no-align-columns`:** on by default there. An added or removed Excel column is one entry in `details.columns`, printed as `Supplies   column C (Region) added`, and a cell in a shifted column shows both places: `Supplies!D3 (was C3)   145 -> 160`. Formats, widths, merged ranges, filters, rules and notes that only moved along with a column are no other change.
- **`normalizeOffsets` for `extractPdf`:** with `fontKeys: 'glyphs'`, cancels the page offsets that Chrome writes into each page, so a page put into a document changes no other key. Off by default, and every stored glyph key stays the same. `compareBundles` turns it on.
- **`decodeFilters: 'all'`, `pageLinks: true` and `annotations: true` for `extractPdf`:** page keys from the content of ASCII85, ASCIIHex, RunLength and LZW streams, the target page of each internal link, and notes and form fields. All are off by default.
- `openFileBundle` and single files as inputs of `compareBundles` and `bundle-diff`. Two single files are paired even when their names differ, and the source has `kind: 'file'`. A single file against a folder or an archive fails with `MIXED_INPUTS`.
- `bundle-diff` accepts `-h` and `-V`, lists its exit codes in `--help`, and points to `--help` after a wrong option or a missing input.
- Excel notes are compared by sheet, cell, author and text (`details.notes`) and printed as `Sheet!B3 note (author): old -> new`. The note of a deleted row is never compared with that of another row. Charts are named as charts.
- RTF files are compared by the text a reader sees, with their code pages and Unicode escapes. A change of anything else, or from RTF to plain text, sets `details.formattingChanged`. A file with characters in a code page that can't be decoded is listed as not read, and an error in the reader never ends the comparison.
- Text and Markdown reports show the first values of added and removed rows, mark unread files with identical bytes, and count renamed files that were also edited.
- **Opt-in column alignment (`compareXlsxCells(before, after, { alignColumns: true })`):** Finds inserted and removed spreadsheet columns and lists them in `columns`, so that shifted columns no longer read as changed cells. Cell references stay the real ones on each side, and formula references follow their columns, also across sheets and in ranges that grow or shrink. A range that lost all its columns is always listed. Without the option the result is byte for byte the same as before. `node scripts/bench-xlsx-columns.mjs` checks it on 1,000,000 cells per side.

### Fixed

- A PDF with `<~` before its ASCII85 data is read.
- A text or cell edit no longer hides other changes in the same Office part. Tracked changes, formatting, tables and objects in Word, and merged cells, conditional formatting, validation, filters, protection, widths and cell formats in Excel are named in `details.mixedParts`, and the part stays in `otherParts`. Ranges and styles that only move along with a row don't count.
- A changed PDF page whose text could not be read has the kind `textNotRead`. It was called a non-text change.
- OpenDocument files are listed as not read, with the reason `unsupportedFormat`, and the report is not complete. They counted as read before.
- A change of line endings is named in `details.lineEndings` for every text format. It was an empty entry for some and unchanged for others.
- A PDF page where two alike sentences changed places inside a moved block, or a word moved to another sentence, no longer loses an edit. Two long sentences with many edits compare in linear time. A page of more than 100,000 lines no longer overflows the call stack.
- Chinese and Japanese sentences that wrap in a PDF are reported whole, without spaces at the line breaks.
- A formula without a saved result prints `(no saved result)`, not `((empty))`.
- A file without a known extension is compared as one file when it only starts like a ZIP, when it can't be opened, or when it is an Office file with more parts than `maxEntries`.
- A source of kind `file` without an entry no longer crashes, and one against `files` fails with `MIXED_INPUTS`.
- Markdown reports escape email addresses and the bars between row values.
- `bundle-diff a.xlsx b.xlsx` and paths to Office files in `compareBundles` compared the XML parts inside the files. They now compare cells and paragraphs. Paths to a PDF or a text file no longer fail with `invalid bundle archive`.
- PDF sentence reports keep a sentence whole when a narrow column wraps it, and no longer report a sentence that only moved because punctuation or a repeated word touched it. If the reported sentences don't account for every word that a page gained or lost, the sentences with those words are added.
- Markdown reports nest changes as `before:` and `after:` items instead of broken bullets, and escape only characters that Markdown would interpret.
- Limit skipped links to their own paths and descendants after wrapper removal.
- Compare UTF-8 prose with failed PDF or ZIP signatures as text even with unfamiliar extensions.
- Count each unread file once in the demo and show unread pages only on the affected side.
- Count empty directories and hidden links when checking roots and coverage. Show ignored roots and unread pages in the demo.
- Read prefixed PDFs and keep failed signature examples editable in text files. Preserve equal-byte renames, mark unknown content changes as null and report each unread side.
- Report invalid cells as unread. Grade exact sentences, cell types, values, formulas and reported events independently of expected paths. Missing memory measurements no longer pass.
- Site scripts also run on Node 22.12.
- Bundle and reorganization fixture checks now accept equivalent DEFLATE output across zlib builds while still checking committed hashes, container structure and decoded content.

### Changed

- `compareBundles` lists an added or removed Excel column as one entry instead of many changed cells. Pass `alignColumns: false` for the old result.
- The packed explorer uses short names for variables. `scripts/shorten-names.mjs` renames only what is surely a variable of its own module.
- Paths in `ids` are matched as the source lists them. With a wrapper folder, write `v1/notes.md`, not `notes.md`.
- Files that differ only in line endings are listed as changed. OpenDocument files that differ are `unread` instead of `changed`.
- `renamed[].contentChanged` is `null` when the content could not be read.

## 0.6.0

Adds folder/ZIP bundle comparison (`open-document-bundle-diff/bundle` and the `bundle-diff` CLI), opt-in PDF text extraction (`pdfText` and `createPdftotextExtractor`), streaming 1M-cell spreadsheet diffing (`compareXlsxCells`), moved+edited PDF page pairing (`matchMovedEdited`), reorganization proposals (`proposeBundleReorganization` and `adjudicateReorganization`), opt-in unchanged item reporting (`includeUnchanged`), local folder/ZIP support in the Revision Explorer, and onboarding/packaging improvements. All 0.5.0 calls without the new options remain backward compatible. See [upgrading](docs/MIGRATION.md).

### Added

- **Folder and ZIP bundle diff + CLI (`open-document-bundle-diff/bundle`, `bin/bundle-diff.mjs`, BD-19):** Compare two folders, two ZIP archives, or mixed sources offline across PDF, DOCX, XLSX, and plain text. Computes content keys automatically, infers identity when IDs are absent (`identity.inferred: true`), hardens ZIP archives against path traversal, symlinks, compression bombs, and case/NFC/dot-slash duplicates, and emits a five-category report (`changed`, `added`, `removed`, `renamed`, `unread`) plus `unchangedCount` and split/merge `suggestions` in `text`, `markdown`, or `json`.
- **Local Web UI for folders and ZIPs (BD-19):** The Revision Explorer (`demo/`) now compares local folders (`webkitdirectory`) and `.zip` archives directly in the browser via zero-dependency shims with zero uploads, working both via `npm run demo` and directly from `file://`.
- **Opt-in PDF text extraction (BD-20):** `extractPdf` and `extractDocument` accept `pdfText: 'builtin' | PdfTextExtractor` plus `createPdftotextExtractor({ raw?: boolean })` (`raw: true` default). Classifies every page (`text`, `blank`, `image`, `drawing`, `undecoded`, `unread`), supports text-only ASCII85/ASCIIHex/RunLength/LZW decoding, tolerant `ToUnicode` + NFKC + font-metric spacing, and strips shifted page numbers + cancels moved blocks in PDF sentence diffing.
- **Streaming spreadsheet cell-level diff (`compareXlsxCells`, BD-21):** Reports sheet, cell reference, old/new values, and old/new formulas without evaluating formulas. Uses two-pass streaming ZIP/XML parsing and row-fingerprint alignment so row insertions do not cascade false cell edits and 1,000,000 cells per workbook compare in ~5.5 s at 188 MB isolated peak RSS (<= 256 MB) with 100% recall and 0 false positives.
- **Moved and edited PDF pages (`matchMovedEdited`, BD-22):** `comparePdfPages(before, after, { matchEdited: true, matchMovedEdited: true })` runs a second pass over remaining unmatched pages and sets `moved: boolean` on `similarText` pairs while leaving `alignment` unchanged.
- **Reorganization proposals and public synthetic corpus (`proposeBundleReorganization`, `adjudicateReorganization`, `fixtures/reorg/`, BD-23):** Detects rename+modify (without IDs), 1->k splits, k->1 merges, and folder moves as human-confirmed proposals with explicit ambiguity explanations on identical templates. Ships a frozen, MIT-licensed synthetic evaluation corpus in `fixtures/reorg/`.
- **Opt-in unchanged items (`includeUnchanged`, BD-24):** `compare(before, after, { includeUnchanged: true })` and `comparePartitions(before, after, { includeUnchanged: true })` return an explicit `unchanged` list without altering default outputs.
- **Onboarding, packaging, and OG generator (BD-25):** Bundled reproducible `examples/before` and `examples/after` folders (`scripts/make-examples.mjs`), README quickstart comparing them in one command, verbatim empty-folder README quickstart verification in `scripts/check-package.mjs`, exclusion of `docs/HANDOFF.md` from npm tarballs, and `site/og-gen.mjs` for deterministic `site/og.svg` / `site/og.png` generation and `--check` verification.

### Fixed

- Both JSONL importers and `compareJsonlStreams` now count a surrogate pair split between string chunks as 4 UTF-8 bytes. Rows at the limit no longer fail because of the split. A lone surrogate still counts as 3 bytes.
- `npm test` selects `index.test.js` and `test/*.test.js` once each and excludes helpers. Running `index.test.js` alone now runs only its own tests.

## 0.5.0

`comparePdfPages` takes an optional third argument, `extractPdf` a new option, and `compareText` is new. Without the argument, `comparePdfPages` gives the same result as before, except for very long documents with many equal pages. Some page keys and manifests from the adapters change, because the old ones hid an edit or a loss. See [upgrading](docs/MIGRATION.md).

### Added

- `comparePdfPages(before, after, { matchEdited: true })` also pairs pages by their words, so a report whose printed page numbers moved is no longer a list of removed and inserted pages. A page with the same words is found wherever it went. Such a row has `basis: 'similarText'`, `similarity` and `numberingOnly` (BD-16).
- `compareText` gives the words that changed between two texts, as code point ranges for highlight tools (BD-17).
- The explorer marks the words that changed on a page (BD-17).
- `fontKeys: 'glyphs'` for `extractPdf`. A page key then covers the outline, width and text of each character that the page draws, not the whole font, so a new character in a font subset changes only the pages that draw it. The default, `bytes`, gives the same manifests as before. TrueType, CID-keyed CFF and Type 3 fonts are read; other fonts, fonts with a table of widths that a viewer refuses, and pages on which viewers may choose another glyph, are compared by their bytes, and `manifest.fontKeys` counts them (BD-18).
- `scripts/font-check.mjs`, which changes fonts at random and draws every page that kept its key with PDF.js and Quartz (BD-18).

### Fixed

The first four missed changes and the lost hyphen are in 0.3.0 and 0.4.0. In all of them `compare` did report the change: `pdf:file`, or the Word part, was `replaced`. Only the page keys, `comparePdfPages` and `paragraphs` were silent. So a tool that looks at the file was warned, and one that looks only at pages or text was not.

- **Missed change:** a PDF page whose crop or media box moved to another part of the content kept its key, because only the size of the box was read. The place now counts, and so does a `UserUnit`, which can give a small part the size of a large one (BD-15).
- **Missed change:** a crop box that went over the edge of the media box was reported with its full size, although viewers show less. The size is now that of the part on the sheet (BD-15).
- **Missed change:** a PDF layer that the document switches on or off changed what its pages show, but not their keys. This includes layers that don't say that they are one, also when their name is an object of its own (BD-15).
- **Missed change:** when a stream's length pointed at the word `endstream` inside its data, an edit after it could go unseen if the rest held the word `stream`, a percent sign or another object. Every page that may be cut short is now unread (BD-15).
- **Missed change:** a malformed filter setting, such as `/Columns (bad)` or `/DecodeParms /Bad`, was read as if it had its usual value. The page is now unread (BD-15).
- **Missed change:** two objects in a loop could swap which one names itself without a new key (BD-15).
- **Lost text:** a no-break hyphen, which is also a minus sign, was left out of Word paragraphs: `Balance -500` was read as `Balance 500`. A tab that is set from the margin was left out too (BD-15).
- **Invented text:** tab stops in a paragraph's formatting were read as tabs, and tabs and line breaks inside a tracked deletion were kept. A paragraph with tracked formatting got the style it had before the change (BD-15).
- **False removal:** an Office part that only the list of content types names, or that only an ID in the text points to, was `removed` from a `complete` manifest when it was lost. The manifest is now incomplete, also when the text is stored as UTF-16 (BD-15).
- In a document with more than 2,000,000 possible pairs of equal pages, one new page made most other pages look `moved`. Pages that occur once now fix the order first. Two loops over repeated pages no longer take quadratic time (BD-10).
- A picture stored with TIFF predictor 2 was reported as damaged. It is now read (BD-15).
- An Office file with `%PDF-` in its first 1,024 bytes was read as a damaged PDF by `extractDocument` (BD-15).
- Saving a Word file again showed a header named `Header1.XML`, or one in another folder, as edited (BD-15).
- A PDF saved twice with different stream lengths under one number was reported as damaged (BD-15).
- A link to a page whose type is stored as another object pulled that page into the key of the page with the link (BD-15).
- Undecoded page content could get the key of other, decoded content in a crafted file (BD-15).
- Explorer: in the list of every change, the first row of a file was marked when its second row was chosen (BD-13).

## 0.4.0

No function was added or removed. Manifests from the adapters gain two fields, and some damaged files that used to look complete are now incomplete. See [upgrading](docs/MIGRATION.md).

### Added

- `outcome` (`full`, `partial` or `unsupported`) on every adapter manifest, and `coverage` (`content`, `address`, `bytes` or `none`) on every `unsupportedContent` entry (BD-15).
- `unsupportedContent` kinds `damagedStream`, `damagedStructure`, `externalStream`, `missingPart` and `image`. Imported parts (`altChunk`), old macro sheets, data connections, query tables, pivot tables, sound, video, diagrams, equations and symbol-font characters are now reported (BD-15).
- Tests on 23 files from Chrome, Quartz, reportlab, typst, pdfkit, pdf-lib, pikepdf, textutil, python-docx, docx, openpyxl, XlsxWriter, exceljs and msoffcrypto-tool, checked against pypdf, python-docx and openpyxl (BD-15).
- `scripts/browser-check.mjs` and a separate browser workflow for the explorer (BD-15).

### Fixed

- **False removal:** an Office part that is listed but missing from the file was reported as `removed` from a `complete` manifest. The manifest is now incomplete and the part is `unknownAfter` (BD-15).
- **False removal:** a PDF whose list of pages was damaged could show every page as `removed`. A page group without its list is no longer read as a page, and damage that gives an object another object's number is noticed (BD-15).
- **Missed change:** when PDF objects referred to each other in a loop, a page could keep its key although a font or picture in that loop was edited or damaged. A key now covers the whole loop (BD-15).
- **Missed change:** a PDF page whose content is in another file was compared by the empty stream in this one. It is now unread, with kind `externalStream` (BD-15).
- **Missed change:** an updated PDF object after a comment such as `% trailer` was skipped. Comments are now left out, and also no longer make a good file look damaged (BD-15).
- **Missed change:** a font or picture named `P` or `Parent` was left out of the page's key (BD-15).
- **False removal:** a second definition of an object inside an object stream, or an object stream whose count is wrong, went unnoticed. The structure is now `damaged` (BD-15).
- A PDF page with a missing or malformed size, rotation, filter or filter setting was reported as rotated, resized or edited. It is now unread (BD-15).
- **Missed change:** PDF content with a missing or wrong length was cut at the first `endstream`, which can be part of its text. An edit after it went unseen. The structure is now `damaged`, and a page that needs such content is unread unless its data has a checksum. Lengths stored after a comment, with a sign or in an object stream are now found (BD-15).
- **Missed change:** for page content with a filter that is not decoded, the key held only the name of the first such filter. It now covers all filters and their settings, and a missing one makes the page unread (BD-15).
- An object stream whose numbers point outside its objects is now `damaged`. A position before the objects was read from the stream's own header (BD-15).
- A PDF page size too large for a number was given as `Infinity`, and `comparePdfPages` refused the page list. The page is now unread (BD-15).
- A negative stream length made the PDF reader go back over the file, about 5 seconds for 308 bytes. It now counts as damage (BD-15).
- Word and Excel part names match in any case and when percent-encoded. Links, headers and tracked changes in such parts were left out, and such workbooks were refused (BD-15).
- A PDF page whose content object is missing was read as a blank page, and a page with a damaged font or picture was read as an edited page. Both are now unread (BD-15).
- Pictures and other resources with an undecoded filter are reported as `streamFilter` at `page N resources` (BD-15).
- Explorer: a slow file could replace one chosen after it, a corrected list could not be chosen again under the same name, details were cut off on narrow screens, and changed results were not announced. Repeated buttons now have different names. A list that is being replaced is no longer compared while the new one is read, and two equal messages in a row are both announced (BD-15).

### Tried and not kept

- Suggestions for matching the pages of a translation. The prototype made no false pair on the held-out corpus but found fewer right pairs than a simple baseline, so it is not in the package. [Results](https://github.com/phil8-li/open-document-bundle-diff/blob/main/fixtures/alignment/README.md) (BD-15).

### Changed (BD-14)

- Replaced load-sensitive wall-clock assertions in `npm test` (BD-05 10,000-partition `< 250 ms`, BD-07 10,000-partition `< 300 ms`, and BD-11 pathological adapter `< 20,000 ms`) with exact API operation counts (including `Array` iterators/shifts and `Object` enumeration/copy methods), exact V8 precise bytecode inner basic-block counts (`Profiler.startPreciseCoverage`, summing `ranges[1..]` to exclude inlining-sensitive function-entry `ranges[0]`), V8 sampled allocated bytes (`HeapProfiler.startSampling`), regex-scan counts, and hashed-byte bounds over seeded inputs while keeping all functional assertions. Pure non-allocating native C++ scans (such as `String.prototype.includes`) remain covered by the serial `performance` job.
- Updated documentation to reflect the 2026-12-23 passing GitHub Actions push workflow on `ubuntu-latest` at `a994670` and the new repeatable performance suite.

### Added (BD-14)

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
