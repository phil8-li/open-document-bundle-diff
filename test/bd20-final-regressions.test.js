import test from 'node:test'
import assert from 'node:assert/strict'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { parseAdapterLimits } from '../src/adapters/common.js'
import { compareNotes } from '../src/bundle/notes.js'
import { otherWordChanges } from '../src/bundle/office-rest.js'
import { readRtf } from '../src/bundle/rtf.js'
import { changedSentences } from '../src/bundle/sentences.js'
import { docxFiles, makeZip, rels, xlsxFiles } from './document-fixtures.js'

// One test or more for each finding of the last review of BD-20. Each of them fails without its fix.

const bundle = (files) => openZipBundle(makeZip(files))
const compareFiles = (name, before, after) => compareBundles(bundle({ [name]: before }), bundle({ [name]: after }))
const pairs = (details) => details.textChanges.map((c) => [c.before, c.after])
const milliseconds = (run) => {
  const start = performance.now()
  run()
  return performance.now() - start
}
/** The best of three runs, because other work on the machine can only make a run slower. */
const fastest = (run) => Math.min(...[1, 2, 3].map(() => milliseconds(run)))

// --- RTF ----------------------------------------------------------------------

test('RTF: the Unicode text in the same group as the plain one is read without a crash', async () => {
  const text = (rtf) => readRtf(Buffer.from(rtf, 'latin1'))?.text
  assert.equal(text('{\\rtf1 {\\upr\\*\\ud hello}}'), 'hello')
  assert.equal(text('{\\rtf1 {\\upr{plain}{\\*\\ud hello}}}'), 'hello')
  assert.equal(text('{\\rtf1 a{\\upr\\*\\ud b{\\pict 01}c}d}'), 'abcd')
  const report = await compareFiles('a.rtf', '{\\rtf1 {\\upr\\*\\ud hello}}', '{\\rtf1 {\\upr\\*\\ud goodbye}}')
  assert.deepEqual(pairs(report.changed[0].details), [['hello', 'goodbye']])
})

test('RTF: an error in the reader makes one file damaged and never ends the comparison', async (t) => {
  // Small builds of Node.js have no table for Japanese, and then the decoder throws.
  const { TextDecoder } = globalThis
  t.after(() => { globalThis.TextDecoder = TextDecoder })
  globalThis.TextDecoder = class extends TextDecoder {
    constructor(label, options) {
      if (label === 'shift_jis') throw new RangeError('not supported')
      super(label, options)
    }
  }
  const rtf = (word) => `{\\rtf1\\ansicpg932 \\'93\\'fa ${word}}`
  const report = await compareBundles(bundle({ 'a.rtf': rtf('one'), 'b.txt': 'one' }), bundle({ 'a.rtf': rtf('two'), 'b.txt': 'two' }))
  assert.deepEqual(report.unread.map((entry) => [entry.beforePath, entry.format, entry.reason, entry.side]), [['a.rtf', 'text', 'damaged', 'both']])
  assert.deepEqual(report.changed.map((entry) => entry.beforePath), ['b.txt'])
})

test('RTF: characters in a code page that is not known are never read as Windows-1252', async () => {
  for (const page of [437, 850, 852, 10001, 1361, 0]) {
    const rtf = (code) => `{\\rtf1\\ansi\\ansicpg${page} caf\\'${code}}`
    const report = await compareFiles('a.rtf', rtf('82'), rtf('8a'))
    assert.deepEqual([report.unread.map(({ reason, side }) => [reason, side]), report.changed.length], [[['unknownEncoding', 'both']], 0], `${page}`)
    // Plain ASCII is the same in all of them.
    const ascii = await compareFiles('a.rtf', `{\\rtf1\\ansi\\ansicpg${page} tea}`, `{\\rtf1\\ansi\\ansicpg${page} cake}`)
    assert.deepEqual([pairs(ascii.changed[0].details), ascii.complete], [[['tea', 'cake']], true], `${page}`)
  }
  // A code page that is known, a Unicode escape and a font with its own code page still work.
  const read = (rtf) => readRtf(Buffer.from(rtf, 'latin1'))
  assert.deepEqual([read("{\\rtf1\\ansicpg1251 \\'e4}").text, read("{\\rtf1\\ansicpg437\\ansicpg1252 \\'e4}").text], ['д', 'ä'])
  assert.deepEqual([read("{\\rtf1\\ansi\\ansicpg \\'e4}").text, read("{\\rtf1\\ansicpg437 \\u228\\'84}").text], ['ä', 'ä'])
  const font = read("{\\rtf1\\ansicpg437{\\fonttbl{\\f1\\fcharset204 A;}}\\f1 \\'e4}")
  assert.deepEqual([font.text, font.unknownEncoding], ['д', false])
})

test('RTF: a star counts only for the word right after it, so it never hides visible text', async () => {
  const text = (rtf) => readRtf(Buffer.from(rtf, 'latin1')).text
  assert.equal(text('{\\rtf1 {\\* hello}\\b visible text}'), ' hellovisible text')
  for (const start of ['{\\* hello}', '{\\*}', '\\*{\\b x}', '\\*x', "\\*\\'41", '\\*\\~']) {
    assert.match(text(`{\\rtf1 ${start}\\b visible text}`), /visible text$/, start)
    const report = await compareFiles('a.rtf', `{\\rtf1 ${start}\\b visible text}`, `{\\rtf1 ${start}\\b hidden text}`)
    assert.equal(report.changed[0].details.textChanges.length, 1, start)
  }
  // A line break in the file is no character, so the star still counts after one.
  assert.equal(text('{\\rtf1 {\\*\r\n\\generator Tool 1;}visible}'), 'visible')
})

test('RTF: a file that became plain text, or the other way round, is never unchanged', async () => {
  const [rtf, plain] = ['{\\rtf1 {\\b Pay} 14 days.}', 'Pay 14 days.']
  for (const [before, after] of [[rtf, plain], [plain, rtf]]) {
    const report = await compareFiles('a.doc', before, after)
    assert.equal(report.unchangedCount, 0)
    assert.deepEqual([report.changed[0].details.textChanges, report.changed[0].details.formattingChanged], [[], true])
    assert.match(formatBundleReport(report), /a\.doc\n {4}formatting or other non-text content changed$/m)
  }
  assert.equal((await compareFiles('a.doc', rtf, rtf.replace('1 ', '1\n'))).unchangedCount, 1)
})

// --- Word ---------------------------------------------------------------------

const run = (text, props = '') => `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`
const p = (...runs) => `<w:p>${runs.join('')}</w:p>`
const list = (length, paragraph) => Array.from({ length }, (_, n) => paragraph(n)).join('')
const docx = (body) => makeZip(docxFiles(body))
const limits = parseAdapterLimits()
const otherAspects = (before, after, limit = limits) => otherWordChanges(docx(before), docx(after), ['word/document.xml'], limit).get('word/document.xml') ?? []

test('Word: many rewritten paragraphs beside new ones compare in near-linear time', () => {
  for (const [name, before, after, aspects] of [
    ['another format', (n) => p(run(`old${n} one`, '<w:b/>')), (n) => p(run(`new${n} two`, '<w:i/>')), ['formatting']],
    ['the same formats on other words', (n) => p(run(`shared old${n}`, '<w:b/>'), run(' tail')), (n) => p(run(`new${n}`, '<w:b/>'), run(' shared tail')), ['formatting']],
    // Here the format is not known to have changed until the end, so each search may look through all the others.
    ['pictures between them', (n) => p(run(`shared old${n}`, '<w:b/>'), run(' tail')),
      (n) => n % 2 ? p(run(`new${n}`, '<w:b/>'), run(' shared tail')) : p('<w:r><w:drawing/></w:r>', run(`new${n}`, '<w:b/>'), run(' shared tail')), ['formatting', 'objects']],
  ]) {
    const measure = (size) => {
      const [one, two] = [docx(list(size, before)), docx(list(size * 2, after))]
      return fastest(() => assert.deepEqual(otherWordChanges(one, two, ['word/document.xml'], limits).get('word/document.xml'), aspects, name))
    }
    measure(100)
    const [small, large] = [measure(800), measure(3200)]
    assert.ok(small < 500, `${name}: 800 against 1600 paragraphs took ${small} ms`)
    assert.ok(large < Math.max(small, 20) * 10, `${name}: ${small} ms grew to ${large} ms for 4 times the paragraphs`)
  }
})

test('Word: a rewritten paragraph is still compared with the first one that looks like it', () => {
  const picture = '<w:r><w:drawing/></w:r>'
  const bold = '<w:b/>'
  // The new first paragraph has another format, but the old one stands after it.
  assert.deepEqual(otherAspects(p(run('Keep 18 meters.')), p(run('Read this.', bold)) + p(run('Keep 22 meters.'))), [])
  assert.deepEqual(otherAspects(p(run('Read this.', bold)) + p(run('Keep 22 meters.')), p(run('Keep 18 meters.'))), [])
  // A new picture is named, also when the paragraph with it is new.
  assert.deepEqual(otherAspects(p(run('Keep 18 meters.')), p(picture, run('Read this.')) + p(run('Keep 22 meters.'))), ['objects'])
  // The format that both have stands on another word in the first of them, and on the same one in the second.
  const [first, second] = [p(run('Now', bold), run(' Keep 22 meters.')), p(run('Keep', bold), run(' 22 meters.'))]
  assert.deepEqual(otherAspects(p(run('Keep', bold), run(' 18 meters.')), first + second), [])
  assert.deepEqual(otherAspects(p(run('Keep', bold), run(' 18 meters.')), first + first), ['formatting'])
  // An empty paragraph has no words with a format.
  assert.deepEqual(otherAspects(p(run('Keep', bold)), p()), [])
  assert.deepEqual(otherAspects(p(), p(run('x', bold)) + p(picture)), ['objects'])
})

test('Word: more than 150,000 new paragraphs do not overflow the call stack', () => {
  assert.deepEqual(otherAspects(p(run('a')), p(run('b')) + list(150_000, () => p(run('c'))), parseAdapterLimits({ maxCompressionRatio: 10_000 })), [])
})

// --- PDF ----------------------------------------------------------------------

test('PDF: a page of more than 150,000 lines with a Chinese character does not overflow the call stack', () => {
  const text = '北\n' + 'a\n'.repeat(150_000)
  const { textChanges } = changedSentences(`${text}Pay 14 days.`, `${text}Pay 10 days.`, { lines: 'page', cancelMoves: true })
  assert.equal(textChanges.length, 1)
  assert.match(textChanges[0].before, /Pay 14 days\.$/)
  assert.match(textChanges[0].after, /Pay 10 days\.$/)
})

// --- Excel --------------------------------------------------------------------

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const num = (ref, v, style) => `<c r="${ref}"${style === undefined ? '' : ` s="${style}"`}><v>${v}</v></c>`
const row = (n, ...cells) => `<row r="${n}">${cells.join('')}</row>`
/** `values`: one row for each, and none for null. */
const rows = (...values) => values.map((v, n) => v === null ? '' : row(n + 1, num(`A${n + 1}`, v), num(`B${n + 1}`, v * 7))).join('')
function book({ sheet, tail = '', notes = null, extra = {} }) {
  const files = xlsxFiles([{ id: 1, name: 'Traffic', rows: '' }], [], { ...extra, ...(notes && {
    'xl/worksheets/_rels/sheet1.xml.rels': rels([['rId3', 'comments', '../comments1.xml']]),
    'xl/comments1.xml': `<comments xmlns="${S}"><authors><author>Ann</author></authors><commentList>${notes
      .map(([ref, text]) => `<comment ref="${ref}" authorId="0"><text><t>${text}</t></text></comment>`).join('')}</commentList></comments>`,
  }) })
  files['xl/worksheets/sheet1.xml'] = `<worksheet xmlns="${S}"><sheetData>${sheet}</sheetData>${tail}</worksheet>`
  return makeZip(files)
}
const excel = async (before, after) => (await compareFiles('a.xlsx', book(before), book(after))).changed[0].details
const noteRows = ({ notes = [] }) => notes.map((n) => [n.kind, n.beforeCell, n.afterCell, n.before, n.after])

test('Excel: the note of a deleted row is never paired with the edited note of the row that took its place', async () => {
  const before = { sheet: rows(10, 20, 30, 40), notes: [['A2', 'Ask Tom.'], ['A3', 'Count twice.']] }
  const deleted = (text) => ({ sheet: rows(10, 30, 40), notes: [['A2', text]] })
  assert.deepEqual(noteRows(await excel(before, deleted('Count three times.'))),
    [['edited', 'A3', 'A2', 'Count twice.', 'Count three times.'], ['removed', 'A2', null, 'Ask Tom.', null]])
  // Even if the note was changed to the words of the deleted one.
  assert.deepEqual(noteRows(await excel(before, deleted('Ask Tom.'))),
    [['edited', 'A3', 'A2', 'Count twice.', 'Ask Tom.'], ['removed', 'A2', null, 'Ask Tom.', null]])
  assert.deepEqual(noteRows(await excel(before, deleted('Count twice.'))), [['removed', 'A2', null, 'Ask Tom.', null]])
  // A note that was saved from the deleted row is still found.
  assert.deepEqual(noteRows(await excel(before, { sheet: rows(10, 30, 40), notes: [['A2', 'Count twice.'], ['B3', 'Ask Tom.']] })),
    [['moved', 'A2', 'B3', 'Ask Tom.', 'Ask Tom.']])
})

test('Excel: the note of a deleted empty row is not paired with the note of the row below it', async () => {
  const before = { sheet: rows(10, null, 30, 40), notes: [['A2', 'Left empty.'], ['A3', 'Count twice.']] }
  assert.deepEqual(noteRows(await excel(before, { sheet: rows(10, 30, 41), notes: [['A2', 'Count three times.']] })),
    [['edited', 'A3', 'A2', 'Count twice.', 'Count three times.'], ['removed', 'A2', null, 'Left empty.', null]])
  // An empty row that stayed keeps its note.
  assert.deepEqual(noteRows(await excel(before, { sheet: rows(10, null, 30, 41), notes: [['A2', 'Still empty.'], ['A3', 'Count twice.']] })),
    [['edited', 'A2', 'A2', 'Left empty.', 'Still empty.']])
})

test('Excel: a note on a row that was replaced in the same place did not move', async () => {
  const details = await excel({ sheet: rows(10, 20, 30, 40), notes: [['A2', 'Ask Tom.'], ['A4', 'x']] },
    { sheet: rows(10, 999, 30, 40), notes: [['A2', 'Ask Tom.'], ['A4', 'y']] })
  assert.deepEqual(noteRows(details), [['edited', 'A4', 'A4', 'x', 'y']])
  // The same with a map that says that the row is gone.
  const file = (text) => book({ sheet: rows(10, 20), notes: [['A2', 'Ask Tom.'], ['A1', text]] })
  const sheet = { part: 'xl/worksheets/sheet1.xml', name: 'Traffic' }
  const { notes } = compareNotes(file('x'), file('y'), [{ before: sheet, after: sheet, mapRow: (n) => n === 2 ? null : n }], limits)
  assert.deepEqual(noteRows({ notes }), [['edited', 'A1', 'A1', 'x', 'y']])
})

test('Excel: many equal notes that moved are paired in order, without a list that shifts for each', (t) => {
  const size = 5000
  const sheet = { part: 'xl/worksheets/sheet1.xml', name: 'Traffic' }
  const file = (column) => book({ sheet: rows(1), notes: Array.from({ length: size }, (_, n) => [`${column}${n + 1}`, 'Same.']) })
  const [one, two] = [file('A'), file('B')]
  const { shift } = Array.prototype
  t.after(() => { Array.prototype.shift = shift })
  let steps = 0
  Array.prototype.shift = function () {
    steps += this.length
    return shift.call(this)
  }
  const { notes } = compareNotes(one, two, [{ before: sheet, after: sheet, mapRow: (n) => n }], limits)
  Array.prototype.shift = shift
  assert.equal(notes.length, size)
  assert.ok(notes.every((n, k) => n.kind === 'moved' && n.beforeCell === `A${k + 1}` && n.afterCell === `B${k + 1}`))
  assert.ok(steps < size * 10, `${steps} steps`)
})

test('Excel: a new extension of a sheet does not count as a change of the one before it', async () => {
  const ext = (uri, inner) => `<ext uri="{${uri}}">${inner}</ext>`
  const colors = ext(1, '<x14:conditionalFormattings xmlns:x14="x"><x14:conditionalFormatting><x14:cfRule/></x14:conditionalFormatting></x14:conditionalFormattings>')
  const checks = (n) => ext(2, `<x14:dataValidations xmlns:x14="x" count="${n}"/>`)
  const aspects = async (before, after) => (await excel({ sheet: rows(1), tail: `<extLst>${before}</extLst>` }, { sheet: rows(2), tail: `<extLst>${after}</extLst>` })).mixedParts?.[0].aspects
  assert.deepEqual(await aspects(colors, colors + checks(1)), ['dataValidation'])
  assert.deepEqual(await aspects(colors + checks(1), colors), ['dataValidation'])
  assert.deepEqual(await aspects(colors + checks(1), colors + checks(2)), ['dataValidation'])
  assert.deepEqual(await aspects(checks(1), colors + checks(1)), ['conditionalFormatting'])
  assert.equal(await aspects(colors + checks(1), checks(1) + colors), undefined)
})

test('Excel: a cell without a style is the same as one with style 0 when the workbook lists no styles', async () => {
  const extra = {
    'xl/_rels/workbook.xml.rels': rels([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'styles', 'styles.xml'], ['rIdS', 'sharedStrings', 'sharedStrings.xml']]),
    'xl/styles.xml': `<styleSheet xmlns="${S}"><cellXfs/></styleSheet>`,
  }
  const cells = (v, style) => ({ sheet: row(1, num('A1', v), num('B1', 5, style)), extra })
  assert.equal((await excel(cells(1), cells(2, 0))).mixedParts, undefined)
  assert.equal((await excel(cells(1, 0), cells(2))).mixedParts, undefined)
  assert.deepEqual((await excel(cells(1), cells(2, 1))).mixedParts[0].aspects, ['cellFormatting'])
})
