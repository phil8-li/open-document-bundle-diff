# Architecture

## Contract

[Declarations](../index.d.ts) describe input and output fields. The pure entry point is [index.js](../index.js). Start with [the runnable consumer](../example.mjs).

compare(before, after) indexes both manifests by caller-assigned stable IDs. Iterate the union in JavaScript default string sort order. Emit replacement before rename for a doubly changed ID. Completeness of the missing side controls whether absence is known. Output contains only the global coverage bit, IDs and change kinds.

Expected O(n log n) time and O(n) space. content is a provider-supplied stable content revision key, not file bytes or a filename. Equal keys cannot prove independent files identical. The caller establishes ordering, scope and stable identifiers. Labels are metadata. No filesystem access or inferred deduplication.

## Reuse assessment

jsdiff (https://github.com/kpdecker/jsdiff) compares sequences. jsondiffpatch (https://github.com/benjamine/jsondiffpatch) compares JSON structures. Use them to show textual changes after this library establishes item identity. Prefer them alone for complete generic snapshots.

## Trust boundary

Accept plain JSON from a caller that has authorized the input and chosen its revision. Never resolve network locations or assume an ID is proof of access. Scope equality is an integrity check only. The host owns permissions, persistence, evidence collection, human decisions and redaction. Keep source text and identifiers out of errors. Fail the whole call on invalid input. New adapters must live behind optional entry points and pass the core tests without their dependencies.
