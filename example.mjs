import {
  compare,
  comparePartitions,
  importManifestJsonl,
  summarizeVersionChain,
} from './index.js'

// 1. Flat manifest diff (BD-01..BD-04)
const before = {
  scope: 'demo',
  bundle: 'release',
  version: '1',
  complete: true,
  items: [{ id: 'manual', label: 'Manual.pdf', content: 'revision-a' }],
}
console.log(
  'compare:',
  compare(before, { ...before, version: '2', complete: false, items: [] }),
)

// 2. Partition-aware diff (BD-05)
const partBefore = {
  scope: 'demo',
  bundle: 'release',
  version: '1',
  complete: true,
  partitions: [
    { id: 'folder-a', complete: true, items: [{ id: 'doc-a', label: 'A.pdf', content: 'r1' }] },
    { id: 'folder-b', complete: true, sealed: true, items: [{ id: 'doc-b', label: 'B.pdf', content: 'r1' }] },
  ],
}
const partAfter = {
  scope: 'demo',
  bundle: 'release',
  version: '2',
  complete: true,
  partitions: [
    { id: 'folder-a', complete: false, items: [] },
    { id: 'folder-b', complete: true, sealed: true, items: [] },
  ],
}
console.log('comparePartitions:', comparePartitions(partBefore, partAfter))

// 3. Deterministic JSONL manifest import (BD-06)
const jsonl = [
  { type: 'header', scope: 'demo', bundle: 'release', version: '3', revision: 'rev-3', parentRevision: 'rev-2', expectedPages: 1 },
  { type: 'page', revision: 'rev-3', pageIndex: 0, itemCount: 1, complete: true },
  { type: 'item', revision: 'rev-3', pageIndex: 0, id: 'manual', label: 'Manual.pdf', content: 'revision-a' },
  { type: 'end', revision: 'rev-3', complete: true, totalPages: 1, totalItems: 1 },
]
  .map((row) => JSON.stringify(row))
  .join('\n') + '\n'
const v3 = importManifestJsonl(jsonl)
console.log('importManifestJsonl:', v3)

// 4. Version chain timeline summary (BD-07): complete -> incomplete -> complete is access recovery, not delete+recreate
const chain = summarizeVersionChain([
  { ...before, revision: 'rev-1', parentRevision: null },
  { ...before, version: '2', revision: 'rev-2', parentRevision: 'rev-1', complete: false, items: [] },
  v3,
])
console.log('summarizeVersionChain:', JSON.stringify(chain.items, null, 2))
