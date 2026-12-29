# Roadmap

BD-01 to BD-25 are implemented. The page alignment part of BD-15 was tested and not kept. See [requirements](REQUIREMENTS.md) for acceptance tests and where each is verified.

| Version | Work |
| --- | --- |
| 0.1.0 | Flat comparison (BD-01 to BD-04) |
| 0.2.0 | Partitions, JSONL import, version chains (BD-05 to BD-07) |
| 0.3.0 | Adjacent comparison, large listings, PDF pages, document adapters, match suggestions, explorer (BD-08 to BD-13) |
| 0.4.0 | Reproducible performance checks and a separate CI job (BD-14); explicit outcomes for unread content, files from common tools, browser checks (BD-15) |
| 0.5.0 | Pairs of edited and renumbered PDF pages (BD-16); changed words of a text (BD-17); page keys by glyph (BD-18); fixes to page keys, Word text and lost parts (BD-15) |
| 0.6.0 | Folder/ZIP bundle diff and CLI (BD-19); opt-in PDF text extraction and `pdftotext` adapter (BD-20); streaming 1M-cell spreadsheet diff (BD-21); moved+edited PDF page pairing (BD-22); rename+edit, split, merge, and move proposals with public synthetic corpus (BD-23); opt-in `includeUnchanged` (BD-24); onboarding, packaging, and OG generator (BD-25) |

## Before a public release

1. Check the GitHub workflow results (`verify`, `performance`, and `browsers`) for the 0.6.0 release commit.
2. Try the adapters on files saved by Microsoft Office and LibreOffice. BD-15 covered 14 other tools.
3. Have a person review the package contents, the [known limits](ARCHITECTURE.md#known-limits) and the license notices.
4. Remove `private: true` only when the maintainer approves.

## Possible next work

- Detect inserted or removed spreadsheet columns without showing shifted columns as changed cells.
- Decode more PDF filters for page content keys (ASCII85, ASCIIHex, RunLength, and LZW are decoded for optional text extraction in 0.6.0, while page keys still decode Flate only).
- Read more fonts for `fontKeys: 'glyphs'`: Type 1, CFF without CIDs, OpenType, and encodings with `Differences`. They are compared by their bytes today. So is the font box that typst makes anew for each subset.
- Report which page a link in a PDF leads to.
- Tell apart two pages of a translation that hold the same numbers. The [alignment results](https://github.com/phil8-li/open-document-bundle-diff/blob/main/fixtures/alignment/README.md) say what is missing.
