import { compareIndexedFlat } from './src/flat.js'
import {
  assertCompatiblePair,
  indexFlatManifest,
  isPartitionedManifest,
  isRecordObject,
  parseCompareOptions,
} from './src/validation.js'

export { compareAdjacent, compareAdjacentPartitions } from './src/adjacent.js'
export { compareJsonlStreams } from './src/external.js'
export { comparePartitions } from './src/partitions.js'
export { importManifestJsonl, importManifestJsonlStream } from './src/jsonl.js'
export { adjudicateCandidates, proposeIdentityCandidates } from './src/identity.js'
export { adjudicateReorganization, proposeBundleReorganization } from './src/reorganize.js'
export { comparePdfPages } from './src/pdf-pages.js'
export { compareText } from './src/text.js'
export { groupTransitions } from './src/transitions.js'
export { summarizeVersionChain } from './src/version-chain.js'
export { isPartitionedManifest }

export function compare(before, after, options) {
  if (!isRecordObject(before) || !isRecordObject(after)) {
    throw new Error('invalid manifest')
  }
  const includeUnchanged = parseCompareOptions(options)
  assertCompatiblePair(before, after)
  const beforeItems = indexFlatManifest(before)
  const afterItems = indexFlatManifest(after)
  return compareIndexedFlat(before, beforeItems, after, afterItems, includeUnchanged)
}
