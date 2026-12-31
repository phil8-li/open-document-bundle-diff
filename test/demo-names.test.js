import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { buildBundle, compact } from '../scripts/build-demo.mjs'
import { shortenNames } from '../scripts/shorten-names.mjs'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'

test('short names in the demo bundle keep what the code does', () => {
  for (const [code, gone = [], stays = []] of [
    ['const total = 1\nconst sum = { total, other: total }\n;[sum.total, sum.other, Object.keys(sum).join()].join()', ['sum'], ['other']],
    ['const pick = ({ amount, unit = amount, deep: { inner } }, ...others) => [amount, unit, inner, others.length].join()\npick({ amount: 2, deep: { inner: 3 } }, 4, 5)'],
    ['let first = 1, second = 2\n;[first, second] = [second, first]\n;({ first, second } = { first: second, second: first })\n;[first, second].join()'],
    ['const value = 7\nconst text = `value ${value} ${[value].map((entry) => `${entry + value}`)} value`\ntext', ['entry'], ['value ']],
    ["const outer = 1\nfunction shadow(outer) { { const outer = 3; if (outer) return outer }\n return outer }\n[shadow(2), outer].join() + 'outer'", ['shadow'], ["'outer'"]],
    ['const flag = true, yes = 5, no = 6\nconst chosen = flag ? yes : no\nconst nested = { a: flag ? yes : no, no }\n;[chosen, nested.a, nested.no].join()', ['chosen']],
    ['class Counter { constructor(start) { this.start = start } get start2() { return this.start * 2 } static of(start) { return new Counter(start) } add(start) { return this.start + start } }\nconst counter = Counter.of(4)\n;[counter.start2, counter.add(1)].join()', ['counter'], ['start2']],
    ['const kind = 3\nlet out = 0\nswitch (3) { case kind: { const kind = 9; out = kind; break } default: out = 1 }\nout'],
    ['let count = 0\nouter: for (const row of [[1, 2], [3]]) { for (const item of row) { if (item === 2) continue outer; count += item } }\ncount', ['item']],
    ['const pattern = /[/"]count(?<word>x)/g, count = 8 / 2 / 2\n;[pattern.source, count, "count"].join()', [], ['"count"', '(?<word>x)']],
    ['const of = (list) => list.length\nlet n = 0\nfor (const x of [1, 2]) n += x\n;[of([1]), n].join()', [], ['of']],
    ['let message = ""\ntry { throw new Error("no") } catch ({ message: found, name }) { message = found + name }\nmessage', ['found']],
    ['const list = [1, 2]\nconst all = { ...list, list, [list.length]: list[0], list2() { return list.length } }\nJSON.stringify([all, all.list2()])', [], ['list2']],
    ['typeof missing + typeof document', [], ['missing', 'document']],
    ['const a = 1, b = 2, longer = 3\n;[a, b, longer].join()', ['longer'], ['a=1']],
    ['const make = async (longName) => longName\nconst object = { async run(longName) { return longName }, get size() { return 1 }, *each(longName) { yield longName } }\n;[typeof make, object.size, [...object.each(5)].join()].join()', ['longName'], ['run', 'each']],
  ]) {
    const small = compact(code)
    const short = shortenNames(small)
    assert.equal(vm.runInNewContext(short), vm.runInNewContext(code), short)
    assert.ok(short.length <= small.length, short)
    for (const name of gone) assert.doesNotMatch(short, new RegExp(`(?<![\\w.])${name}(?![\\w'"])`), short)
    for (const name of stays) assert.ok(short.includes(name), short)
    assert.equal(shortenNames(small), short)
  }
})

test('the shortened engine gives the same reports as the source, on real files', async () => {
  const portable = vm.runInNewContext(buildBundle('src/bundle/engine.js').replace('load("src/bundle/engine.js")\n})()', 'return load("src/bundle/engine.js")\n})()'),
    { TextDecoder, TextEncoder, AbortSignal, URL, Buffer: undefined, setTimeout })
  const source = (stem, side, ext) => {
    const bytes = new Uint8Array(readFileSync(new URL(`../fixtures/real-world/files/${stem}-${side}.${ext}`, import.meta.url)))
    return ext === 'zip' ? openZipBundle(bytes) : { kind: 'files', name: 'f', unlisted: [], skipped: [], entries: [{ path: `file.${ext}`, size: bytes.length, problem: null, read: async () => bytes }] }
  }
  for (const [stem, ext] of [['rw03-textutil', 'docx'], ['rw05-strict', 'docx'], ['rw06-encrypted', 'docx'], ['rw10-col-insert', 'xlsx'], ['rw11-wide', 'xlsx'], ['rw12-chart-notes', 'xlsx'],
    ['rw14-ods', 'ods'], ['rw16-chrome-toc', 'pdf'], ['rw17-typst-cjk', 'pdf'], ['rw19-filters', 'pdf'], ['rw20-incremental', 'pdf'], ['rw22-acroform', 'pdf'], ['rw25-mixed', 'pdf'],
    ['rw27-memo', 'rtf'], ['rw28-exports', 'zip'], ['rw29-release', 'zip'], ['rw30-encodings', 'zip']]) {
    const sides = () => [source(stem, 'before', ext), source(stem, 'after', ext)]
    const report = await compareBundles(...sides())
    assert.equal(JSON.stringify(await portable.compareBundles(...sides())), JSON.stringify(report), stem)
    assert.ok(formatBundleReport(report).length > 0)
  }
})
