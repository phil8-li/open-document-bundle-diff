import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { changedSentences, indexNumbering, stripNumberingPair } from '../src/bundle/sentences.js'
import { makePdf, makeZip, docxFiles, xlsxFiles } from './document-fixtures.js'

const zip = (files) => openZipBundle(makeZip(files))
const diff = (a, b, options) => compareBundles(zip(a), zip(b), options)
const docx = (word, rsid, core = '') => makeZip(docxFiles(
  `<w:p/><w:p w:rsidR="${rsid}"><w:r><w:t>Visit the ${word}.</w:t></w:r></w:p>`, { 'docProps/core.xml': core },
))
const pdf = (text, rotate) => makePdf([{ text, rotate }])

test('groups word hunks by sentence with code point marks and deterministic line breaking', () => {
  const before = 'Intro.\n⛅ 🌤 Cold winds and rain! Next.'
  const after = 'Intro.\n⛅ 🌤 Warm winds and sun! Next.'
  const { textChanges } = changedSentences(before, after, { lines: 'soft' })
  assert.equal(textChanges.length, 1)
  const [change] = textChanges
  assert.equal(change.before, '⛅ 🌤 Cold winds and rain!')
  assert.deepEqual(change.afterAt, { line: 2 })
  assert.deepEqual(change.marks.before.map(({ start, end }) => [...change.before].slice(start, end).join('')), ['Cold', 'rain'])
  const prefix = 'A passage that breaks in the middle of the\n'
  for (const lines of ['hard', 'soft']) {
    const { textChanges: [item] } = changedSentences(`${prefix}blue sky.`, `${prefix}pink sky.`, { lines })
    assert.equal(item.before, lines === 'hard' ? 'blue sky.' : `${prefix.trim()} blue sky.`)
  }
  const { textChanges: [japanese] } = changedSentences('太陽。晴天！', '太陽。雨天！')
  assert.equal(japanese.after, '雨天！')
})

test('sentence insertion, word insertion and clipped long sentences retain usable marks', () => {
  const added = changedSentences('One. Three.', 'One. Two. Three.').textChanges[0]
  assert.equal(added.before, null)
  assert.equal(added.after, 'Two.')
  assert.equal(changedSentences('One day.', 'One sunny day.').textChanges[0].before, 'One day.')
  assert.equal(changedSentences('Hello world\nNext.', 'Hello world today\nNext.').textChanges[0].before, 'Hello world')
  assert.equal(changedSentences('Hello world today\nNext.', 'Hello world\nNext.').textChanges[0].after, 'Hello world')
  assert.equal(changedSentences('One. Three.', 'One. Big Three.').textChanges[0].before, 'Three.')
  const a = 'sky '.repeat(150) + 'blue ' + 'sea '.repeat(150)
  const change = changedSentences(a, a.replace('blue', 'green')).textChanges[0]
  assert.ok(change.before.length <= 500)
  assert.match(change.after, /^….*green.*…$/)
  const [{ start, end }] = change.marks.after
  assert.equal(change.after.slice(start, end), 'green')
})

test('PDF numbering stripping drops shifted page counters without hiding years or body numbers', () => {
  const makeSet = (texts) => ({ document: 'd', version: '1', complete: true, pages: texts.map((text, index) => ({ index, content: `k${index}`, text })) })
  const before = makeSet([
    'Weather log 2025\nPage 1 of 4\nFirst day.',
    'Weather log 2025\nPage 2 of 4\nCounted 4 clouds and 10 birds.',
    'Weather log 2025\nPage 3 of 4\nThird day.',
    'Weather log 2025\nPage 4 of 4\nFourth day.',
  ])
  const after = makeSet([
    'Cover page',
    'Weather log 2025\nPage 2 of 5\nFirst day.',
    'Weather log 2026\nPage 3 of 5\nCounted 5 clouds and 10 birds.',
    'Weather log 2025\nPage 4 of 5\nThird day.',
    'Weather log 2025\nPage 5 of 5\nFourth day.',
  ])
  const [left, right] = stripNumberingPair(indexNumbering(before), 1, indexNumbering(after), 2, before.pages[1].text, after.pages[2].text)
  const { textChanges } = changedSentences(left, right, { lines: 'soft', cancelMoves: true })
  assert.deepEqual(textChanges.map((c) => [c.before, c.after]), [
    ['Weather log 2025', 'Weather log 2026'],
    ['Counted 4 clouds and 10 birds.', 'Counted 5 clouds and 10 birds.'],
  ])
})

test('PDF move cancellation drops reordered blocks, pairs moved edits and keeps real punctuation edits', () => {
  const col1 = 'The harbor ferry runs every twenty minutes in fair weather.\nCheck the pier sign before boarding.'
  const col2Before = 'Alerting triggers when wind speed exceeds 45 knots along the outer bay.'
  const col2After = 'Alerting triggers when wind speed exceeds 60 knots along the outer bay.'
  const before = `${col1}\n${col2Before}`
  const afterPureMove = `${col2Before}\n${col1}`
  const afterMoveAndEdit = `${col2After}\n${col1}`
  assert.equal(changedSentences(before, afterPureMove, { cancelMoves: true }).textChanges.length, 0)
  assert.ok(changedSentences(before, afterPureMove, { cancelMoves: false }).textChanges.length > 0)
  const paired = changedSentences(before, afterMoveAndEdit, { cancelMoves: true }).textChanges
  assert.equal(paired.length, 1)
  assert.equal(paired[0].before, col2Before)
  assert.equal(paired[0].after, col2After)
  assert.deepEqual(paired[0].marks.before.map(({ start, end }) => paired[0].before.slice(start, end)), ['45'])
  assert.deepEqual(paired[0].marks.after.map(({ start, end }) => paired[0].after.slice(start, end)), ['60'])
  const punct = changedSentences('Bring a warm coat.\nThe harbor ferry runs every twenty minutes.', 'The harbor ferry runs every twenty minutes.\nBring a warm coat!', { cancelMoves: true }).textChanges
  assert.equal(punct.length, 1)
  assert.equal(punct[0].before, 'Bring a warm coat.')
  assert.equal(punct[0].after, 'Bring a warm coat!')
})

test('common roots, extension-sensitive whitespace, encoding, byte-only coverage and omitted changes', async () => {
  const report = await diff({
    'first/log.txt': 'Rain.\nDay two.\nDay three.', 'first/sky.md': ' blue\n \n sky ',
    'first/map.csv': 'a, b', 'first/picture': [0, 1], 'first/list': Buffer.from('\ufeffnotes', 'utf16le'),
  }, {
    'second/log.txt': 'Sun.\nDay 2.\nDay 3.', 'second/sky.md': 'blue sky',
    'second/map.csv': 'a,b', 'second/picture': [0, 2], 'second/list': 'notes',
  }, { includeUnchanged: true, maxTextChanges: 1 })
  assert.equal(report.before.root, 'first')
  assert.equal(report.after.root, 'second')
  assert.deepEqual(report.changed.map((x) => x.beforePath), ['log.txt', 'map.csv', 'picture'])
  assert.equal(report.changed[0].details.textChangesOmitted, 2)
  assert.equal(report.changed[0].details.textChanges.length, 1)
  assert.equal(report.changed[2].details.coverage, 'bytes')
  assert.deepEqual(report.unchanged.map((x) => [x.afterPath, x.sameBytes]), [['list', false], ['sky.md', false]])
  assert.equal(report.unchangedCount, 2)
  assert.equal(report.complete, true)
})

test('ID beats path, equal bytes still pair without suggestions, and copies are tentative', async () => {
  const report = await diff({ a: 'red', b: 'blue', c: 'green', d: 'green' }, { a: 'blue', b: 'pink', e: 'green', f: 'green' }, {
    ids: { before: { a: '1', b: '2' }, after: { b: '1', a: '2' } }, suggest: false,
  })
  assert.deepEqual(report.renamed.map((x) => [x.beforePath, x.afterPath, x.identity.inferred, x.contentChanged, x.ambiguous]), [
    ['a', 'b', false, true, false], ['b', 'a', false, false, false],
    ['c', 'e', true, false, true], ['d', 'f', true, false, true],
  ])
  assert.equal(report.renamed[2].ambiguity.reason, 'identicalCopies')
  assert.equal('unchanged' in report, false)
  const replaced = await diff({ a: 'red' }, { a: 'red' }, { ids: { before: { a: '1' }, after: { a: '2' } } })
  assert.equal(replaced.added.length, 1)
  assert.equal(replaced.removed.length, 1)
})

test('wrapper root stripping never assigns one ID to two files', async () => {
  const report = await diff(
    { 'a/x.txt': 'first', 'a/a/x.txt': 'second' },
    { 'x.txt': 'first', 'a/x.txt': 'second-edited' },
    { ids: { before: { 'a/x.txt': 'doc-1' }, after: { 'x.txt': 'doc-1' } }, includeUnchanged: true },
  )
  assert.equal(report.before.root, 'a')
  assert.equal(report.unchangedCount, 1)
  assert.deepEqual(report.unchanged.map((entry) => [entry.beforePath, entry.afterPath, entry.identity.basis]), [['x.txt', 'x.txt', 'id']])
  assert.deepEqual(report.changed.map((entry) => [entry.beforePath, entry.afterPath, entry.identity.basis]), [['a/x.txt', 'a/x.txt', 'path']])
})

test('large identical-copy groups cap ambiguity alternatives without quadratic growth', async () => {
  const before = {}
  const after = {}
  for (let i = 0; i < 1000; i += 1) {
    before[`a-${String(i).padStart(4, '0')}.txt`] = 'same'
    after[`b-${String(i).padStart(4, '0')}.txt`] = 'same'
  }
  const report = await diff(before, after, { suggest: false })
  assert.equal(report.renamed.length, 1000)
  for (const entry of report.renamed) {
    assert.equal(entry.ambiguous, true)
    assert.ok(entry.ambiguity.alternatives.before.length <= 20)
    assert.ok(entry.ambiguity.alternatives.after.length <= 20)
  }
})

test('whitespace changes inside structured text formats are reported as line changes', async () => {
  const report = await diff(
    { 'data.json': '{"name":"A B"}', 'rows.jsonl': '{"a":"x y"}\n{"b":"1 2"}', 'doc.xml': '<p>a b</p>', 'page.html': '<pre>a b</pre>' },
    { 'data.json': '{"name":"A  B"}', 'rows.jsonl': '{"a":"x y"}\n{"b":"1  2"}', 'doc.xml': '<p>a  b</p>', 'page.html': '<pre>a  b</pre>' },
  )
  assert.equal(report.unchangedCount, 0)
  assert.deepEqual(report.changed.map((entry) => entry.afterPath), ['data.json', 'doc.xml', 'page.html', 'rows.jsonl'])
  for (const entry of report.changed) {
    assert.equal(entry.details.textChanges.length, 1, entry.afterPath)
    assert.ok(entry.details.textChanges[0].before !== entry.details.textChanges[0].after)
    assert.ok(entry.details.textChanges[0].marks.after.length > 0)
  }
  assert.deepEqual(report.changed[3].details.textChanges[0].afterAt, { line: 2 })
})

test('every listed file is accounted for exactly once even with repeated keys and moves', async () => {
  for (let i = 1; i < 50; i++) {
    const files = (n) => Object.fromEntries(Array.from({ length: n % 12 }, (_, k) => [`${(n + k) % 13}.txt`, String((n ^ k) % 4)]))
    const a = files(i)
    const b = files(3 * i + 1)
    const report = await diff(a, b, { includeUnchanged: true })
    const entries = ['changed', 'added', 'removed', 'renamed', 'unread', 'unchanged'].flatMap((k) => report[k])
    for (const [key, side] of [['beforePath', a], ['afterPath', b]]) {
      assert.deepEqual(entries.map((entry) => entry[key]).filter(Boolean).sort(), Object.keys(side).sort())
    }
  }
})

test('unlisted folders prevent inferred removals and unread bytes never count as unchanged', async () => {
  const before = zip({ 'readme.txt': 'text', 'broken.pdf': '', 'map.txt': [0xff], 'old.docx': 'not a document' })
  const after = { ...zip({ 'broken.pdf': '', 'map.txt': [0xff], 'new.docx': 'not a document' }), unlisted: ['elsewhere'] }
  const report = await compareBundles(before, after)
  assert.equal(report.unchangedCount, 0)
  assert.deepEqual(report.unread.map((x) => [x.format, x.reason, x.side, x.sameBytes]), [
    ['pdf', 'damaged', 'both', true], ['text', 'unknownEncoding', 'both', true],
    ['docx', 'damaged', 'both', true], ['text', 'folderNotListed', 'after', null],
  ])
  assert.equal(report.complete, false)
  assert.equal(report.removed.length, 0)
  assert.equal(report.after.complete, false)
})

test('Office ignores save noise, provides one-based Word paragraph locations and lists changed parts', async () => {
  const workbook = (strings, index) => makeZip(xlsxFiles([{ name: 'Rain', id: '1', rows: `<row r="1"><c r="A1" t="s"><v>${index}</v></c></row>` }], strings))
  const report = await diff({
    'notes.docx': docx('beach', 1), same: docx('forest', 1), weather: workbook(['Sun', 'Rain'], 0),
    styles: makeZip(docxFiles('<w:p/>', { 'word/styles.xml': '<a/>' })),
  }, {
    'notes.docx': docx('trail', 2), same: docx('forest', 2, 'saved'), weather: workbook(['Rain', 'Sun'], 1),
    styles: makeZip(docxFiles('<w:p/>', { 'word/styles.xml': '<b/>' })),
  })
  assert.equal(report.unchangedCount, 2)
  assert.deepEqual(report.changed[0].details.textChanges[0].beforeAt, { part: 'word/document.xml', paragraph: 2 })
  assert.deepEqual(report.changed[1].details.otherParts, ['word/styles.xml'])
  const pptx = (label) => makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    'ppt/presentation.xml': `<?xml version="1.0"?><p:presentation xmlns:p="urn:p">${label}</p:presentation>`,
  })
  const otherZip = await diff({ 'slides.pptx': pptx('a'), 'archive.zip': makeZip({ 'x.txt': '1' }) }, { 'slides.pptx': pptx('b'), 'archive.zip': makeZip({ 'x.txt': '1' }) })
  assert.equal(otherZip.unread.length, 0)
  assert.equal(otherZip.unchangedCount, 1)
  assert.deepEqual(otherZip.changed.map((x) => [x.afterPath, x.format, x.details.coverage]), [['slides.pptx', 'other', 'bytes']])
})

test('a rotated page is not a text edit; PDF text follows pages, including with an async extractor', async () => {
  const a = pdf('Meet at the station on Friday for the trip.')
  const b = pdf('Meet at the station on Monday for the trip.')
  const report = await diff({ trip: a, view: a }, { trip: b, view: pdf('Meet at the station on Friday for the trip.', 90) })
  const [edit, turn] = report.changed
  assert.equal(edit.details.pages[0].kind, 'edited')
  assert.deepEqual(edit.details.textChanges[0].afterAt, { page: 1 })
  assert.equal(turn.details.pages[0].kind, 'rotated')
  assert.deepEqual(turn.details.textChanges, [])
  let calls = 0
  const equal = await diff({ trip: a }, { trip: a }, { pdfText: async () => { calls++; return ['text'] } })
  assert.equal(calls, 1)
  assert.equal(equal.unchangedCount, 1)
  for (const pdfText of [async () => [], () => { throw new Error('private message') }]) {
    const bad = await diff({ trip: a }, { trip: b }, { pdfText })
    assert.equal(bad.unread[0].reason, 'extractorFailed')
    assert.doesNotMatch(JSON.stringify(bad), /private message/)
  }
  assert.equal((await diff({ trip: a }, {}, { pdfText: 'none' })).unread[0].reason, 'textNotDecoded')
})

test('nested adapter limits and encryption are per-file unread reasons', async () => {
  const cfb = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from('EncryptedPackage', 'utf16le')])
  const locked = makePdf([{ text: 'Notes' }], { trailer: '/Encrypt 12 0 R' })
  const report = await diff({ 'locked.pdf': locked, 'book.xlsx': cfb, 'long.pdf': makePdf([{ text: 'One' }, { text: 'Two' }]), 'ok.txt': 'A' }, {}, { limits: { document: { maxPages: 1 } } })
  assert.deepEqual(report.unread.map((entry) => entry.reason), ['encrypted', 'encrypted', 'tooLarge'])
  assert.equal(report.removed.length, 1)
})

test('options, abort and progress are checked even with opened sources', async () => {
  for (const options of [null, { unknown: true }, { pdfText: true }, { maxTextChanges: -1 }, { suggest: 0 },
    { limits: { document: { what: 1 } } }, { ids: { before: { a: 'x', b: 'x' }, after: {} } }]) {
    await assert.rejects(diff({}, {}, options), /invalid options/)
  }
  const controller = new AbortController()
  const counts = []
  await assert.rejects(diff({ a: 'day' }, { a: 'night' }, { signal: controller.signal,
    onProgress(done, total) { counts.push([done, total]); if (done) controller.abort() },
  }), { name: 'AbortError' })
  assert.deepEqual(counts.at(-1), [1, 2])
})

test('report formatting protects names and content; JSON is lossless and text notes omissions', async () => {
  const report = await diff({ 'a*\u202e.txt': 'Sunny.\nRain.' }, { 'a*\u202e.txt': '<sun>\u200b.\nSnow.' })
  assert.deepEqual(JSON.parse(formatBundleReport(report, { format: 'json' })), report)
  const text = formatBundleReport(report, { maxChangesPerFile: 1 })
  assert.match(text, /\\u\{202e\}/i)
  assert.match(text, /\\u\{200b\}/i)
  assert.match(text, /1 .*omitted/)
  const md = formatBundleReport(report, { format: 'markdown' })
  assert.doesNotMatch(md, /<sun>|\u200b|\u202e/)
  assert.match(md, /a\\\*/)
  assert.throws(() => formatBundleReport(report, { format: 'html' }), /invalid options/)
})

test('CLI reports examples, optional status and one-line errors without paths', () => {
  const run = (...args) => spawnSync(process.execPath, ['bin/bundle-diff.mjs', ...args], { encoding: 'utf8' })
  const paths = ['examples/before', 'examples/after']
  const normal = run(...paths)
  assert.equal(normal.status, 0, normal.stderr)
  for (const section of ['CHANGED', 'ADDED', 'REMOVED', 'RENAMED', 'NOT READ']) assert.ok(normal.stdout.includes(section))
  const json = run(...paths, '--format', 'json', '--exit-code')
  assert.equal(json.status, 1)
  assert.equal(JSON.parse(json.stdout).changed.length, 3)
  assert.equal(run('--help').status, 0)
  assert.match(run('--version').stdout.trim(), /^\d+\.\d+\.\d+/)
  assert.equal(run(paths[0], paths[0], '--pdf-text', 'none', '--no-suggest').status, 0)
  assert.equal(run(...paths, '--max-changes', '-1').status, 2)
  const failed = run('absent-folder', paths[0])
  assert.equal(failed.status, 2)
  assert.equal(failed.stderr.trim().split('\n').length, 1)
  assert.doesNotMatch(failed.stderr, /absent-folder/)
})

test('BD-19 integration: live spreadsheet cell diff, reorganization, and moved+edited PDF pages are wired', async () => {
  const features = await import('../src/bundle/features.js')
  assert.equal(typeof features.compareXlsxCells, 'function')
  assert.equal(typeof features.proposeBundleReorganization, 'function')
  assert.deepEqual(features.movedPages, { matchMovedEdited: true })

  // End-to-end: renamed + edited XLSX workbook reports cell diff + rename with contentChanged: true
  const row = (r, a, b) => `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${a}</t></is></c><c r="B${r}"><v>${b}</v></c></row>`
  const rowsA = [
    row(1, 'Station', 1),
    row(2, 'Harbor Point Weather Observation Log', 12),
    row(3, 'Pine Ridge Morning Rainfall Reading', 18),
    row(4, 'Cedar Valley Afternoon Wind Gusts', 24),
    row(5, 'Willow Bend Evening Pressure Trend', 1012),
  ].join('')
  const rowsB = rowsA.replace('<v>24</v>', '<v>29</v>')
  const xlsxBefore = makeZip(xlsxFiles([{ id: 1, name: 'March', rows: rowsA }]))
  const xlsxAfter = makeZip(xlsxFiles([{ id: 1, name: 'March', rows: rowsB }]))

  // End-to-end: split & merge suggestions alongside renamed+edited text and XLSX
  const part1 = 'Spring garden journal covering early tomato sowing in cold frames, potting soil temperature checks, and watering schedule for March seedlings.'
  const part2 = 'Autumn orchard pruning notes covering apple branch thinning, winter mulch spreading, compost layering, and tool oiling before first frost.'
  const before = zip({
    'weather-draft.xlsx': xlsxBefore,
    'handbook.md': `${part1}\n\n${part2}\n`,
  })
  const after = zip({
    'weather-final.xlsx': xlsxAfter,
    'spring-garden.md': `${part1}\n`,
    'autumn-orchard.md': `${part2}\n`,
  })
  const report = await compareBundles(before, after)
  assert.equal(report.renamed.length, 1)
  assert.equal(report.renamed[0].beforePath, 'weather-draft.xlsx')
  assert.equal(report.renamed[0].afterPath, 'weather-final.xlsx')
  assert.equal(report.renamed[0].contentChanged, true)
  assert.equal(report.renamed[0].identity.inferred, true)
  assert.equal(report.renamed[0].details.cells.length, 1)
  assert.equal(report.renamed[0].details.cells[0].afterRef, 'B4')
  assert.equal(report.renamed[0].details.cells[0].beforeValue, 24)
  assert.equal(report.renamed[0].details.cells[0].afterValue, 29)
  assert.equal(report.suggestions.length, 1)
  assert.equal(report.suggestions[0].kind, 'split')
  assert.deepEqual(report.suggestions[0].before, ['handbook.md'])
  assert.deepEqual(report.suggestions[0].after, ['autumn-orchard.md', 'spring-garden.md'])
  assert.equal(report.removed.length, 1)
  assert.equal(report.removed[0].suggestedBy, report.suggestions[0].candidateId)
})
