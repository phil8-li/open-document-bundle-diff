# Open Document Bundle Diff — engineering handoff

**State:** reference core and synthetic tests included. No production readiness claim. Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), [testing](TESTING.md) and [roadmap](ROADMAP.md).

**Reproduce first:** run npm test and node example.mjs. Inspect [index.js](../index.js), [types](../index.d.ts) and [tests](../index.test.js). Compare with this scenario:

The next listing omits a manual because a folder is unreadable. Mark it unknownAfter. Later a complete listing confirms the removal. A renamed file with changed content must report both changes.

**First assignment: BD-05 — Partition-aware coverage**

Add comparePartitions using per-directory completeness and stable IDs across moves. Preserve current compare.

If folder A is unreadable and B complete, omission in A is unknown. Confirm B deletion only when the item cannot have moved into A. Add a conservative fallback when movement is possible.

Before coding, write down one ambiguous case and the expected behavior. Add a failing regression, implement the smallest compatible interface and test from a real packed consumer. Deliver a branch with the original and updated results, documented API, failure modes, migration notes and the next unresolved ticket. Do not require any outside context or claim that planned work is implemented.
