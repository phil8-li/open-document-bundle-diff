# Roadmap

BD-01 to BD-13 are implemented in 0.3.0. See [requirements](REQUIREMENTS.md) for acceptance tests and where each is verified.

| Version | Work |
| --- | --- |
| 0.1.0 | Flat comparison (BD-01 to BD-04) |
| 0.2.0 | Partitions, JSONL import, version chains (BD-05 to BD-07) |
| 0.3.0 | Adjacent comparison, large listings, PDF pages, document adapters, match suggestions, explorer (BD-08 to BD-13) |

## Before a public release

1. Run continuous integration on Node 22.12.0, 22 and 24.
2. Try the adapters on files saved by Microsoft Office and by common PDF tools.
3. Have a person review the package contents, the [known limits](ARCHITECTURE.md#known-limits) and the license notices.
4. Remove `private: true` only when the maintainer approves.

## Possible next work

- Compare spreadsheets cell by cell. Today a sheet is the smallest item.
- Decode more PDF filters.
- Let the explorer open PDF, Word and Excel files.
