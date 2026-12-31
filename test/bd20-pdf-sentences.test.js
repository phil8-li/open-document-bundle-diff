import test from 'node:test'
import assert from 'node:assert/strict'
import { compareBundles, openZipBundle } from '../src/bundle.js'
import { changedSentences } from '../src/bundle/sentences.js'
import { makeZip } from './document-fixtures.js'
import { buildXrefPdf } from './oracle-helpers.js'

// Page text as pdfDiff compares it: 'page' lines and cancelled moves.
const rows = (before, after, options) =>
  changedSentences(before, after, { lines: 'page', cancelMoves: true, ...options }).textChanges.map((c) => [c.before, c.after])
const page = (...lines) => lines.join('\n')

async function comparePages(before, after) {
  const zip = (spec) => openZipBundle(makeZip({ 'a.pdf': buildXrefPdf([spec]) }))
  const report = await compareBundles(zip(before), zip(after))
  assert.equal(report.unread.length, 0)
  return report.changed[0].details
}

function columns(...blocks) {
  return { rawStream: blocks.map(([x, lines]) => lines
    .map((line, i) => `BT /F1 12 Tf ${x} ${700 - 16 * i} Td (${line}) Tj ET`).join('\n')).join('\n') }
}

test('BD-20: a column that only moved is not reported when leftover punctuation touches it', async () => {
  const left = [40, ['The morning ferry stops at the pier.']]
  const right = [325, ['The evening train leaves at six.']]
  assert.deepEqual(rows(page(left[1][0], right[1][0]), page(right[1][0], left[1][0])), [])
  const { textChanges, pages } = await comparePages(columns(left, right), columns(right, left))
  assert.deepEqual(textChanges, [])
  // The page stays listed: only the sentence reports go away.
  assert.deepEqual(pages.map(({ kind }) => kind), ['otherContent'])
})

test('BD-20: an edit inside a moved column is the only report', async () => {
  const left = ['The morning ferry stops at the pier.', 'Bring a warm coat for the crossing.']
  const right = ['The evening train leaves at six.', 'Seats are not numbered on Sundays.']
  const edited = ['The evening train leaves at seven.', right[1]]
  const { textChanges } = await comparePages(columns([40, left], [325, right]), columns([325, edited], [40, left]))
  assert.deepEqual(textChanges.map((c) => [c.before, c.after]), [[right[0], edited[0]]])
})

test('BD-20: a sentence in narrow wrapped lines is reported whole', async () => {
  const before = 'The evening train leaves at six.'
  const after = 'The evening train leaves at seven.'
  assert.deepEqual(rows(before, page('The evening train', 'leaves at seven.')), [[before, after]])
  assert.deepEqual(rows(page('The evening', 'train leaves', 'at six.'), page('The evening train', 'leaves at seven.')), [[before, after]])
  const { textChanges } = await comparePages({ text: before }, { lines: ['The evening train', 'leaves at seven.'] })
  assert.deepEqual(textChanges.map((c) => [c.before, c.after]), [[before, after]])
})

test('BD-20: a wrapped line that continues with a capital is joined only when its first word did not fit', () => {
  const lines = (day, place) => [`The ferry to the island leaves on`, `${day} from the northern pier and`, `returns before dusk to`, `${place} again.`]
  // "Monday" did not fit on the first line. "Harbor" would have fitted on the third, so that break is kept.
  assert.deepEqual(rows(page(...lines('Monday', 'Harbor')), page(...lines('Friday', 'Harbor'))), [
    ['The ferry to the island leaves on Monday from the northern pier and returns before dusk to',
      'The ferry to the island leaves on Friday from the northern pier and returns before dusk to'],
  ])
})

test('BD-20: swapped short answers stay visible beside a larger move', () => {
  const move = ['The harbor ferry runs every twenty minutes.', 'Check the pier sign before boarding today.']
  const answers = (a, b) => ['Dogs allowed?', a, 'Bikes allowed?', b]
  const before = page(...answers('Yes', 'No'), ...move)
  const after = page(move[1], ...answers('No', 'Yes'), move[0])
  const found = rows(before, after)
  assert.ok(found.length >= 1, 'the swap is reported')
  const said = found.flat().filter(Boolean)
  assert.ok(said.includes('Yes') && said.includes('No'), JSON.stringify(found))
  for (const line of move) assert.ok(!said.includes(line), line)
})

test('BD-20: alike sentences that change places stay visible beside and inside a larger move', () => {
  const move = ['The harbor ferry runs every twenty minutes.', 'Check the pier sign before boarding today.']
  const hours = (a, b) => ['Adults', `Open on ${a} at nine.`, 'Children', `Open on ${b} at nine.`]
  const [was, is] = [hours('Monday', 'Friday'), hours('Friday', 'Monday')]
  const swap = [[was[1], is[1]], [was[3], is[3]]]
  assert.deepEqual(rows(page(...was, ...move), page(move[1], ...is, move[0])), swap)
  const long = ['Coats are warm and the river is quiet at night.', 'Trains to the stone bridge stop here twice each hour.', 'Bring enough water for the long walk home.']
  assert.deepEqual(rows(page(...was, ...long), page(...long, ...is)), swap)
})

test('BD-20: moved punctuation-only edits stay visible', () => {
  const before = page('Bring a warm coat.', 'The harbor ferry runs every twenty minutes.')
  const after = page('The harbor ferry runs every twenty minutes.', 'Bring a warm coat!')
  assert.deepEqual(rows(before, after), [['Bring a warm coat.', 'Bring a warm coat!']])
})

test('BD-20: headings, lists, blank lines and lead-ins keep their own line', () => {
  const body = 'A long line of body text that reaches the right edge of the column and\nwraps onto the next line.'
  for (const [name, before, after, expected] of [
    ['heading', page('Opening hours', 'The pier opens at six.', body), page('Visiting hours', 'The pier opens at six.', body),
      [['Opening hours', 'Visiting hours']]],
    ['bullets', page('- red kite', '- blue rope', body), page('- red kite', '- green rope', body), [['- blue rope', '- green rope']]],
    ['numbers', page('1. red kite', '2. blue rope', body), page('1. red kite', '2. green rope', body), [['blue rope', 'green rope']]],
    ['blank', page('north pier', '', 'south pier', body), page('north pier', '', 'east pier', body), [['south pier', 'east pier']]],
    ['colon', page('Pack these:', 'warm socks', body), page('Pack these:', 'wool socks', body), [['warm socks', 'wool socks']]],
    ['semicolon', page('one warm coat;', 'two thin socks;', body), page('one warm coat;', 'two wool socks;', body),
      [['two thin socks;', 'two wool socks;']]],
    ['quoted end', page('He said "go."', 'then the rain began', body), page('He said "go."', 'then the snow began', body),
      [['then the rain began', 'then the snow began']]],
  ]) assert.deepEqual(rows(before, after), expected, name)
})

test('BD-20: page numbering lines do not join the text around them', async () => {
  const sheet = (n, word) => ({ lines: ['Harbor log', `Day ${n} was ${word} on the water and the`, 'crew stayed ashore.', `Page ${n} of 4`] })
  const zip = (...pages) => openZipBundle(makeZip({ 'log.pdf': buildXrefPdf(pages) }))
  const before = zip(sheet(1, 'calm'), sheet(2, 'rough'), sheet(3, 'foggy'), sheet(4, 'bright'))
  const after = zip(sheet(1, 'calm'), sheet(2, 'windy'), sheet(3, 'foggy'), sheet(4, 'bright'))
  const report = await compareBundles(before, after)
  assert.deepEqual(report.changed[0].details.textChanges.map((c) => [c.before, c.after]), [
    ['Day 2 was rough on the water and the crew stayed ashore.', 'Day 2 was windy on the water and the crew stayed ashore.'],
  ])
})

test("BD-20: 'soft' and 'hard' keep breaking short lines", () => {
  for (const lines of ['soft', 'hard', undefined]) {
    assert.deepEqual(rows(page('The evening train', 'leaves at six.'), page('The evening train', 'leaves at ten.'), { lines }),
      [['leaves at six.', 'leaves at ten.']], lines)
  }
})

test('BD-20: one long sentence with many edits compares in near-linear time', () => {
  const words = Array.from({ length: 60_000 }, (_, i) => `w${i}`)
  const edited = words.map((word, i) => i % 100 === 50 ? `x${i}` : word)
  const tail = 'The last ferry leaves at noon today.'
  const start = performance.now()
  const found = rows(page(words.join(' ') + '.', tail), page(tail, edited.join(' ') + '.'))
  assert.ok(found.length >= 1)
  assert.ok(performance.now() - start < 10_000)
})

test('BD-20: a page of many one-word sentences compares in near-linear time', () => {
  const words = Array.from({ length: 60_000 }, (_, i) => `w${i}.`)
  const before = page(words.join(' '), 'The last ferry leaves at noon today.')
  const after = page('The last ferry leaves at noon today.', words.slice(0, 10).join(' '))
  const start = performance.now()
  rows(before, after)
  assert.ok(performance.now() - start < 10_000)
})

// Two columns that change places, wrap at another width and get edits. Every edited word is unique, so a silent miss is
// a word that no reported sentence contains.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function wrap(sentences, width) {
  const lines = ['']
  for (const word of sentences.join(' ').split(' ')) {
    if (lines.at(-1) && lines.at(-1).length + 1 + word.length > width) lines.push('')
    lines[lines.length - 1] += (lines.at(-1) && ' ') + word
  }
  return lines
}
const PLAIN = 'ferry pier harbor morning evening train coat blue river stone bridge garden the a of on under near small quiet'.split(' ')
const NAMES = [...PLAIN, 'North', 'June', '12', 'Tom']

function stress(vocabulary) {
  const counts = { trials: 0, edits: 0, reported: 0, silent: 0, falseReports: 0 }
  for (let seed = 1; seed <= 600; seed += 1) {
    const next = random(seed)
    const pick = (list) => list[Math.floor(next() * list.length)]
    let serial = 0
    const sentence = () => {
      const words = Array.from({ length: 3 + Math.floor(next() * 12) }, () => pick(vocabulary))
      words[Math.floor(next() * words.length)] = `k${seed}x${serial += 1}`
      words[0] = words[0][0].toUpperCase() + words[0].slice(1)
      return words
    }
    const before = [0, 1].map(() => Array.from({ length: 2 + Math.floor(next() * 5) }, sentence))
    const after = structuredClone(before)
    const [gone, come] = [[], []]
    for (let e = seed % 4; e > 0; e -= 1) {
      const column = pick(after)
      const words = pick(column)
      const at = Math.floor(next() * words.length)
      const fresh = `e${seed}y${e}`
      const kind = pick(['replace', 'insert', 'remove', 'add'])
      if (kind === 'add') {
        column.splice(Math.floor(next() * (column.length + 1)), 0, ['Added', 'line', fresh])
        come.push(fresh)
      } else if (kind === 'insert') {
        words.splice(at + 1, 0, fresh)
        come.push(fresh)
      } else {
        const unique = words.findIndex((word) => /^k\d+x/i.test(word))
        if (unique < 0) continue
        if (kind === 'remove' && words.length < 3) continue
        gone.push(words[unique])
        if (kind === 'replace') {
          words[unique] = fresh
          come.push(fresh)
        } else words.splice(unique, 1)
      }
    }
    const lay = (list, width, order) => order.flatMap((i) => wrap(list[i].map((words) => words.join(' ') + '.'), width)).join('\n')
    const [a, b] = [22 + Math.floor(next() * 40), 22 + Math.floor(next() * 40)]
    const x = lay(before, a, [0, 1])
    const y = lay(after, next() < 0.3 ? a : b, next() < 0.8 ? [1, 0] : [0, 1])
    // An edit can be edited again, so keep only words that one side really has and the other does not.
    const has = (text, word) => new RegExp(`\\b${word}\\b`).test(text)
    const lost = gone.filter((word) => has(x, word) && !has(y, word))
    const added = come.filter((word) => has(y, word) && !has(x, word))
    const found = rows(x, y)
    counts.trials += 1
    counts.edits += lost.length + added.length
    counts.reported += found.length
    for (const word of lost) if (!found.some(([text]) => text && has(text, word))) counts.silent += 1
    for (const word of added) if (!found.some(([, text]) => text && has(text, word))) counts.silent += 1
    if (!lost.length && !added.length) counts.falseReports += found.length
  }
  assert.ok(counts.edits > 500, JSON.stringify(counts))
  assert.equal(counts.silent, 0, JSON.stringify(counts))
  return counts
}

test('BD-20: random two-column pages that move, reflow and change never lose an edit', () => {
  const plain = stress(PLAIN)
  assert.equal(plain.falseReports, 0, JSON.stringify(plain))
  // A wrap before a name or a number can look like a new line, so a reflow may leave a few fragments. Before
  // the 'page' mode the same 150 unedited pages gave 179 false reports.
  const names = stress(NAMES)
  assert.ok(names.falseReports <= 6, JSON.stringify(names))
})

test('BD-20: an edit whose word also stands in a moved sentence is not lost', () => {
  const column = ['Harbor of stone near evening.', 'No', '12 near']
  const ferry = ['June Tom train harbor river. Ferry river near', 'garden a. Coat under 12 evening', 'garden.']
  const before = page('Harbor morning quiet blue.', ...column, `Near pier. ${ferry[0]}`, ...ferry.slice(1))
  const after = page(`blue Near pier. ${ferry[0]}`, ...ferry.slice(1), 'Harbor morning quiet blue.', ...column)
  const found = rows(before, after)
  assert.equal(found.length, 1)
  assert.equal(found[0][1], 'blue Near pier.')
})
