import { buildTransitions, diffSnapshots, readSnapshot } from './transitions.js'
import { isNonEmptyString } from './validation.js'

export function assertAdjacentLineage(before, after) {
  if (!isNonEmptyString(before.revision) || !isNonEmptyString(after.revision)) {
    throw new Error('invalid revision lineage')
  }
  for (const { revision, parentRevision } of [before, after]) {
    if (parentRevision !== undefined && parentRevision !== null && !isNonEmptyString(parentRevision)) {
      throw new Error('invalid revision lineage')
    }
    if (parentRevision === revision) throw new Error('invalid revision lineage')
  }
  if (before.revision === after.revision) throw new Error('duplicate revision in chain')
  if (before.parentRevision === after.revision) throw new Error('reversed revision lineage')
  // Covers a skipped revision, a sibling branch, a new root and an undeclared parent.
  if (after.parentRevision !== before.revision) throw new Error('broken revision lineage')
}

function compareAdjacentSnapshots(before, after, options) {
  if (
    before.partitioned !== after.partitioned ||
    before.scope !== after.scope ||
    before.bundle !== after.bundle
  ) {
    throw new Error('incompatible manifests')
  }
  assertAdjacentLineage(before, after)
  const diff = diffSnapshots(before, after, options)
  return {
    relation: 'adjacent',
    scope: before.scope,
    bundle: before.bundle,
    fromVersion: before.version,
    toVersion: after.version,
    fromRevision: before.revision,
    toRevision: after.revision,
    ...diff,
    transitions: buildTransitions(diff.changes, before, after, 'adjacent'),
  }
}

/** Compare a snapshot with its direct child revision. Accepts two flat or two partitioned manifests. */
export function compareAdjacent(before, after, options) {
  return compareAdjacentSnapshots(readSnapshot(before), readSnapshot(after), options)
}

/** `compareAdjacent` restricted to partitioned manifests. */
export function compareAdjacentPartitions(before, after, options) {
  const left = readSnapshot(before)
  const right = readSnapshot(after)
  if (!left.partitioned || !right.partitioned) throw new Error('invalid manifest')
  return compareAdjacentSnapshots(left, right, options)
}
