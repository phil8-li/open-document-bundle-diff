// Score the page alignment prototype and the three baselines of PLAN.md.
//   node fixtures/alignment/evaluate.mjs              development corpus
//   node fixtures/alignment/evaluate.mjs --heldout    held-out corpus. Read PLAN.md first: it is scored once.
//   Options: --out file.json, --errors to print every false and missed pair of the prototype
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { pair, parseSide } from './aligner.js'

export const side = (document, key, at) => ({ document: `${document.id}-${key}`, version: '1', complete: true, language: document.languages[at], pages: document[key].map((page) => ({ ...page, content: page.text === null ? null : `text:${page.text}` })) })

const numbers = (page) => JSON.stringify([...page.facts].sort((x, y) => (x[0] < y[0] ? -1 : 1)))
const same = (a, b) => a.readable && b.readable && a.facts.size > 0 && numbers(a) === numbers(b)
const methods = {
  prototype: (l, r, d) => pair(side(d, 'left', 0), side(d, 'right', 1)).pairs.map((p) => [p.i, p.j]),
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
export const corpus = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, import.meta.url)))

export function evaluate(name, onMiss = () => {}) {
  const documents = corpus(name)
  const report = { corpus: name, documents: documents.length, methods: {} }
  for (const [method, run] of Object.entries(methods)) {
    const score = { correct: 0, false: 0, abstained: 0, documentsWithFalse: 0, byKind: {} }
    for (const d of documents) {
      const found = run(parseSide(side(d, 'left', 0)).pages, parseSide(side(d, 'right', 1)).pages, d)
      const wrong = found.filter(([i, j]) => !d.pairs.some((p) => p.left === i && p.right === j))
      score.false += wrong.length
      if (wrong.length > 0) score.documentsWithFalse += 1
      for (const [i, j] of wrong) onMiss(method, 'false', d.id, i, j)
      for (const p of d.pairs) {
        const kind = (score.byKind[p.kind] ??= { correct: 0, abstained: 0 })
        const outcome = found.some(([i, j]) => i === p.left && j === p.right) ? 'correct' : 'abstained'
        kind[outcome] += 1
        score[outcome] += 1
        if (outcome === 'abstained') onMiss(method, 'missed', d.id, p.left, p.right, p.kind)
      }
    }
    report.methods[method] = score
  }
  const { prototype: own, ...baselines } = report.methods
  const others = Object.values(baselines)
  report.keep = others.every((b) => own.correct > b.correct) && own.false <= Math.min(...others.map((b) => b.false))
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const onMiss = (method, ...rest) => method === 'prototype' && args.includes('--errors') && console.log(...rest)
  const report = evaluate(args.includes('--heldout') ? 'heldout' : 'dev', onMiss)
  console.log(JSON.stringify(report, null, 1).replace(/\n\s{4,}/g, ' '))
  if (args.includes('--out')) writeFileSync(args[args.indexOf('--out') + 1], `${JSON.stringify(report, null, 2)}\n`)
}
