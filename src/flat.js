import { compareCodeUnits } from './validation.js'

// Append the raw changes for one ID. `left` and `right` are the observed items, or undefined.
export function diffFlatItem(id, left, right, beforeComplete, afterComplete, changes) {
  if (!left) {
    changes.push({ id, kind: beforeComplete ? 'added' : 'unknownBefore' })
    return
  }
  if (!right) {
    changes.push({ id, kind: afterComplete ? 'removed' : 'unknownAfter' })
    return
  }
  if (left.content !== right.content) changes.push({ id, kind: 'replaced' })
  if (left.label !== right.label) changes.push({ id, kind: 'renamed' })
}

// Shared flat (non-partitioned) diff over two already-indexed snapshots.
export function compareIndexedFlat(beforeSnapshot, beforeMap, afterSnapshot, afterMap, includeUnchanged = false) {
  const { complete: beforeComplete } = beforeSnapshot
  const { complete: afterComplete } = afterSnapshot
  const changes = []
  const unchanged = includeUnchanged ? [] : null
  const ids = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(compareCodeUnits)
  for (const id of ids) {
    const previous = changes.length
    diffFlatItem(id, beforeMap.get(id), afterMap.get(id), beforeComplete, afterComplete, changes)
    if (unchanged && changes.length === previous) unchanged.push({ id })
  }
  return { complete: beforeComplete && afterComplete, changes, ...(unchanged && { unchanged }) }
}
