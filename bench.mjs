import os from 'node:os'
import { performance } from 'node:perf_hooks'
import {
  compare,
  compareAdjacent,
  comparePartitions,
  comparePdfPages,
  importManifestJsonl,
  proposeIdentityCandidates,
  summarizeVersionChain,
} from './index.js'

function measure(name, inputDesc, fn) {
  if (typeof globalThis.gc === 'function') globalThis.gc()
  const memBefore = process.memoryUsage()
  const t0 = performance.now()
  const out = fn()
  const wallMs = performance.now() - t0
  const memAfter = process.memoryUsage()
  const heapDeltaMb = (memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024)
  const rssMb = memAfter.rss / (1024 * 1024)
  // Keep reference to prevent dead-code elimination
  if (!out) throw new Error(`benchmark ${name} produced empty result`)
  return {
    name,
    inputDesc,
    wallMs: wallMs.toFixed(2),
    heapDeltaMb: `${heapDeltaMb >= 0 ? '+' : ''}${heapDeltaMb.toFixed(2)} MB`,
    rssMb: `${rssMb.toFixed(1)} MB`,
  }
}

// 1. compare: 10,000 items (10% changed)
const flatBefore = {
  scope: 'bench',
  bundle: 'flat',
  version: '1',
  complete: true,
  items: Array.from({ length: 10000 }, (_, i) => ({
    id: `item-${String(i).padStart(5, '0')}`,
    label: `Doc-${i}.pdf`,
    content: `sha-v1-${i}`,
  })),
}
const flatAfter = {
  scope: 'bench',
  bundle: 'flat',
  version: '2',
  complete: true,
  items: flatBefore.items.map((it, i) =>
    i % 10 === 0 ? { ...it, label: `Doc-${i}-v2.pdf`, content: `sha-v2-${i}` } : it,
  ),
}

// 2. comparePartitions: 10,000 items across 20 partitions
const makePartitioned = (nItems, nParts, version, removed) => {
  const buckets = Array.from({ length: nParts }, (_, p) => ({
    id: `part-${String(p).padStart(5, '0')}`,
    complete: true,
    items: [],
  }))
  if (!removed) {
    for (let i = 0; i < nItems; i += 1) {
      buckets[i % nParts].items.push({
        id: `item-${String(i).padStart(5, '0')}`,
        label: `Doc-${i}.pdf`,
        content: `sha-v${version}-${i}`,
      })
    }
  }
  return {
    scope: 'bench',
    bundle: 'part',
    version: String(version),
    complete: true,
    partitions: buckets,
  }
}

const part20Before = makePartitioned(10000, 20, 1, false)
const part20After = makePartitioned(10000, 20, 2, false)

// 3. comparePartitions (partition-heavy): 10,000 one-item partitions, all removed
const part10kBefore = makePartitioned(10000, 10000, 1, false)
const part10kAfter = makePartitioned(10000, 10000, 2, true)

// 4. importManifestJsonl: 10,000 shuffled rows, 10 pages
const PAGES = 10
const counts = new Array(PAGES).fill(0)
const itemRows = flatBefore.items.map((it, idx) => {
  const pageIndex = idx % PAGES
  counts[pageIndex] += 1
  return {
    type: 'item',
    revision: 'rev-1',
    pageIndex,
    id: it.id,
    label: it.label,
    content: it.content,
  }
})
const pageRows = Array.from({ length: PAGES }, (_, p) => ({
  type: 'page',
  revision: 'rev-1',
  pageIndex: p,
  itemCount: counts[p],
  complete: true,
}))
// Deterministic reversal/interleaving for shuffled input
const bodyRows = [...pageRows, ...itemRows].reverse()
const jsonlText =
  [
    {
      type: 'header',
      scope: 'bench',
      bundle: 'flat',
      version: '1',
      revision: 'rev-1',
      parentRevision: null,
      expectedPages: PAGES,
    },
    ...bodyRows,
    {
      type: 'end',
      revision: 'rev-1',
      complete: true,
      totalPages: PAGES,
      totalItems: flatBefore.items.length,
    },
  ]
    .map((r) => JSON.stringify(r))
    .join('\n') + '\n'
const jsonlBytes = Buffer.byteLength(jsonlText, 'utf8')

// 5. summarizeVersionChain: 5 versions x 2,000 items (10,000 observations)
const flatChain = Array.from({ length: 5 }, (_, v) => ({
  scope: 'bench',
  bundle: 'chain',
  version: String(v + 1),
  complete: v !== 2,
  items:
    v === 2
      ? []
      : Array.from({ length: 2000 }, (_, i) => ({
          id: `item-${String(i).padStart(4, '0')}`,
          label: `Doc-${i}.pdf`,
          content: `sha-v${v === 4 && i % 5 === 0 ? 4 : 1}-${i}`,
        })),
}))

// 6. compareAdjacent: the flat pair above with declared lineage
const adjacentBefore = { ...flatBefore, revision: 'r1', parentRevision: null }
const adjacentAfter = { ...flatAfter, revision: 'r2', parentRevision: 'r1' }

// 7. comparePdfPages: 2,000 pages, 10% blank, one page inserted at the front
const pageSet = (version, keys) => ({
  document: 'bench', version, complete: true, pages: keys.map((content, index) => ({ index, content })),
})
const pageKeys = Array.from({ length: 2000 }, (_, i) => (i % 10 === 0 ? 'blank' : `page-${i}`))
const pagesBefore = pageSet('1', pageKeys)
const pagesAfter = pageSet('2', ['cover', ...pageKeys])

// 8. proposeIdentityCandidates: every item has a new ID
const reissued = { ...flatBefore, version: '2', items: flatBefore.items.map((it) => ({ ...it, id: `new-${it.id}` })) }

// Warm up V8 slightly before measuring
compare(flatBefore, flatAfter)
comparePartitions(part20Before, part20After)
comparePartitions(part10kBefore, part10kAfter)
importManifestJsonl(jsonlText)
summarizeVersionChain(flatChain)
summarizeVersionChain([part10kBefore, part10kAfter])
compareAdjacent(adjacentBefore, adjacentAfter)
comparePdfPages(pagesBefore, pagesAfter)
proposeIdentityCandidates(flatBefore, reissued)

const results = [
  measure('compare', '10,000 items (10% changed)', () => compare(flatBefore, flatAfter)),
  measure('comparePartitions', '10,000 items across 20 partitions', () =>
    comparePartitions(part20Before, part20After),
  ),
  measure('comparePartitions (partition-heavy)', '10,000 one-item partitions (all removed)', () =>
    comparePartitions(part10kBefore, part10kAfter),
  ),
  measure(
    'importManifestJsonl',
    `10,000 shuffled rows, 10 pages (~${(jsonlBytes / (1024 * 1024)).toFixed(2)} MB UTF-8)`,
    () => importManifestJsonl(jsonlText),
  ),
  measure('summarizeVersionChain', '5 versions x 2,000 items (10,000 observations)', () =>
    summarizeVersionChain(flatChain),
  ),
  measure(
    'summarizeVersionChain (partition-heavy)',
    '2 versions x 10,000 one-item partitions (all removed)',
    () => summarizeVersionChain([part10kBefore, part10kAfter]),
  ),
  measure('compareAdjacent', '10,000 items (10% changed), with transitions', () =>
    compareAdjacent(adjacentBefore, adjacentAfter),
  ),
  measure('comparePdfPages', '2,000 pages, 200 of them blank, one inserted', () =>
    comparePdfPages(pagesBefore, pagesAfter),
  ),
  measure('proposeIdentityCandidates', '10,000 items, every ID replaced', () =>
    proposeIdentityCandidates(flatBefore, reissued),
  ),
]

console.log(
  `Environment: ${process.platform} ${process.arch}, ${os.cpus()[0]?.model ?? 'unknown CPU'} (${os.cpus().length} CPUs), Node.js ${process.version}`,
)
console.log('')
console.log('| Operation | Input size | Wall time | Heap delta | RSS |')
console.log('| --- | --- | ---: | ---: | ---: |')
for (const r of results) {
  console.log(`| \`${r.name}\` | ${r.inputDesc} | ${r.wallMs} ms | ${r.heapDeltaMb} | ${r.rssMb} |`)
}
