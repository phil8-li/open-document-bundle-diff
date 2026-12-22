# Delivery sequence

All planned reference milestones (`BD-01` through `BD-07`) are implemented and hardened on the current review branch (`0.2.0`). See [requirements](REQUIREMENTS.md) for acceptance criteria and the requirement-to-test matrix.

- **BD-01..BD-04 | Reference flat diff** (implemented, locally verified; CI pending). Stable-ID manifest comparison (`compare`) with incomplete-coverage uncertainty, order-independence, prototype safety, and `0.1.0` compatibility (class instances, cross-realm objects, error precedence).
- **BD-05 | Partition-aware coverage** (implemented, locally verified; CI pending). Added `comparePartitions` with required top-level `complete: boolean`, per-partition completeness, optional `sealed` boundaries, conservative cross-partition fallback, `O(p + n log n)` scaling, and stable IDs across moves while preserving `compare`.
- **BD-06 | Manifest import** (implemented, locally verified; CI pending). Published Draft 2020-12 `manifest.schema.json` (exported via `package.json`) and deterministic, atomic sync/async JSON Lines importers (`importManifestJsonl`, `importManifestJsonlStream`) with bounded `maxRowBytes`/`maxItems`/`maxPages`/`maxPartitions`, explicit `revision`/`parentRevision` lineage, per-page `itemCount` + item `pageIndex` + complete `totalItems` verification, typed `partitioned` overloads, and consistent BOM / mixed-chunk handling.
- **BD-07 | Version chain** (implemented, locally verified; CI pending). Added `summarizeVersionChain` using adjacent-transition reachability for partitioned chains, separating observed removal from reappearance and access recovery across 2+ flat or partitioned snapshots, preserving intermediate unknowns (`lastSeenVersion` and `lastAbsentVersion`), enforcing linear revision lineage once started, and preventing automatic ID reassignment.

## Next steps before any public release

1. Run `.github/workflows/ci.yml` on GitHub Actions across Node `22.12.0`, `22`, and `24`.
2. Perform human review of the review branch, packed tarball allow-list, residual risks, and MIT license / zero-dependency posture.
3. Merge and remove the `private: true` flag only upon explicit maintainer approval.
