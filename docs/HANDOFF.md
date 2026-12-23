# Handoff

Version 0.3.0 implements BD-01 to BD-13. All 103 tests pass on Linux with Node.js v22.12.0, v22.23.2 and v24.23.0. Continuous integration has not run on this version, and nothing has been published.

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [testing](TESTING.md) first.

## Reproduce

```sh
npm ci
npm test
node example.mjs
node scripts/check-package.mjs
npm run demo
```

These run in a checkout. The [tests](https://github.com/phil8-li/open-document-bundle-diff/blob/main/index.test.js), [benchmark](https://github.com/phil8-li/open-document-bundle-diff/blob/main/bench.mjs) and [package check](https://github.com/phil8-li/open-document-bundle-diff/blob/main/scripts/check-package.mjs) are not part of the installed package.

## Rules worth knowing

- `compare` and `comparePartitions` must stay exactly compatible. `index.test.js` and `test/partitions.test.js` fix their results.
- In-memory and external comparison share one per-item function in `src/flat.js` and one in `src/partitions.js`. Change behavior there, not in the callers.
- `contentChanged: null` means "not comparable". Downstream graphs rely on it differing from `false`.
- `PARSER_VERSION` in `src/adapters/common.js` must match the package version. A test checks it.
- The demo bundle is generated. Run `npm run build:demo` after changing the core or the demo.

## Open risks

See [known limits](ARCHITECTURE.md#known-limits) and [what was not checked](TESTING.md#not-checked).

## Next step

Follow [before a public release](ROADMAP.md#before-a-public-release).
