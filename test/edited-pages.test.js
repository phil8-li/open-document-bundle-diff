import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePdfPages } from '../index.js'
import { countDeterministicOps } from './perf-harness.js'

/** Pages from their text. A page keeps its content key only when its whole text is the same. `null` is an unread page. */
const set = (version, texts, extra) => ({
  document: 'd', version, complete: true,
  pages: texts.map((text, index) => (text !== null && typeof text === 'object' ? { index, ...text } : { index, content: text === null ? null : `key:${text}`, text })), ...extra,
})
const diff = (a, b, options = { matchEdited: true }, extraA, extraB) => comparePdfPages(set('1', a, extraA), set('2', b, extraB), options)
const rows = (result) => result.contentChanges.map((row) => [row.kind, row.beforeIndex, row.afterIndex, row.ambiguous])
const pairs = (result) => result.contentChanges.filter((row) => row.basis === 'similarText')
const brief = (result) => pairs(result).map((row) => [row.beforeIndex, row.afterIndex, row.ambiguous, row.numberingOnly])
const sure = (result) => result.contentChanges.filter((row) => row.kind === 'replaced' && !row.ambiguous)

const WORDS = 'anchor board cable drain engine frame gutter hinge insulation joint kitchen ladder mortar nail outlet panel quarry roof socket timber upright valve window yard zinc'.split(' ')
/** Different sentences for every number, with the plain words that every page shares. */
const body = (n) => Array.from({ length: 6 }, (_, i) => `The ${WORDS[(n * 7 + i * 3) % 25]} of the ${WORDS[(n * 11 + i * 5 + 1) % 25]} is kept in store ${String.fromCharCode(97 + (n % 26))}${WORDS[(n + i) % 25]} for the ${WORDS[(n * 3 + i) % 25]}.`)
const numbers = (n) => Array.from({ length: n }, (_, i) => i)
/** `at` puts the running line first, second or last, as text extractors do. */
const page = (n, line, at = 'last') => {
  const lines = body(n)
  lines.splice({ first: 0, second: 1, last: lines.length }[at], 0, line)
  return lines.join('\n')
}

test('BD-16: every page of a report whose printed page numbers moved is paired, and nothing but the numbering changed', () => {
  for (const at of ['first', 'second', 'last']) {
    for (const [name, line] of [['n of m', (n, all) => `Page ${n} of ${all}`], ['n/m', (n, all) => `${n}/${all}`], ['bare', (n) => `${n}`], ['with a year', (n, all) => `Harbor report 2026 | ${n} of ${all}`], ['another script', (n, all) => `第${n}页，共${all}页`], ['leading zero', (n) => `- ${String(n).padStart(3, '0')} -`]]) {
      const before = numbers(20).map((n) => page(n, line(n + 1, 20), at))
      const after = ['Harbor report\nCover', ...numbers(20).map((n) => page(n, line(n + 2, 21), at))]
      const result = diff(before, after)
      assert.deepEqual(rows(result)[0], ['inserted', null, 0, false], name)
      assert.deepEqual(brief(result), numbers(20).map((n) => [n, n + 1, false, true]), name)
      assert.ok(pairs(result).every((row) => row.kind === 'replaced' && row.similarity > 0.9 && row.similarity < 1), name)
      assert.deepEqual(result.alignment, [])
    }
  }
})

test('BD-16: without the option the result is the one of 0.4.0', () => {
  const [a, b] = [numbers(20).map((n) => page(n, `Page ${n + 1} of 20`)), ['Cover', ...numbers(20).map((n) => page(n, `Page ${n + 2} of 21`))]]
  for (const options of [undefined, {}, { matchEdited: false }, { matchEdited: undefined }]) {
    const result = comparePdfPages(set('1', a), set('2', b), options)
    assert.deepEqual([result.alignment.length, result.contentChanges.filter((row) => row.kind === 'removed').length, result.contentChanges.filter((row) => row.kind === 'inserted').length], [0, 20, 21])
    assert.deepEqual(result, comparePdfPages(set('1', a), set('2', b)))
  }
  for (const options of [null, 5, [], { matchEdited: 'yes' }, { typo: true }]) assert.throws(() => diff(a, b, options), { message: 'invalid options' })
})

test('BD-16: a removed page moves the numbers back, and a page in front of the change only changes the count', () => {
  const before = numbers(12).map((n) => page(n, `Page ${n + 1} of 12`, 'second'))
  const after = [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11].map((n, i) => page(n, `Page ${i + 1} of 11`, 'second'))
  const result = diff(before, after)
  assert.deepEqual(result.contentChanges.filter((row) => row.kind !== 'replaced'), [{ kind: 'removed', beforeIndex: 3, afterIndex: null, ambiguous: false }])
  assert.deepEqual(brief(result), [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11].map((n, i) => [n, i, false, true]))
  // `Page 11 of 12` becomes `Page 12 of 13`: a word diff would pair the two 12s.
  const more = diff(before, [...numbers(5).map((n) => page(n, `Page ${n + 1} of 13`, 'second')), page(99, 'Page 6 of 13', 'second'), ...numbers(7).map((n) => page(n + 5, `Page ${n + 7} of 13`, 'second'))])
  assert.deepEqual(brief(more).at(-2), [10, 11, false, true])
  assert.ok(brief(more).every((row) => row[3]))
})

test('BD-16: one edited word next to an inserted page is an edited page, and never only numbering', () => {
  const anchors = (n) => `The wall has ${n} anchors`
  const line = (n) => `Page ${n} of `
  const build = (count, text, cover) => [...cover, ...numbers(10).map((n) => page(n, line(n + 1 + cover.length) + count, 'second') + (n === 3 ? `\n${text}` : ''))]
  const before = build(10, anchors(4), [])
  // The page moved by one, and so did the number of anchors. That is an edit.
  const after = diff(before, build(11, anchors(5), ['Cover']))
  assert.deepEqual(brief(after), numbers(10).map((n) => [n, n + 1, false, n !== 3]))
  // Also when a table shows a number on every page, or a cell is equal to the page number.
  for (const [name, one, two] of [
    ['a row on every page', (n) => `Amount ${(n * 7) % 5}`, (n) => `Amount ${((n * 7) % 5) + (n === 6 ? 1 : 0)}`],
    ['a bare cell', (n) => `Weight\n${n === 6 ? 7 : 40 + n * n}`, (n) => `Weight\n${n === 6 ? 8 : 40 + n * n}`],
  ]) {
    const foot = (n) => (name === 'a bare cell' ? `${n}` : `Page ${n}`)
    const [left, right] = [numbers(10).map((n) => `${page(n, one(n))}\n${foot(n + 1)}`), ['Cover', ...numbers(10).map((n) => `${page(n, two(n))}\n${foot(n + 2)}`)]]
    assert.deepEqual(brief(diff(left, right)), numbers(10).map((n) => [n, n + 1, false, n !== 6]), name)
  }
  // Only the edited page is unmatched here.
  const plain = numbers(6).map((n) => body(n).join('\n'))
  const edited = [...plain.slice(0, 2), 'A new page about boats', plain[2].replace('kept', 'sold'), ...plain.slice(3)]
  assert.deepEqual(rows(diff(plain, edited)), [['inserted', null, 2, false], ['replaced', 2, 3, false]])
  assert.deepEqual(brief(diff(plain, edited)), [[2, 3, false, false]])
})

test('BD-16: numbering is only claimed for a line that runs through the document and counts its pages', () => {
  const report = (count, first, title, more = () => '') => numbers(count).map((n) => `${page(n, `${title} | ${n + first}`, 'first')}${more(n)}`)
  const flags = (a, b) => [...new Set(brief(diff(a, b)).map((row) => row[3]))]
  assert.deepEqual(flags(report(8, 1, 'Annual report 2026'), ['Cover', ...report(8, 2, 'Annual report 2026')]), [true])
  // The year moved by one, like the page.
  assert.deepEqual(flags(report(8, 1, 'Annual report 2026'), ['Cover', ...report(8, 2, 'Annual report 2027')]), [false])
  // The page numbers moved by two, but the pages by one.
  assert.deepEqual(flags(report(8, 1, 'Report'), ['Cover', ...report(8, 3, 'Report')]), [false])
  // A line that changed its place, its words or its spelling along with the number.
  assert.deepEqual(flags(report(8, 1, 'Report'), ['Cover', ...report(8, 2, 'Final report')]), [false])
  // Yes and No stand on every page, but their order is content.
  const swap = diff(report(8, 1, 'Report', () => '\nYes\nto the first\nNo\nto the second'), ['Cover', ...report(8, 2, 'Report', (n) => (n === 4 ? '\nNo\nto the first\nYes\nto the second' : '\nYes\nto the first\nNo\nto the second'))])
  assert.deepEqual(brief(swap).filter((row) => !row[3]).map((row) => row[0]), [4])
  // The words are all the same, but the key is not: something else on the page changed, such as a picture.
  const picture = diff(['a', 'b'].map((key) => ({ content: key, text: body(1).join('\n') + key })), ['x', { content: 'c', text: `${body(1).join('\n')}a` }, 'b'].map((entry) => (typeof entry === 'string' ? { content: entry, text: entry === 'b' ? `${body(1).join('\n')}b` : 'new' } : entry)))
  assert.deepEqual(pairs(picture).map((row) => [row.beforeIndex, row.afterIndex, row.similarity, row.numberingOnly]), [[0, 1, 1, false]])
})

test('BD-16: roman front matter, unnumbered covers, and documents of one or two pages claim no more than they prove', () => {
  const roman = ['i', 'ii', 'iii', 'iv', 'v']
  const text = (front, from, total) => [...numbers(4).map((n) => page(n, roman[n + front])), ...numbers(10).map((n) => page(n + 10, `Page ${n + 1} of ${total}`)).slice(from)]
  // A page is added to the front matter. The body starts at 1 again, so only the roman pages changed.
  const front = diff(text(0, 0, 10), ['Preface\ni', ...text(1, 0, 10)])
  assert.deepEqual(brief(front), numbers(4).map((n) => [n, n + 1, false, false]))
  assert.equal(front.alignment.length, 10)
  // The body follows on, and its total is the last printed number, not the number of pages.
  const follow = (n, total) => [...numbers(3).map((i) => page(i, roman[i])), ...numbers(10).flatMap((i) => (i === 4 && n ? [page(50, 'Page 5 of 11'), page(14, 'Page 6 of 11')] : [page(i + 10, `Page ${i + 1 + (i > 4 ? n : 0)} of ${total}`)]))]
  const middle = diff(follow(0, 10), follow(1, 11))
  assert.deepEqual(brief(middle), numbers(10).map((n) => [n + 3, n + 3 + (n > 3 ? 1 : 0), false, true]))
  for (const count of [1, 2]) {
    const small = diff(numbers(count).map((n) => page(n, `Page ${n + 1} of ${count}`)), ['Cover', ...numbers(count).map((n) => page(n, `Page ${n + 2} of ${count + 1}`))])
    assert.deepEqual(brief(small), numbers(count).map((n) => [n, n + 1, false, false]))
  }
})

test('BD-16: pages that only look alike give no sure pair', () => {
  const form = (name, n) => `Permission form\nI allow my child to join the trip to the harbor museum.\nName: ${name}\nDate:\nSignature:\nForm ${n}`
  // The same form for other people. Which old page became which new page is not known.
  const people = diff(['Ann', 'Bo', 'Cy'].map((name, n) => form(name, n + 1)), ['Di', 'Ed', 'Flo', 'Gus'].map((name, n) => form(name, n + 1)))
  assert.deepEqual(sure(people), [])
  // Equal copies, of which one is gone, and all numbers changed.
  const copies = diff(['x1', 'x2', 'x3', 'x4'].map((key) => ({ content: key, text: form('', 1) })), ['y1', 'y2', 'y3'].map((key) => ({ content: key, text: form('', 1) })))
  assert.deepEqual([sure(copies), pairs(copies).length, copies.contentChanges.length], [[], 3, 4])
  // A form for each person, where only the numbering moved, is told apart by the name.
  const same = diff(['Ann', 'Bo', 'Cy', 'Di'].map((name, n) => form(name, n + 1)), [form('Zoe', 1), ...['Ann', 'Bo', 'Cy', 'Di'].map((name, n) => form(name, n + 2))])
  assert.deepEqual(brief(same), numbers(4).map((n) => [n, n + 1, false, true]))
  // Pages that share a header and nothing else.
  const header = 'Riverside School District\nFamily handbook, spring edition\nQuestions? Call the front office'
  const shared = diff([`${header}\nCover`, `${header}\nBuses leave at three from the north gate`], [`${header}\nCover`, `${header}\nBring your own lunch on Fridays`, `${header}\nThe pool stays closed in winter`])
  assert.deepEqual([sure(shared), pairs(shared)], [[], []])
  // Two pages that differ in one word. A new page with the words of the first may still come from the second.
  const others = [7, 11, 16].map((n) => body(n).join('\n'))
  const near = diff([body(1).join('\n'), `${body(1).join('\n')} continued`, ...others], [`${body(1).join('\n')} !`, ...others])
  assert.deepEqual(brief(near), [[0, 0, true, false]])
  // A page without text between pages that fit each other: its place is not sure either.
  const scan = diff([{ content: 'a' }, { content: 'x1', text: 'Form' }, { content: 'x2', text: 'Form' }], [{ content: 'b' }, { content: 'y1', text: 'Form' }, { content: 'y2', text: 'Form' }])
  assert.deepEqual(rows(scan), [['replaced', 0, 0, true], ['replaced', 1, 1, true], ['replaced', 2, 2, true]])
  // The same position alone is not a sure pair either, once the words disagree.
  const other = diff(['Cover', body(1).join('\n'), 'End'], ['Cover', body(20).join('\n').replaceAll('store', 'yard'), 'End'])
  assert.deepEqual(other.contentChanges, [{ kind: 'replaced', beforeIndex: 1, afterIndex: 1, ambiguous: true, basis: 'samePosition' }])
  // Without text there is nothing to compare, so the rule of 0.4.0 holds.
  const scans = diff([{ content: 'a' }, { content: 'b', text: null }], [{ content: 'a' }, { content: 'c', text: 'Words' }])
  assert.deepEqual(scans.contentChanges, [{ kind: 'replaced', beforeIndex: 1, afterIndex: 1, ambiguous: false, basis: 'samePosition' }])
})

test('BD-16: blank pages, pages without text and unread pages are never paired by text', () => {
  const foot = (n, all) => `Page ${n} of ${all}`
  const before = [page(1, foot(1, 6)), foot(2, 6), page(2, foot(3, 6)), foot(4, 6), page(3, foot(5, 6)), page(4, foot(6, 6))]
  const after = ['Cover', page(1, foot(2, 7)), foot(3, 7), page(2, foot(4, 7)), foot(5, 7), page(3, foot(6, 7)), page(4, foot(7, 7))]
  // Pages that hold nothing but a page number fit each other, so their pairs are open.
  assert.deepEqual(brief(diff(before, after)), [[0, 1, false, true], [1, 2, true, true], [2, 3, false, true], [3, 4, true, true], [4, 5, false, true], [5, 6, false, true]])
  // Also when there is only one of them, because nothing on it says which page it is.
  assert.deepEqual(brief(diff(before.toSpliced(3, 1), after.toSpliced(4, 1)))[1], [1, 2, true, false])
  for (const text of ['', ' \n ', '- * -', null]) {
    const result = diff([{ content: 'a', text }, 'x'], [{ content: 'b', text }, 'new', 'x'])
    assert.deepEqual([pairs(result), rows(result)], [[], [['removed', 0, null, false], ['inserted', null, 0, false], ['inserted', null, 1, false]]], `${text}`)
  }
  // A page that could not be read may be the one that is missing.
  const unread = diff([body(1).join('\n'), body(2).join('\n')], [null, `${body(1).join('\n')} again`])
  assert.deepEqual(rows(unread), [['replaced', 0, 1, true], ['unknownAfter', 1, null, false]])
  assert.deepEqual(unread.unreadablePages, { before: [], after: [0] })
  const partial = comparePdfPages(set('1', [body(1).join('\n')]), { document: 'd', version: '2', complete: false, pages: [{ index: 4, content: 'k', text: `${body(1).join('\n')} again` }] }, { matchEdited: true })
  assert.deepEqual(rows(partial), [['replaced', 0, 4, true]])
})

test('BD-16: pairs keep page order, use each page once, and leave a page that moved and was edited unpaired', () => {
  const [a, b, c] = [1, 5, 9].map((n) => body(n).join('\n'))
  const swapped = diff([a, b], [`${b} more`, `${a} more`])
  assert.deepEqual(brief(swapped).length, 1)
  const [pair] = pairs(swapped)
  assert.equal(pair.afterIndex, 1 - pair.beforeIndex)
  assert.deepEqual(rows(swapped).map(([kind]) => kind).sort(), ['inserted', 'removed', 'replaced'])
  // Swapped around a page that stayed. The same position would be the wrong page.
  const around = diff([a, 'middle', b], [`${b} more`, 'middle', `${a} more`])
  assert.deepEqual([around.alignment.length, rows(around)], [1, [['removed', 0, null, true], ['inserted', null, 0, true], ['removed', 2, null, true], ['inserted', null, 2, true]]])
  // A page that moved without an edit keeps its own row, and does not disturb its neighbors.
  const moved = diff([a, 'Rules', 'Map', b, c], ['Rules', 'Map', `${b} more`, a, `${c} more`])
  assert.deepEqual([brief(moved), moved.layoutChanges.map((row) => [row.kind, row.beforeIndex, row.afterIndex])], [[[3, 2, false, false], [4, 4, false, false]], [['moved', 0, 3]]])
  // The better fit wins, also when two weaker ones would add up to more.
  const half = (x, y, n) => [...body(x).slice(0, n), ...body(y).slice(n)].join('\n')
  const greedy = diff([a, b], [half(1, 5, 1), `${a} more`, 'x'])
  assert.deepEqual(brief(greedy).map(([i, j]) => [i, j]), [[0, 1]])
})

/** The same pages with keys of their own, as after an export that rewrote every page. */
const rewritten = (texts, name) => texts.map((text, n) => (text === null ? null : { content: `${name}${n}`, text }))

test('BD-16 regression: a page that holds only running lines is no evidence, and never keeps edited pages apart', () => {
  const header = 'Confidential Header'
  const [one, two] = ['Unique bridge alpha beta gamma delta epsilon', 'Unique tunnel lambda mu nu xi omicron']
  const edited = (text) => text.replace(/\w+$/, 'updated')
  // The page with the header alone went from the front to the end, or it is another one. Nothing on it says which.
  const around = [[header, `${header}\n${one}`, `${header}\n${two}`], [`${header}\n${edited(one)}`, `${header}\n${edited(two)}`, header]]
  const moved = diff(rewritten(around[0], 'x'), rewritten(around[1], 'y'))
  assert.deepEqual(brief(moved), [[1, 0, false, false], [2, 1, false, false]])
  // A key can match it, and still says nothing about the pages around it.
  const known = diff(...around)
  assert.deepEqual([known.alignment, rows(known)], [[{ beforeIndex: 0, afterIndex: 2, ambiguous: false }], [['replaced', 1, 0, false], ['replaced', 2, 1, false]]])
  assert.deepEqual(rows(moved).filter(([kind]) => kind !== 'replaced'), [['removed', 0, null, true], ['inserted', null, 2, true]])
  const fewer = diff([header, `${header}\n${one}`, `${header}\n${two}`], [`${header}\n${edited(one)}`, header, 'Something new'])
  assert.deepEqual([fewer.alignment.length, brief(fewer)], [1, [[1, 0, false, false]]])
  // It is not taken for the new page at its old place either.
  const replaced = diff(rewritten([header, `${header}\n${one}`, `${header}\n${two}`], 'x'), rewritten(['Something new', `${header}\n${one}`, `${header}\n${two}`, header], 'y'))
  assert.deepEqual(rows(replaced), [['removed', 0, null, true], ['inserted', null, 0, false], ['replaced', 1, 1, false], ['replaced', 2, 2, false], ['inserted', null, 3, true]])
  // The same with nothing but a page number, which would even look like a page that only got a new number.
  const [left, right] = [[0, 1, 2].map((n) => body(n * 5).join('\n')), [0, 1, 2].map((n) => body(n * 5).join('\n').replace(/store/, 'shelf'))]
  const foot = (list) => list.map((text, n) => `${text}\nPage ${n + 1} of ${list.length}`.trim())
  const numbered = diff(foot(['', ...left]), foot([...right, '']))
  assert.deepEqual(brief(numbered), [[1, 0, false, false], [2, 1, false, false], [3, 2, false, false]])
  assert.deepEqual(rows(numbered).filter(([kind]) => kind !== 'replaced'), [['removed', 0, null, true], ['inserted', null, 3, true]])
  // Between the same neighbors such a page has a partner, but not a sure one.
  const [x, y] = [`${header}\n${one}`, `${header}\n${two}`]
  assert.deepEqual(rows(diff([x, { content: 'a', text: header }, y], [x, { content: 'b', text: header }, 'New', y])), [['replaced', 1, 1, true], ['inserted', null, 2, false]])
  // Of two such pages, the one with the same line is the better partner.
  const lines = ['Riverside school, part one', 'Riverside school, part two']
  const parts = [1, 2, 3, 4].map((n) => `${lines[n % 2]}\n${body(n * 5).join('\n')}`)
  assert.deepEqual(brief(diff(rewritten([parts[0], ...lines, ...parts.slice(1)], 'x'), rewritten([parts[0], lines[1], ...parts.slice(1)], 'y')))[1], [2, 1, true, false])
  // Two pages without a word in common are never paired by their words.
  const banner = (line, edit) => [`${line}\n${one}${edit}`, `${line}\n${two}${edit}`, line]
  const other = diff(banner('Alpha Banner', ''), banner('Beta Footer', ' edited'))
  assert.deepEqual([pairs(other).map((row) => row.beforeIndex), other.contentChanges.at(-1)], [[0, 1], { kind: 'replaced', beforeIndex: 2, afterIndex: 2, ambiguous: true, basis: 'samePosition' }])
})

test('BD-16 regression: copies of a page never keep the edited page between them apart', () => {
  const blank = 'This page is left blank on purpose'
  const [one, two, three] = [3, 8, 14].map((n) => body(n).join('\n'))
  const foot = (list) => list.map((text, n) => `${text}\n${n + 1}`)
  // The first of two blank pages is gone, and the page after it was edited.
  const result = diff(foot([one, blank, two, blank, three]), foot([one, two.replace('store', 'shelf'), blank, three]))
  assert.deepEqual(rows(result), [['removed', 1, null, true], ['replaced', 2, 1, false], ['replaced', 3, 2, true], ['replaced', 4, 3, false]])
  assert.deepEqual(brief(result).map((row) => row[3]), [false, true, true])
  // The same when a key matches the blank pages, because no number is printed on them.
  const plain = diff([one, blank, two, blank, three], [one, two.replace('store', 'shelf'), blank, three])
  assert.deepEqual([plain.alignment.length, plain.alignment[1], rows(plain)], [3, { beforeIndex: 1, afterIndex: 2, ambiguous: true }, [['removed', 3, null, true], ['replaced', 2, 1, false]]])
  // A copy that was edited is still found, but which copy it was is not known. A page with another header is a copy too.
  const form = body(20).join('\n')
  assert.deepEqual(brief(diff(rewritten([one, form, form, two, three], 'x'), rewritten([one, form, `${form} now`, two, three], 'y'))), [[0, 0, false, false], [1, 1, true, false], [2, 2, true, false], [3, 3, false, false], [4, 4, false, false]])
  const headed = (list) => list.map(([head, text]) => `${head}\n${text}`)
  const [north, south] = ['North wing', 'South wing']
  const rest = [[south, three], [north, two], [south, 'Lost and found']]
  assert.deepEqual(rows(diff(headed([[north, one], [south, form], [north, form], ...rest]), headed([[north, one], [south, form], ...rest]))), [['removed', 2, null, true]])
  // Hundreds of copies are paired in their order without a search among them.
  const letters = (n) => Array.from(String(n), (digit) => 'abcdefghij'[digit]).join('')
  const many = numbers(1300).map((n) => (n % 13 < 6 ? numbers(100).map((i) => `${WORDS[i % 25]}${i}`).join(' ') : `Only ${letters(n)}`))
  const crowd = diff(rewritten(many, 'x'), rewritten(many, 'y'))
  assert.deepEqual([brief(crowd).filter((row) => row[0] === row[1]).length, brief(crowd).filter((row) => row[2]).length], [1300, 600])
})

test('BD-16 regression: a line with many numbers takes work and memory that grow with its length, not with the square of it', () => {
  const table = (pages, length) => (shift) => numbers(pages).map((n) => numbers(length).map((i) => `c${i} ${i % 3 ? i : n + i + shift}`).join(' '))
  const used = [100, 200, 400].map((length) => {
    const rowsOf = table(30, length)
    const [left, right] = [rowsOf(0), rowsOf(1)]
    return countDeterministicOps(() => diff(left, right)).counts
  })
  for (const key of ['totalOps', 'allocatedBytes']) assert.ok(used[1][key] / used[0][key] < 2.6 && used[2][key] / used[1][key] < 2.6, `${key}: ${used.map((counts) => counts[key])}`)
  // The same for more pages.
  const more = [200, 400].map((pages) => countDeterministicOps(() => diff(table(pages, 40)(0), table(pages, 40)(1))).counts.totalOps)
  assert.ok(more[1] / more[0] < 2.6, `${more}`)
})

test('BD-16 regression: with a page that is missing or unread on a side, no difference is proven to be numbering', () => {
  const list = (first, version, extra) => ({ document: 'd', version, complete: false, pages: [0, 1, 2].map((n) => ({ index: n + first, content: `${version}${n}`, text: `${body(n * 5).join('\n')}\nItem ${n + first + 1}` })), ...extra })
  for (const extra of [undefined, { complete: true }]) {
    const result = comparePdfPages(list(0, '1', extra), list(1, '2'), { matchEdited: true })
    assert.deepEqual(brief(result), [[0, 1, true, false], [1, 2, true, false], [2, 3, true, false]])
  }
  const report = (from) => numbers(6).map((n) => page(n, `Page ${n + from}`))
  assert.deepEqual(brief(diff([...report(1), null], ['Cover', ...report(2)])), numbers(6).map((n) => [n, n + 1, true, false]))
  assert.deepEqual(brief(diff(report(1), ['Cover', ...report(2)])), numbers(6).map((n) => [n, n + 1, false, true]))
})

test('BD-16 regression: a page with the same words, or with only another page number, is paired wherever it went', () => {
  const [a, b, c, d] = [2, 6, 11, 17].map((n) => body(n).join('\n'))
  const e = 'Something else about boats and the weather at sea'
  const swap = diff(rewritten([a, b, c], 'x'), rewritten([a, c, b], 'y'))
  assert.deepEqual([rows(swap), swap.alignment, swap.layoutChanges], [[['replaced', 0, 0, false], ['replaced', 1, 2, false], ['replaced', 2, 1, false]], [], []])
  assert.ok(pairs(swap).every((row) => row.similarity === 1 && !row.numberingOnly))
  for (const foot of [(n, all) => `Page ${n} of ${all}`, (n) => `${n}`]) {
    const numbered = (list, from = 1) => list.map((text, n) => `${text}\n${foot(n + from, list.length)}`)
    // The printed number moved with the page, or stayed as it was printed.
    assert.deepEqual(brief(diff(numbered([a, b, c, d]), numbered([d, a, b, c]))), [[0, 1, false, true], [1, 2, false, true], [2, 3, false, true], [3, 0, false, true]])
    // One page moved by two places, and there is one more page.
    assert.deepEqual(brief(diff(numbered([a, b, c, d]), numbered([a, c, d, b, e]))).find(([i]) => i === 1), [1, 3, false, true])
    const [p, q, r, s, t] = numbered([a, b, c, d, e])
    assert.deepEqual(brief(diff(rewritten([p, q, r, s, t], 'x'), rewritten([p, s, r, q, t], 'y'))), [[0, 0, false, false], [1, 3, false, false], [2, 2, false, false], [3, 1, false, false], [4, 4, false, false]])
    // Two pages are too few to prove that a number is a page number, but enough to find the page.
    assert.deepEqual(brief(diff(numbered([a, b]), numbered([b, a]))), [[0, 1, false, false], [1, 0, false, false]])
    // A page that moved next to an edited, a removed and a new one.
    const mixed = diff(numbered([a, b, c, d]), numbered([d, a.replace('store', 'shelf'), e, c]))
    assert.deepEqual(rows(mixed), [['replaced', 0, 1, false], ['replaced', 1, 2, true], ['replaced', 2, 3, false], ['replaced', 3, 0, false]])
    assert.equal(mixed.contentChanges[1].basis, 'samePosition')
  }
  // Pages that are only similar keep the order. So do pages where another number changed as well.
  assert.deepEqual(rows(diff(rewritten([a, b], 'x'), rewritten([`${b} more`, a], 'y'))), [['inserted', null, 0, true], ['replaced', 0, 1, false], ['removed', 1, null, true]])
  const amounts = (list, more) => list.map((text, n) => `${text}\nAmount ${10 * list.length + (text === a ? 0 : more)}\nPage ${n + 1}`)
  assert.equal(pairs(diff(amounts([a, b, c], 0), amounts([a, c, b], 5))).length, 1)
  // Pages with the same words on more than one page are told apart by their order only.
  const twice = diff(rewritten([a, b, a, c], 'x'), rewritten([a, c, b, a], 'y'))
  assert.deepEqual(brief(twice).filter((row) => [0, 2].includes(row[0])).map((row) => row[2]), [true, true])
  const notes = (order) => order.map((text, n) => `${text}\nPage ${n + 1}`)
  assert.deepEqual(sure(diff(notes(['Notes', a, 'Notes', b]), notes([b, 'Notes', a, 'Notes', 'New']))).map((row) => row.beforeIndex), [1, 3])
  // Nothing is sure when a page may be missing.
  assert.ok(brief(diff([a, b, c, null], [a, c, b])).every((row) => row[2]))
  // An unknown number of pages explains no other number: 2020 became 2025, and the new version has 5 pages.
  const years = (year, list) => list.map((text) => `Annual report ${year}\n${text}`)
  const unknown = diff(years(2020, [a, b, c]), years(2025, [a, c, b, d, e]), undefined, { complete: false, pageCount: null })
  assert.equal(pairs(unknown).filter((row) => row.beforeIndex > 0).length, 1)
})

test('BD-16 regression: another number that is written in a new way is not numbering, and neither is another character', () => {
  const report = (from, line) => numbers(4).map((n) => page(n, line(n + from, 4 + from - 1)))
  for (const [name, one, two] of [
    ['zeros in front', (n, all) => `Ref 007 | Page ${n} of ${all}`, (n, all) => `Ref 7 | Page ${n} of ${all}`],
    ['zeros in front of the page number', (n) => `Page ${String(n).padStart(3, '0')}`, (n) => `Page ${n}`],
    ['a control character', (n) => `A\0B | ${n}`, (n) => `A B | ${n}`],
  ]) assert.deepEqual(brief(diff(report(1, one), ['Cover', ...report(2, two)])), numbers(4).map((n) => [n, n + 1, false, false]), name)
  // From 9 to 10, and from 099 to 100, the way of writing stays.
  for (const write of [String, (n) => String(n + 90).padStart(3, '0')]) {
    const long = (from) => numbers(12).map((n) => page(n, `Page ${write(n + from)}`))
    assert.ok(brief(diff(long(1), ['Cover', ...long(2)])).every((row) => row[3]))
  }
})

test('BD-16 regression: text that reads like the mark for a running line does not stand for one', () => {
  // A running line counts as `\0`, its number and `;`. Here the line itself went below that text, so the order of the lines changed.
  const [a, b, c, d] = [0, 1, 2, 3].map((n) => body(n).join('\n'))
  for (const mark of numbers(4).map((n) => `\0${n};`)) {
    const before = [`Page 1\n${mark}\n${a}`, `Page 2\n${b}`, `Page 3\n${c}`, `Page 4\n${d}`]
    const after = ['Cover', `${mark}\nPage 2\n${a}`, `Page 3\n${b}`, `Page 4\n${c}`, `Page 5\n${d}`]
    assert.deepEqual(brief(diff(before, after)), numbers(4).map((n) => [n, n + 1, false, n > 0]), JSON.stringify(mark))
    // And a page that lost its running line was edited, so it is not found in another place.
    const head = (list) => list.map((text) => `Harbor report\n${text}`)
    const moved = diff(head([a, b, c, d]), [...head([b, c, d].map((text) => `${text}\nNew`)), `${mark}\n${a}`])
    assert.equal(pairs(moved).some((row) => row.beforeIndex === 0), false, JSON.stringify(mark))
  }
})

test('BD-16 regression: a line that is the same on both pages never makes a pair an edit, whatever share of the pages has one like it', () => {
  const report = (heading, count) => numbers(count).map((n) => ['Harbor report', '', heading(n), ...body(n)])
  const print = (list) => list.map((lines, n) => lines.map((line, at) => (at === 1 ? `Page ${n + 1} of ${list.length}` : line)).join('\n'))
  // The heading stands on 6 of 12 pages, and with a cover on 6 of 13. Its number is the one of its page.
  const heads = [3, 4, 6, 7, 9, 10]
  const pages = report((n) => (heads.includes(n) ? `${n + 1}. Findings at the outer mole` : `Notes ${WORDS[n]}`), 12)
  const cover = ['Harbor report', '', 'Prepared for the harbor office']
  assert.deepEqual(brief(diff(print(pages), print([cover, ...pages]))), numbers(12).map((n) => [n, n + 1, false, true]))
  // A heading that got another number is an edit, also when it runs through one version only.
  const edited = pages.map((lines, n) => (n === 4 ? lines.map((line) => line.replace('5. Findings', '6. Findings')) : lines))
  assert.deepEqual(brief(diff(print(pages), print([cover, ...edited]))).filter((row) => !row[3]).map((row) => row[0]), [4])
  // Also next to the page number, in a line that had the number of its page in both places before.
  const both = (from, more) => numbers(10).map((n) => page(n, `Section ${n + 1 + (n === 4 ? more : 0)} | Page ${n + from}`))
  assert.deepEqual(brief(diff(both(1, 0), ['Cover', ...both(2, 1)])), numbers(10).map((n) => [n, n + 1, false, n !== 4]))
  // So is one that moved to another place on its page.
  const lower = pages.map((lines, n) => (n === 4 ? [...lines.slice(0, 2), lines[3], lines[2], ...lines.slice(4)] : lines))
  assert.deepEqual(brief(diff(print(pages), print([cover, ...lower]))).filter((row) => !row[3]).map((row) => row[0]), [4])
})

test('BD-16 property: a cover, a last page or a lost page changes the numbering of 2 to 40 pages only, whatever share of them has the same heading', () => {
  let checked = 0
  for (let count = 2; count <= 40; count += 1) {
    for (const [share, start] of [[0, 1], [0.25, 1], [0.4, 1], [0.5, 1], [0.5, 3], [0.6, 1], [0.9, 1], [1, 1]]) {
      const pages = numbers(count).map((n) => ['Harbor report', '', (n * 7) % count < share * count ? `${n + start}. Findings at the outer mole` : `About the ${WORDS[n % 25]}${n}x`, ...body(n).slice(0, 2)])
      const print = (list) => list.map((lines, n) => lines.map((line, at) => (at === 1 ? `Page ${n + 1} of ${list.length}` : line)).join('\n'))
      const extra = ['Harbor report', '', 'Prepared for the harbor office']
      const [lost, wrong] = [Math.floor(count / 3), Math.floor(count / 2)]
      for (const [name, change] of [['cover', (list) => [extra, ...list]], ['last page', (list) => [...list, extra]], ['lost page', (list) => list.toSpliced(lost, 1)]]) {
        const label = `${name}, ${count} pages, ${share}, from ${start}`
        const after = change(pages)
        // Two pages of a version are too few to prove anything.
        const proven = Math.min(count, after.length) >= 3
        const expected = pages.flatMap((lines, n) => (after.includes(lines) ? [[n, after.indexOf(lines), false, proven]] : []))
        assert.deepEqual(brief(diff(print(pages), print(after))), expected, label)
        // One changed word is an edit of that page, and of no other.
        const edited = pages.map((lines, n) => (n === wrong ? lines.with(4, lines[4].replace('kept', 'sold')) : lines))
        const flags = brief(diff(print(pages), print(change(edited)))).map(([n, , , only]) => [n, only])
        assert.deepEqual(flags, expected.map(([n]) => [n, proven && n !== wrong]), label)
        checked += flags.length
      }
    }
  }
  assert.ok(checked > 15_000, `${checked}`)
})

test('BD-16 property: over 200 random edits of random documents, no sure pair is wrong and few are missed', () => {
  let seed = 1601
  const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  let [found, missed, open] = [0, 0, 0]
  for (let trial = 0; trial < 200; trial += 1) {
    const used = new Set()
    const fresh = () => {
      let n = rand(5000)
      while (used.has(n % 2600)) n += 1
      used.add(n % 2600)
      return body(n % 2600)
    }
    const before = Array.from({ length: 1 + rand(14) }, (_, id) => ({ id, lines: fresh() }))
    const after = before.flatMap(({ id, lines }) => {
      const how = rand(12)
      const edited = how < 4 ? lines.map((line, i) => (i === rand(6) ? line.replace(/\w+/, 'Each') : line)) : how === 4 ? lines.filter((_, i) => i !== 2) : lines
      return [...(how === 5 ? [{ id: -1, lines: fresh() }] : []), ...(how === 6 ? [] : [{ id, lines: edited }])]
    })
    const print = (pages) => pages.map(({ lines }, i) => [lines[0], `Page ${i + 1} of ${pages.length}`, ...lines.slice(1)].join('\n'))
    const [left, right] = [print(before), print(after)]
    const result = diff(left, right)
    const partner = new Map(result.alignment.map((row) => [row.beforeIndex, row.afterIndex]))
    const seenAfter = new Set(partner.values())
    let last = -1
    for (const row of pairs(result)) {
      assert.ok(!partner.has(row.beforeIndex) && !seenAfter.has(row.afterIndex) && row.afterIndex > last, `trial ${trial}`)
      last = row.afterIndex
      partner.set(row.beforeIndex, row.afterIndex)
      seenAfter.add(row.afterIndex)
      const right = after[row.afterIndex].id === before[row.beforeIndex].id
      if (row.ambiguous) open += 1
      else assert.ok(right, `trial ${trial}: ${row.beforeIndex} ${row.afterIndex}`)
      if (right) found += 1
      const only = after[row.afterIndex].lines.join() === before[row.beforeIndex].lines.join()
      if (row.numberingOnly) assert.ok(right && only, `trial ${trial}`)
      else if (right && only) assert.ok(Math.min(before.length, after.length) < 3, `trial ${trial}`)
    }
    for (const { id } of before) if (after.some((entry) => entry.id === id) && !partner.has(id)) missed += 1
    // Everything is accounted for once, and the same input gives the same result.
    const n = (kind) => result.contentChanges.filter((row) => row.kind === kind).length
    assert.deepEqual([result.alignment.length + n('removed') + n('replaced'), result.alignment.length + n('inserted') + n('replaced')], [before.length, after.length])
    if (trial % 10 === 0) assert.deepEqual(diff(left, right), result)
  }
  assert.ok(found > 700 && missed < found / 50 && open < found / 8, `${found} ${missed} ${open}`)
})

test('BD-16: 10,000 pages stay within the stated bound', () => {
  const report = (count, text) => numbers(count).map((n) => `${text(n)}\nPage ${n + 1} of ${count}`)
  const size = 10_000
  const short = (n) => `Section ${WORDS[n % 25]}${n}x\nThe ${WORDS[(n * 7) % 25]} is in store`
  const renumbered = diff(report(size, short), ['Cover', ...report(size + 1, (n) => short(n - 1)).slice(1)])
  assert.equal(pairs(renumbered).filter((row) => row.numberingOnly && !row.ambiguous && row.afterIndex === row.beforeIndex + 1).length, size)
  // Pages that share most of their words, all of them edited. Beyond the bound a page is only looked for by its rare words, and no pair is sure.
  const words = numbers(60).map((n) => `${WORDS[n % 25]}${WORDS[(n * 3) % 25]}`)
  const name = (n) => Array.from(String(n), (digit) => 'abcdefghij'[digit]).join('')
  const alike = (edit) => (n) => [...words, ...numbers(25).map((i) => `${name(n)}${WORDS[i]}`), edit].join(' ')
  const edited = diff(report(800, alike('old')), ['Cover', ...report(801, (n) => alike('new')(n - 1)).slice(1)])
  assert.deepEqual([pairs(edited).length, pairs(edited).every((row) => row.afterIndex === row.beforeIndex + 1 && row.ambiguous && !row.numberingOnly)], [800, true])
  const few = diff(report(40, alike('old')), ['Cover', ...report(41, (n) => alike('new')(n - 1)).slice(1)])
  assert.deepEqual([pairs(few).length, pairs(few).every((row) => row.afterIndex === row.beforeIndex + 1 && !row.ambiguous)], [40, true])
  // Equal pages, and pages that have nothing in common, give no work that grows with the square of their number.
  for (const [name, one, two] of [['equal', () => 'Same words on every page', () => 'Same words on every page'], ['alike', alike('old'), alike('new')], ['other', (n) => `left${n} is ${n}x here`, (n) => `right${n} was ${n}y there`]]) {
    const work = [600, 1200].map((n) => countDeterministicOps(() => diff(report(n, one), report(n, two))).counts.totalOps)
    assert.ok(work[1] / work[0] < 2.6, `${name}: ${work}`)
  }
})
