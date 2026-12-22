# Product requirements

## Users and acceptance story

Release managers compare build attachments. Editors compare publishing packages where names recur, items move and access can disappear between exports.

The next listing omits a manual because a folder is unreadable. Mark it unknownAfter. Later a complete listing confirms the removal. A renamed file with changed content must report both changes.

## Reference behavior

- **BD-01** Reject duplicate IDs, mismatched scope or bundle, same revision comparisons and empty content identifiers.

- **BD-02** Compare independently of input order. Equal labels or content must never merge different IDs.

- **BD-03** Emit added, removed, replaced and renamed where justified. Return both replaced and renamed when both changed.

- **BD-04** If the absent side is incomplete, use unknownBefore or unknownAfter. Expose incomplete coverage even when no changes were found.

## Open deliverables

### BD-05 | Partition-aware coverage

Add comparePartitions using per-directory completeness and stable IDs across moves. Preserve current compare.

Acceptance test — If folder A is unreadable and B complete, omission in A is unknown. Confirm B deletion only when the item cannot have moved into A. Add a conservative fallback when movement is possible.

### BD-06 | Manifest import

Publish a JSON Schema and a deterministic JSON Lines importer with bounded row size and explicit revision lineage.

Acceptance test — Reject duplicate IDs across chunks, interrupted pagination and mixed revisions. No partial success on parse failure. Compare a shuffled 10,000-row fixture against batch output.

### BD-07 | Version chain

Add timeline summaries that separate observed removal from reappearance and access recovery.

Acceptance test — A complete, incomplete, complete sequence must never invent delete and recreate events. Preserve intermediate unknowns. No automatic ID reassignment.

## Non-functional requirements

- Deterministic output for the same ordered JSON inputs. Reject invalid boundaries before returning results. Never change caller data.
- Core code must work offline in an unrelated Node project. No shell, server or framework should be needed to consume the API.
- Distinguish incomplete evidence from a verified success. No output authorizes a real-world action.
- Keep documented public contracts compatible. Specify migration behavior and old fixtures before introducing incompatible schema changes.
- Publish benchmark input sizes, runtime, environment, memory observations and limitations before making performance claims.
