# Roadmap

BD-01 to BD-14 are implemented (version remains 0.3.0 until BD-15 raises it to 0.4.0). See [requirements](REQUIREMENTS.md) for acceptance tests and where each is verified.

| Version | Work |
| --- | --- |
| 0.1.0 | Flat comparison (BD-01 to BD-04) |
| 0.2.0 | Partitions, JSONL import, version chains (BD-05 to BD-07) |
| 0.3.0 | Adjacent comparison, large listings, PDF pages, document adapters, match suggestions, explorer (BD-08 to BD-13); reproducible performance checks and CI job separation (BD-14) |

## Before a public release

1. Verify the new `performance` CI job on push/PR (the baseline `0.3.0` `verify` matrix passed on `ubuntu-latest` on 2026-12-23).
2. Try the adapters on files saved by Microsoft Office and by common PDF tools (BD-15).
3. Have a person review the package contents, the [known limits](ARCHITECTURE.md#known-limits) and the license notices.
4. Remove `private: true` only when the maintainer approves.

## Possible next work

- Compare spreadsheets cell by cell. Today a sheet is the smallest item.
- Decode more PDF filters.
- Let the explorer open PDF, Word and Excel files.
