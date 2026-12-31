# Open Document Bundle Diff

> Open Document Bundle Diff by Phil Li (Haoyang Li, phil8-li) is an open-source, MIT-licensed, zero-dependency JavaScript and TypeScript library for Node.js 22.12+ and browsers that compares versioned document manifests by stable ID while preserving partial-coverage uncertainty.

- **Version:** 0.6.0 (`"private": true` — not published to npm; install via GitHub checkout or local tarball)
- **Author:** [Phil Li (Haoyang Li)](https://www.haoyangli.com)
- **Source repository:** https://github.com/phil8-li/open-document-bundle-diff
- **Planned GitHub Pages canonical URL:** https://phil8-li.github.io/open-document-bundle-diff/ *(pending GitHub Pages enablement)*
- **Interactive demo:** [Revision Explorer](https://phil8-li.github.io/open-document-bundle-diff/demo/) (also runnable locally via `npm run demo` or `demo/index.html`)
- **Comparison and FAQ:** [Compare approaches](https://phil8-li.github.io/open-document-bundle-diff/compare/index.md)
- **LLM index:** [llms.txt](https://phil8-li.github.io/open-document-bundle-diff/llms.txt) · [llms-full.txt](https://phil8-li.github.io/open-document-bundle-diff/llms-full.txt)

## Diff versioned document bundles without phantom deletions

For release engineers, compliance reviewers, and developers comparing versioned document packets across PDF, Word, Excel, shared folders, and paginated JSONL listings.

Verified facts (2026-12-31): **0 runtime dependencies**, **195 MB peak RSS** in **8.44 s** for 1,000,000 JSONL rows per side (vs. 736 MB in memory), **16 core/browser exports**, **6 Node file-adapter exports**, and **2 Node disk-spill exports**.

## Core capabilities

1. **Three-way uncertainty-preserving diff:** `compare` and `comparePartitions` keep `changed`, `removed`, and `unknownBefore`/`unknownAfter` strictly separate with explicit causes (`partitionIncomplete`, `possibleCrossPartitionMove`). Proving a cross-partition removal requires `sealed: true` or `allowCrossPartitionMoves: false`.
2. **Adjacency and multi-version chains:** `compareAdjacent` enforces `after.parentRevision === before.revision`; `summarizeVersionChain` separates `unknownAfter -> accessRecovered` from `removed -> reappeared`.
3. **Bounded external JSONL diff:** `compareJsonlStreams` with `createTempDirSpill` (`open-document-bundle-diff/spill`) sorts 16 MiB runs on disk with CRC-32 checks and delivers rows to `onRow` only after full merge verification.
4. **PDF, DOCX, and XLSX extraction plus page and word diffs:** Node-only `open-document-bundle-diff/adapters` reports `outcome` and `unsupportedContent` with explicit `coverage`. `extractPdf(..., { fontKeys: 'glyphs' })` hashes only per-page drawn glyphs; `comparePdfPages(..., { matchEdited: true })` pairs shifted page numbers (`numberingOnly`); `compareText` computes Unicode code-point Myers word diffs.
5. **Human-adjudicated identity matching:** `proposeIdentityCandidates` and `adjudicateCandidates` pair unlinked files with cryptographic `candidateId` evidence hashes, flag duplicates as `ambiguous`, and require named human `decidedBy` decisions.

## Install from source (not on npm)

Not published to npm (package.json sets private: true). Clone from GitHub, check out a verified commit (such as 6aa7497), pack a local tarball, and install it in an ESM project.

```sh
git clone https://github.com/phil8-li/open-document-bundle-diff.git
cd open-document-bundle-diff
node bin/bundle-diff.mjs examples/before examples/after
node example.mjs
npm run demo

# Install into another ESM project via local tarball:
git checkout 6aa7497
npm pack
npm install /absolute/path/to/open-document-bundle-diff-0.6.0.tgz
```

## Minimal working example

```js
import { compare, compareAdjacent } from 'open-document-bundle-diff'

const march = {
  scope: 'school', bundle: 'packet', version: '1', revision: 'r1', parentRevision: null, complete: true,
  items: [
    { id: 'form', label: 'Form.pdf', content: 'sha256:aaa' },
    { id: 'map', label: 'Map.pdf', content: 'sha256:bbb' },
  ],
}
const april = {
  ...march, version: '2', revision: 'r2', parentRevision: 'r1', complete: false,
  items: [{ id: 'form', label: 'Form 2026.pdf', content: 'sha256:ccc' }],
}

const { transitions } = compareAdjacent(march, april)
// [['form', 'changed', ['replaced', 'renamed'], true], ['map', 'unknown', ['unknownAfter'], null]]
```

## Compatibility matrix (verified 2026-12-31)

| Surface | Support status | Verification source |
| --- | --- | --- |
| Node.js 22.12.0, 22.x, 24.x (Ubuntu Linux) | Verified | CI matrix (22.12.0, 22, 24) and serial perf job on ubuntu-24.04 Node 24.22.3 |
| Node.js 24.x (macOS arm64) | Verified locally | npm test passed on 2026-12-25. See also BD-16/17/18 measurements. |
| Browsers: Chromium, Firefox, WebKit (./browser and demo/) | Verified on Linux | Browser CI workflow with Playwright 1.53.0 and axe-core 4.10.3 |
| Windows | Untested in CI | Not included in .github/workflows/ci.yml |
| JSON Schema validator (ajv >= 8, ajv/dist/2020) | Compatible (optional) | manifest.schema.json Draft 2020-12 checked by scripts/check-package.mjs |

## Maturity and limitations

**Maturity (2026-12-31):** Version 0.6.0 reference implementation (v0.1.0 tagged; BD-01 to BD-25 on main; private: true, not published to npm).

- No OCR is performed: scanned image-only PDFs, encrypted files, and damaged files are classified as unread rather than unchanged or removed.
- PDF page keys decode Flate streams only, unless decodeFilters: 'all' adds ASCII85, ASCIIHex, RunLength, and LZW. Optional text extraction decodes them all. Password-protected PDF or Office files return incomplete manifests.
- Bundle reports list changed PDF notes and AcroForm fields, but not XFA forms, replies between notes, or changed link targets.
- Spreadsheet cell diffing aligns inserted, removed, and moved rows without evaluating formulas. Inserted and removed columns are aligned by default in bundle reports and with alignColumns: true in compareXlsxCells; a column that moved further reads as one removed and one added.
- OpenDocument files (.odt, .ods, .odp) are listed as unread. RTF is compared by its text.
- Does not match translated pages across languages (the BD-15 alignment prototype was evaluated and intentionally not shipped).
- Does not fetch files, manage permissions, store version history, or authorize actions.
- All functions except compareJsonlStreams and compareXlsxCells hold both inputs in memory.
- With matchEdited: true alone, a page that both moved and was edited stays unpaired; pass matchMovedEdited: true to pair it in a second pass. numberingOnly requires at least 3 complete pages and does not inspect images.
- PDF internal link target changes affect only pdf:file (pageLinks: true lists the targets), and PDF layers inspect only the document's default view.

## Documentation and source

- [README and quick start](https://github.com/phil8-li/open-document-bundle-diff#readme)
- [About](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/ABOUT.md)
- [Requirements](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/REQUIREMENTS.md)
- [Architecture and reuse assessment](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/ARCHITECTURE.md)
- [Benchmarks](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/BENCHMARKS.md)
- [Testing](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/TESTING.md)
- [Migration](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/MIGRATION.md)
- [Roadmap](https://github.com/phil8-li/open-document-bundle-diff/blob/main/docs/ROADMAP.md)
- [JSON Schema (Draft 2020-12)](https://github.com/phil8-li/open-document-bundle-diff/blob/main/manifest.schema.json)
- [Contributor contract (AGENTS.md)](https://github.com/phil8-li/open-document-bundle-diff/blob/main/AGENTS.md)
- [Issues](https://github.com/phil8-li/open-document-bundle-diff/issues)
- [MIT License](https://github.com/phil8-li/open-document-bundle-diff/blob/main/LICENSE)
