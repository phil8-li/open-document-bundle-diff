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

export function compareIndexedPartitions(beforeIndexed, afterIndexed, opts) {
  assertCompatiblePair(beforeIndexed, afterIndexed)

  const { allowCrossPartitionMoves } = opts

  const partitionIds = [
    ...new Set([...beforeIndexed.partitions.keys(), ...afterIndexed.partitions.keys()]),
  ].sort(compareCodeUnits)

  const partitionCoverage = []
  let allComplete = beforeIndexed.listingComplete && afterIndexed.listingComplete

  for (const pid of partitionIds) {
    const beforeComplete = isHomePartitionCompleteIn(pid, beforeIndexed)
    const afterComplete = isHomePartitionCompleteIn(pid, afterIndexed)
    const complete = beforeComplete && afterComplete
    if (!complete) allComplete = false
    partitionCoverage.push({
      id: pid,
      beforeComplete,
      afterComplete,
      complete,
    })
  }

  // O(p) precomputation so each absent item answers cross-partition uncertainty in O(1)
  const beforeUnsealedIncomplete = allowCrossPartitionMoves
    ? collectUnsealedIncompletePartitions(beforeIndexed, afterIndexed)
    : null
  const afterUnsealedIncomplete = allowCrossPartitionMoves
    ? collectUnsealedIncompletePartitions(afterIndexed, beforeIndexed)
    : null

  const itemIds = [
    ...new Set([...beforeIndexed.items.keys(), ...afterIndexed.items.keys()]),
  ].sort(compareCodeUnits)

  const changes = []

  for (const id of itemIds) {
    const left = beforeIndexed.items.get(id)
    const right = afterIndexed.items.get(id)

    if (!left && right) {
      const homeCompleteInBefore = isHomePartitionCompleteIn(right.partition, beforeIndexed)
      if (!homeCompleteInBefore) {
        changes.push({
          id,
          kind: 'unknownBefore',
          partition: right.partition,
          reason: 'partitionIncomplete',
        })
        continue
      }
      const canEnter =
        allowCrossPartitionMoves &&
        !isPartitionSealedAcross(right.partition, beforeIndexed, afterIndexed)
      const couldComeFromIncomplete =
        canEnter &&
        hasOtherUnsealedIncomplete(
          beforeIndexed.listingComplete,
          beforeUnsealedIncomplete,
          right.partition,
        )
      if (couldComeFromIncomplete) {
        changes.push({
          id,
          kind: 'unknownBefore',
          partition: right.partition,
          reason: 'possibleCrossPartitionMove',
        })
        continue
      }
      changes.push({
        id,
        kind: 'added',
        partition: right.partition,
      })
      continue
    }

    if (left && !right) {
      const homeCompleteInAfter = isHomePartitionCompleteIn(left.partition, afterIndexed)
      if (!homeCompleteInAfter) {
        changes.push({
          id,
          kind: 'unknownAfter',
          partition: left.partition,
          reason: 'partitionIncomplete',
        })
        continue
      }
      const canLeave =
        allowCrossPartitionMoves &&
        !isPartitionSealedAcross(left.partition, beforeIndexed, afterIndexed)
      const couldMoveToIncomplete =
        canLeave &&
        hasOtherUnsealedIncomplete(
          afterIndexed.listingComplete,
          afterUnsealedIncomplete,
          left.partition,
        )
      if (couldMoveToIncomplete) {
        changes.push({
          id,
          kind: 'unknownAfter',
          partition: left.partition,
          reason: 'possibleCrossPartitionMove',
        })
        continue
      }
      changes.push({
        id,
        kind: 'removed',
        partition: left.partition,
      })
      continue
    }

    // Present in both before and after
    const moved = left.partition !== right.partition
    if (moved) {
      if (
        !allowCrossPartitionMoves ||
        isPartitionSealedAcross(left.partition, beforeIndexed, afterIndexed) ||
        isPartitionSealedAcross(right.partition, beforeIndexed, afterIndexed)
      ) {
        throw new Error('partition boundary violation')
      }
    }

    if (left.content !== right.content) {
      changes.push({ id, kind: 'replaced', partition: right.partition })
    }
    if (left.label !== right.label) {
      changes.push({ id, kind: 'renamed', partition: right.partition })
    }
    if (moved) {
      changes.push({
        id,
        kind: 'moved',
        fromPartition: left.partition,
        toPartition: right.partition,
      })
    }
  }

  return {
    complete: allComplete,
    partitions: partitionCoverage,
    changes,
  }
}

export function comparePartitions(before, after, options) {
  const opts = parseComparePartitionsOptions(options)
  const beforeIndexed = indexPartitionedManifest(before)
  const afterIndexed = indexPartitionedManifest(after)
  return compareIndexedPartitions(beforeIndexed, afterIndexed, opts)
}
