# Changelog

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
