# Real-World Evaluation Corpus (`RW-01`–`RW-30`)

A 30-entry real-world evaluation corpus under `fixtures/real-world/` for benchmarking document extraction and bundle diffing across real office applications, browsers, PDF engines, scanned documents, work-tool exports, and release archives.

This folder is excluded from the published npm package (`package.json` `"files"`). Committed files are read directly; `npm test` never runs `generate.py`.

## Layout

- `files/`: all 62 committed evaluation files (every file is under 150 KB; total size is under 1 MB).
- `manifest.json`: machine-readable index of all 30 entries (`RW-01`..`RW-30`) with file roles, SHA-256 hashes, byte sizes, producing programs/versions, licenses, embedded fonts, and independent ground truth (`python-docx`, `openpyxl`, `pypdf`, `pikepdf`, `xml.etree.ElementTree`, `zipfile`).
- `generate.py`: reproducible PEP 723 script (`uv run fixtures/real-world/generate.py`) that builds the synthetic entries and verifies the vetted public files.
- `THIRD_PARTY_LICENSES.md`: exact upstream URLs, pinned commit hashes, and Apache-2.0 attributions for the six vetted public files.

## Corpus Overview (30 Entries)

### 1. Microsoft Word / LibreOffice / Real DOCX (`RW-01`–`RW-07`)

| ID | Program | Origin | License | What it covers |
| --- | --- | --- | --- | --- |
| `RW-01` | Microsoft Office Word 12.0000 | Vetted public (`apache/poi`) | Apache-2.0 | Real MS Word 2007 DOCX (`sample.docx`), 3 paragraphs, header/footer/footnote/endnote parts |
| `RW-02` | LibreOffice Writer 25.2.1.2 | Vetted public (`apache/poi`) | Apache-2.0 | Real LibreOffice Writer DOCX (`bug69628.docx`), 23 paragraphs + 3x3 table |
| `RW-03` | macOS `textutil` (CocoaOOXMLWriter) | Generated | MIT | Formatted HTML -> DOCX pair with bold/italic, list, hyperlink, 1 numeric edit |
| `RW-04` | `python-docx` | Generated | MIT | Tables, headers/footers, `Reviewer 1` comments: comment-only edit vs body table edit |
| `RW-05` | `python-docx` (Strict ISO-29500) | Generated | MIT | ISO-29500 Strict OOXML namespaces, tracked changes (`w:ins`/`w:del`), footnote, embedded PNG |
| `RW-06` | `msoffcrypto-tool` | Generated | MIT | Unencrypted DOCX vs AES-encrypted DOCX (password `lantern`) |
| `RW-07` | `python-docx` + binary corruption | Generated | MIT | Corrupted CRC-32 and bit-flipped DEFLATE payload in `word/document.xml` |

### 2. Microsoft Excel / LibreOffice / Real XLSX & ODS (`RW-08`–`RW-14`)

| ID | Program | Origin | License | What it covers |
| --- | --- | --- | --- | --- |
| `RW-08` | Microsoft Excel 14.0300 & Excel Online 16.0300 | Vetted public (`apache/poi`) | Apache-2.0 | Real MS Excel 2010 (3 sheets, `SUM` formula, conditional formatting) + Excel Online workbook |
| `RW-09` | LibreOffice Calc 25.2.7.2 | Vetted public (`apache/poi`) | Apache-2.0 | Real LibreOffice Calc XLSX with `SUM(COUNTIFS(...))` array formulas and cached values |
| `RW-10` | `openpyxl` | Generated | MIT | Inserted middle column (`Region`), edited price, date/currency formats, hidden sheet |
| `RW-11` | `openpyxl` | Generated | MIT | Wide 40-column (`A`..`AN`) sheet, merged cells, formulas, booleans, `#DIV/0!`/`#N/A`, `veryHidden` sheet |
| `RW-12` | `XlsxWriter` | Generated | MIT | Column chart, `Reviewer 1` cell notes, external workbook formula link |
| `RW-13` | `msoffcrypto-tool` + truncation | Generated | MIT | AES-encrypted XLSX (password `lantern`) and 70% truncated ZIP cut before EOCD |
| `RW-14` | `odfpy` | Generated | MIT | Real `.ods` OpenDocument Spreadsheet pair (unsupported Office-like ZIP handling) |

### 3. Real PDFs (`RW-15`–`RW-22`)

| ID | Program | Origin | License | What it covers |
| --- | --- | --- | --- | --- |
| `RW-15` | Google Chrome (Skia/PDF) | Generated | MIT | Two-column narrow-wrapped CSS PDF pair with column-2 edit and reflow |
| `RW-16` | Google Chrome (Skia/PDF) | Generated | MIT | Internal TOC fragment links + inserted Safety Addendum page shifting target sections |
| `RW-17` | `typst` | Generated | MIT | CJK/bilingual PDF pair (CID TrueType font, ToUnicode, `。` boundaries, mid-sentence wraps) |
| `RW-18` | `fpdf2` + `pikepdf` | Generated | MIT | Mixed orientation pair: A4 Portrait, A4 Landscape (edited), and Portrait with `/Rotate 90` |
| `RW-19` | `pikepdf` | Generated | MIT | Multi-filter pair: `ASCIIHexDecode`, `RunLengthDecode`, `ASCII85+LZW`, `ASCII85+Flate` |
| `RW-20` | `reportlab` + `pypdf` | Generated | MIT | Incremental PDF update (`PdfWriter(incremental=True)`) appending page-2 annotation |
| `RW-21` | `typst` + `pikepdf` | Generated | MIT | Linearized web-view PDF vs original + AES-128 R=4 encrypted PDF (password `lantern`) |
| `RW-22` | `reportlab` + Adobe LiveCycle ES 9.0 | Generated + Vetted public (`mozilla/pdf.js`) | MIT + Apache-2.0 | AcroForm text/checkbox/link PDFs + 60% truncated PDF + bit-flipped Flate content stream PDF |

### 4. Scans (`RW-23`–`RW-26`)

| ID | Program | Origin | License | What it covers |
| --- | --- | --- | --- | --- |
| `RW-23` | `Pillow` + macOS `cupsfilter` (Quartz) | Generated | MIT | Skewed (1.7°) noisy 110 dpi grayscale JPEG scan PDF (image-only) |
| `RW-24` | `Pillow` + `img2pdf` | Generated | MIT | 3-page 200 dpi 1-bit `/CCITTFaxDecode` (`/K -1` Group 4) B&W scan PDF |
| `RW-25` | `reportlab` + `img2pdf` + `pypdf` | Generated | MIT | Mixed 3-page PDF pair (page 1 text, page 2 JPEG scan image, page 3 edited text) |
| `RW-26` | `reportlab` + `Pillow` | Generated | MIT | Searchable OCR scan pair (identical raster image + invisible render-mode-3 OCR typo fix) |

### 5. Work-tool Exports & Archives (`RW-27`–`RW-30`)

| ID | Program | Origin | License | What it covers |
| --- | --- | --- | --- | --- |
| `RW-27` | macOS `textutil` | Generated | MIT | `.rtf` pair (1 numeric edit) + `.odt` OpenDocument Text archive |
| `RW-28` | macOS Info-ZIP (`zip -X`) | Generated | MIT | Work-tool export bundle: quoted-newline CSV, TSV, UTF-16 CSV, JSON, XML, HTML, ICS calendar |
| `RW-29` | macOS Info-ZIP (`zip -X`) | Generated | MIT | Release pack with Markdown, PDF, DOCX, nested `.zip`, accented UTF-8 filename; rename, removal, edits |
| `RW-30` | macOS Info-ZIP (`zip -X`) | Generated | MIT | UTF-8 BOM, CRLF vs LF line endings, NFD combining marks + emoji, identical template files |

## Verdicts Before and After the Fixes

Two sceptical reviews graded each entry as a reader of the report would. The baseline is version `0.6.0` before this corpus existed. The second review read the reports of the integrated branch.

- **right:** the answer is correct and says what it left out.
- **honest:** the file, or a part of it, could not be read, and the report says so.
- **wrong and certain:** the report looked complete, but was not correct.

| | right | honest | wrong and certain |
| --- | --- | --- | --- |
| Baseline | 15 | 7 | 8 |
| After | 24 | 6 | 0 |

| ID | File | Program | License | Baseline | After | Regression test |
| --- | --- | --- | --- | --- | --- | --- |
| `RW-01` | Real Microsoft Office Word 12.0 DOCX (Apache POI sample) | Microsoft Office Word 12.0000 | Apache-2.0 | right | right | `test/real-world-after.test.js` |
| `RW-02` | Real LibreOffice Writer 25.2 DOCX with paragraphs and table | LibreOffice Writer 25.2.1.2 | Apache-2.0 | right | right | `test/real-world-after.test.js` |
| `RW-03` | macOS textutil (CocoaOOXMLWriter) formatted HTML to DOCX pair | macOS textutil (CocoaOOXMLWriter) macOS 27.3.1 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-04` | python-docx tables, headers/footers, and Reviewer 1 comment-only vs body edit | python-docx 1.2.0 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-05` | Strict ISO-29500 OOXML DOCX with tracked changes, footnote, and embedded PNG | python-docx (Strict ISO-29500 OOXML) 1.2.0 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-06` | Password-encrypted DOCX pair (msoffcrypto-tool, password 'lantern') | msoffcrypto-tool 6.1.2 | MIT | honest | honest | `test/real-world-after.test.js` |
| `RW-07` | Damaged DOCX with corrupted CRC and payload in word/document.xml | python-docx + binary CRC corruption 1.2.0 | MIT | honest | honest | `test/real-world-after.test.js` |
| `RW-08` | Real Microsoft Excel 14.0 and Excel Online 16.0 workbooks | Microsoft Excel & Microsoft Excel Online 14.0300 / 16.0300 | Apache-2.0 | right | right | `test/real-world-after.test.js` |
| `RW-09` | Real LibreOffice Calc 25.2 XLSX with SUM(COUNTIFS) formulas | LibreOffice Calc 25.2.7.2 | Apache-2.0 | right | right | `test/real-world-after.test.js` |
| `RW-10` | openpyxl inserted middle column + price edit, dates, currencies, hidden sheet | openpyxl 3.1.5 | MIT | **wrong and certain** | right | `test/real-world-after.test.js` |
| `RW-11` | openpyxl 40-column (A..AN) merged cells, booleans, errors, formulas, veryHidden sheet | openpyxl 3.1.5 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-12` | XlsxWriter column chart, Reviewer 1 cell notes, and external workbook link | XlsxWriter 3.3.6 | MIT | **wrong and certain** | right | `test/real-world-after.test.js` |
| `RW-13` | Encrypted XLSX (password 'lantern') and truncated XLSX (cut before EOCD) | msoffcrypto-tool + binary truncation 6.1.2 | MIT | honest | honest | `test/real-world-after.test.js` |
| `RW-14` | OpenDocument Spreadsheet (.ods) pair via odfpy | odfpy 1.4.1 | MIT | **wrong and certain** | honest | `test/real-world-after.test.js`<br>`test/pdf-repair-realworld.test.js` |
| `RW-15` | Google Chrome multi-column narrow-wrapped PDF pair | Google Chrome (Skia/PDF) 160.0.8195.45 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-16` | Google Chrome PDF with internal TOC links and inserted page | Google Chrome (Skia/PDF) 160.0.8195.45 | MIT | **wrong and certain** | right | `test/real-world-after.test.js`<br>`test/pdf-repair-realworld.test.js` |
| `RW-17` | Typst CJK/bilingual PDF pair with CID font, ToUnicode, and mid-sentence wraps | typst 0.15.2 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-18` | fpdf2 mixed-orientation PDF pair (Portrait + Landscape + /Rotate 90) | fpdf2 + pikepdf 2.8.3 / 10.18.4 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-19` | pikepdf multi-filter PDF pair (ASCIIHex, RunLength, ASCII85+LZW, ASCII85+Flate) | pikepdf 10.18.4 | MIT | **wrong and certain** | right | `test/real-world-after.test.js`<br>`test/pdf-repair-realworld.test.js` |
| `RW-20` | pypdf incremental-update PDF pair (appended annotation on page 2) | reportlab + pypdf (incremental) 5.1.3 / 7.4.0 | MIT | **wrong and certain** | right | `test/real-world-after.test.js`<br>`test/pdf-repair-realworld.test.js`<br>`test/bundle-pdf-notes.test.js` |
| `RW-21` | pikepdf linearized web-view PDF vs original + AES-128 R=4 encrypted PDF | typst + pikepdf 0.15.2 / 10.18.4 | MIT | honest | right | `test/real-world-after.test.js` |
| `RW-22` | AcroForm PDFs (ReportLab + Adobe LiveCycle) and damaged/truncated PDFs | reportlab + Adobe LiveCycle Designer ES 9.0 + binary corruption 5.1.3 / 9.0 | MIT (generated) + Apache-2.0 (rw22-adobe-acroform.pdf) | **wrong and certain** | right | `test/real-world-after.test.js`<br>`test/pdf-repair-realworld.test.js`<br>`test/bundle-pdf-notes.test.js` |
| `RW-23` | Skewed (1.7°) noisy 110 dpi grayscale JPEG scan PDF (Quartz) | Pillow + macOS cupsfilter (Quartz PDFContext) 13.0.0 / macOS 27.3.1 | MIT | honest | honest | `test/real-world-after.test.js` |
| `RW-24` | 3-page 1-bit CCITT Group 4 B&W scan PDF (img2pdf) | Pillow + img2pdf 13.0.0 / 0.6.1 | MIT | honest | honest | `test/real-world-after.test.js` |
| `RW-25` | pypdf mixed PDF pair (page 1 text, page 2 scan image, page 3 text) | reportlab + pypdf 5.1.3 / 7.4.0 | MIT | honest | right | `test/real-world-after.test.js` |
| `RW-26` | ReportLab searchable OCR scan pair (identical raster + invisible mode-3 OCR fix) | reportlab + Pillow 5.1.3 / 13.0.0 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-27` | macOS textutil RTF pair and ODT file | macOS textutil macOS 27.3.1 | MIT | **wrong and certain** | right | `test/real-world-after.test.js`<br>`test/pdf-repair-realworld.test.js` |
| `RW-28` | Work-tool export bundle pair (quoted-newline CSV, TSV, UTF-16 CSV, JSON, XML, HTML, ICS) | macOS Info-ZIP (zip -X) 3.0 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-29` | Info-ZIP (zip -X) release pack pair (MD, PDF, DOCX, nested ZIP, accented filename) | macOS Info-ZIP (zip -X) 3.0 | MIT | right | right | `test/real-world-after.test.js` |
| `RW-30` | Tricky-encoding bundle pair (UTF-8 BOM, CRLF vs LF, combining marks/emoji, identical templates) | macOS Info-ZIP (zip -X) 3.0 | MIT | right | right | `test/real-world-after.test.js` |

"0 wrong" covers these 30 entries as they are, not every file. The second review also changed the picture of `RW-26` beside its text edit and found that the report did not mention it. That is fixed since, and tested. Drawn lines, colors and links inside a PDF are still not named beside a text edit: see the [known limits](../../docs/ARCHITECTURE.md#known-limits).

## Limits and Notes

- **Password**: all encrypted fixtures (`RW-06`, `RW-13`, `RW-21`) use the published test password `lantern`.
- **Single-file upstream real-office entries**: `RW-01`, `RW-02`, `RW-08`, `RW-09`, and `RW-22`'s `adobeForm` are unmodified vetted public files from Apache POI and Mozilla PDF.js (no local LibreOffice or Microsoft Office installation is required to reproduce or verify them).
- **Zero PII / zero local paths**: every generated file uses fictional harbor/maritime data and `Reviewer 1` only; Chrome PDFs are printed with `--no-pdf-header-footer`; Info-ZIP archives use `zip -X` to omit UID/GID extra fields and macOS resource forks.
- **Re-running `generate.py`**: tools that embed timestamps or random encryption salts (`Google Chrome`, `textutil`, `msoffcrypto-tool`, `pikepdf` encryption) produce new SHA-256 digests when regenerated; commit updated `files/` and `manifest.json` together.
