import {
  adjudicateCandidates,
  compare,
  compareAdjacent,
  comparePartitions,
  comparePdfPages,
  compareText,
  importManifestJsonl,
  proposeIdentityCandidates,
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

// 5. One revision step, one entry per file (BD-08)
const step = compareAdjacent(
  { ...before, revision: 'rev-1', parentRevision: null },
  {
    ...before,
    version: '2',
    revision: 'rev-2',
    parentRevision: 'rev-1',
    items: [{ id: 'manual', label: 'Manual 2.pdf', content: 'revision-b' }],
  },
)
console.log('compareAdjacent raw rows:', step.changes)
console.log('compareAdjacent transitions:', step.transitions)

// 6. PDF pages: an inserted page and new OCR text stay separate (BD-10)
const scan = { content: 'scan-key', extractor: 'ocr 1.0', text: 'Dear farnilies' }
console.log(
  'comparePdfPages:',
  comparePdfPages(
    { document: 'handbook', version: '1', complete: true, pages: [{ index: 0, ...scan }] },
    {
      document: 'handbook',
      version: '2',
      complete: true,
      pages: [
        { index: 0, content: 'cover-key' },
        { index: 1, ...scan, extractor: 'ocr 2.0', text: 'Dear families' },
      ],
    },
  ),
)

// 7. Pages whose printed numbers moved, and the words that changed on one of them (BD-16, BD-17)
const notes = ['Opening hours and holidays', 'Buses leave from the north gate', 'Lunch is served in the hall', 'Lost items are kept in the office']
const reportOf = (version, topics) => ({
  document: 'report',
  version,
  complete: true,
  pages: topics.map((topic, index) => {
    const text = `${topic}\nPage ${index + 1} of ${topics.length}`
    return { index, content: `key of ${text}`, text }
  }),
})
const first = reportOf('1', notes)
const second = reportOf('2', ['Welcome to the school', ...notes.map((topic) => topic.replace('hall', 'gym'))])
for (const change of comparePdfPages(first, second, { matchEdited: true }).contentChanges) {
  if (change.kind !== 'replaced') continue
  const { hunks } = compareText(first.pages[change.beforeIndex].text, second.pages[change.afterIndex].text)
  console.log('matchEdited:', change, 'compareText:', JSON.stringify(hunks))
}

// 8. Suggested matches when IDs were lost, decided by a person (BD-12)
const proposal = proposeIdentityCandidates(before, {
  ...before,
  version: '2',
  items: [{ id: 'doc-7', label: 'Manual (final).pdf', content: 'revision-a' }],
})
console.log('proposeIdentityCandidates:', JSON.stringify(proposal.candidates, null, 2))
console.log(
  'adjudicateCandidates:',
  adjudicateCandidates(proposal, [
    { candidateId: proposal.candidates[0].candidateId, decision: 'accept', decidedBy: 'Dana' },
  ]).accepted,
)
