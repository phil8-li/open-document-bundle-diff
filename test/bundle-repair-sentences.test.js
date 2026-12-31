import test from 'node:test'
import assert from 'node:assert/strict'
import { changedSentences } from '../src/bundle/sentences.js'

// Page text as pdfDiff compares it: 'page' lines and cancelled moves.
const rows = (before, after, options) =>
  changedSentences(before, after, { lines: 'page', cancelMoves: true, ...options }).textChanges.map((c) => [c.before, c.after])
const page = (...lines) => lines.join('\n')
const said = (found, side) => found.map((row) => row[side]).filter(Boolean)

test('BD-20 review: two long sentences that change places with many edits compare in linear time', () => {
  const words = Array.from({ length: 40_000 }, (_, i) => `w${i}`)
  const edited = words.map((word, i) => i % 100 === 50 ? `x${i}` : word)
  const [one, two, tail] = [`${words.join(' ')}.`, `${edited.join(' ')}.`, 'The last ferry leaves at noon today.']
  const start = performance.now()
  const found = rows(page(one, two, tail), page(tail, two, one))
  const took = performance.now() - start
  assert.ok(found.length <= 2, `${found.length}`)
  // This took 20 seconds when every one of the 400 hunks read both sentences again.
  assert.ok(took < 4_000, `${took} ms`)
})

test('BD-20 review: opening hours that change places stay visible when a heading moves between them', () => {
  const [monday, friday] = ['Open on Monday at nine.', 'Open on Friday at nine.']
  const move = ['The harbor ferry runs every twenty minutes.', 'Check the pier sign before boarding today.']
  for (const [before, after] of [
    [['Adults', 'Draft', monday, 'Children', friday], ['Adults', friday, 'Draft', 'Children', monday]],
    [['Adults', monday, 'Children', friday], ['Adults', friday, 'Draft', 'Children', monday]],
    [['Adults', monday, 'Draft', 'Children', friday], ['Adults', friday, 'Children', monday]],
    [['Adults', monday, 'Draft', 'Children', friday], ['Adults', 'Draft', friday, 'Children', monday]],
  ]) {
    const found = rows(page(...before, ...move), page(...move, ...after))
    for (const side of [0, 1]) {
      for (const sentence of [monday, friday]) assert.ok(said(found, side).includes(sentence), `${sentence} ${JSON.stringify(found)}`)
      for (const sentence of move) assert.ok(!said(found, side).includes(sentence), JSON.stringify(found))
    }
  }
})

test('BD-20 review: a changed sentence is not hidden by a moved sentence with the same words', () => {
  const near = 'Extra boat near blue pier.'
  assert.deepEqual(rows(page(near, 'Extra blue boat.'), page('Extra boat.', near)), [['Extra blue boat.', 'Extra boat.']])
  assert.deepEqual(rows(page('Extra boat.', near), page(near, 'Extra blue boat.')), [['Extra boat.', 'Extra blue boat.']])
  const ferry = 'The harbor ferry runs every twenty minutes.'
  const found = rows(page(near, 'Extra blue boat.', ferry), page('Extra boat.', near))
  assert.ok(said(found, 0).includes('Extra blue boat.') && said(found, 1).includes('Extra boat.') && said(found, 0).includes(ferry), JSON.stringify(found))
})

test('BD-20 review: random pages of alike sentences never lose a sentence that only one side has', () => {
  const pool = ['Extra blue boat.', 'Extra boat.', 'The harbor ferry runs every twenty minutes.', 'The blue ferry runs every twenty minutes.',
    'The ferry runs every twenty minutes.', 'Extra pier.', 'Extra blue pier.', 'No', 'Adults', 'Extra boat near blue pier.', 'Extra blue boat near pier.',
    'Open on Monday at nine.', 'Open on Friday at nine.']
  let seed = 7
  const pick = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }
  const draw = () => Array.from({ length: 2 + pick(5) }, () => pool[pick(pool.length)])
  const lost = []
  for (let trial = 0; trial < 20_000; trial += 1) {
    const [before, after] = [draw(), draw()]
    const found = rows(page(...before), page(...after))
    // A heading can be joined with the next line, so look for the sentence inside the reported ones.
    for (const [mine, other, side] of [[before, after, 0], [after, before, 1]]) {
      for (const sentence of new Set(mine)) {
        if (!other.includes(sentence) && !said(found, side).some((text) => text.includes(sentence))) lost.push([before, after, sentence])
      }
    }
  }
  assert.deepEqual(lost.slice(0, 3), [], `${lost.length} lost`)
})

test('BD-20 review: words that change places between sentences of a moved page are never lost', () => {
  const words = 'ferry pier harbor morning evening train coat blue river stone bridge garden'.split(' ')
  let seed = 11
  const pick = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }
  const extra = (mine, other) => new Set(mine.filter((s) => mine.filter((x) => x === s).length > other.filter((x) => x === s).length))
  const lost = []
  for (let trial = 0; trial < 5_000; trial += 1) {
    const one = Array.from({ length: 3 + pick(6) }, () => Array.from({ length: 2 + pick(6) }, () => words[pick(words.length)]))
    const two = structuredClone(one)
    // The page keeps all of its words, so only their places can show the edit.
    for (let edits = pick(3); edits > 0; edits -= 1) {
      const [x, y] = [two[pick(two.length)], two[pick(two.length)]]
      const [i, j] = [pick(x.length), pick(y.length)];
      [x[i], y[j]] = [y[j], x[i]]
    }
    const turn = pick(two.length)
    const [before, after] = [one, [...two.slice(turn), ...two.slice(0, turn)]].map((list) => list.map((s) => `${s.join(' ')}.`))
    const found = rows(page(...before), page(...after))
    for (const text of extra(before, after)) if (!said(found, 0).some((s) => s.includes(text))) lost.push([before, after, text])
    for (const text of extra(after, before)) if (!said(found, 1).some((s) => s.includes(text))) lost.push([before, after, text])
  }
  assert.deepEqual(lost.slice(0, 2), [], `${lost.length} lost`)
})

test('BD-20 review: a word that moves to another sentence is an edit of both', () => {
  const [a, b, tail] = ['The blue ferry leaves at noon.', 'The train is late.', 'Bring a warm coat for the crossing.']
  const found = rows(page(a, b, tail), page(tail, 'The ferry leaves at noon.', 'The blue train is late.'))
  assert.deepEqual(said(found, 0).sort(), [a, b])
  assert.deepEqual(said(found, 1).sort(), ['The blue train is late.', 'The ferry leaves at noon.'])
})

test('wrapped Chinese and Japanese lines are reported as one sentence, without spaces inside it', () => {
  const text = (width, warning) => page('港口巡检报告 Harbor', 'Inspection', '双语说明:北侧防波堤已完成结构复核。本', `次测量显示接缝宽度为 ${width} 毫米,未发现明`,
    '显沉降或位移。 修订后水位警戒线调整至', `${warning} 米,所有值班人员须按新规记录读数。`, '南侧航标灯已通过夜间亮度校准,数据存档', '于季度台账。')
  assert.deepEqual(rows(text(14, '3.8'), text(19, '4.1')), [
    ['本次测量显示接缝宽度为 14 毫米,未发现明显沉降或位移。', '本次测量显示接缝宽度为 19 毫米,未发现明显沉降或位移。'],
    ['修订后水位警戒线调整至 3.8 米,所有值班人员须按新规记录读数。', '修订后水位警戒线调整至 4.1 米,所有值班人员须按新规记录读数。'],
  ])
  assert.deepEqual(rows(page('北口のフェリーは毎朝六時に出', '発します。切符は窓口で買えます。'), page('北口のフェリーは毎朝七時に出', '発します。切符は窓口で買えます。')),
    [['北口のフェリーは毎朝六時に出発します。', '北口のフェリーは毎朝七時に出発します。']])
  // The marks still point at the changed characters after the line break is gone.
  const [change] = changedSentences(page('北侧防波堤已完成结构复', '核检查14次。'), page('北侧防波堤已完成结构复', '核检查19次。'), { lines: 'page' }).textChanges
  assert.equal(change.before, '北侧防波堤已完成结构复核检查14次。')
  assert.deepEqual(change.marks.before.map(({ start, end }) => [...change.before].slice(start, end).join('')), ['14'])
  // The same sentence wrapped at another place is no change, also next to a move.
  assert.deepEqual(rows(page('北侧防波堤已完成结构复核检', '查工作。', 'The morning ferry stops at the pier.'),
    page('The morning ferry stops at the pier.', '北侧防波堤已完成结', '构复核检查工作。')), [])
})

test('a short Chinese heading, a finished sentence and a list keep their own line', () => {
  const body = page('北侧防波堤已完成结构复核,本次测量显示接缝宽', '度没有变化。')
  assert.deepEqual(rows(page('开放时间', body), page('停运时间', body)), [['开放时间', '停运时间']])
  assert.deepEqual(rows(page('已完成复核。', '数据存档。'), page('已完成复核。', '数据删除。')), [['数据存档。', '数据删除。']])
  assert.deepEqual(rows(page('准备物品', '- 救生衣', '- 绳索'), page('准备物品', '- 救生衣', '- 手套')), [['- 绳索', '- 手套']])
})
