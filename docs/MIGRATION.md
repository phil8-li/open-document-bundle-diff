# Upgrading

## 0.2.0 to 0.3.0

You don't need to change valid calls. Every 0.2.0 export keeps its result shape and error messages. One invalid input is newly rejected: `summarizeVersionChain` throws `broken revision lineage` when the first snapshot's parent is a later snapshot in the chain, because that history is a loop.

Consider these changes:

- **Audit trails and graphs:** `compare` never checked `revision` or `parentRevision`, so it may span several revisions. Switch to `compareAdjacent` where the result must describe one step. It throws `broken revision lineage`, `reversed revision lineage`, `duplicate revision in chain` or `invalid revision lineage` when the pair doesn't qualify.
- **One entry per file:** replace your own grouping of `changes` with `transitions` or `groupTransitions`. Read `contentChanged === null` as "not comparable", not as "unchanged".
- **Large listings:** replace two `importManifestJsonlStream` calls and `compare` with `compareJsonlStreams`. Set `maxItems`; its default is still 100,000. With `onRow`, act on rows only after the promise resolves. When a listing has several faults, the two may report a different one first.
- **Schema `$id`:** it now ends in `/main/manifest.schema.json`. Update any validator that registers the schema by `$id`. The rules are the same.

## 0.1.0 to 0.2.0

- `compare` works as before. Values that are not objects now throw `invalid manifest` instead of a `TypeError`.
- `PartitionedManifest` needs a top-level `complete`, so a missing flag can't confirm a deletion.
- Imported manifests carry `revision` and `parentRevision`. Pass `{ partitioned: false }` or `{ partitioned: true }` to narrow the TypeScript result for `compare` or `comparePartitions`.
