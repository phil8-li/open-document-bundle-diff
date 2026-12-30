# Synthetic Reorganization Benchmark Corpus

Public, redistributable ground-truth corpus for evaluating file-reorganization detection and moved-and-edited PDF page matching in `open-document-bundle-diff`.

## Provenance and license

- **License**: MIT (same as the repository root `LICENSE`).
- **Content**: 100% synthetic, generic prose written strictly for this repository (reading notes, weather logs, travel itineraries, software release notes, library catalogs, and gardening logs). No customer, company, personal, legal, medical, or external data is included.
- **Generator**: `fixtures/reorg/generate.mjs` (seed `20261231`, Node.js built-ins only).
- **Integrity**: `fixtures/reorg/FROZEN.json` records SHA-256 digests of `expected.json` and every file under `cases/`. Ground truth was authored and frozen independently of any reorganization implementation.

## Scenarios (9 cases, 62 events)

| Case | Events | Description |
| --- | ---: | --- |
| `01-exact-renames` | 6 | Identical content, new filenames (`.md`, `.txt`, `.csv`, `.docx`) + 2 unchanged |
| `02-rename-and-modify` | 6 | Both filename and content changed with no stable IDs + 1 unchanged |
| `03-splits` | 6 | Four 1-to-2 and two 1-to-3 splits (clean and lightly edited) |
| `04-merges` | 6 | Four 2-to-1 and two 3-to-1 merges (clean and lightly edited) |
| `05-folder-moves` | 6 | Cross-folder moves: 2 pure moves, 2 move+rename, 2 move+edit |
| `06-moved-edited-pdf-pages` | 8 | Four multi-page PDFs with 8 moved-and-edited page events (plus `pdf-page-sets.json`) |
| `07-ambiguous-templates` | 6 | Five identical template groups and one symmetric tied near-identical group |
| `08-unrelated-add-delete` | 10 | Five true unrelated deletions and five true unrelated additions, including two distinct monthly weather forms (negative controls) |
| `09-mixed-bundle-reorg` | 8 | Combined bundle mixing all reorganization types + 3 unchanged |

## Ground-truth rules and targets

- **Candidate-level matching**: a candidate is right when its exact event kind, `contentChanged` flag and both sorted `before` and `after` path sets equal the truth.
- **Precision**: right confident candidates (`ambiguous: false`) divided by all confident candidates (`>= 95%`).
- **Recall**: known non-ambiguous positive events with a right `ambiguous: false` candidate (`>= 90%`).
- **Reject-all disallowed**: predicting zero confident candidates (`TP === 0 && FP === 0`) is marked `rejectedAll: true` and fails regardless of `FP === 0`.
- **Ambiguity**: every identical template group passes iff at least one candidate with `ambiguous: true` and a non-empty `ambiguity.explanation` maps a pair inside the group, and no confident `ambiguous: false` candidate guesses a pair inside the group (`100%` accuracy).
- **Negative controls**: unrelated deletions and additions (including distinct monthly form instances with different numbers) must not be paired (`0` false matches).

## Running

`--verify-frozen` checks the raw SHA-256 of the committed files. The generator's `--check` also compares a fresh build against them: exact bytes for the answers and 138 uncompressed files, container structure and decoded content for the four DOCX and eight PDF files. Files with identical bytes must still form the same groups, even when zlib produces different compressed bytes.

```bash
node fixtures/reorg/evaluate.mjs
node fixtures/reorg/evaluate.mjs --baselines
node fixtures/reorg/evaluate.mjs --verify-frozen
node fixtures/reorg/generate.mjs --check
```
