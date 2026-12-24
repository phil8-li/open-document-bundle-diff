# Changelog

## Unreleased

### Added

- `fontKeys: 'glyphs'` for `extractPdf`. A page key then covers the outline, width and text of each character that the page draws, not the whole font, so a new character in a font subset changes only the pages that draw it. The default, `bytes`, gives the same manifests as before. TrueType, CID-keyed CFF and Type 3 fonts are read; other fonts are compared by their bytes, and `manifest.fontKeys` counts them (BD-18).
- `scripts/font-check.mjs`, which changes fonts at random and draws every page that kept its key with PDF.js and Quartz (BD-18).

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
