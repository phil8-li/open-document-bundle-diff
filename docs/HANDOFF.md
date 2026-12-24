# Handoff

Version 0.5.0 implements BD-01 to BD-18. All 212 tests pass on Node.js 24.22.3 on a clean clone. Node.js 22.12.0 and 22.23.5 passed all tests before the fixes of the last review and were not run again. GitHub Actions passed for 0.4.0 at `b7ab7d0` on 2026-12-24, with the `verify`, `performance` and browser jobs. 0.5.0 has not run there yet. Nothing has been published.

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [testing](TESTING.md) first.

## Reproduce

```sh
npm ci
npm test
node example.mjs
npm run bench:perf
node scripts/check-package.mjs
npm run demo
```

These run in a checkout. The [tests](https://github.com/phil8-li/open-document-bundle-diff/blob/main/index.test.js), [benchmark](https://github.com/phil8-li/open-document-bundle-diff/blob/main/bench.mjs) and [package check](https://github.com/phil8-li/open-document-bundle-diff/blob/main/scripts/check-package.mjs) are not part of the installed package.

## Rules worth knowing

- `compare` and `comparePartitions` must stay exactly compatible. `index.test.js` and `test/partitions.test.js` fix their results.
- In-memory and external comparison share one per-item function in `src/flat.js` and one in `src/partitions.js`. Change behavior there, not in the callers.
- `contentChanged: null` means "not comparable". Downstream graphs rely on it differing from `false`.
- In `src/adapters/`, look up a PDF object with `resolve` and an Office part with `find`. `resolve` records a missing object as trouble, so a page that needs it becomes unread. Don't give up on a value without a word: set `damaged` or `trouble`, or call `doubt` for a stream that may be cut short.
- An adapter manifest is `complete` exactly when no `unsupportedContent` entry has `coverage: 'none'`. Add an entry for anything a reader can't read, and never set `complete` by hand.
- `fixtures/` holds files from other tools and the page alignment experiment. It isn't packed. Its hashes are checked by tests, so don't edit those files.
- `scripts/browser-check.mjs` checks the explorer. Run it after changing `demo/`; see [testing](TESTING.md).
- `src/edited-pages.js` only proposes. Never put its pairs in `alignment`, and never let it make a row surer: `numberingOnly` is `false` unless every difference is proven to be a page number. Copies and header-only pages are paired last, because a guess about them must not decide about others.
- In `simpleFont` (`src/adapters/pdf-glyphs.js`), every way in which a viewer may look up a glyph must count. Before you change it, run `scripts/font-check.mjs --only "way to a glyph" --quartz`, which draws the same fonts with two viewers.
- In the PDF reader, `resolve` gives `66` for `66.0`, and `follow` gives a `Real`. For glyph keys, read a code or a size that is left out of the key with `whole` or `follow`. What a key leaves out must be checked, because a viewer may refuse it. `scripts/font-check.mjs --only "table of widths"` and `--only "decimal point"` look for such cases.
- `PARSER_VERSION` in `src/adapters/common.js` must match the package version. A test checks it.
- The demo bundle is generated. Run `npm run build:demo` after changing the core or the demo.

## Open risks

See [known limits](ARCHITECTURE.md#known-limits) and [what was not checked](TESTING.md#not-checked).

## Next step

Follow [before a public release](ROADMAP.md#before-a-public-release).
