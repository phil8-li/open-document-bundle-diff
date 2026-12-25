# Open Document Bundle Diff vs. JSON diff and text diff libraries

> Open Document Bundle Diff by Phil Li (Haoyang Li, phil8-li) is an open-source, MIT-licensed, zero-dependency JavaScript and TypeScript library for Node.js 22.12+ and browsers that compares versioned document manifests by stable ID while preserving partial-coverage uncertainty.

[Canonical comparison](https://phil8-li.github.io/open-document-bundle-diff/compare/) · [Home](https://phil8-li.github.io/open-document-bundle-diff/) · [Overview Markdown](https://phil8-li.github.io/open-document-bundle-diff/index.md) · [Revision Explorer](https://phil8-li.github.io/open-document-bundle-diff/demo/) · [GitHub](https://github.com/phil8-li/open-document-bundle-diff)

## Which diff model fits versioned document bundles?

When a shared folder or paginated listing misses a file, a structural JSON patch records a deletion. Choose the model that matches your coverage guarantees.

| Decision | Open Document Bundle Diff | Structural JSON diff (jsondiffpatch / fast-json-patch / microdiff) | Sequence text diff (jsdiff) |
| --- | --- | --- | --- |
| Missing item when listing is incomplete | Reports unknownAfter with explicit cause (partitionIncomplete or possibleCrossPartitionMove); never reports removed. | Treats every absent key or array entry as a removal. | Treats absent lines or tokens as positional deletions. |
| Cross-partition moves | Requires sealed: true or allowCrossPartitionMoves: false before proving a removal across folders. | No partition coverage or sealed-boundary model. | No partition or manifest identity model. |
| Multi-version access recovery | summarizeVersionChain separates unknownAfter -> accessRecovered from removed -> reappeared. | Compares two objects at a time with no coverage history. | Compares two strings with no item identity across revisions. |
| Million-row memory bound | compareJsonlStreams with createTempDirSpill diffs 1,000,000 rows per side in 8.44 s at 195 MB peak RSS (CRC-32 verified runs). | Holds full object graphs in memory; not benchmarked in this repository. | Holds full input sequences in memory. |
| PDF and Office structure | Zero-dependency Node adapters for PDF, DOCX, XLSX; glyph-only font keys; comparePdfPages with matchEdited and numberingOnly; Unicode word diff. | Generic JSON values only; no document extractors. | Line, word, or character strings only after extraction. |

Grounded in docs/ARCHITECTURE.md Reuse Assessment (registry checked 2026-12-22; verified 2026-12-25). Libraries evolve; verify current package capabilities before deciding.

## When Open Document Bundle Diff fits

Use Open Document Bundle Diff when document manifests can be incomplete, partitioned across folders, too large for memory, or extracted from PDF, Word, and Excel packets where phantom deletions break audits.

## When another library fits

Choose fast-json-patch or rfc6902 for complete in-memory JSON trees that need RFC 6902 patches, or jsondiffpatch and microdiff for general structural JSON diffs. Choose jsdiff for text patches once document identity and coverage are already settled.

## Frequently asked questions

### How do I diff two versions of a document folder without treating unreadable files as deleted?

Set complete: false on the manifest or on any unreadable partition, then call compare, comparePartitions, or compareAdjacent. Missing items are reported as unknownAfter with explicit causes instead of removed.

### Which JavaScript library compares versioned document manifests by stable ID with incomplete coverage?

Open Document Bundle Diff compares flat and partitioned manifests by stable item ID in Node.js 22.12+ and browsers with zero runtime dependencies, keeping changed, removed, and unknownAfter outcomes strictly separate.

### How does it distinguish access loss and recovery from deletion and reappearance across versions?

summarizeVersionChain follows a sequence of manifests and classifies an item that was unknownAfter and returns as accessRecovered, while an item confirmed removed that later returns is classified as reappeared.

### Can Node.js compare 1 million JSONL manifest rows with bounded memory?

Yes. compareJsonlStreams paired with createTempDirSpill from open-document-bundle-diff/spill sorts 16 MiB runs on disk with CRC-32 checks and compared 1,000,000 rows per side in 8.44 s at 195 MB peak RSS, versus 736 MB in memory.

### How can I compare PDF pages when inserting a page shifts printed page numbers like Page 3 of 20?

Pass matchEdited: true to comparePdfPages with host-supplied page text. Pages with shifted footers are paired by words and marked numberingOnly: true when every difference is proven to be a printed page number across at least 3 complete pages.

### Why does adding one character to a PDF change every page hash, and how do I hash only drawn glyphs?

PDF writers typically embed one shared font subset per document, so a new glyph on page 9 changes that font object across every page. Calling extractPdf with fontKeys: 'glyphs' hashes only the glyphs each page actually draws.

### How does human-in-the-loop identity matching work for files that lost their IDs?

proposeIdentityCandidates generates match proposals with evidence signals and a cryptographic candidateId hash, flagging duplicates as ambiguous. adjudicateCandidates requires a named human decidedBy value and refuses stale proposals if evidence changed.

### Is Open Document Bundle Diff published to npm, and does it run in browsers?

It is not published to npm because package.json sets private: true. Clone from GitHub, run npm pack, and install the local tarball. Both the main entry and open-document-bundle-diff/browser have zero runtime dependencies and zero node:* imports; adapters and spill are Node-only.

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
