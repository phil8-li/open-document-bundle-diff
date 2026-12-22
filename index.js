import {
  assertCompatiblePair,
  compareCodeUnits,
  indexFlatManifest,
  isPartitionedManifest,
  isRecordObject,
} from './src/validation.js'

export { comparePartitions } from './src/partitions.js'
export { importManifestJsonl, importManifestJsonlStream } from './src/jsonl.js'
export { summarizeVersionChain } from './src/version-chain.js'
export { isPartitionedManifest }

export function compare(before, after) {
  if (!isRecordObject(before) || !isRecordObject(after)) {
    throw new Error('invalid manifest')
  }
  assertCompatiblePair(before, after)
  const a = indexFlatManifest(before)
  const b = indexFlatManifest(after)
  const changes = []
  for (const id of [...new Set([...a.keys(), ...b.keys()])].sort(compareCodeUnits)) {
    const left = a.get(id)
    const right = b.get(id)
    if (!left || !right) {
      const kind = !left
        ? before.complete
          ? 'added'
          : 'unknownBefore'
        : after.complete
          ? 'removed'
          : 'unknownAfter'
      changes.push({ id, kind })
      continue
    }
    if (left.content !== right.content) changes.push({ id, kind: 'replaced' })
    if (left.label !== right.label) changes.push({ id, kind: 'renamed' })
  }
  return { complete: before.complete && after.complete, changes }
}
