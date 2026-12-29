import {
  assertCompatiblePair,
  assertValidItem,
  compareCodeUnits,
  isNonEmptyString,
  isRecordObject,
  parseComparePartitionsOptions,
} from './validation.js'

export function indexPartitionedManifest(snapshot) {
  if (!isRecordObject(snapshot)) throw new Error('invalid manifest')
  const { scope, bundle, version, complete, partitions } = snapshot
  if (
    !isNonEmptyString(scope) ||
    !isNonEmptyString(bundle) ||
    !isNonEmptyString(version) ||
    typeof complete !== 'boolean' ||
    !Array.isArray(partitions)
  ) {
    throw new Error('invalid manifest')
  }

  const listingComplete = complete
  const partitionMap = new Map()
  const itemMap = new Map()

  for (const rawPartition of partitions) {
    if (!isRecordObject(rawPartition)) throw new Error('invalid partition')
    const { id: partitionId, complete: partComplete, sealed, items } = rawPartition
    if (
      !isNonEmptyString(partitionId) ||
      typeof partComplete !== 'boolean' ||
      (sealed !== undefined && typeof sealed !== 'boolean') ||
      !Array.isArray(items)
    ) {
      throw new Error('invalid partition')
    }
    if (partitionMap.has(partitionId)) throw new Error('duplicate partition id')

    const isSealed = sealed === true
    partitionMap.set(partitionId, {
      id: partitionId,
      complete: partComplete,
      sealed: isSealed,
    })

    for (const rawItem of items) {
      const { id, label, content } = assertValidItem(rawItem)
      if (itemMap.has(id)) throw new Error('duplicate item id')
      itemMap.set(id, {
        label,
        content,
        partition: partitionId,
      })
    }
  }

  return {
    scope,
    bundle,
    version,
    listingComplete,
    partitions: partitionMap,
    items: itemMap,
  }
}

export function isPartitionSealedAcross(partitionId, beforeIndexed, afterIndexed) {
  const beforePart = beforeIndexed.partitions.get(partitionId)
  const afterPart = afterIndexed.partitions.get(partitionId)
  if (beforePart && afterPart) {
    return beforePart.sealed && afterPart.sealed
  }
  if (beforePart) return beforePart.sealed
  if (afterPart) return afterPart.sealed
  return false
}

export function isHomePartitionCompleteIn(partitionId, targetIndexed) {
  const part = targetIndexed.partitions.get(partitionId)
  if (part) return part.complete
  return targetIndexed.listingComplete
}

function collectUnsealedIncompletePartitions(targetIndexed, otherIndexed) {
  const ids = new Set()
  for (const [partId, part] of targetIndexed.partitions) {
    if (!part.complete && !isPartitionSealedAcross(partId, otherIndexed, targetIndexed)) {
      ids.add(partId)
    }
  }
  return ids
}

function hasOtherUnsealedIncomplete(listingComplete, unsealedIncompleteIds, excludePartitionId) {
  if (!listingComplete) return true
  if (unsealedIncompleteIds.size === 0) return false
  if (unsealedIncompleteIds.size > 1) return true
  return !unsealedIncompleteIds.has(excludePartitionId)
}

// Resolve partition coverage once, then diff one item at a time. The in-memory and the
// external comparison share this so their results cannot drift apart.
export function createPartitionDiffer(beforeIndexed, afterIndexed, { allowCrossPartitionMoves }) {
  assertCompatiblePair(beforeIndexed, afterIndexed)

  const partitionIds = [
    ...new Set([...beforeIndexed.partitions.keys(), ...afterIndexed.partitions.keys()]),
  ].sort(compareCodeUnits)

  const partitions = []
  let complete = beforeIndexed.listingComplete && afterIndexed.listingComplete

  for (const pid of partitionIds) {
    const beforeComplete = isHomePartitionCompleteIn(pid, beforeIndexed)
    const afterComplete = isHomePartitionCompleteIn(pid, afterIndexed)
    const bothComplete = beforeComplete && afterComplete
    if (!bothComplete) complete = false
    partitions.push({ id: pid, beforeComplete, afterComplete, complete: bothComplete })
  }

  // O(p) precomputation so each absent item answers cross-partition uncertainty in O(1)
  const beforeUnsealedIncomplete = allowCrossPartitionMoves
    ? collectUnsealedIncompletePartitions(beforeIndexed, afterIndexed)
    : null
  const afterUnsealedIncomplete = allowCrossPartitionMoves
    ? collectUnsealedIncompletePartitions(afterIndexed, beforeIndexed)
    : null

  // Why an item seen only in `partition` might still exist on the side that lacks it, or null
  // when its absence there is proven.
  function absenceDoubt(partition, missingFrom, unsealedIncomplete) {
    if (!isHomePartitionCompleteIn(partition, missingFrom)) return 'partitionIncomplete'
    const mayHaveMoved =
      allowCrossPartitionMoves &&
      !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
      hasOtherUnsealedIncomplete(missingFrom.listingComplete, unsealedIncomplete, partition)
    return mayHaveMoved ? 'possibleCrossPartitionMove' : null
  }

  function diffItem(id, left, right, changes) {
    if (!left) {
      const { partition } = right
      const reason = absenceDoubt(partition, beforeIndexed, beforeUnsealedIncomplete)
      changes.push(
        reason ? { id, kind: 'unknownBefore', partition, reason } : { id, kind: 'added', partition },
      )
      return
    }
    if (!right) {
      const { partition } = left
      const reason = absenceDoubt(partition, afterIndexed, afterUnsealedIncomplete)
      changes.push(
        reason ? { id, kind: 'unknownAfter', partition, reason } : { id, kind: 'removed', partition },
      )
      return
    }

    const moved = left.partition !== right.partition
    if (
      moved &&
      (!allowCrossPartitionMoves ||
        isPartitionSealedAcross(left.partition, beforeIndexed, afterIndexed) ||
        isPartitionSealedAcross(right.partition, beforeIndexed, afterIndexed))
    ) {
      throw new Error('partition boundary violation')
    }
    if (left.content !== right.content) changes.push({ id, kind: 'replaced', partition: right.partition })
    if (left.label !== right.label) changes.push({ id, kind: 'renamed', partition: right.partition })
    if (moved) {
      changes.push({ id, kind: 'moved', fromPartition: left.partition, toPartition: right.partition })
    }
  }

  return { complete, partitions, diffItem }
}

export function compareIndexedPartitions(beforeIndexed, afterIndexed, opts) {
  const { complete, partitions, diffItem } = createPartitionDiffer(beforeIndexed, afterIndexed, opts)
  const itemIds = [
    ...new Set([...beforeIndexed.items.keys(), ...afterIndexed.items.keys()]),
  ].sort(compareCodeUnits)
  const changes = []
  const unchanged = opts.includeUnchanged ? [] : null
  for (const id of itemIds) {
    const previous = changes.length
    const right = afterIndexed.items.get(id)
    diffItem(id, beforeIndexed.items.get(id), right, changes)
    if (unchanged && changes.length === previous) unchanged.push({ id, partition: right.partition })
  }
  return { complete, partitions, changes, ...(unchanged && { unchanged }) }
}

export function comparePartitions(before, after, options) {
  const opts = parseComparePartitionsOptions(options, ['includeUnchanged'])
  const beforeIndexed = indexPartitionedManifest(before)
  const afterIndexed = indexPartitionedManifest(after)
  return compareIndexedPartitions(beforeIndexed, afterIndexed, opts)
}
