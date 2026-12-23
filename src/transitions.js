import { compareIndexedFlat } from './flat.js'
import { compareIndexedPartitions, indexPartitionedManifest } from './partitions.js'
import {
  assertCompatiblePair,
  compareCodeUnits,
  hasPartitionedShape,
  indexFlatManifest,
  isNonEmptyString,
  isPlainObject,
  isRecordObject,
  parseComparePartitionsOptions,
} from './validation.js'

// Fixed reason order. An ID is either observed on both sides (replaced/renamed/moved may
// combine) or on one side only (exactly one of the four presence reasons).
const REASON_ORDER = [
  'replaced',
  'renamed',
  'moved',
  'added',
  'removed',
  'unknownBefore',
  'unknownAfter',
]
const COMBINABLE = new Set(['replaced', 'renamed', 'moved'])
const KNOWN_REASONS = new Set(REASON_ORDER)
const UNKNOWN_CAUSES = new Set(['partitionIncomplete', 'possibleCrossPartitionMove'])

/**
 * Read every manifest field once into a fresh object so that validation and comparison see
 * the same values, then index the items.
 */
export function readSnapshot(manifest) {
  if (!isRecordObject(manifest)) throw new Error('invalid manifest')
  const { scope, bundle, version, complete, items, partitions, revision, parentRevision } = manifest
  if (items !== undefined && partitions !== undefined) throw new Error('invalid manifest')
  const partitioned = hasPartitionedShape({ partitions })
  const fields = { scope, bundle, version, complete, revision, parentRevision, partitioned }
  if (partitioned) {
    return { ...fields, indexed: indexPartitionedManifest({ scope, bundle, version, complete, partitions }) }
  }
  return { ...fields, items: indexFlatManifest({ scope, bundle, version, complete, items }) }
}

export function diffSnapshots(before, after, options) {
  if (before.partitioned !== after.partitioned) throw new Error('incompatible manifests')
  if (before.partitioned) {
    const opts = parseComparePartitionsOptions(options)
    return compareIndexedPartitions(before.indexed, after.indexed, opts)
  }
  if (options !== undefined) throw new Error('invalid options')
  assertCompatiblePair(before, after)
  return compareIndexedFlat(before, before.items, after, after.items)
}

function snapshotItem(snapshot, id) {
  const entry = (snapshot.partitioned ? snapshot.indexed.items : snapshot.items).get(id)
  if (!entry) return null
  return {
    content: entry.content,
    label: entry.label,
    partition: snapshot.partitioned ? entry.partition : null,
  }
}

function statusOf(reasons) {
  if (reasons[0] === 'added' || reasons[0] === 'removed') return reasons[0]
  if (reasons[0] === 'unknownBefore' || reasons[0] === 'unknownAfter') return 'unknown'
  return 'changed'
}

function groupChanges(changes) {
  if (!Array.isArray(changes)) throw new Error('invalid diff result')
  const byId = new Map()
  for (const change of changes) {
    if (!isRecordObject(change)) throw new Error('invalid diff result')
    const { id, kind, reason } = change
    if (!isNonEmptyString(id) || !KNOWN_REASONS.has(kind)) throw new Error('invalid diff result')
    if (reason !== undefined && !UNKNOWN_CAUSES.has(reason)) throw new Error('invalid diff result')
    let group = byId.get(id)
    if (!group) {
      group = { id, reasons: new Set(), unknownCause: null }
      byId.set(id, group)
    }
    const conflicts =
      group.reasons.has(kind) || (group.reasons.size > 0 && !COMBINABLE.has(kind)) ||
      [...group.reasons].some((existing) => !COMBINABLE.has(existing))
    if (conflicts) throw new Error('invalid diff result')
    group.reasons.add(kind)
    if (kind === 'unknownBefore' || kind === 'unknownAfter') {
      group.unknownCause = reason ?? 'listingIncomplete'
    }
  }

  return [...byId.values()]
    .sort((a, b) => compareCodeUnits(a.id, b.id))
    .map((group) => {
      const reasons = REASON_ORDER.filter((reason) => group.reasons.has(reason))
      const status = statusOf(reasons)
      // null means "no two observed contents to compare", never "unchanged".
      const contentChanged = status === 'changed' ? group.reasons.has('replaced') : null
      return {
        id: group.id,
        status,
        reasons,
        contentChanged,
        metadataOnly: contentChanged === false,
        unknownCause: group.unknownCause,
      }
    })
}

export function buildTransitions(changes, before, after, relation) {
  return groupChanges(changes).map(({ id, ...facts }) => ({
    relation,
    scope: before.scope,
    bundle: before.bundle,
    id,
    fromVersion: before.version,
    toVersion: after.version,
    fromRevision: before.revision ?? null,
    toRevision: after.revision ?? null,
    before: snapshotItem(before, id),
    after: snapshotItem(after, id),
    ...facts,
  }))
}

function sameChanges(a, b) {
  if (a.length !== b.length) return false
  const keys = ['id', 'kind', 'partition', 'reason', 'fromPartition', 'toPartition']
  return a.every((change, i) => isRecordObject(b[i]) && keys.every((key) => change[key] === b[i][key]))
}

/**
 * Group raw changes so each ID yields exactly one entry.
 *
 * With `{ before, after }` the entries are full endpoint transitions carrying both observed
 * identities, and the diff is checked against those manifests. Without them the entries hold
 * only what the raw changes prove: no scope, versions or identities are made up.
 */
export function groupTransitions(diff, context) {
  if (!isRecordObject(diff)) throw new Error('invalid diff result')
  const { changes } = diff
  if (context === undefined) return groupChanges(changes)

  if (!isPlainObject(context)) throw new Error('invalid options')
  for (const key of Object.keys(context)) {
    if (key !== 'before' && key !== 'after' && key !== 'allowCrossPartitionMoves') {
      throw new Error('invalid options')
    }
  }
  const before = readSnapshot(context.before)
  const after = readSnapshot(context.after)
  const { allowCrossPartitionMoves } = context
  const options = allowCrossPartitionMoves === undefined ? undefined : { allowCrossPartitionMoves }
  const expected = diffSnapshots(before, after, options)
  if (!Array.isArray(changes) || !sameChanges(expected.changes, changes)) {
    throw new Error('diff does not match manifests')
  }
  assertOptionalRevision(before.revision)
  assertOptionalRevision(after.revision)
  return buildTransitions(expected.changes, before, after, 'endpoint')
}

function assertOptionalRevision(revision) {
  if (revision !== undefined && !isNonEmptyString(revision)) {
    throw new Error('invalid revision lineage')
  }
}
