# Handoff

Version 0.6.0 implements BD-01 to BD-25. Run `npm test`. See [testing](TESTING.md) for recorded local results and check the `verify`, `performance` and browser jobs on GitHub Actions for the commit under review. Nothing has been published, and `docs/HANDOFF.md` is excluded from the npm tarball.

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [testing](TESTING.md) first.

## Reproduce

```sh
npm ci
npm test
node bin/bundle-diff.mjs examples/before examples/after
node example.mjs
npm run bench:perf
npm run bench:xlsx
node fixtures/reorg/evaluate.mjs
node test/acceptance-bundle-oracle.js
node scripts/check-package.mjs
npm run demo
```

These run in a checkout. The tests (`index.test.js` and `test/*.test.js`), [benchmark](https://github.com/phil8-li/open-document-bundle-diff/blob/main/bench.mjs) and [package check](https://github.com/phil8-li/open-document-bundle-diff/blob/main/scripts/check-package.mjs) are not part of the installed package.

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
- `normalizeOffsets` must stay off by default: it changes glyph keys that callers stored. A test holds the digest of every glyph key in the fixtures.
- `explains` in `src/bundle/pdf-notes.js` decides that nothing but notes and fields changed on a page. When in doubt it must say no, so that the page is still called a non-text change.

## Open risks

See [known limits](ARCHITECTURE.md#known-limits) and [what was not checked](TESTING.md#not-checked).

## Next step

Follow [before a public release](ROADMAP.md#before-a-public-release).
