# Contributor contract

Read docs/HANDOFF.md, docs/REQUIREMENTS.md and docs/ARCHITECTURE.md first. Inspect git status, index.js, index.d.ts and index.test.js. Reproduce the example before changing a public interface. BD-01 to BD-15 and BD-18 are implemented; see docs/ROADMAP.md for possible next work. Run `npm run build:demo` after changing the core or demo/app.js.

Work from this repository alone. Use only synthetic, redistributable inputs. Never require sibling source, private credentials, external services or production logs. No automatic publishing, user permissions, data collection, analytics or model calls. Keep runtime dependencies optional unless an explicit design review documents the tradeoff.

For each change reproduce a failing case first. Preserve old tests. Update code, declarations, installed consumer example, failure tests and docs together. Follow docs/TESTING.md. Report exact commands, results, remaining limitations and next ticket. Do not mark untested requirements complete. Preserve MIT and attribution. Use a review branch. Do not merge or publish a release on your own.
