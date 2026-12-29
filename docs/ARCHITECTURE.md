# Architecture

## Modules

[index.d.ts](../index.d.ts), [adapters.d.ts](../adapters.d.ts) and [spill.d.ts](../spill.d.ts) define the TypeScript contracts. [manifest.schema.json](../manifest.schema.json) defines the JSON interchange format. Start with [example.mjs](../example.mjs).

**Core, no Node imports.** [index.js](../index.js) and [browser.js](../browser.js) export the same functions.

- [src/validation.js](../src/validation.js): shape checks, ordering and option parsing.
- [src/bytes.js](../src/bytes.js): typed-array check and UTF-8 length for Node and browsers.
- [src/flat.js](../src/flat.js): the per-item flat diff used by `compare`, `compareAdjacent`, `summarizeVersionChain` and `compareJsonlStreams`.
- [src/partitions.js](../src/partitions.js): `comparePartitions` and the per-item partitioned diff used by the same callers.
- [src/adjacent.js](../src/adjacent.js) and [src/transitions.js](../src/transitions.js): lineage checks, and one transition per ID.
- [src/version-chain.js](../src/version-chain.js): `summarizeVersionChain`.
- [src/jsonl.js](../src/jsonl.js): the JSONL parser and importers.
- [src/external.js](../src/external.js): `compareJsonlStreams`.
- [src/pdf-pages.js](../src/pdf-pages.js): `comparePdfPages`. [src/edited-pages.js](../src/edited-pages.js): its pairs by words, for `matchEdited`.
- [src/text.js](../src/text.js): `compareText`, and the words of a text.
- [src/identity.js](../src/identity.js): `proposeIdentityCandidates` and `adjudicateCandidates`.
- [src/reorganize.js](../src/reorganize.js): `proposeBundleReorganization` and `adjudicateReorganization` (renames with edits, splits, merges, moves, ambiguity explanations).

**Opt-in, Node only.**

- [src/spill.js](../src/spill.js): temporary-file storage for `compareJsonlStreams`.
- [src/adapters.js](../src/adapters.js) and `src/adapters/`: PDF, Word, Excel readers, opt-in PDF text extraction (`pdf-text.js`, `pdf-encodings.js`, `pdftotext.js`), and streaming spreadsheet cell diff (`xlsx-cells.js`, `xlsx-align.js`, `xlsx-formula.js`, `xml-stream.js`, `inflate.js`).
- [src/bundle.js](../src/bundle.js), `src/bundle/`, and [bin/bundle-diff.mjs](../bin/bundle-diff.mjs): folder/ZIP bundle comparison, hardened bundle ZIP reader, sentence diffing with PDF running-line stripping and move cancellation, and `text`/`markdown`/`json` report formatting.

[demo/](../demo/) is the revision explorer. `scripts/build-demo.mjs` packs `demo/app.js`, the browser-safe core, and reader-scoped browser shims (`demo/shims/`) into `demo/app.bundle.js`, a plain script, because browsers block module imports from `file://` pages. `node:fs` and `node:child_process` are never shimmed.

### Core algorithmic guarantees

1. **Flat diff (`compare`)**: Checks pair compatibility first (preserving `0.1.0` error precedence), indexes both snapshots into `Map`s by caller-assigned stable IDs, iterates the union in UTF-16 code-unit order, and emits `replaced` before `renamed` for doubly changed IDs. Completeness of the missing side controls whether absence is `added`/`removed` vs `unknownBefore`/`unknownAfter`.
2. **Partition-aware diff (`comparePartitions`)**:
   - Requires explicit top-level `complete: boolean` (whether the partition listing itself is complete) so an omitted field can never silently confirm deletion of an unlisted partition.
   - Indexes partitions and items into prototype-safe `Map`s, rejecting duplicate partition IDs and duplicate item IDs across partitions.
   - Precomputes `O(p)` sets of unsealed incomplete partitions per side so every absent item evaluates cross-partition uncertainty in `O(1)`.
   - An item present in `before` (partition `P`) and absent in `after` is marked `removed` **only if**:
     1. `P` is completely observed in `after` (either `after` has `P` with `complete: true`, or `P` is absent from an `after` snapshot whose top-level `complete === true`), **and**
     2. The item cannot have moved into any incomplete partition in `after` — which holds only when `allowCrossPartitionMoves === false`, `P` is `sealed: true` across the transition, or no unsealed incomplete partition (and no `complete: false` top-level partition listing) exists in `after`.
   - Otherwise, absence is reported conservatively as `unknownAfter` with `reason: 'partitionIncomplete'` or `'possibleCrossPartitionMove'`. Symmetric logic governs `added` vs `unknownBefore`.
   - Observed moves across partitions emit `replaced`, `renamed`, then `moved` (`fromPartition`, `toPartition`), and reject any move that violates `allowCrossPartitionMoves: false` or a `sealed: true` boundary.
3. **JSONL manifest import (`importManifestJsonl` / `importManifestJsonlStream`)**:
   - Streams UTF-8 decoding with `{ fatal: true, ignoreBOM: true }` across arbitrary chunk boundaries (including cross-realm `Uint8Array`), strips `\r\n` / `\n`, flushes pending bytes before string chunks so mixed chunk types never reorder text, and rejects UTF-8 BOMs identically for both byte and string inputs.
   - Both importers share a row counter. A trailing high surrogate counts as 3 bytes until a low surrogate follows, even across empty chunks. The pair then counts as 4 bytes in total.
   - Enforces `maxRowBytes` on raw UTF-8 byte lengths *before* `JSON.parse` (including unterminated line buffers across chunks), plus `maxItems`, `maxPages`, and `maxPartitions`.
   - Requires a `header` first (with explicit `revision` and `parentRevision: string | null`), homogeneous `revision`/`scope`/`bundle`/`version` on every row, contiguous page markers `0..totalPages-1` with required per-page `itemCount` and item `pageIndex` whenever pagination is active, required `totalItems` on `complete: true` `end` markers, and no trailing lines after `end`.
   - Supports optional `{ partitioned: true | false }` runtime format verification (narrowing the TypeScript return type directly). Fails atomically on any violation (returning no partial output) and sorts finalized `items` and `partitions` by UTF-16 code-unit order.
4. **Version chain (`summarizeVersionChain`)**:
   - Accepts 2+ ordered flat or partitioned snapshots with matching `scope`/`bundle`, distinct `version`s, and linear `revision`/`parentRevision` lineage (once any snapshot carries `revision`, every subsequent snapshot must carry both `revision` and `parentRevision === prev.revision`).
   - Computes pairwise `steps` (preserving all intermediate `unknownBefore`/`unknownAfter`) and per-ID `items` timelines with `observations` (`present` | `absent` | `unknown`), `unknownVersions`, and `events`.
   - For partitioned chains, evaluates reachability across **every adjacent transition** using memoized symbolic unsealed pools (never endpoint-only checks), both for observation soundness (`absent` vs `unknown`) and for cross-chain move boundary validation.
   - Distinguishes `unknownAfter` → `accessRecovered` (continuous presence across an incomplete gap, never inventing deletion) from `removed` → `reappeared` (proven absence followed by later presence), confirms delayed `removed` (with `lastSeenVersion`) and delayed `added` after an unknown gap (with `lastAbsentVersion`), and never reassigns IDs based on equal labels or content keys.

5. **Adjacent comparison (`compareAdjacent`)**: Reads each manifest field once, so the lineage that was checked is the lineage that is reported. A `sealed` boundary only proves a removal when no revision happened in between, which is why the partitioned form needs adjacency too. Manifests have no branch field: a sibling revision is rejected because its `parentRevision` differs from `before.revision`.
6. **Grouped transitions**: Reasons sort as `replaced`, `renamed`, `moved`. Every other reason stands alone, and contradictory rows are rejected. `before` and `after` are copied from the manifests, so an unobserved or absent side is `null` rather than a placeholder version.

7. **External comparison (`compareJsonlStreams`)**:
   - Each side goes through the same row validation as `importManifestJsonl`, but items are sorted in batches of about `runBytes` and written as runs. More than 64 runs are first merged into longer ones, so open files and buffers stay bounded.
   - Partition metadata, page counts and the set of partition names stay in memory, bounded by `maxPartitions` and `maxPages`.
   - A duplicate ID in two different runs, or a move across a sealed boundary, can only be found during the merge. With `onRow`, the result is therefore written to storage first, read back once to check it, and only then delivered. A callback that throws, or a disk that fails between the two reads, can still stop delivery partway, and the promise rejects. A cleanup failure after success sets `storageReleased: false` instead of rejecting, because a rejection would make callers retry a finished comparison.
   - The temporary directory is private, new for each comparison and deleted afterwards. Row counts and ID order are checked for any storage, and `createTempDirSpill` also checks size and CRC-32. A killed process can leave a directory behind, but no later comparison reads it.
   - [Benchmarks](BENCHMARKS.md) records the rejected in-memory design.
8. **PDF pages (`comparePdfPages`)**: Pages that kept their order are found as the longest common subsequence of content keys. When equal pages could be paired in more than 2,000,000 ways, pages that occur once on each side fix the order first, and equal pages are then paired between them: with a full search while the same bound allows it, and otherwise the first copy with the first copy, and so on. The number of copies stays exact, and copies are always `ambiguous`. Remaining pages with equal keys are `moved`. Leftovers in equal-sized gaps pair up as `replaced`, marked `basis: 'samePosition'` because the pairing is inferred. All other leftovers are `removed` or `inserted`, or unknown when the other side is incomplete or has unreadable pages. `text` and `extractor` never affect matching.
9. **Identity candidates**: Pass one pairs unmatched items with equal content. Pass two pairs leftovers with equal labels. Copies are counted over every item on a side, including ones already matched by ID, so a second copy of a file never looks unique. A `candidateId` covers the bundle, both versions and all the evidence shown, so a stored decision can't be applied to a later proposal whose facts differ.

10. **Edited pages (`matchEdited`)**: Pages that no key matches are paired by `text`. A running line is one that, with its whole numbers left out, stands on at least half of the pages of either version, and on 2 or more. These are the candidates:
    1. Pages with the same words, whose running lines differ at most in numbers that changed by the shift of the page or by the change of the page count.
    2. Pages whose text is equal apart from the lines that number the pages, or apart from all running lines.
    3. Pages with enough words in common. The score is the share of equal words and of equal neighbors of two words, without the running lines, and must be 0.6 or more. A page is only paired with one of its best fits: a page is out if at least twice as many of its words differ as with the best one.

    For 1 and 2 the text must stand on one page of each side only. From these candidates and the pages that a key matched, the pairs with the highest sum of scores that keep page order win; an equal page counts 1. A page of kind 1 that is not among them is then paired anyway, wherever it went, because it can't be mistaken for another one. Its row crosses other rows, but there is no `moved` row, because it is no longer the same page.

    Two kinds of pages wait until then, because which one became which is not known, and a wrong guess would keep the edited pages between them apart: copies of a page, and pages that hold nothing but running lines, such as a header, a page number, or `Invoice 1001` in a file of invoices. They are paired in the places that are left, in page order, only when they have a word in common, and always as `ambiguous`. When a key matches such a page, it does not keep others apart either.

    A pair is also `ambiguous` when a side is incomplete, and for kind 3 when another page, also one that a key matched, fits as well or has less than 0.1 less in common. Pages in a gap of equal size that no words pair are still paired by place, as without the option, but `ambiguous` when both have words. They stay unpaired when one of them fits an open page elsewhere. The row of an unpaired page is `ambiguous` when the other side has a page like it.

    A line numbers the pages if one of its numbers is as far from the position of its page on at least half of the pages with text, and on 3 or more. Another number in such a line is the page count if it is equal on that many pages, and is the number of pages or the last page number. A line that is the same on both pages needs no explanation, also when it runs through one version only, such as a heading on half of the pages before a cover was added. `numberingOnly` accepts no other difference, also not a line that moved on its page, and not zeros in front of a number that came or went, and it is `false` when a page is missing or unread on either side, because such a page may break the rule. The numbers of a line are looked at one place at a time, so time and memory grow with the text, also for tables that repeat on 10,000 pages. It can't tell a chapter number that equals the page count by chance, in a line that also numbers the page, from the page count.

    The search for kind 3 finds every pair with a score of 0.6 or more as long as that takes at most 20,000,000 steps, where a step is one page that shares one word with another page, or one word of two pages that are compared. That is enough for 1,000 pages of 300 words that were all edited, or 10,000 pages of which some hundreds were. Beyond it, a page is compared with at most 8 pages: the ones that share the most words that no more than 8 pages hold. All pairs of kind 3 are then `ambiguous`. If copies were waiting, the pages that are still open are searched once more, with the same limit. Everything else has no such limit.
11. **Changed words (`compareText`)**: Both texts are cut into words, the equal words at the start and the end are set aside, and the rest is compared with Myers' O(ND) algorithm, so no shorter list of changed words exists. It stops after `maxEdits` changed words, or after 20,000,000 steps whatever `maxEdits` says, and then gives one hunk with `aligned: false`. A mark, a joiner or a skin tone stays with the character before it. A space ends a number, so `1 240` is two words.

### Document adapters

Every ZIP part becomes an item, so a changed macro or embedded file shows up as `replaced` even though the adapter can't read it. Content keys skip values that Word and Excel rewrite on every save (`rsid`, paragraph IDs, selection, spelling marks) and resolve shared strings to their text. Formatting still counts.

`unsupportedContent` lists everything that was not interpreted, and `coverage` says what is left to compare:

| `coverage` | Meaning | Examples |
| --- | --- | --- |
| `content` | Read and compared, but not evaluated | formulas, tracked changes |
| `address` | Only where it points was compared | external links, data connections |
| `bytes` | Only the stored bytes were compared | macros, embedded files, pictures, text in a PDF, streams with an undecoded filter |
| `none` | Not read | encryption, damaged streams, streams stored in another file, missing parts, damaged structure |

A manifest is `complete` exactly when no entry has `none`. `outcome` is `full` when every entry is `content`, `unsupported` when nothing inside could be read, and `partial` otherwise. A PDF is never `full`, even without pages, because its text is not extracted. An Office part that the reader doesn't know, such as styles, themes, drawings or spreadsheet comments, is compared by its stored bytes as a `part:` item and is not listed. A file that breaks a limit, or whose ZIP or XML is malformed, still throws and gives no manifest: compare nothing in that case.

PDF page keys hash decoded content streams, resources and annotations by meaning, not object number. Rotation and size are kept separate. A crop box that goes over the edge of the media box shows only what is on the sheet, so the size is that of the part that both hold. The part of the content that a page shows is in the key when the size doesn't say it: when that part doesn't start at `0 0`, and when the page has a `UserUnit` other than 1. A crop box that lies next to the sheet counts with both boxes. What the document's default view says about a layer that the page uses is in the key too, unless the layer is simply shown. A layer is known by its type, or by a place in the document's lists of layers, because the type may be left out. If those lists can't be read, everything without a type that has a text as its name counts as a layer. A changed key can also mean that a tool rewrote the page's resources, for example with a new font subset. Chrome embeds one subset for the whole file, so a new character on page 2 also changes the key of page 1; [glyph keys](#glyph-keys) avoid that. Page content with a filter that isn't decoded is compared by its stored bytes, all its filters and their settings. A page is unread (`content: null`) when its content, or a font, picture or annotation it uses, is damaged, missing or stored in another file, when that content may have been cut short, when its size, rotation or a filter setting is missing or malformed, and when it uses a layer while the document's settings for layers are.

Objects can refer to each other in a loop, for example two annotations that name each other. Every object in a loop reaches all the others, so the reader finds the loops (Tarjan's algorithm) and gives their objects a digest of the whole loop. The digest doesn't depend on object numbers or on the page that is read first. Only when 32 rounds can't tell the objects of a loop apart are their numbers used, and then saving the file again can show the page as changed.

The PDF reader takes the last definition of each object in file order. It ignores the cross-reference table, so a file built to show different pages in different viewers may be read differently from your viewer. The `pdf:file` item always reports that the bytes changed.

Because the last definition wins, damage to an object's number could hide another object. The reader treats the structure as damaged when an object doesn't end in `endobj`, when its number follows other characters directly, when a number is defined twice before the next trailer, also inside an object stream, when an object stream doesn't list as many objects as it says or points outside them, and when `obj` follows two numbers in a form the reader doesn't take, such as inside a comment.

A stream ends where its `Length` says. If that is missing or doesn't lead to `endstream`, the reader stops at the first `endstream`, which may be part of the data. It then reports `damagedStructure`, and a page that uses the stream is unread, unless the data is Flate, whose checksum proves that it is whole. The length can be an object that comes later or sits in an object stream, so lengths are checked after every object is read. An older revision's stream is tried with the lengths that stand next to it in the file, too. When an `endstream` is left over between two objects, a stream before it was cut short, and it may be any of them. All streams so far without a checksum are then unread.

An Office part counts as missing when a relationship or the list of content types names it, or when an attribute in the relationship namespace holds an ID that no relationship describes, in UTF-8 and in UTF-16. Word text is read from runs only: tab stops, the formatting that a tracked change replaced, and everything inside a deletion are left out.

Office part names are looked up through one function, `find`, that ignores case and percent-encoding. Never compare a part name directly.

### Glyph keys

With `fontKeys: 'glyphs'`, `src/adapters/pdf-glyphs.js` reads a page as a list of operators. It replaces each string by a digest for every character, and each name of a font, picture, form, pattern or color by what it names, because exporters number glyphs and resources again. All other operators count as they are written. `src/adapters/pdf-fonts.js` reads the font programs.

An equal key must mean an equal picture, so anything that is not understood completely is compared by its bytes, at the smallest level that is safe:

- **One character:** its outline and hints, with the parts of a composite glyph and with CFF subroutines in place; its width in the font and in the PDF; the text it stands for; and whether word spacing applies to it. For a TrueType font with codes of one byte, viewers look up glyphs in several ways: by the code, by the character, and by the name that the font gives a glyph. The results of all of them count. When one of them finds nothing, when two glyphs have the same name, or when the font has a Mac character map and the character has no sure code in it, the page is compared by its bytes, because viewers then differ in what they draw. So is a page with a font that has no encoding and a Unicode character map, if a code on it is another character in the standard encoding: Quartz draws that character, and PDF.js the one with the number of the code.
- **Numbers that a viewer checks:** widths of characters that a page doesn't draw are left out, but the table must be whole. For codes of one byte, the first and the last code must be whole numbers from 0 to 255 in order, with one width for each code between them. Quartz takes other widths for every character when it refuses one of the two codes, and PDF.js doesn't. A map from codes to glyphs may have at most 65,536 entries. Quartz also refuses `66.0` where a code or a size must stand, so with glyph keys a whole number with a decimal point is another value than the same one without it. A width may have a fraction, so there the two are equal.
- **The font:** everything that is not one entry for each glyph, such as hinting programs, control values, units per em, the font matrix, the encoding and the descriptor. Left out are the six letters before the name of a subset, checksums (but not whether they are right), counts, how places are stored, and the lists of characters. The lists must still be whole, because Quartz draws no text with a font that has a table it refuses.
- **A whole font by its bytes:** Type 1, CFF without CIDs, OpenType, fonts that are not in the file, writing modes and code maps other than `Identity-H`, encodings with `Differences` outside Type 3, and any font with a glyph or table that is damaged or unknown, even when no page draws it: one bad glyph can make a viewer refuse the font. Strings in such a font count by their codes.
- **A whole page by its bytes:** content with a filter that is not decoded, pictures inside the content, a font set through a graphics state or inherited by a form, a Type 3 font that is not understood, and forms more than 12 levels deep.

The work is limited to 50 million units for each file (characters of content, bytes of glyphs and entries of tables), 8 million characters for each page or form, and 50,000 numbers and operators for each glyph. What comes after a limit is compared by its bytes.

The keys start with `glyphs:`, so they can't equal a key of the default kind. A change to the FontBBox of a descriptor counts, and typst computes it from the subset, so a new character there can still change every page.

Limits:

- The ZIP reader rejects overlapping entries, names that differ only by case, sizes or checksums that don't match, appended data, ZIP64 and encrypted entries.
- The XML reader rejects every document type declaration, so there are no entities to expand and nothing external to load.
- The PDF reader stops after parsing four times the size of the file, so a file full of unclosed objects can't stall it.
- Compression ratio is checked above 1 MiB. A scanned or flat-color PDF can exceed the default of 200; raise `maxCompressionRatio` for trusted files.

### Schema vs runtime contract

`manifest.schema.json` defines the **strict canonical JSON interchange format** (`additionalProperties: false`) for JSONL rows and serialized manifests, and matches every output of `importManifestJsonl` / `importManifestJsonlStream`. The JSONL importer strictly enforces `additionalProperties: false` on every row. In-memory JS APIs (`compare`, `comparePartitions`, `summarizeVersionChain`) remain structurally open to extra properties on caller objects (and accept class instances and cross-realm objects) to preserve `0.1.0` compatibility and TypeScript structural typing.

Expected complexity: `O(n log n)` time and `O(n)` space for `compare`, `comparePartitions` (`O(p + n log n)`), and `importManifestJsonl`; `O(k * (p + n) + n log n)` time and `O(k * (p + n))` space for `summarizeVersionChain` over `k` snapshots.

## Reuse assessment

Evaluated real open-source packages directly against the public npm registry (`https://registry.npmjs.org/<pkg>`, queried `2026-12-22`; publish dates taken from the public registry `time[latest]` field) against this repository's synthetic acceptance story (incomplete coverage, partition move boundaries, paginated JSONL with atomic lineage checks, multi-version access recovery, and zero-dependency offline installability):

| Package | Latest version (2026-12-22) | License | Homepage / Repository | Public registry `time[latest]` | Fit against acceptance story & integration tradeoff |
| --- | --- | --- | --- | --- | --- |
| `diff` (`jsdiff`) | `9.0.0` | `BSD-3-Clause` | https://github.com/kpdecker/jsdiff | `2026-04-13` | Compares text/token/array sequences by positional LCS. No stable item IDs, no partial-coverage uncertainty (`unknownBefore`/`unknownAfter`), no partition move soundness. **Tradeoff:** Optional downstream complement for showing line/word diffs *after* this library establishes item identity and `replaced` status. |
| `jsondiffpatch` | `0.7.7` | `MIT` | https://github.com/benjamine/jsondiffpatch | `2026-10-29` | Structural JSON object/array diff with optional `objectHash` matching. Assumes complete snapshots (omission always means delete) and has no partition completeness or version-chain access-recovery semantics. **Tradeoff:** Good alone for complete generic JSON documents; unsuitable for partial-access bundle manifests. |
| `fast-json-patch` | `3.2.0` | `MIT` | https://starcounter-jack.github.io/JSON-Patch/ | `2026-12-17` | Generates/applies RFC 6902 JSON Patch operations (`add`/`remove`/`replace`/`move`). Assumes closed-world complete trees; cannot express `unknownAfter` or conservative cross-partition uncertainty. **Tradeoff:** Useful only if a consumer explicitly wants RFC 6902 patches over complete snapshots. |
| `rfc6902` | `6.0.0` | `MIT` | https://github.com/chbrown/rfc6902 | `2026-12-14` | Another RFC 6902 diff/patch library with similar closed-world JSON pointer assumptions. Cannot distinguish unreadable partitions from deletions. **Tradeoff:** Same closed-world limitation as `fast-json-patch`. |
| `microdiff` | `1.6.0` | `MIT` | https://github.com/AsyncBanana/microdiff#readme | `2026-08-02` | Lightweight structural object diff. Fast for complete plain objects, but no stable-ID map semantics, no partial coverage, no partition boundaries, and no multi-version state machine. **Tradeoff:** Not a fit for uncertainty-preserving bundle diffs. |
| `ajv` | `8.20.0` | `MIT` | https://ajv.js.org | `2026-04-24` | General JSON Schema validator (`ajv >= 8` via `ajv/dist/2020` supports Draft 2020-12). Strong fit as an **optional** consumer-side validator for `manifest.schema.json` (and used in CI dev verification), but adds runtime dependencies and code-gen/compilation overhead and still cannot enforce cross-row stream invariants (unique IDs across chunks, contiguous pagination, per-page item counts, pre-parse `maxRowBytes` limits). **Tradeoff:** Export standard Draft 2020-12 `manifest.schema.json` so consumers can validate with `ajv` (`ajv/dist/2020`) optionally while keeping the core zero-dependency. |
| `jsonlines` | `0.1.1` | `MIT` | https://github.com/LinusU/node-jsonlines#readme | `2017-06-14` | Node stream transform for JSON Lines. Stale (`0.1.1`, last published `2017-06-14`), no built-in `maxRowBytes` pre-parse guard, emits rows incrementally (breaking atomic all-or-nothing failure on corrupt trailing rows), and relies on legacy Node streams. **Tradeoff:** A self-contained (~600 LOC) zero-dependency `TextDecoder` + bounded-buffer accumulator in `src/jsonl.js` gives atomic failure, strict UTF-8 validation, pre-parse `maxRowBytes`, per-page count verification, and sync + `AsyncIterable` support with zero external deps. |
| `ndjson` | `2.0.0` | `BSD-3-Clause` | https://github.com/ndjson/ndjson.js | `2020-08-15` | Legacy Node stream NDJSON parser (`through2`/`split2` dependency chain). Emits partial rows before EOF, lacks pre-parse UTF-8 byte limits and pagination/lineage invariants. **Tradeoff:** Rejected for core to preserve zero runtime dependencies and atomic failure semantics. |

**Decision:** Keep the core 100% zero-dependency and offline-installable. Export standard `manifest.schema.json` (Draft 2020-12) so downstream hosts can optionally validate it with `ajv >= 8` (`ajv/dist/2020`) and pair diff results with `diff`/`jsondiffpatch` for content-level display after identity and coverage are established.

## Trust boundary

Accept plain JSON, structural JS objects, or UTF-8 JSONL streams from a caller that has authorized the input and chosen its revision ordering. The core never uses the network or the filesystem. `open-document-bundle-diff/spill` writes only to its own temporary directory, and the adapters read only the bytes they are given. Never assume an ID proves access. Scope/bundle/revision equality is an integrity check only. The host owns permissions, persistence, evidence collection, human decisions, and redaction.

- **No identifier leakage:** Every thrown `Error` uses a static, generic message describing only the structural fault (e.g., `'invalid manifest'`, `'malformed jsonl row'`, `'partition boundary violation'`). `JSON.parse` `SyntaxError` messages are caught and replaced so V8 never echoes raw caller JSON snippets.
- **Atomic failure:** Invalid input, duplicate IDs, boundary violations, or truncated/corrupted streams fail the entire call with zero partial results and zero mutation of caller inputs.
- **Optional adapters:** Adapters live behind their own entry points and must not add a runtime dependency.

## Known limits

1. **Sealed partitions and re-created IDs:** a version chain assumes that an ID is never deleted in one partition and created again in another across a sealed boundary.
2. **Partitions listed on one side:** the listed side's `sealed` flag applies. State a changed seal explicitly on both sides.
3. **Objects with changing getters:** `compareAdjacent` and `groupTransitions` read each top-level field once. `compare` does not. Pass plain JSON for untrusted input.
4. **Schema patterns:** the `\\S` pattern follows ECMA-262. Other validators may treat Unicode spaces differently.
5. **No branch field:** two branches from one parent are told apart only by `parentRevision`.
6. **Links inside a PDF:** the key of a page doesn't say to which page of the same file a link on it leads. If that is all that changed, only `pdf:file` differs. A page number in the key would mark every page with a link as edited after an insertion.
7. **Adapter coverage:** the PDF reader decodes only Flate streams. Pages that use other filters are compared by their encoded bytes and reported as `streamFilter`. Damage inside such a stream can't be told from an edit, so the page reads as `replaced`. Password-protected files give an incomplete manifest.
8. **Damage that is not visible:** a changed byte in a PDF name or number can give another valid document, which reads as an edit. Damage in objects that no page uses, such as a cut-off end of a file, shows only as a change of `pdf:file`.
   A form field whose value is stored on its parent field, not on the box shown on the page, also changes only `pdf:file` when a tool edits the value without redrawing the box.
9. **Layers of a PDF:** only the view that a file opens with counts. What a script, a print setting or a reader's own choice shows is not looked at.
10. **Objects in a loop:** two equal objects that swap their places in a loop, so that each still refers to an equal one, give the same key.
11. **Spelling of Office part names:** an item keeps the name stored in the file. If a tool only changes `header1.xml` to `Header1.xml`, that is one removed and one added item.
12. **Pages paired by words:** with `matchEdited: true` alone, a page that was both moved and edited stays unpaired. Passing `matchMovedEdited: true` runs a second greedy mutual-best pass over remaining unmatched pages and sets `moved: true` on crossed pairs (never entering `alignment` or `layoutChanges`). A moved page whose number is roman still counts as an edit. A page can be paired with a new one that was written from it, or that uses the same form; without another page that fits, such a pair is not `ambiguous`.
13. **Whole numbers with a decimal point:** by default a PDF page key takes `66.0` for `66`, as before. Quartz draws no picture whose width is written like that, and takes other widths for a font whose last code is. Glyph keys tell the two apart, but not in the page tree: Quartz doesn't open a file with `/Count 1.0`, and only `pdf:file` says that it changed.
14. **Memory:** `compareJsonlStreams` (with `createTempDirSpill`) and `compareXlsxCells` stream bounded memory; other core functions hold their inputs in memory.
15. **Spreadsheet cell diff (`compareXlsxCells`):** inserted, removed, and moved rows are aligned cleanly, and relative row shifts in formulas are recognized without evaluation. Inserted or removed **columns** are not aligned and appear as changed cells across shifted columns. Dates appear as raw serial numbers, cell formatting is not diffed cell by cell, and adjacent identical rows with an insert+edit prefer the shorter explanation.
16. **Optional PDF text extraction (`pdfText`):** decodes content streams and Form XObjects (up to 12 levels), with text-only ASCII85/ASCIIHex/RunLength/LZW support, tolerant `ToUnicode` + NFKC, and font-metric spacing; annotation text and form-field values are not extracted. Scanned image-only pages are classified as `image` (`unread` in bundle reports) rather than OCR'd.
