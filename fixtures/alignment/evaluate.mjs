// Score the page alignment prototype and the three baselines of PLAN.md.
//   node fixtures/alignment/evaluate.mjs              development corpus
//   node fixtures/alignment/evaluate.mjs --heldout    held-out corpus. Read PLAN.md first: it is scored once.
//   Options: --out file.json, --errors to print every false pair of the prototype
import { readFileSync, writeFileSync } from 'node:fs'
import { propose as P, parseSide } from '../../src/page-alignment.js'

const args = process.argv.slice(2)
const name = args.includes('--heldout') ? 'heldout' : 'dev'
const documents = JSON.parse(readFileSync(new URL(`${name}.json`, import.meta.url)))
const side = (document, key, at) => ({ document: `${document.id}-${key}`, version: '1', complete: true, language: document.languages[at], pages: document[key].map((page) => ({ ...page, content: page.text === null ? null : `text:${page.text}` })) })

const numbers = (page) => JSON.stringify([...page.facts].sort((x, y) => (x[0] < y[0] ? -1 : 1)))
const same = (a, b) => a.readable && b.readable && a.facts.size > 0 && numbers(a) === numbers(b)
const methods = {
  prototype: (l, r, d) => P(side(d, 'left', 0), side(d, 'right', 1)).pairs.map((p) => [p.i, p.j]),
  position: (l, r) => l.flatMap((page, i) => (r[i] && same(page, r[i]) ? [[i, i]] : [])),
  inOrder: (l, r) => {
    const pairs = []
    let next = 0
    l.forEach((page, i) => {
      const j = r.findIndex((other, at) => at >= next && same(page, other))
      if (j === -1) return
      pairs.push([i, j])
      next = j + 1
    })
    return pairs
  },
  uniqueNumbers: (l, r) => l.flatMap((page, i) => {
    const matches = r.flatMap((other, j) => (same(page, other) ? [j] : []))
    return matches.length === 1 && l.filter((other) => same(other, r[matches[0]])).length === 1 ? [[i, matches[0]]] : []
  }),
}
const report = { corpus: name, documents: documents.length, methods: {} }
for (const [method, run] of Object.entries(methods)) {
  const score = { correct: 0, false: 0, abstained: 0, documentsWithFalse: 0, byKind: {} }
  for (const d of documents) {
    const [l, r] = [parseSide(side(d, 'left', 0)).pages, parseSide(side(d, 'right', 1)).pages]
    const found = run(l, r, d)
    const isRight = ([i, j]) => d.pairs.some((p) => p.left === i && p.right === j)
    const wrong = found.filter((pair) => !isRight(pair))
    score.false += wrong.length
    if (wrong.length) score.documentsWithFalse += 1
    if (method === 'prototype' && args.includes('--errors')) for (const pair of wrong) console.log('FALSE', d.id, pair, 'right pairs', d.pairs.filter((p) => p.left === pair[0] || p.right === pair[1]).map((p) => `${p.left}-${p.right} ${p.kind}`).join(', '))
    for (const p of d.pairs) {
      const kind = (score.byKind[p.kind] ??= { correct: 0, abstained: 0 })
      const hit = found.some(([i, j]) => i === p.left && j === p.right)
      kind[hit ? 'correct' : 'abstained'] += 1
      score[hit ? 'correct' : 'abstained'] += 1
      if (!hit && method === 'prototype' && args.includes('--errors') && p.kind !== 'repeated') console.log('missed', d.id, p.left, p.right, p.kind)
    }
  }
  report.methods[method] = score
}
const { prototype: own, ...baselines } = report.methods
report.keep = Object.values(baselines).every((b) => own.correct > b.correct) && own.false <= Math.min(...Object.values(baselines).map((b) => b.false))
console.log(JSON.stringify(report, null, 1).replace(/\n\s{4,}/g, ' '))
if (args.includes('--out')) writeFileSync(args[args.indexOf('--out') + 1], `${JSON.stringify(report, null, 2)}\n`)
