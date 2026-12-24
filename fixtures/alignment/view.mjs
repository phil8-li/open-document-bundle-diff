// Print the candidate view of one corpus document: node fixtures/alignment/view.mjs doc-1000 [--heldout]
import { proposePageAlignment } from './aligner.js'
import { corpus, side } from './evaluate.mjs'

const REASONS = {
  unreadable: 'could not be read', ambiguous: 'fits more than one page', tooLittleEvidence: 'too few numbers to tell', noMatch: 'no page with these numbers',
}
const list = (values) => (values.length > 8 ? `${values.slice(0, 8).join(', ')} and ${values.length - 8} more` : values.join(', ') || 'none')
const page = (index) => `page ${index + 1}`

const id = process.argv[2]
const document = corpus(process.argv.includes('--heldout') ? 'heldout' : 'dev').find((d) => d.id === id)
if (!document) {
  console.error('usage: node fixtures/alignment/view.mjs <document id> [--heldout]')
  process.exit(2)
}
const proposal = proposePageAlignment(side(document, 'left', 0), side(document, 'right', 1))
console.log(`${id}, ${document.languages.join(' and ')}. Suggestions only: a person decides every pair.${proposal.complete ? '' : ' At least one page could not be read, so a missing page proves nothing.'}\n`)
for (const c of proposal.candidates) {
  const [numbers, tables] = c.evidence
  const same = tables.left && tables.right && JSON.stringify(tables.left) === JSON.stringify(tables.right)
  console.log(`${page(c.leftIndex)} -> ${page(c.rightIndex)}${c.relation === 'split' ? ' (one page over several)' : ''}`)
  console.log(`  shared numbers: ${list(numbers.shared)}; only left ${numbers.onlyLeft}, only right ${numbers.onlyRight}; tables ${same ? 'the same size' : 'differ'}${c.evidence.length > 3 ? '; both neighbors match' : ''}`)
}
for (const group of proposal.ambiguous) {
  console.log(`no suggestion: left ${group.leftIndexes.map(page).join(', ')} and right ${group.rightIndexes.map(page).join(', ')} hold the same numbers`)
}
for (const key of ['left', 'right']) for (const { index, reason } of proposal.unmatched[key]) if (reason !== 'ambiguous') console.log(`${key} ${page(index)}: ${REASONS[reason]}`)
