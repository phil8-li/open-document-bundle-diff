# Roadmap

BD-01 to BD-18 are implemented. The page alignment part of BD-15 was tested and not kept. See [requirements](REQUIREMENTS.md) for acceptance tests and where each is verified.

| Version | Work |
| --- | --- |
| 0.1.0 | Flat comparison (BD-01 to BD-04) |
| 0.2.0 | Partitions, JSONL import, version chains (BD-05 to BD-07) |
| 0.3.0 | Adjacent comparison, large listings, PDF pages, document adapters, match suggestions, explorer (BD-08 to BD-13) |
| 0.4.0 | Reproducible performance checks and a separate CI job (BD-14); explicit outcomes for unread content, files from common tools, browser checks (BD-15) |
| 0.5.0 | Pairs of edited and renumbered PDF pages (BD-16); changed words of a text (BD-17); page keys by glyph (BD-18); fixes to page keys, Word text and lost parts (BD-15) |

## Before a public release

1. Check the GitHub workflow results for the 0.5.0 release commit. For 0.4.0 the `verify`, `performance` and browser jobs all passed there at `b7ab7d0` on 2026-12-24.
2. Try the adapters on files saved by Microsoft Office and LibreOffice. BD-15 covered 14 other tools.
3. Have a person review the package contents, the [known limits](ARCHITECTURE.md#known-limits) and the license notices.
4. Remove `private: true` only when the maintainer approves.

## Possible next work

- Compare spreadsheets cell by cell. Today a sheet is the smallest item.
- Decode more PDF filters. ASCII85 comes first: reportlab uses it for every page by default.
- Read more fonts for `fontKeys: 'glyphs'`: Type 1, CFF without CIDs, OpenType, and encodings with `Differences`. They are compared by their bytes today. So is the font box that typst makes anew for each subset.
- Pair a page that was both moved and edited, and say in the result that a page paired by its words has moved. Report which page a link in a PDF leads to.
- Tell apart two pages of a translation that hold the same numbers. The [alignment results](https://github.com/phil8-li/open-document-bundle-diff/blob/main/fixtures/alignment/README.md) say what is missing.
- Let the explorer open PDF, Word and Excel files.
