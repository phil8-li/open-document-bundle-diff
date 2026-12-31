import test from 'node:test'
import assert from 'node:assert/strict'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { docxFiles, makeZip } from './document-fixtures.js'
import { buildXrefPdf } from './oracle-helpers.js'

const compareFiles = async (name, before, after, options) =>
  compareBundles(openZipBundle(makeZip({ [name]: before })), openZipBundle(makeZip({ [name]: after })), options)
const pairs = (details) => details.textChanges.map((c) => [c.before, c.after])

// --- PDF pages without readable text -------------------------------------------

test('a changed PDF page whose text could not be read is never called a non-text change', async () => {
  const unread = (n) => ({ rawStream: `BT /F9 12 Tf 40 700 Td <0${n}0${n}> Tj ET` })
  const good = { text: 'Batch 402 is stored here.' }
  for (const [before, after, kind] of [
    [unread(1), unread(2), 'textNotRead'], [good, unread(2), 'textNotRead'], [unread(1), good, 'textNotRead'],
    [{ imageOnly: true, imageSeed: 'a' }, { imageOnly: true, imageSeed: 'b' }, 'textNotRead'],
  ]) {
    const first = { text: 'Read the first chapter.' }
    const report = await compareFiles('a.pdf', buildXrefPdf([first, before]), buildXrefPdf([first, after]))
    const [entry] = report.changed
    assert.deepEqual(entry.details.pages.map((row) => [row.kind, row.beforePage]), [[kind, 2]])
    const text = formatBundleReport(report)
    assert.match(text, /page 2: changed \(text could not be read\)/)
    assert.doesNotMatch(text, /non-text content changed/)
    assert.equal(report.complete, false)
  }
})

// --- OpenDocument ---------------------------------------------------------------

const odf = (kind, content, mimetype = `application/vnd.oasis.opendocument.${kind}`) => makeZip({ mimetype, 'content.xml': `<c>${content}</c>` })

test('OpenDocument files are listed as not read, whatever they are called', async () => {
  for (const [name, kind] of [['a.ods', 'spreadsheet'], ['a.odt', 'text'], ['a.odp', 'presentation'], ['a.ott', 'text-template'], ['plan', 'spreadsheet']]) {
    const report = await compareFiles(name, odf(kind, 'Maintenance'), odf(kind, 'Active'))
    assert.deepEqual(report.unread.map(({ reason, side, sameBytes }) => [reason, side, sameBytes]), [['unsupportedFormat', 'both', false]], name)
    assert.deepEqual([report.complete, report.unchangedCount, report.changed.length], [false, 0, 0], name)
    const text = formatBundleReport(report)
    assert.match(text, /1 not read, 0 unchanged/)
    assert.match(text, new RegExp(`${name.replace('.', '\\.')} {3}unsupported document format; only raw bytes compared \\(both\\) \\(different bytes\\)`))
  }
  const same = await compareFiles('a.ods', odf('spreadsheet', 'x'), odf('spreadsheet', 'x'))
  assert.deepEqual([same.unread[0].sameBytes, same.unchangedCount, same.complete], [true, 0, false])
})

test('a file that is OpenDocument by name only is compared by bytes and still counts as not read', async () => {
  const report = await compareFiles('a.odt', odf('', 'one', 'x'), odf('', 'two', 'x'))
  assert.deepEqual([report.unread[0].reason, report.changed[0].details.coverage, report.complete], ['unsupportedFormat', 'bytes', false])
})

test('other binary files, archives and slides are still compared by bytes without a warning', async () => {
  for (const [name, one, two] of [['a.bin', Buffer.from([0, 1]), Buffer.from([0, 2])], ['a.png', Buffer.from([0x89, 0x50, 0]), Buffer.from([0x89, 0x50, 1])],
    ['a.zip', makeZip({ x: '1' }), makeZip({ x: '2' })], ['a.epub', makeZip({ mimetype: 'application/epub+zip', x: '1' }), makeZip({ mimetype: 'application/epub+zip', x: '2' })]]) {
    const report = await compareFiles(name, one, two)
    assert.deepEqual([report.complete, report.unread.length, report.changed[0].details.coverage], [true, 0, 'bytes'], name)
  }
})

// --- RTF --------------------------------------------------------------------------

const rtf = (body, { head = '', fonts = '{\\f0\\fcharset0 Times;}' } = {}) => `{\\rtf1\\ansi\\ansicpg1252{\\fonttbl${fonts}}{\\colortbl;\\red0\\green0\\blue0;}${head}\n\\pard\\f0\\fs24 ${body}\n}`
const memo = (days, size = 24) => rtf(`Inspect crane cables every \n\\f0\\b\\fs${size} ${days} days\n\\b0  and record torque readings.\\\nStore spare shackles in Locker 3.\\par`)

test('RTF: an edit is reported as the words a reader sees', async () => {
  const report = await compareFiles('memo.rtf', memo(14), memo(10))
  const { details, format } = report.changed[0]
  assert.equal(format, 'text')
  assert.deepEqual(pairs(details), [['Inspect crane cables every 14 days and record torque readings.', 'Inspect crane cables every 10 days and record torque readings.']])
  assert.equal(details.formattingChanged, undefined)
  assert.doesNotMatch(formatBundleReport(report), /\\|fonttbl|Times/)
  const short = await compareFiles('memo.rtf', '{\\rtf1 {\\f0\\b 14 days}}', '{\\rtf1 {\\f0\\b 10 days}}')
  assert.deepEqual(pairs(short.changed[0].details), [['14 days', '10 days']])
  // The header decides, not the name.
  assert.deepEqual(pairs((await compareFiles('memo', memo(14), memo(10))).changed[0].details).length, 1)
})

test('RTF: a change of the font size is no text change, but it is not hidden', async () => {
  const report = await compareFiles('memo.rtf', memo(14, 24), memo(14, 28))
  assert.deepEqual(report.changed[0].details.textChanges, [])
  assert.equal(report.changed[0].details.formattingChanged, true)
  assert.match(formatBundleReport(report), /memo\.rtf\n {4}formatting or other non-text content changed$/m)
  const both = await compareFiles('memo.rtf', memo(14, 24), memo(10, 28))
  assert.deepEqual([both.changed[0].details.textChanges.length, both.changed[0].details.formattingChanged], [1, true])
  // What every save rewrites does not count.
  const saved = (n) => memo(14).replace('\\pard', `{\\*\\generator Tool ${n};}{\\info{\\revtim\\yr20${n}}}{\\*\\rsidtbl\\rsid${n}}\\pard\\rsid${n}`)
  assert.equal((await compareFiles('memo.rtf', saved(24), saved(25))).unchangedCount, 1)
})

test('RTF: escapes, encodings and hidden parts are read as Word reads them', async () => {
  const read = async (body, options) => {
    const report = await compareFiles('a.rtf', rtf('', options), rtf(body, options))
    return report.changed[0].details.textChanges.map((c) => c.after).join('|')
  }
  assert.equal(await read("caf\\'e9 \\'96 \\'935\\'94"), 'café – “5”')
  assert.equal(await read('\\uc1\\u26412?\\u27425? \\u8212 -x'), '本次 —x')
  assert.equal(await read("\\uc2\\u8212\\'81\\'5cz \\uc0\\u-10179\\u-8704 !"), '—z 😀!')
  assert.equal(await read('a\\tab b\\~c\\_d\\-e \\{f\\} \\\\ \\emdash\\ldblquote g\\rdblquote'), 'a b\u00a0c-de {f} \\ —“g”'.replace('a b', 'a\tb'))
  assert.equal(await read('one\\line two\\par three\\\nfour'), 'one|two|three|four')
  assert.equal(await read("\\f1\\'93\\'fa\\'96\\'7b\\f0  x", { fonts: '{\\f0\\fcharset0 A;}{\\f1\\fcharset128 B;}' }), '日本 x')
  assert.equal(await read('see {\\field{\\*\\fldinst HYPERLINK "https://a.example"}{\\fldrslt the map}} now{\\pict\\wmetafile8 0102}{\\*\\unknown zzz}'), 'see the map now')
  assert.equal(await read('\\bin3 }}}kept'), 'kept')
  assert.equal(await read('kept {\\deleted gone}{\\v here}'), 'kept here')
  assert.equal(await read('{\\listtext\\tab 1.}Item'), 'Item')
  // Headers and footnotes are text too, but they don't cut the sentence they stand in.
  assert.equal(await read('{\\header Draft log\\par}Water the{\\footnote At noon.} plants.'), 'Water the plants.|Draft log|At noon.')
})

test('RTF: a changed link target or picture is not hidden', async () => {
  const link = (to) => rtf(`see {\\field{\\*\\fldinst HYPERLINK "${to}"}{\\fldrslt the map}}`)
  for (const [one, two] of [[link('a'), link('b')], [rtf('x{\\pict 01}'), rtf('x{\\pict 02}')], [rtf('x{\\deleted a}'), rtf('x{\\deleted b}')]]) {
    const report = await compareFiles('a.rtf', one, two)
    assert.deepEqual([report.changed[0].details.textChanges, report.changed[0].details.formattingChanged], [[], true])
  }
})

test('RTF: a cut file is damaged, and prose about RTF stays text', async () => {
  const cut = await compareFiles('a.rtf', memo(14), memo(14).slice(0, -20))
  assert.deepEqual(cut.unread.map(({ reason, side }) => [reason, side]), [['damaged', 'after']])
  const prose = await compareFiles('a.md', '{\\rtf is how the file starts.', '{\\rtf1 is how the file starts.')
  assert.equal(prose.changed[0].details.textChanges.length, 1)
  // A deep or broken file ends without a crash.
  const deep = await compareFiles('a.rtf', `{\\rtf1 ${'{'.repeat(200_000)}a${'}'.repeat(200_000)}}`, `{\\rtf1 ${'{'.repeat(200_000)}b${'}'.repeat(200_000)}}`)
  assert.deepEqual(pairs(deep.changed[0].details), [['a', 'b']])
  const odd = await compareFiles('a.rtf', rtf('\\u-10179?'), rtf('\\u9731?'))
  assert.equal(odd.changed[0].details.textChanges[0].after, '☃')
})

// --- Line endings -------------------------------------------------------------------

test('a change of line endings alone is named for every text format', async () => {
  const [unix, windows] = ['a,b\n1,2\n', 'a,b\r\n1,2\r\n']
  for (const ext of ['csv', 'tsv', 'md', 'txt', 'ics', 'json', 'yaml', 'xml', 'log', 'py']) {
    for (const [before, after, label] of [[windows, unix, 'CRLF -> LF'], [unix, windows, 'LF -> CRLF']]) {
      const report = await compareFiles(`a.${ext}`, before, after)
      assert.equal(report.unchangedCount, 0, ext)
      const [from, to] = label.split(' -> ')
      assert.deepEqual([report.changed[0].details.textChanges, report.changed[0].details.lineEndings], [[], { before: from, after: to }], ext)
      assert.ok(formatBundleReport(report).includes(`a.${ext}\n    line endings changed (${label})`), ext)
    }
  }
  const mixed = await compareFiles('a.txt', 'a\r\nb\nc\n', 'a\nb\r\nc\n')
  assert.match(formatBundleReport(mixed), /line endings changed \(mixed -> mixed\)/)
  assert.match(formatBundleReport(await compareFiles('a.txt', 'a\rb\r', 'a\nb\n')), /\(CR -> LF\)/)
})

test('new line endings beside an edit are named too, and equal ones are not', async () => {
  const both = await compareFiles('a.csv', 'North,10\r\nSouth,2\r\n', 'North,12\nSouth,2\n')
  assert.deepEqual([pairs(both.changed[0].details), both.changed[0].details.lineEndings], [[['North,10', 'North,12']], { before: 'CRLF', after: 'LF' }])
  const edit = await compareFiles('a.csv', 'North,10\r\n', 'North,12\r\n')
  assert.equal('lineEndings' in edit.changed[0].details, false)
  assert.equal((await compareFiles('a.md', 'one\n\ntwo', 'one two')).unchangedCount, 1)
  assert.equal('lineEndings' in (await compareFiles('a.csv', 'a', 'a\n')).changed[0].details, false)
})

test('Word files never get a note about line endings', async () => {
  const doc = (text) => makeZip(docxFiles(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`))
  assert.equal('lineEndings' in (await compareFiles('a.docx', doc('a'), doc('b'))).changed[0].details, false)
})
