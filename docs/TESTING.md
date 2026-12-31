# Verification

Run these in a checkout with Node.js 22.12 or later, or 24. The core tests need no installation.

```sh
npm ci
npm test
node bin/bundle-diff.mjs examples/before examples/after
node example.mjs
node scripts/check-package.mjs    # packs, installs in a separate project, runs README quickstart, types and schema
npm run bench
npm run bench:perf                # serial N/2N/4N scaling, CPU time, wall limits and quadratic controls
npm run bench:jsonl               # 1,000,000 rows, about 400 MB of temporary space
npm run bench:xlsx                # 1,000,000 cells/side, isolated <= 256 MB Max RSS, 100% recall, 0 FP
node scripts/bench-xlsx-columns.mjs # the same with `alignColumns` and 6 added or removed columns
node scripts/bench-pdf.mjs             # add --check to enforce both 95% thresholds
node test/acceptance-bundle-oracle.js  # 100 pairs + 20 unread + 16 ZIP security checks
node fixtures/reorg/evaluate.mjs       # frozen synthetic reorganization corpus
node test/acceptance-bundle-oracle.js --verify
node fixtures/reorg/generate.mjs --check
```

`check-package.mjs` checks the exact file list, every relative link, each README example, every entry point, strict TypeScript 5.8.3 (`NodeNext`, `exactOptionalPropertyTypes`) and the schema in strict Ajv 8. It downloads TypeScript and Ajv; pass `--offline` to skip those two. Continuous integration runs the same script on Node 22.12.0, 22 and 24.

The explorer has its own browser check. It isn't part of `npm test`, because it needs Playwright and axe-core in a folder you name:

```sh
npm install --prefix /tmp/browsers playwright@1.53.0 axe-core@4.10.3
(cd /tmp/browsers && npx playwright install chromium firefox webkit)
node scripts/browser-check.mjs --playwright /tmp/browsers --browsers chromium,firefox,webkit
```

`.github/workflows/browsers.yml` runs it on `ubuntu-24.04`, one job per browser. To check the document fixtures against other parsers, run `uv run fixtures/documents/read-back.py --check`. To score the page alignment experiment, run `node fixtures/alignment/evaluate.mjs`.

After editing `demo/app.js`, `demo/sample.js` or the core, run `npm run build:demo`. A test fails if the bundle is out of date.

## Acceptance cases

- **BD-01..BD-04:** Next listing omits a manual because coverage is incomplete (`complete: false`) → `unknownAfter`. Identical labels/content with different IDs never merge. Doubly changed ID emits `replaced` before `renamed`. Incomplete coverage is exposed even with zero changes. `compare` preserves `0.1.0` compatibility for class instances, cross-realm objects, and error precedence.
- **BD-05:** Folder A is unreadable (`complete: false`) and folder B is complete (`complete: true`). Top-level `complete: boolean` is required (omitted `complete` is rejected; `complete: false` with omitted folder A reports `unknownAfter`, never `removed`). Default `comparePartitions` marks omissions in both A (`partitionIncomplete`) and B (`possibleCrossPartitionMove`) as `unknownAfter`. Confirm B deletion only when movement into A is impossible (`allowCrossPartitionMoves: false` or `sealed: true` boundary). Combined move + rename + replace emits `replaced`, `renamed`, `moved`. Scales near-linearly (`O(p + n log n)`) on partition-heavy inputs.
- **BD-06:** `manifest.schema.json` validates Draft 2020-12 structure in strict Ajv 8 mode. Shuffled 10,000-row paginated JSONL fixture split into irregular UTF-8 byte chunks produces deep-equal output to batch manifests and batch `compare`. Duplicate IDs across chunks, interrupted pagination (missing `end`, missing page index, missing page `itemCount`, lost page items, missing item `pageIndex`, missing `totalItems` on complete `end`), mixed revisions/scopes/bundles/versions, oversized UTF-8 rows (`maxRowBytes`), `maxItems`/`maxPartitions` overflow, UTF-8 BOMs (both bytes and strings), split code points across mixed `Uint8Array`/`string` chunks, and malformed JSON all fail atomically without leaking caller text.
- **BD-07:** `complete (present) -> incomplete (unseen) -> complete (present)` classifies as `accessRecovered` with `continuousPresence: true`, `observedRemovalCount: 0`, and intermediate unknowns preserved in both `steps` and `observations`. `complete (present) -> complete (absent) -> complete (present)` records `removed` then `reappeared`. `complete (present) -> incomplete (unseen) -> complete (absent)` confirms `removed` at v3 with `lastSeenVersion`. `complete (absent) -> incomplete (unseen) -> complete (present)` records `added` with `lastAbsentVersion`. Partitioned chains evaluate reachability across every adjacent transition (never endpoint-only seal checks). Linear revision lineage is enforced once started. No automatic ID reassignment.

- **BD-15:** The adapters give the same pages, paragraphs, sheets and cells as pypdf, python-docx and openpyxl on 20 readable files, and `unsupported` on 3 locked ones. Removing one listed header part gives `unknownAfter`. Overwriting 8 bytes at any tested position of six real PDFs never gives a removal, and every incomplete manifest names a reason. Equal numbers in another language, repeated forms and swapped pages never become a match without a named decision.
- **BD-16:** A cover in front of 20 pages with `Page 3 of 20` first, second or last in their text gives one inserted page and 20 pairs that differ in their numbering only. The same with `3/20`, a bare number, a running title with a year, Chinese text and leading zeros. A number in the text that moved along with the page, a table cell equal to the page number, a new year in the running title, `Yes` and `No` that swapped places, roman numerals, and documents of one or two pages are never called numbering. Forms, swapped pages, blank pages, pages that share a header, unread and incomplete sides never give a sure wrong pair. Pages that swapped places without an edit are paired, with their old or their new numbers. A header-only page that moved, or a blank page that is gone, doesn't keep the edited pages around it from their pairs.
- **BD-17:** The unchanged words and the hunks give back both texts in 1,500 random pairs, and no shorter list of changed words exists in 300. Amounts and times are never half changed. Astral characters, marks, joiners and variation selectors are never split. Texts of 1,000,000 characters finish, aligned or not.

## Negative test requirements

- Reject duplicate IDs, mismatched scope or bundle, same revision comparisons, and empty content identifiers without leaking caller text.
- Compare independently of input order. Equal labels or content must never merge different IDs.
- Emit `added`, `removed`, `replaced`, and `renamed` where justified. Return both `replaced` and `renamed` when both changed.
- If the absent side is incomplete, use `unknownBefore` or `unknownAfter`. Expose incomplete coverage even when no changes were found.

## Before a release

Replay previous examples. Compare expected JSON outputs and errors, including unknown states. Test frozen input and repeated calls. Report operating system, Node version, and test count. Mark untested environments explicitly. Run at least one independent oracle or property test for each new algorithm. Include one minimized regression for every bug found.

## Test suite inventory

- `index.test.js`: BD-01..BD-04 (original reference tests preserved verbatim + frozen-input/non-leakage hardening + `0.1.0` compatibility regressions for class/cross-realm inputs and error precedence).
- `test/partitions.test.js`: BD-05 acceptance scenarios, sealed boundaries, mid-transition unsealing, symmetric `unknownBefore`, top-level incomplete listings, combined moves, prototype-safe IDs, negative rejections, required `complete` regression, 10,000-partition near-linear scaling regression, and `isPartitionedManifest` guard regression.
- `test/jsonl.test.js`: BD-06 JSON Schema structure and contract parity, CRLF and split multi-byte UTF-8 streaming (sync + async), every string split at and around `maxRowBytes` with pairs and lone surrogates, partitioned manifest import, shuffled 10,000-row paginated parity against batch output, 14+ atomic negative failure modes, interrupted-page/per-page `itemCount`/`pageIndex`/`totalItems` regressions, `maxPartitions` regression, `partitioned` format option regression, mixed `string`/`Uint8Array` + cross-realm `Uint8Array` regression, and consistent BOM rejection regression.
- `test/version-chain.test.js`: BD-07 access recovery, removal + reappearance, delayed removal confirmation, edits during gaps, partitioned chain moves vs isolated removals, no ID reassignment, initial/trailing unknowns, negative rejections, critical endpoint-sealed source/target/backward regressions, legal unsealed-middle move vs truly sealed boundary violation regressions, omitted `parentRevision` lineage regression, `added.lastAbsentVersion` regression, and 10,000-partition near-linear scaling regression.
- `test/properties.test.js`: Seeded property + independent oracle suites covering BD-05 (50 random partitioned pairs vs soundness & naive complete oracle), BD-06 (40 random shuffled/chunked flat & partitioned streams vs canonical batch oracle), BD-07 flat (60 random multi-version chains vs timeline soundness invariants), and BD-07 partitioned ground-truth fuzz (1,500 random chains with per-snapshot `sealed`, `complete`, and listing-completeness flags vs hidden ground-truth trajectories).

- `test/transitions.test.js`: BD-08: the endpoint/adjacent regression, 17 lineage and shape rejections on both manifest forms, single-read getters, replace plus rename, metadata-only changes, unknown sides, contradictory rows, and a 400-pair oracle.

- `test/external.test.js`: BD-09: 120 random pairs against the in-memory functions with tiny and large runs, partial partitions and recovery, delivery only after success, 12 failure cases with cleanup, storage faults after the merge, damaged temporary files, and a killed process.
- `test/pdf-pages.test.js`: BD-10, including 500 random page lists whose counts must reconcile, 300 whose order is checked by an independent count, long documents beyond the search bound, and the work for repeated pages.
- `test/edited-pages.test.js`: BD-16: every acceptance case, 200 random edited documents with known pairs, 10,000 pages, reports of 2 to 40 pages with a heading on any share of them, and eight regressions: header-only pages, copies, lines with many numbers, incomplete sides, swapped pages, rewritten numbers, text that reads like the mark for a running line, and headings on half of the pages.
- `test/compare-text.test.js`: BD-17: units of several scripts, offsets, property tests, bounds and rejections.
- `test/identity.test.js`: BD-12, including decisions replayed on changed evidence.
- `test/adapters.test.js`: BD-11 on files built by `test/document-fixtures.js`, with deterministic regex-scan and hashed-byte bounds on pathological inputs.
- `test/performance.test.js`: BD-14 exact API operation and V8 precise inner basic-block (`ranges[1..]`) repeatability, fresh-isolate cold-to-warm V8 inner block invariance across helper inlining, V8 `HeapProfiler` sampled allocation ratio bounds, direct `countDeterministicOps` regression checks (`Array` iterators, `Object` ops, `unshift`, object spread allocations), deliberately quadratic negative controls for BD-05 (caller Proxy scan, internal Map scan, `for...of`, indexed `for` loop, `reduce`, `map().includes()`, array spread copying accumulator, object spread/assign/keys/values, `values()` spread), BD-07 (quadratic version-chain reachability and `concat` copying accumulator), BD-11 (real unhashed shared-strings XLSX extractor), and strict CLI/harness input validation (using `test/perf-harness.js`, `test/perf-controls.js`, `test/perf-workload.js`).
- `test/real-files.test.js`: BD-15 on the files in `fixtures/documents`: provenance and hashes, agreement with other parsers, edits and re-saves, an outcome for every unread portion, missing parts, damaged pages, and a sweep of more than 1,000 damaged copies.
- `test/unread.test.js`: BD-15 on the smallest form of each finding from its review: loops between objects (with 300 random object graphs), streams stored in another file, repeated definitions, comments, missing or malformed page settings, missing, wrong and unusual lengths, filters that are not decoded, positions outside an object stream, sizes too large for a number, a PDF without pages, and Office part names in other spellings. Since 0.5.0 also page boxes and units, layers with and without a type, stored differences, malformed settings, stream ends that are left over, lengths of older revisions, Word characters, lost parts that only a list or an ID names, and rules that no test held before. The tests for boxes, layers, loops and cut streams run with both kinds of page keys.
- `test/font-subsets.test.js`: BD-18 on the pairs in `fixtures/subsets`: kept keys for each exporter, unchanged results without the option, a new key for each change to a font, an encoding, a width or a text, text in forms, patterns, masks, annotations and Type 3 glyphs, glyphs with other numbers, the names of glyphs, characters that a Mac character map doesn't have, codes without an encoding, tables of widths that a viewer refuses, whole numbers with a decimal point, maps to glyphs that are too long, word spacing, damaged fonts, and page boxes, units and layers next to fonts that are read.
- `test/page-match.test.js`: BD-15. Misleading pages can't clear a review through `comparePdfPages` or `adjudicateCandidates`. Also covers the alignment prototype in `fixtures/alignment`, including its frozen inputs and recorded scores.
- `test/package.test.js`: packed links, excluded `docs/HANDOFF.md`, Node-free core, browser bundle, demo server, and bundled sample folders.
- `test/include-unchanged.test.js`: BD-24 opt-in `includeUnchanged` on `compare` and `comparePartitions`.
- `test/pdf-text.test.js`: BD-20 opt-in built-in PDF text extraction, `pdftotext` adapter, scanned/blank/undecoded classification, font-metric spacing, NFKC normalization, persistent text decompression budgets, `ToUnicode` expansion bounds, and Form XObject recursion/cycle limits.
- `test/bundle-zip.test.js`: BD-19 folder/ZIP/file sources, path traversal, symlinks, zip bombs, early depth rejection, and case/NFC/dot-slash duplicates.
- `test/bundle-compare.test.js`: BD-19 sentence grouping, PDF numbering stripping, reading-order move cancellation, wrapper-root ID disambiguation, structured-text whitespace fallback, identical-copy caps, CLI formatting/exit codes, and live XLSX/reorg/moved-pages integration.
- `test/bundle-repair-sentences.test.js`: BD-20 long swapped sentences in linear time, alike sentences that change places in moved blocks, 25,000 random pages that never lose a sentence, and wrapped Chinese and Japanese text.
- `test/bundle-repair-files.test.js`: BD-19 text that starts like a ZIP, Office files past the entry limit, files without permission, empty and mixed sources, and Markdown escapes.
- `test/bundle-repair-office.test.js`: BD-19 other changes beside a text or cell edit in Word and Excel, save noise and shifted ranges without a notice, and Excel notes.
- `test/bundle-repair-formats.test.js`: BD-19 PDF pages without readable text, OpenDocument, RTF text, escapes and damage, and line endings.
- `test/bd20-final-regressions.test.js`: BD-19 and BD-20 RTF groups, stars and unknown code pages, RTF against plain text, notes of deleted rows, sheet extensions, a workbook without styles, near-linear work for many rewritten Word paragraphs and equal notes, and inputs of 150,000 lines or paragraphs.
- `test/demo-compact.test.js`: joined declarations in the packed explorer do the same as the source.
- `test/demo-names.test.js`: short variable names in the packed explorer, over shadowing, destructuring, templates, labels, classes and regular expressions, and the same bundle reports as the source on 17 pairs of real files.
- `test/real-world-corpus.test.js`: the files in `fixtures/real-world` have their recorded hashes, sizes and licenses, and hold no private data.
- `test/real-world-after.test.js`: every entry of that corpus: the ones that once gave a wrong or too certain report with the exact lines that a reader gets now, also with a second change beside the first, and the ones that were right or honest from the start.
- `test/bundle-pdf-notes.test.js`: PDF notes and form fields in bundle reports, moved pages, what a page still says when something else changed too, limits and escapes, and `normalizeOffsets` with the digest of all 1,105 glyph keys from before it existed.
- `test/bundle-columns.test.js`: added and removed Excel columns in bundle reports, with formats, widths, merged ranges, filters, rules, rows and notes that move along, each of them changed on its own, and the opt-out.
- `test/pdf-filters-links.test.js` and `test/pdf-repair-realworld.test.js`: `decodeFilters`, `pageLinks`, `annotations` and `normalizeOffsets` of `extractPdf`, damaged streams, limits, and pages that must keep different keys.
- `test/cli-single-file.test.js`: BD-19 single files through the CLI and `openFileBundle`, archives and documents recognized by name and content, mixed inputs, short flags, exit codes, hints, and Markdown, row and summary details in reports.
- `test/bd20-pdf-sentences.test.js`: BD-20 PDF sentences in moved columns and narrow wrapped lines, swapped short answers and alike sentences, headings, lists and page numbers, and 1,200 seeded two-column pages that move, reflow and change without a lost edit.
- `test/shims.test.js`: BD-19 browser shims (`Buffer`, SHA-256, DEFLATE/CRC-32, streaming worksheet inflate, browser VM parity on all 23 fixtures, and demo compaction).
- `test/xlsx-cells.test.js`: BD-21 streaming cell/formula/row/sheet diffs, row inserts/deletes, duplicate rows, reordered shared strings, shared-formula expansion bounds, renamed sheets, chartsheet handling, spill operators, whole-row ranges, external refs, and chunk-border XML streaming.
- `test/xlsx-columns.test.js`: opt-in `alignColumns`: columns added and removed at every place, together with rows and edits, past `Z`, equal and reordered columns, growing sums, shared and cross-sheet formulas, frozen digests of the default output, 120 random workbooks with known answers, columns between equal ones, ranges that shrink, collapse or run from right to left (with a count of every possible outcome for random ones), long titles cut between characters, and cells past the last column.
- `test/moved-edited-pages.test.js`: BD-22 `matchMovedEdited` option validation, crossing pairs, `moved` flags, and a 250-trial randomized property test.
- `test/reorganize.test.js`: BD-23 renames, rename+modify, splits, merges, moves, identical-template ambiguity, form-instance rejection, adjudication, tampering, and 3,000-short-file bounds.
- `test/oracles.test.js`: frozen oracle hashes and scorer negative controls across BD-19, BD-21, and BD-23.
- `test/oracle-integrity.test.js`: regenerate with different DEFLATE settings, reject changed content and corrupt fixtures, and check ordinary bundle edits and resaves. `--verify` and `--check` pin committed bytes by SHA-256 and compare regenerated ZIP and PDF streams after decompression. Do not rewrite the frozen answers to accommodate a different zlib build.

`npm test` runs `index.test.js` and `test/*.test.js` once each. Helpers in `test/` are excluded.

## What was checked after 0.6.0

On macOS arm64, Node.js v26.8.2, with changes that are not released yet:

- `node scripts/bench-pdf.mjs --check` passed with the built-in reader: precision **15/15** and recall **15/15**. `pdftotext` was not measured, because this locked-down Mac doesn't have it.
- `node test/acceptance-bundle-oracle.js` gave the same sentence scores as below: precision 68/71 and recall 68/68.
- Without `normalizeOffsets`, all 1,105 glyph keys of the pages in `fixtures/documents` and `fixtures/subsets` equal those of `313d4f7`, and so do the default manifests of the 23 files in `fixtures/documents`.
- The packed explorer was parsed again with the parser inside Node.js, for 108 source and test files: only the names of variables differ from the source, and the names that a file takes from outside are the same. `node site/check.mjs` passed below its limit of 700 KiB.
- The explorer was not opened in a browser after these changes. Run `scripts/browser-check.mjs`.
- A line break before a name or a number can't always be told from a new line. If such a column is wrapped again at another width, a few fragments may be reported although nothing changed.

## What was checked for 0.6.0

Offline verification on macOS arm64 (Apple M5 Max), Node.js v26.8.2, with local changes to `ab2e808`:

- `node --test --test-skip-pattern='the demo server listens locally' index.test.js test/*.test.js` passed. The remaining test requires a local server.
- `node test/acceptance-bundle-oracle.js` compared 100 pairs across text, DOCX, XLSX and PDF. Exact sentence precision was **68/71 (95.77%)** and recall **68/68 (100%)**. Three unchanged sentences were reported as edits. File change precision and recall were both 77/77, renames 15/15 and unread cases 20/20. All four add/remove controls and 16 ZIP checks passed, with zero false removals and identical folder and ZIP results.
- `node scripts/bench-pdf.mjs` compares four corpus pairs and six synthetic pairs with 15 edits. The built-in reader scored **14/17 precision (82.35%)** and **14/15 recall (93.33%)**, below both 95% targets. Reordered columns produced two false reports. A wrapped sentence produced one false report and one miss. The script also measures local `pdftotext -raw` when installed. It was unavailable here. Use `--check` for a nonzero exit on a missed target.
- `node scripts/bench-xlsx.mjs --verify-small` passed 13/13 cases. `node scripts/bench-xlsx.mjs` matched all 80 edits across one million cells per side, including edit kinds, types, values and formulas (100% precision and recall, zero false positives, 0/14 shifted formulas reported). See [benchmarks](BENCHMARKS.md).
- `node fixtures/reorg/evaluate.mjs` matched event kinds, content flags and paths across 9 cases and 62 events. Precision was **42/42 (100%)** and recall **42/43 (97.67%)**. One moved and edited PDF page was missed. All seven ambiguous groups were flagged, including six identical groups. No negative controls were matched.

Earlier Linux checks on Node.js v24.23.0:

- **Browser explorer (`node scripts/browser-check.mjs --playwright /tmp/browsers --browsers chromium`):** 10/10 checks passed in Chromium 138 (including light/dark, 320/390/1280 px, reduced motion, keyboard-only navigation, axe WCAG 2.2 AA, and `file://` disk opening). Screenshots visually inspected. Firefox and WebKit were not installed on this Linux machine (untested locally; covered by `.github/workflows/browsers.yml`).
- **Package, site, and OG checks:** `node scripts/check-package.mjs`, `node site/aeo-gen.mjs --check`, `node site/aeo-audit.mjs`, `node site/og-gen.mjs --check`, and `node site/check.mjs` (< 700 KiB staged site budget) all passed.

## What was checked for 0.5.0

The counts below describe the suite at each review. Check GitHub Actions for the results of a specific commit.

On macOS arm64 (Apple M5 Pro), on 2026-12-24, while other work kept the load average between 30 and 440:

- Before the fixes of the independent review (next list), every step of the `verify` and `performance` jobs in `ci.yml`, on a clean clone, with Node.js v22.12.0, v22.23.5 and v24.22.3: the test suite, `example.mjs`, the benchmarks, and the packed package with strict TypeScript and JSON Schema.
- Page keys, items and paragraphs of the 23 fixtures are the same as in 0.4.0. So is `comparePdfPages` without options, byte for byte, on 60,000 random pairs and on three lists just below the search bound.
- 3,000 random PDF models written twice with other numbers, updates and layouts gave the same keys, and one edit reached exactly its pages. 12,000 damaged copies of three fixture PDFs gave no removed page.
- Predictor 2: 44 random pictures that Pillow 13.0.0 (libtiff) stored give the key of their plain samples. Word characters: python-docx 1.2.0 reads the test paragraphs the same way.
- 48 single changes to the code, one at a time: 42 were noticed by the tests at once. One showed a line that did nothing, which is gone. Five showed missing cases, which are tests now.
- The explorer: all 9 browser checks in Chromium 138 and in WebKit 18.5, with the marked words and the marked row.

An independent review then found seven defects that count and two small ones. With their fixes, on the same Mac:

- Each defect has a test that failed before its fix. On Node.js v24.22.3, the suite passed on clean clones before and after BD-18 and after each subsequent review. Node.js v22.12.0 and v22.23.5 were last checked before the third review.
- Page keys, items and paragraphs of the 23 fixtures are still the same as in 0.4.0, and so is `comparePdfPages` without options on 60,000 random pairs.
- `matchEdited` on the 60 documents of the alignment corpus, with page numbers added and 6,000 random sets of edits: 25,428 sure pairs, of which 2 join a page to another one. In both, a new page with nearly the same words had come. 18,666 pairs were called numbering. In 7 of them another line had changed too, and it was a second page number that changed by the same step. 1,471 pages with a true partner stayed unpaired, against 2,097 before the fixes.
- `matchEdited` on 8,000 random reports with header-only pages, copies, edits, moves, unread pages, and with or without page numbers: 32,212 sure pairs, all right. No page with unique words stayed unpaired, and no edited page was called numbering.
- 37 single changes to the fixed code, one at a time: 31 were noticed at once. Six showed missing cases, which are tests now.

### Font subsets (BD-18), on macOS arm64, 2026-12-24

Pages that kept their key when one word or date on one page changed. The last column is the most that is possible.

| Files | `bytes` | `glyphs` | Possible |
| --- | --- | --- | --- |
| Chrome, TrueType | 0 of 200 | 199 | 199 |
| Chrome, Chinese, Type 3 | 0 of 40 | 39 | 39 |
| Quartz, TrueType | 0 of 200 | 199 | 199 |
| pdfkit, TrueType | 0 of 40 | 39 | 39 |
| pdfkit, Chinese, CFF | 0 of 40 | 39 | 39 |
| pdfkit, other order of glyphs | 0 of 20 | 19 | 19 |
| reportlab, ASCII85 content | 1 of 2 | 1 | 1 |

typst fonts are read, but no pair with a new character was made: typst was not installed there. pdf-lib was only checked with a standard font that is not embedded, which is compared by its bytes.

- Before the second review, `scripts/font-check.mjs` with seeds 1 to 4 and 150 mutations each, in Chrome 160 with PDF.js 6.5.438 and in Quartz: 1,654 pairs of pages, 489 with an equal key, none of them with another picture at sizes 1 and 3. Of the 1,165 pairs with another key, 401 had another picture in PDF.js. Quartz doesn't draw annotations in this check.
- The second review found that this check only changed single bytes of the names of glyphs, and used no other character maps and encodings than those of the exporters. Three kinds of pages with an equal key had another picture there. The script now makes 60 such fonts for each seed and changes one map entry, name or glyph in them. The code before the fixes had 9 wrong pages in 300 changes, in PDF.js alone. The new check then found a fourth kind in Quartz, in a font without an encoding. After the fixes, seeds 5 and 6 with 1,000 changes gave 8,000 pairs of pages. 5,342 had an equal key, and none of them had another picture in PDF.js or in Quartz. Seed 7 with 150 changes of every kind gave 467 pairs, 167 with an equal key, also without another picture. The seeds of the line above now give other files.
- The third review (2026-12-25) found that the table of widths was not checked: Quartz takes other widths for a whole font when its last code is missing, comes before the first or is above 255, and the key stayed the same. A look at the numbers next to it found three more cases in Quartz: a code such as `66.0`, a picture with a size or a filter setting such as `2.0`, and a map to glyphs of 140,000 bytes. PDF.js drew the same picture in all of them. The script now also changes tables of widths and adds decimal points. In 60 changes of each kind, the code before the fixes had 3 wrong pages among 190 with an equal key, and 2 among 171. After the fixes, 200 changes to tables of widths (seed 8) gave 755 pairs of pages, 342 with an equal key; 200 decimal points (seed 8) gave 609 pairs, 475 with an equal key; 400 changes to a way to a glyph (seed 9) gave 3,200 pairs, 2,008 with an equal key; and 150 changes of every kind (seed 10) gave 448 pairs, 161 with an equal key. None of the pages with an equal key had another picture in PDF.js or in Quartz.
- With these fixes, the 35 fixtures and 720 copies of them with added decimal points gave the same manifests without the option as before. All 1,105 glyph keys of the pages in the fixtures stayed the same too. Of 24 single changes to the fixed code, 16 were noticed at once and 7 after more tests. The last one takes away a check that another check makes as well.
- An earlier run found one defect, now fixed and a regression test: a damaged `name` table kept the key, but Quartz then drew no text.
- On a busy Mac, Quartz sometimes fails to load a good font. The script draws such a pair again, and says how many there were.
- Added CPU time: 62 ms for 200 pages with a 5.6 MB TrueType program, and 493 ms for 200 pages of 1,500 characters with a 3.3 MB CFF program. Both programs were made larger from the small fixture fonts; a real 5 MB Chinese font was not measured. A file made to be slow, 100 MB of page content in 20 pages, took 4.4 s and 632 MB in all.
- 3,847 damaged copies of three files: the same outcome as without the option, and no error.

## What was checked for 0.4.0

- GitHub Actions push workflow (`verify` matrix on `ubuntu-latest`) passed at the 0.3.0 baseline (`a994670`) on 2026-12-23.
- macOS arm64 (Apple M5 Pro): the test suite, `example.mjs`, `bench.mjs`, `scripts/bench-jsonl.mjs 100000`, `scripts/bench-perf.mjs`, and `scripts/check-package.mjs` on Node.js v22.12.0, v22.23.5, and v24.22.3 on clean clones of `HEAD`.
- Filtered subset repeatability on Node.js v24.22.3 (10/10 serial and 25/25 concurrent runs), v22.23.5 (10/10), and v22.12.0 (10/10) for `--test-name-pattern='BD-05 regression: comparePartitions|deterministic API counts|V8 inner block counts remain invariant'`, confirming zero V8 inlining flakiness.
- Heavy contention stress test (Node.js v24.22.3, 30 concurrent CPU-burner processes alongside parallel repo work): 20 consecutive `npm test` runs passed with 0 failures even as wall times reached 3,276.4 ms (BD-05), 6,283.3 ms (BD-07), and 13,678.5 ms (BD-11).
- Linux x64 (baseline 0.3.0): 255,000 random calls to `compare`, `comparePartitions`, `summarizeVersionChain`, `isPartitionedManifest` and `importManifestJsonl` gave the same result or error as 0.2.0, apart from looped histories, which are now rejected.
- The PDF adapter's page count matched `pdfinfo` on 243 of 244 PDFs installed with system documentation. The other file was refused by the default compression ratio limit. Page content keys were not checked against another reader.
- The explorer in Chromium 138.0.7204.15 and WebKit 18.5 on macOS, with Playwright 1.53.0 and axe-core 4.10.3-canary.344c65b: `scripts/browser-check.mjs`, 9 checks in each, all passed. In one run under heavy load WebKit timed out while it opened a page; run again alone, it passed. After the wait for a slow file in check 5 was rewritten, all 9 passed again in Chromium, and twice in WebKit. The old wait used `eval`, which the page's content policy refuses, so it failed in WebKit whenever the file took a moment to read. The same script on the 0.3.0 explorer passed 3 of 9 in each.
- Fixtures: `fixtures/documents/read-back.py --check` passed on 2026-12-24.
- Damage: 69,108 copies of six fixture PDFs with bytes zeroed, blanked, replaced by random bytes, cut out, or cut off. None gave a removed page or item, and every error had a fixed message. An earlier run of the same check found 3 false removals, which are now a regression test. After the review fixes, 42,350 further copies, now also with single bytes replaced by `%`, gave no false removal, and every incomplete manifest named a reason. After the second review the same 42,350 copies gave the same two results.
- The new damage rules on 528 PDFs installed with macOS 27.2.1: 517 stayed complete, 5 were refused before and after, and 6 became incomplete. Neither round of review fixes changed any of these results or a page key. Five of those hold a color profile that doesn't decompress, and one holds a picture whose row size doesn't match its data.
- GitHub Actions at `b7ab7d0` on 2026-12-24: `verify` passed on Node.js 22.12.0, 22 and 24. The explorer passed 9 of 9 checks each in Chromium 138, Firefox 139 and WebKit 18.5 on `ubuntu-24.04`.
- The `performance` job passed there in both runs, with median wall times of 14 to 25 ms against limits of 250 and 300 ms. On the Mac the same step failed one or two timing limits on some runs while other work held the load average above 100. Shared runners can be busy too, so a failure of only this job needs a second run before it counts as a slowdown.

## Not checked

- Glyph keys in Adobe Acrobat, PDFium and MuPDF. Only PDF.js and Quartz drew the pages.
- Firefox on macOS and Windows. The local build doesn't start on this macOS version.
- The Safari app, and any screen reader or other assistive technology. WebKit from Playwright is not Safari.
- Two versions of one file that Microsoft Office or LibreOffice saved, and real VBA projects. `fixtures/real-world` has single files from both. The macro parts in the fixtures hold placeholder bytes.
- Page alignment on real translations.
- `matchEdited` on text from a real PDF extractor. The tests use made-up text and the alignment corpus.
- The 528 PDFs installed with macOS were not run again after the fixes of 0.5.0, and neither were layers in a viewer.
