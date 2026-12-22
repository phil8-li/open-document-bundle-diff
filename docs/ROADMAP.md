# Delivery sequence

Reference baseline: BD-01 through BD-04. See [requirements](REQUIREMENTS.md) for acceptance details.

1. **BD-05 | Partition-aware coverage** (open). Add comparePartitions using per-directory completeness and stable IDs across moves. Preserve current compare.

2. **BD-06 | Manifest import** (open). Publish a JSON Schema and a deterministic JSON Lines importer with bounded row size and explicit revision lineage.

3. **BD-07 | Version chain** (open). Add timeline summaries that separate observed removal from reappearance and access recovery.

Keep milestones independently reviewable. A release requires a clean packed consumer, test matrix, upstream license review and human approval. A later milestone must not silently change the previous contract.
