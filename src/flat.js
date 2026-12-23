import { compareCodeUnits } from './validation.js'

// Shared flat (non-partitioned) diff over two already-indexed snapshots.
export function compareIndexedFlat(beforeSnapshot, beforeMap, afterSnapshot, afterMap) {
  const changes = []
  const ids = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(compareCodeUnits)
  for (const id of ids) {
    const left = beforeMap.get(id)
    const right = afterMap.get(id)
    if (!left || !right) {
      const kind = !left
        ? beforeSnapshot.complete
          ? 'added'
          : 'unknownBefore'
        : afterSnapshot.complete
          ? 'removed'
          : 'unknownAfter'
      changes.push({ id, kind })
      continue
    }
    if (left.content !== right.content) changes.push({ id, kind: 'replaced' })
    if (left.label !== right.label) changes.push({ id, kind: 'renamed' })
  }
  return {
    complete: beforeSnapshot.complete && afterSnapshot.complete,
    changes,
  }
}
