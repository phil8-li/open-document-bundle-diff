// Run from a checkout with node scripts/bench-pdf.mjs. No viewer or network needed.
import { spawnSync } from 'node:child_process'
import { createPdftotextExtractor } from '../src/adapters.js'
import { compareBundles, openZipBundle } from '../src/bundle.js'
import { buildAcceptanceCorpus, scoreSentences } from '../test/acceptance-bundle-oracle.js'
import { sentences } from '../test/expected-sentences.js'
import { buildXrefPdf, makeRawZip } from '../test/oracle-helpers.js'

const pairs = buildAcceptanceCorpus().pairs.filter(({ id }) => ['pdf-01', 'pdf-07', 'pdf-10', 'pdf-13'].includes(id))
const truth = { ...sentences }
function add(id, before, after, edits) {
  pairs.push({ id, beforeBytes: buildXrefPdf([before]), afterBytes: buildXrefPdf([after]) })
  truth[id] = edits
}
const left = 'The morning ferry stops at the pier.'
const right = 'The evening train leaves at six.'
const columns = (reverse) => {
  const blocks = [`BT /F1 12 Tf 40 700 Td (${left}) Tj ET`, `BT /F1 12 Tf 325 700 Td (${right}) Tj ET`]
  return { rawStream: (reverse ? blocks.reverse() : blocks).join('\n') }
}
add('columns', columns(false), columns(true), [])
add('rotation', { text: left }, { text: left, rotate: 90 }, [])
add('wrap', { text: right }, { lines: ['The evening train', 'leaves at seven.'] }, [[right, 'The evening train leaves at seven.']])
for (const [id, changes] of Object.entries({
  weather: [['Rain starts at noon.', 'Rain starts at dusk.'], ['Winds turn east.', 'Winds turn west.'], ['Expect light fog.', 'Expect dense fog.']],
  garden: [['Plant beans in May.', 'Plant beans in June.'], ['Water twice daily.', 'Water once daily.'], ['Use dry leaves.', 'Use dry straw.']],
  travel: [['Take route six.', 'Take route eight.'], ['Meet at gate two.', 'Meet at gate four.'], ['Bring a blue bag.', 'Bring a red bag.']],
})) {
  add(id, { lines: changes.map(([a]) => a) }, { lines: changes.map(([, b]) => b) }, changes)
}

const archive = (side) => openZipBundle(makeRawZip(pairs.map((p) => ({ name: p.id + '.pdf', data: p[side] }))))
async function evaluate(pdfText) {
  const report = await compareBundles(archive('beforeBytes'), archive('afterBytes'), { pdfText })
  const edits = report.changed.map((row) => ({ id: row.beforePath.slice(0, -4), textChanges: row.details.textChanges }))
  const score = scoreSentences(edits, pairs, truth)
  const passed = report.complete && score.precision >= 0.95 && score.recall >= 0.95
  if (!passed && process.argv.includes('--check')) process.exitCode = 1
  return { passed, ...score, unread: report.unread.length }
}
const builtin = await evaluate('builtin')
const pdftotext = spawnSync('pdftotext', ['-v']).error?.code === 'ENOENT'
  ? { skipped: 'pdftotext is not installed' } : await evaluate(createPdftotextExtractor())
console.log(JSON.stringify({ pairs: pairs.length, builtin, pdftotext }, null, 2))
