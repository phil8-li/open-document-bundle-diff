# Product requirements

## Users and acceptance story

Release managers compare build attachments. Editors compare publishing packages where names recur, items move across directories, exports arrive as paginated streams, and access can disappear and recover between exports.

The next listing omits a manual because a folder is unreadable. Mark it `unknownAfter`. Later a complete listing confirms the removal. If instead access recovers and the item is seen again, classify it as access recovery rather than delete and recreate. A renamed file with changed content must report both changes (and `moved` if its partition changed).

## Reference behavior (BD-01..BD-04)

- **BD-01** Reject duplicate IDs, mismatched scope or bundle, same revision comparisons and empty content identifiers.
- **BD-02** Compare independently of input order. Equal labels or content must never merge different IDs.
- **BD-03** Emit added, removed, replaced and renamed where justified. Return both replaced and renamed when both changed.
- **BD-04** If the absent side is incomplete, use unknownBefore or unknownAfter. Expose incomplete coverage even when no changes were found.

## Deliverables and acceptance criteria (BD-05..BD-18)

### BD-05 | Partition-aware coverage

Add `comparePartitions` using per-directory completeness and stable IDs across moves. Preserve current `compare`.

**Acceptance test** — If folder A is unreadable and B complete, omission in A is unknown. Confirm B deletion only when the item cannot have moved into A. Add a conservative fallback when movement is possible.

### BD-06 | Manifest import

Publish a JSON Schema and a deterministic JSON Lines importer with bounded row size and explicit revision lineage.

**Acceptance test** — Reject duplicate IDs across chunks, interrupted pagination and mixed revisions. No partial success on parse failure. Compare a shuffled 10,000-row fixture against batch output.

### BD-07 | Version chain

Add timeline summaries that separate observed removal from reappearance and access recovery.

**Acceptance test** — A complete, incomplete, complete sequence must never invent delete and recreate events. Preserve intermediate unknowns. No automatic ID reassignment.

### BD-08 | Endpoint comparison and adjacent history

Add an adjacent comparison that enforces causal lineage, and a grouped view with one transition per ID. Keep `compare` and `comparePartitions` backward compatible.

**Acceptance test** — Compare complete `r1` holding item A with complete `r2` whose `parentRevision` is `other` and which has no items. `compare` reports `removed`. `compareAdjacent` and `summarizeVersionChain` both reject the pair. Replacing and renaming one ID gives two raw reasons and one transition. A rename alone never reads as a content replacement.

### BD-09 | Listings larger than memory

Compare 1,000,000-row JSONL listings in bounded memory with optional temporary storage.

**Acceptance test** — Output equals the in-memory comparison, including mixed sealed and partial partitions, moves, access loss and recovery. A fault in the input, the merge or the stored result delivers no rows. Every outcome removes temporary files or reports that it couldn't.

### BD-10 | PDF pages

Compare pages across insertion, reordering, rotation, repeated pages and OCR changes.

**Acceptance test** — Layout, content and extraction changes never mix. New OCR text on an unchanged page is not a content change. An unread page never proves a removal.

### BD-11 | Document adapters

Read PDF, Word and Excel files into manifests without runtime dependencies.

**Acceptance test** — Every manifest states its provenance and lists content that was not interpreted. Nothing in a file is run or fetched. Oversized and malformed files fail with fixed messages.

### BD-12 | Files without stable IDs

Suggest matches with evidence and require a person's decision.

**Acceptance test** — Duplicate content is always flagged and never merged. No match exists without a named decision.

### BD-13 | Revision explorer

Ship a local side-by-side explorer that uses the library's browser entry.

**Acceptance test** — A person can filter by reason, switch between grouped and raw changes, see why something is unknown, inspect page changes and decide matches, by keyboard, on desktop and phone.

### BD-14 | Reproducible performance checks

Separate deterministic algorithmic scaling checks inside `npm test` from wall-clock and CPU-time measurements in a dedicated serial performance job.

**Acceptance test** — Reproduce load-induced wall-clock failures on the 10,000-partition BD-05 and BD-07 tests and separate contention from scaling using wall time, CPU time, and seeded `N, 2N, 4N` growth. Replace wall-clock assertions in `npm test` with deterministic operation/work bounds while preserving every functional assertion. Prove that deliberately quadratic negative controls match functionally and fail the scaling checks. Run `npm test` 20 consecutive times under heavy synthetic load without failure. Provide a separate serial performance script and fixed-runner CI job recording medians, CPU time, growth ratios, quadratic controls, stated wall/CPU limits, and raw JSON output.

### BD-15 | Files from common tools, explicit outcomes and page alignment

Test the adapters on PDF, Word and Excel files made by independent tools with recorded provenance. Give every portion that was not read an explicit outcome. Show that a misleading page match can't clear a review. Try suggestions for matching the pages of a translation, and keep them only if they beat a simple baseline on a held-out corpus without more false matches.

**Acceptance test** — Page counts, sizes, paragraphs, sheets and cells equal what pypdf, python-docx and openpyxl read in the same bytes. Encryption, unsupported filters, damaged streams, embedded objects, macros, password-protected Office files and external links each appear in the manifest. Damage at any position in a real PDF never gives a removal. Pages with the same numbers in another language, repeated template pages and swapped pages stay visible and need a named decision. The alignment rule is written and the held-out corpus frozen before the code exists.

### BD-16 | Edited and renumbered pages

Pair the pages of a report whose printed page numbers moved, and pages with an edit next to an inserted page. Tell a page that only got a new number from one that says something else. Only on request, and without a change to the result of other calls.

**Acceptance test** — Insert a cover in a 20-page report with `Page 3 of 20` at the foot, wherever an extractor puts that line: 20 pairs with `numberingOnly: true`, and one inserted page. "The wall has 4 anchors" that becomes "5 anchors" on a page that moved by one is an edit. So is a year in a running title. Documents of one and two pages, and roman numerals, prove nothing. A heading that stands on any share of the pages, and is the same on both pages of a pair, doesn't make the pair an edit. Repeated forms, blank pages and pages that share only a header give no sure pair, and never keep the edited pages between them apart. Two pages that change places are paired when each has the same words as before and no other page has them, and stay unpaired when they were edited too. Pages without text are never paired by words, and an unread page is never removed. With a missing or unread page, nothing is called numbering.

### BD-17 | Changed words

Say which words changed between two texts, for tools that highlight them.

**Acceptance test** — The unchanged words and the hunks give back both texts, apart from white space, over random texts. Offsets are code points and never fall inside a character. `1,240.50` and `10:30` are never half changed. Two texts of 1,000,000 characters finish within a fixed amount of work.

### BD-18 | Font subsets by glyph

Let a caller compare PDF pages by the characters they draw, so that a new character in a font subset doesn't change the pages that don't draw it. An equal key must mean an equal picture. What is not understood completely is compared by its bytes.

**Acceptance test** — For two versions of a report from Chrome, Quartz and pdfkit with a new character on one page, every other page keeps its key. No page with an equal key has another picture in PDF.js or Quartz after random changes to fonts, encodings, widths and strings. A table of widths, a code or a size that one of them refuses changes the key. Without the option every manifest is the same as before. A damaged font never throws.

### BD-19 | Two folders or ZIPs, one command, one report

Compare two local folders or two ZIP archives via CLI (`bundle-diff`), Node API (`open-document-bundle-diff/bundle`), and the local Revision Explorer without uploading files. Support PDF, DOCX, XLSX, and plain text; compute content keys automatically; infer identity when IDs are absent and mark it inferred; harden ZIP reading against path traversal, compression bombs, symlinks, and duplicate names; report five categories (`changed`, `added`, `removed`, `renamed`, `unread`) plus `unchangedCount`.

**Acceptance test** — Over 100 independent synthetic document pairs + 20 unread cases + 16 ZIP security fixtures: change recall >= 95%, change precision >= 95%, 0 false removals, 100% of encrypted/corrupt/truncated/scanned files classified as `unread`, 100% folder/ZIP parity.

### BD-20 | Opt-in PDF text extraction

Bridge `extractPdf` to `comparePdfPages({ matchEdited: true })` and `compareText` via opt-in `pdfText: 'builtin' | PdfTextExtractor` and `createPdftotextExtractor` without adding required dependencies or changing default `extractPdf` output. Classify scanned image-only pages as `image` (`unread`).

**Acceptance test** — Day-1 10-pair PDF file-to-sentence experiment verifies reading-order and shifted-numbering mitigations achieve >= 95% precision and recall (measured 15/15 recall, 0 FPs for both `builtin` and `pdftotext -raw` after stripping shifted page numbers and cancelling moved blocks).

### BD-21 | Streaming spreadsheet cell-level diff

Report sheet, cell reference, old/new value, and old/new formula (`compareXlsxCells`) without evaluating formulas and without cascading false changes after row insertions.

**Acceptance test** — Two 1,000,000-cell workbooks with row insertions/deletions, duplicate rows, reordered shared strings, and formulas: isolated peak RSS <= 256 MB (without `--max-old-space-size`), 100% recall of injected edits, 0 false positives on unchanged cells.

### BD-22 | Moved and edited PDF pages

Add opt-in `matchMovedEdited: true` to `comparePdfPages` to pair pages that both moved and were edited in a second pass over remaining pages without altering `alignment` or default `matchEdited: true` results.

### BD-23 | Renames, splits, merges, and moves with public synthetic corpus

Propose rename+modify (without IDs), 1->k splits, k->1 merges, and moves (`proposeBundleReorganization`, `adjudicateReorganization`) as human-confirmed suggestions, flagging identical templates as `ambiguous` with explanations, backed by a frozen MIT-licensed synthetic corpus in `fixtures/reorg/`.

**Acceptance test** — On frozen independent `fixtures/reorg/`: precision >= 95%, recall >= 90%, 100% ambiguity flagged on identical templates, 0 negative-control false matches.

### BD-24 | Opt-in unchanged item output

Add `includeUnchanged?: boolean` to `compare` and `comparePartitions` so callers can distinguish unchanged items from uncompared ones while preserving exact 0.5.0 output by default.

### BD-25 | Onboarding, packaging, and OG generator

Put comparing two bundled sample folders (`examples/before`, `examples/after`) first in `README.md`, execute the first README block verbatim in an empty directory inside `scripts/check-package.mjs`, exclude `docs/HANDOFF.md` from npm tarballs, and add `site/og-gen.mjs` to generate and verify `site/og.svg` and `site/og.png`.

## Requirements status and traceability (BD-01..BD-25)

| ID | Summary | Status | Implementing modules | Verification tests |
| --- | --- | --- | --- | --- |
| **BD-01** | Reject duplicate IDs, mismatched scope or bundle, same revision comparisons, and empty content identifiers without leaking caller text; preserve `0.1.0` compatibility. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `index.js`, `src/validation.js` | `index.test.js` (9 tests: reference suite, hardening, class/cross-realm compat, error precedence) |
| **BD-02** | Compare independently of input order; prototype-safe keys; equal labels or content must never merge different IDs. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `index.js`, `src/validation.js` | `index.test.js` (`identical bytes do not merge IDs`, `order has no meaning`) |
| **BD-03** | Emit `added`, `removed`, `replaced`, and `renamed` where justified; return `replaced` before `renamed` when both changed. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `index.js` | `index.test.js` (`same ID can change both content and label`, `identical bytes do not merge IDs`) |
| **BD-04** | If the absent side is incomplete, use `unknownBefore` or `unknownAfter`. Expose incomplete coverage even when no changes were found. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `index.js` | `index.test.js` (`inaccessible is not removed`, `old coverage unknown`, `BD-01..BD-04 hardening`) |
| **BD-05** | Partition-aware coverage (`comparePartitions`) with required top-level `complete: boolean`, per-directory completeness, `sealed` boundaries, conservative cross-partition fallback, `O(n log n)` scaling, and stable IDs across moves. Preserve `compare` unchanged. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/partitions.js`, `index.js` | `test/partitions.test.js` (14 tests), `test/properties.test.js` (BD-05 oracle & permutation property) |
| **BD-06** | Formal JSON Schema (`manifest.schema.json`) and deterministic atomic JSONL importers (`importManifestJsonl`, `importManifestJsonlStream`) with `maxRowBytes`, `maxItems`, `maxPages`, `maxPartitions`, explicit revision lineage (`revision`, `parentRevision`), per-page `itemCount` + item `pageIndex` + complete `totalItems` pagination integrity, consistent BOM rejection, and mixed-chunk safety. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `manifest.schema.json`, `src/jsonl.js`, `index.js` | `test/jsonl.test.js` (12 tests including split surrogate pairs, shuffled 10,000-row parity, negative matrix, and regressions), `test/properties.test.js` (BD-06 chunking/shuffling oracle) |
| **BD-07** | Version chain timeline summaries (`summarizeVersionChain`) over 2+ ordered flat or partitioned snapshots using adjacent-transition reachability, separating observed removal from reappearance and access recovery, preserving intermediate unknowns, enforcing linear revision lineage once started, and preventing automatic ID reassignment. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/version-chain.js`, `index.js` | `test/version-chain.test.js` (16 tests), `test/properties.test.js` (BD-07 flat + partitioned ground-truth fuzz oracles) |
| **BD-08** | Separate endpoint comparison from adjacent history. `compareAdjacent` / `compareAdjacentPartitions` require `after.parentRevision === before.revision`; `groupTransitions` and `transitions` give one entry per scoped ID with ordered reasons, observed before/after identities and `contentChanged`. `compare` and `comparePartitions` unchanged. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/adjacent.js`, `src/transitions.js`, `src/flat.js` | `test/transitions.test.js` (10 tests: Gate 1 regression, lineage rejection matrix, 400-pair oracle) |
| **BD-09** | `compareJsonlStreams` with sorted runs and optional `createTempDirSpill` storage. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/external.js`, `src/spill.js` | `test/external.test.js` (7 tests: 120-case oracle, damaged files, killed process), `scripts/bench-jsonl.mjs` |
| **BD-10** | `comparePdfPages` with separate layout, content and extraction changes. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/pdf-pages.js` | `test/pdf-pages.test.js` (11 tests, 500-case count check, 300-case order check) |
| **BD-11** | `extractDocument`, `extractPdf`, `extractDocx`, `extractXlsx`. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/adapters.js`, `src/adapters/` | `test/adapters.test.js` (12 tests) |
| **BD-12** | `proposeIdentityCandidates`, `adjudicateCandidates`. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; verified on Node 22.12.0, 22, 24) | `src/identity.js` | `test/identity.test.js` (7 tests) |
| **BD-13** | Revision explorer and browser entry. | Implemented (CI passed on `ubuntu-latest` 2026-12-23; checked in Chromium and WebKit on macOS with axe, by keyboard and at 320 px) | `demo/`, `browser.js` | `test/package.test.js` (5 tests, including packaging), `scripts/browser-check.mjs` (9 checks per browser) |
| **BD-14** | Reproducible performance checks: exact API op + V8 precise inner basic-block (`ranges[1..]`) + V8 `HeapProfiler` sampled allocation bounds in `npm test`, quadratic negative controls (Proxy, Map, `for...of`, indexed loop, `reduce`, `map().includes()`, array spread/concat copies, object spread/assign/keys/values, `values()` spread, version-chain reachability, and unhashed XLSX shared strings), separate serial `N/2N/4N` performance job (`scripts/bench-perf.mjs`) and fixed-runner CI job. | Implemented (verified on Node 22.12.0, 22.23.5, 24.22.3; the `performance` job passed on GitHub at `b7ab7d0` on 2026-12-24) | `test/perf-harness.js`, `test/perf-controls.js`, `test/perf-workload.js`, `scripts/bench-perf.mjs`, `.github/workflows/ci.yml` | `test/performance.test.js` (7 tests), `test/partitions.test.js`, `test/version-chain.test.js`, `test/adapters.test.js`, `scripts/bench-perf.mjs` |
| **BD-15** files and outcomes | `outcome`, `coverage`, new kinds, and incomplete manifests for missing or damaged content; 23 files from 14 tools. | Implemented (verified on Node 22.12.0, 22, 24; CI passed at `b7ab7d0` on 2026-12-24, before the fixes of 0.5.0). Files saved by Microsoft Office or LibreOffice are not covered. | `src/adapters/`, `adapters.d.ts`, `fixtures/documents/` | `test/real-files.test.js` (8 tests), `test/unread.test.js` (36 tests), `fixtures/documents/read-back.py`, `scripts/check-package.mjs` |
| **BD-15** misleading matches | Equal numbers in another language, repeated and swapped pages never become a match alone. | Implemented (CI passed at `b7ab7d0` on 2026-12-24) | `src/pdf-pages.js`, `src/identity.js` (unchanged) | `test/page-match.test.js` (3 tests) |
| **BD-15** page alignment | Suggestions for the pages of a translation. | Tested and not kept: 203 correct and 0 false pairs on the held-out corpus, against 219 and 6 for the in-order baseline. Not in the package. | `fixtures/alignment/` | `test/page-match.test.js` (5 tests) |
| **BD-16** | Optional `matchEdited` in `comparePdfPages`: pairs by words with `similarity` and `numberingOnly`. The result without it is unchanged. | Implemented (verified locally on Node 22.12.0, 22, 24) | `src/edited-pages.js`, `src/pdf-pages.js` | `test/edited-pages.test.js` (20 tests, 200 random edited documents, 10,000 pages) |
| **BD-17** | `compareText`: changed words as code point ranges. The explorer uses it. | Implemented (verified locally on Node 22.12.0, 22, 24) | `src/text.js`, `demo/app.js` | `test/compare-text.test.js` (10 tests, 1,500 random pairs, 1,000,000 characters), `scripts/browser-check.mjs` |
| **BD-18** | `fontKeys: 'glyphs'` for `extractPdf`. | Implemented for TrueType, CID-keyed CFF and Type 3 (verified locally on Node 24). Other fonts are compared by their bytes. | `src/adapters/pdf-glyphs.js`, `src/adapters/pdf-fonts.js` | `test/font-subsets.test.js` (17 tests), `scripts/font-check.mjs` |
| **BD-19** | Folder/ZIP bundle diff (`open-document-bundle-diff/bundle`), CLI (`bin/bundle-diff.mjs`), hardened ZIP reader, and local browser folder/ZIP UI. | Implemented (100% recall, 100% precision, 0 false removals, 20/20 unread, 16/16 ZIP security, 10/10 Chromium checks on Linux Node 24.23.0). | `src/bundle.js`, `src/bundle/*`, `bin/bundle-diff.mjs`, `demo/*`, `demo/shims/*` | `test/bundle-compare.test.js` (18 tests), `test/bundle-zip.test.js` (12 tests), `test/shims.test.js` (8 tests), `test/acceptance-bundle-oracle.js`, `scripts/browser-check.mjs` |
| **BD-20** | Opt-in PDF text extraction (`pdfText: 'builtin' \| PdfTextExtractor`, `createPdftotextExtractor`) with scanned-page classification and PDF sentence diff mitigations. | Implemented (Day-1 10-pair experiment: 15/15 recall, 0 FPs for both `builtin` and `pdftotext -raw` on Linux Node 24.23.0). | `src/adapters/pdf-text.js`, `src/adapters/pdf-encodings.js`, `src/adapters/pdftotext.js`, `src/adapters/pdf.js`, `src/adapters/read.js` | `test/pdf-text.test.js` (13 tests) |
| **BD-21** | Streaming spreadsheet cell-level diff (`compareXlsxCells`) across row insertions, duplicate rows, reordered shared strings, and formulas. | Implemented (1,000,000 cells/side: 188.48 MB isolated Max RSS <= 256 MB, 5.51 s median, 80/80 recall, 0 FP, 13/13 small edge cases). | `src/adapters/xlsx-cells.js`, `src/adapters/xlsx-align.js`, `src/adapters/xlsx-formula.js`, `src/adapters/xml-stream.js`, `src/adapters/inflate.js` | `test/xlsx-cells.test.js` (35 tests), `scripts/bench-xlsx.mjs`, `test/xlsx-cell-oracle.js` |
| **BD-22** | Opt-in `matchMovedEdited` in `comparePdfPages` pairing moved+edited pages with `moved: boolean` without affecting `alignment` or 0.5.0 defaults. | Implemented (250-trial property test + 7/8 moved+edited PDF pages on frozen `fixtures/reorg/`). | `src/edited-pages.js`, `src/pdf-pages.js` | `test/moved-edited-pages.test.js` (9 tests) |
| **BD-23** | `proposeBundleReorganization` and `adjudicateReorganization` plus public synthetic corpus `fixtures/reorg/`. | Implemented (100% precision, 97.67% recall, 7/7 ambiguity accuracy, 0/12 negative-control FPs on frozen `fixtures/reorg/`). | `src/reorganize.js`, `fixtures/reorg/` | `test/reorganize.test.js` (12 tests), `test/oracles.test.js` (6 tests), `fixtures/reorg/evaluate.mjs` |
| **BD-24** | Opt-in `includeUnchanged` on `compare` and `comparePartitions`. | Implemented (3 tests; default outputs byte-identical to 0.5.0). | `src/flat.js`, `src/partitions.js`, `src/validation.js`, `index.js` | `test/include-unchanged.test.js` (3 tests) |
| **BD-25** | Reordered README quickstart with bundled `examples/`, verbatim empty-dir README check in `scripts/check-package.mjs`, `docs/HANDOFF.md` excluded from pack, `site/og-gen.mjs`. | Implemented (`check-package.mjs` offline & online, `og-gen.mjs --check`, `site/check.mjs` < 700 KiB). | `README.md`, `examples/`, `scripts/make-examples.mjs`, `scripts/check-package.mjs`, `site/og-gen.mjs`, `package.json` | `test/package.test.js` (7 tests), `scripts/check-package.mjs` |

## Non-functional requirements

- Deterministic output for the same ordered JSON inputs (UTF-16 code-unit sort order). Reject invalid boundaries atomically before returning results. Never mutate caller data (tested with deep `Object.freeze`).
- Core code works offline in any unrelated Node 22.12+ / 24 ESM project with zero required runtime dependencies. No shell, server, network, or framework required.
- Distinguish incomplete evidence (`unknownBefore`, `unknownAfter`, `complete: false`, `finalStatus: 'unknown'`) from verified removals or additions. No output authorizes a real-world action.
- Keep documented public contracts compatible. Specify migration behavior and old fixtures before introducing incompatible schema changes.
- Publish benchmark input sizes, runtime, environment, memory observations, and limitations in [benchmarks](BENCHMARKS.md) before making performance claims.
