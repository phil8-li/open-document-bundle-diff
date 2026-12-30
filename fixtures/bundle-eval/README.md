# Frozen Bundle Acceptance Oracle

Independent ground-truth acceptance suite for folder and ZIP bundle comparison. All files are synthetic, generic (reading notes, weather logs, travel itineraries, release notes, library catalogs, gardening logs), and redistributable under the repository MIT license.

`test/acceptance-bundle-oracle.js` generates the documents from seed `20261229`. `FROZEN.json` pins the SHA-256 of both `expected.json` (answers and original file hashes) and `fingerprints.json` (container structure, decoded content and byte relationships).

`--verify` checks both committed files before regenerating the corpus. Different zlib builds can encode the same data differently. The check allows those differences and the resulting checksums, sizes and offsets, but still checks ZIP entry order, security flags, compression-ratio limits and PDF content. Truncated samples must be the exact first half of the intact file. Files without DEFLATE data still require the original raw hashes.

## Contents

- **100 document pairs**:
  - **25** plain text / Markdown / JSON / CSV (single-word edits, sentence inserts/deletes, multi-paragraph edits, JSON/CSV edits, unchanged files, exact renames, rename + edit)
  - **25** DOCX (paragraph/table/styled edits, header/footer edits, tracked changes, unchanged resaves with volatile `rsid`/`paraId`/`proofErr`/`lastRenderedPageBreak` and ZIP reordering, renames, rename + edit)
  - **25** XLSX (numeric/shared-string/inline-string/boolean/error edits, row inserts/deletes + edits, duplicate rows, reordered `sharedStrings.xml`, formula/cached-value edits, sheet renames, unchanged volatile views, renames, rename + edit)
  - **25** PDF (single-sentence edits, inserted/removed cover + shifted page numbers, moved + edited pages, rotated unchanged pages, font-subset edits, multi-page renumbered/mixed/duplicate/resized reports, renames, rename + edit)
- **20 unread cases** (must produce **0** false `removed` reports and 100% unread classification):
  - Encrypted PDF, DOCX, and XLSX (including intact -> encrypted, encrypted -> intact, equal-bytes, and renamed equal-bytes)
  - Damaged/corrupt PDF (corrupt FlateDecode stream, broken `/Kids`, non-PDF bytes)
  - Corrupt DOCX/XLSX ZIP (corrupt EOCD, bad CRC, missing worksheet part)
  - Truncated PDF, DOCX, and XLSX
  - Scanned image-only PDFs (image XObject with zero text operators: single-page, 3-page, equal-bytes 2-page, and renamed equal-bytes)
- **16 ZIP security attack fixtures** (13 whole-archive refusals + 3 per-entry `unread` checks):
  - **13 whole-archive refusals**: path traversal (`../evil.txt`, `/etc/passwd`, `a\..\b`, `sub/../../escape.txt`, `C:evil.txt`, NUL byte), zip bombs (high compression ratio, 1.12 GiB oversized total, overlapping local entries), duplicate names (case-colliding, `./` normalized, exact duplicate), trailing bytes after EOCD
  - **3 per-entry `unread` checks** (archive continues comparing harmless entries): Unix symlink entry (`symlink`), encrypted ZIP entry (`encrypted`), zip bomb hidden inside a nested DOCX (`tooLarge`)
- **4 bundle add/remove controls** (2 genuine additions, 2 genuine removals)

## Acceptance targets

- Exact sentence and file change recall >= 95%
- Exact sentence and file change precision >= 95%
- Match each before/after sentence pair in `test/expected-sentences.js` once per document, including renamed files. Count a wrong pair as both an extra report and a miss. Score whole-page and spreadsheet changes separately from sentence edits.
- Match all four add/remove paths. Count unexpected removals even when linked to a suggestion.
- False removals === 0
- Unread classification recall === 100%
- Security ZIP rejection === 100%

## Commands

```bash
node test/acceptance-bundle-oracle.js --verify
node test/acceptance-bundle-oracle.js --oracle-check
node test/acceptance-bundle-oracle.js --out report.json
```
