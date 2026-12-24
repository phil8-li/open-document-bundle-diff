import test from 'node:test'
import assert from 'node:assert/strict'
import * as core from '../index.js'
import { countDeterministicOps } from './perf-harness.js'

const compareText = (...args) => core.compareText(...args)
const slice = (text, { start, end }) => Array.from(text).slice(start, end).join('')
/** Each hunk as the words it takes out and puts in. */
const words = (before, after, options) => compareText(before, after, options).hunks.map((hunk) => [slice(before, hunk.before), slice(after, hunk.after)])
const solid = (text) => text.replace(/[\s\u0085]/gu, '')

/** The unchanged text around the hunks, on one side. */
function kept(text, hunks, side) {
  const points = Array.from(text)
  let at = 0
  const parts = hunks.map((hunk) => {
    const part = points.slice(at, hunk[side].start).join('')
    at = hunk[side].end
    return part
  })
  return [...parts, points.slice(at).join('')].map(solid)
}

test('BD-17: a hunk holds the words that changed, as code point offsets', () => {
  assert.deepEqual(compareText('Return the form by March 28.', 'Return the form by April 2.'), { hunks: [{ before: { start: 19, end: 27 }, after: { start: 19, end: 26 } }], aligned: true })
  assert.deepEqual(compareText('same', 'same'), { hunks: [], aligned: true })
  assert.deepEqual(compareText('', ''), { hunks: [], aligned: true })
  // An empty range is the place right after the word before it.
  assert.deepEqual(compareText('red  blue', 'red green  blue').hunks, [{ before: { start: 3, end: 3 }, after: { start: 4, end: 9 } }])
  assert.deepEqual(compareText('red green blue', 'red blue').hunks, [{ before: { start: 4, end: 9 }, after: { start: 3, end: 3 } }])
  assert.deepEqual(compareText('', ' new ').hunks, [{ before: { start: 0, end: 0 }, after: { start: 1, end: 4 } }])
  assert.deepEqual(compareText('old', ' ').hunks, [{ before: { start: 0, end: 3 }, after: { start: 0, end: 0 } }])
  // Two changes with an unchanged word between them are two hunks. With only white space between them they are one.
  assert.deepEqual(words('pay 40 now to Ann', 'pay 45 now to Bob'), [['40', '45'], ['Ann', 'Bob']])
  assert.deepEqual(words('see red \n barn door', 'see blue house door'), [['red \n barn', 'blue house']])
})

test('BD-17: white space is never a change, and never hides one', () => {
  for (const [before, after] of [['one two', 'one\n\ntwo '], ['one two', '\u00a0one\u3000two\u0085'], ['合同 第一条', '合同\n第一条'], ['(a)', '( a )']]) assert.deepEqual(compareText(before, after), { hunks: [], aligned: true })
  assert.deepEqual(words('no where', 'nowhere'), [['no where', 'nowhere']])
})

test('BD-17: the unit is a word of any script, one ideograph or kana, or any other character', () => {
  for (const [before, after, expected] of [
    ['Straße naïve', 'Strasse naïve', [['Straße', 'Strasse']]],
    ['договор аренды', 'договор аренда', [['аренды', 'аренда']]],
    ['계약서 초안', '계약서 최종', [['초안', '최종']]],
    ['हिन्दी में', 'हिन्दु में', [['हिन्दी', 'हिन्दु']]],
    ['合同总价四万元', '合同总价五万元', [['四', '五']]],
    ['ありがとう', 'ありがたう', [['と', 'た']]],
    ['カード番号', 'カート番号', [['ド', 'ト']]],
    ['A4 paper', 'A5 paper', [['A4', 'A5']]],
    // Without a space between them, a number or a letter and an ideograph are still two words.
    ['100円', '100元', [['円', '元']]], ['v2案', 'v2件', [['案', '件']]], ['第3条', '第4条', [['3', '4']]], ['Aか', 'Aが', [['か', 'が']]],
    ['(yes)', '[yes]', [['(', '['], [')', ']']]],
    ['a-b', 'a+b', [['-', '+']]],
  ]) assert.deepEqual(words(before, after), expected, before)
})

test('BD-17: a number with separators is one word, so an amount or a time is never half changed', () => {
  for (const [one, two] of [['1,240.50', '1,340.50'], ['10:30', '10:45'], ["1'240", "1'250"], ['1.240,50', '1.240,60'], ['１，２４０', '１，３４０'], ['10：30', '10：45'], ['٣٫٥', '٣٫٦'], ['1½', '2½'], ['3.10.2', '3.10.3']]) {
    assert.deepEqual(words(`Pay ${one}, please.`, `Pay ${two}, please.`), [[one, two]], one)
  }
  // At the end of a sentence, or without a digit after it, a sign is not part of the number.
  assert.deepEqual(words('Pay 40.', 'Pay 40!'), [['.', '!']])
  assert.deepEqual(words('Pay $40', 'Pay €40'), [['$', '€']])
  assert.deepEqual(words('Balance 40', 'Balance -40'), [['', '-']])
})

test('BD-17: offsets count code points, and never fall inside a character', () => {
  assert.deepEqual(compareText('😀 𠀀𠀁 fee', '😀 𠀀𠀂 fee').hunks, [{ before: { start: 3, end: 4 }, after: { start: 3, end: 4 } }])
  assert.deepEqual(compareText('𝒜𝒷 x', '𝒜𝒸 x').hunks, [{ before: { start: 0, end: 2 }, after: { start: 0, end: 2 } }])
  // A mark stays with what it marks: a letter, a kana, an ideograph or a sign.
  for (const [before, after, expected] of [
    ['cafe\u0301 x', 'cafe x', [['cafe\u0301', 'cafe']]], ['か\u3099く', 'かく', [['か\u3099', 'か']]], ['葛\u{E0100}城', '葛城', [['葛\u{E0100}', '葛']]], ['a ≠\u0338 b', 'a ≠ b', [['≠\u0338', '≠']]],
    ['👩\u200d👩 x', '👩\u200d👨 x', [['👩\u200d👩', '👩\u200d👨']]], ['👍🏽 x', '👍🏿 x', [['👍🏽', '👍🏿']]],
    ['❤\ufe0f ok', '❤ ok', [['❤\ufe0f', '❤']]], ['می\u200cروم x', 'میروم x', [['می\u200cروم', 'میروم']]],
  ]) assert.deepEqual(words(before, after), expected, before)
})

test('BD-17 property: the unchanged words and the hunks give back both texts, over 1,500 random pairs', () => {
  let seed = 1701
  const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  const pieces = ['fee', 'Fees', '40', '1,240.50', '10:30', ' ', ' ', '\n', '\u00a0', '合', '同', 'か\u3099', '😀', 'e\u0301', '.', ',', '(', '𠀀', '\u0301', "it's", '-', '٣', '３']
  const text = (n) => Array.from({ length: rand(n) }, () => pieces[rand(pieces.length)])
  let changed = 0
  for (let trial = 0; trial < 1500; trial += 1) {
    const left = text(40)
    const right = trial % 3 ? left.flatMap((piece) => (rand(8) ? [piece] : text(3))) : text(40)
    const [before, after] = [left.join(''), right.join('')]
    const maxEdits = trial % 5 ? undefined : rand(12)
    const options = maxEdits === undefined ? undefined : { maxEdits }
    const { hunks, aligned } = compareText(before, after, options)
    const [one, two] = [kept(before, hunks, 'before'), kept(after, hunks, 'after')]
    assert.deepEqual(one, two, `trial ${trial}`)
    assert.ok(aligned || hunks.length === 1)
    let [i, j] = [0, 0]
    for (const [n, hunk] of hunks.entries()) {
      assert.ok(hunk.before.start >= i && hunk.after.start >= j && hunk.before.end >= hunk.before.start && hunk.after.end >= hunk.after.start)
      assert.ok(hunk.before.end > hunk.before.start || hunk.after.end > hunk.after.start)
      // Something that is not white space stands between two hunks.
      if (n > 0) assert.notEqual(one[n], '')
      for (const [side, whole] of [['before', before], ['after', after]]) {
        const inside = slice(whole, hunk[side])
        assert.equal(inside, inside.replace(/^[\s\u0085]+|[\s\u0085]+$/gu, ''))
        assert.doesNotMatch(Array.from(whole)[hunk[side].end] ?? '', /\p{M}/u)
      }
      ;[i, j] = [hunk.before.end, hunk.after.end]
    }
    assert.equal(hunks.length === 0, solid(before) === solid(after) && words(before, after, options).length === 0)
    assert.deepEqual(compareText(before, after, options), { hunks, aligned })
    if (options === undefined) changed += hunks.length
  }
  assert.ok(changed > 1500, `${changed}`)
})

test('BD-17 property: no shorter list of changed words exists, by an independent count', () => {
  let seed = 9
  const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  for (let trial = 0; trial < 300; trial += 1) {
    const [a, b] = [0, 1].map(() => Array.from({ length: rand(30) }, () => `w${rand(5)}`))
    let row = Array(b.length + 1).fill(0)
    for (const word of a) {
      const next = [0]
      for (let j = 0; j < b.length; j += 1) next.push(word === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]))
      row = next
    }
    const count = (text) => text.split(' ').filter(Boolean).length
    const hunks = words(a.join(' '), b.join(' '))
    assert.equal(hunks.reduce((sum, [out]) => sum + count(out), 0), a.length - row.at(-1), `trial ${trial}`)
    // One less than it needs is refused as a whole, and still tells where the difference is.
    const edits = hunks.reduce((sum, [out, put]) => sum + count(out) + count(put), 0)
    assert.equal(compareText(a.join(' '), b.join(' '), { maxEdits: edits }).aligned, true)
    const tight = compareText(a.join(' '), b.join(' '), { maxEdits: Math.max(0, edits - 1) })
    if (hunks.some(([out]) => out) && hunks.some(([, put]) => put)) assert.deepEqual([tight.aligned, tight.hunks.length], [false, 1], `trial ${trial}`)
  }
})

test('BD-17: very long and very different texts finish within fixed bounds', () => {
  const size = 1_000_000
  const long = (word) => word.repeat(Math.ceil(size / word.length)).slice(0, size)
  // One word in the middle of a million characters.
  const plain = long('one two three four five ')
  const edited = `${plain.slice(0, 499_992)}SIX ${plain.slice(499_992)}`
  assert.deepEqual(compareText(plain, edited), { hunks: [{ before: { start: 499_991, end: 499_991 }, after: { start: 499_992, end: 499_995 } }], aligned: true })
  // Nothing in common, texts that nearly fit in many ways, one word as long as the text, and a million words.
  for (const [before, after, options] of [
    [long('a b c d '), long('e f g h ')], [long('a b c '), long('c b a ')], [`x${long('y')}`, `${long('y')}z`], [long('一二三'), long('一三二')], [long('a b c '), long('c b a '), { maxEdits: Number.MAX_SAFE_INTEGER }],
  ]) {
    const { hunks, aligned } = compareText(before, after, options)
    assert.equal(hunks.length, 1)
    assert.equal(aligned, before[0] === 'x')
  }
  // A text that only grew at one place needs no search, however much was added.
  assert.equal(compareText('a', `a ${plain}`).aligned, true)
})

test('BD-17: work grows with the text and the number of edits, not with their square', () => {
  const work = [2000, 4000, 8000].map((n) => {
    const list = Array.from({ length: n }, (_, i) => `w${i % 97}`)
    const next = list.map((word, i) => (i % (n / 20) === 7 ? 'new' : word))
    const { result, counts } = countDeterministicOps(() => compareText(list.join(' '), next.join(' ')))
    assert.equal(result.hunks.length, 20)
    return counts.totalWork
  })
  assert.ok(work[2] / work[1] < 2.5 && work[1] / work[0] < 2.5, `${work}`)
})

test('BD-17: rejects values that are not well-formed strings, and wrong options, with fixed messages', () => {
  for (const bad of [null, undefined, 5, ['a'], new String('a'), 'a\ud800', '\udc00b', '\ud800\ud800']) {
    assert.throws(() => compareText(bad, 'SECRET'), { message: 'invalid text' })
    assert.throws(() => compareText('SECRET', bad), { message: 'invalid text' })
  }
  for (const options of [null, 5, [], { maxEdits: -1 }, { maxEdits: 1.5 }, { maxEdits: '5' }, { typo: 1 }]) assert.throws(() => compareText('a', 'b', options), { message: 'invalid options' })
  assert.deepEqual(compareText('a', 'b', { maxEdits: undefined }).aligned, true)
  assert.deepEqual(compareText('a c', 'b c', { maxEdits: 0 }), { hunks: [{ before: { start: 0, end: 1 }, after: { start: 0, end: 1 } }], aligned: false })
})
