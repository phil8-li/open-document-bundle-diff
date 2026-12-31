// Real files that once gave a wrong report, or a certain one where nothing was certain. Each case pins what a reader
// gets now. `fixtures/real-world/manifest.json` says how each file was made and what is different between the two.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compareXlsxCells, extractDocument } from '../src/adapters.js'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { makeZip } from './document-fixtures.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const file = (name) => `fixtures/real-world/files/${name}`
const bytes = (name) => readFileSync(new URL(`../${file(name)}`, import.meta.url))
const pair = (name) => { const [stem, ext] = name.split('.'); return [`${stem}-before.${ext}`, `${stem}-after.${ext}`] }

/** The command as a reader calls it, with two single files. */
function cli(before, after, ...args) {
  const run = spawnSync(process.execPath, ['bin/bundle-diff.mjs', file(before), file(after), ...args], { cwd: root, encoding: 'utf8' })
  assert.equal(run.stderr, '')
  return { status: run.status, text: run.stdout, lines: run.stdout.split('\n').filter((line) => line.startsWith('    ')).map((line) => line.trim()) }
}
const cliPair = (name, ...args) => cli(...pair(name), ...args)

/** Two versions of one file, compared inside a ZIP, so that they keep one name. */
async function compare(name, before, after, options) {
  const report = await compareBundles(openZipBundle(makeZip({ [name]: before })), openZipBundle(makeZip({ [name]: after })), options)
  return { report, details: report.changed[0]?.details, text: formatBundleReport(report) }
}
const compareNamed = (name) => compare(`file.${name.split('.')[1]}`, ...pair(name).map(bytes))

/** The same Office file with some of its parts edited. Every edit must find its text. */
async function edited(name, edits) {
  const parts = {}
  for (const { path, read } of openZipBundle(bytes(name)).entries) parts[path] = Buffer.from(await read())
  for (const [path, from, to] of edits) {
    const text = parts[path].toString('utf8')
    assert.ok(text.includes(from), `${path}: ${from}`)
    parts[path] = Buffer.from(text.replace(from, to))
  }
  return makeZip(parts)
}

test('RW-05: a Strict Word file gives its edited sentence, and an edited tracked deletion beside it is not hidden', async () => {
  const { lines, text } = cliPair('rw05-strict.docx')
  assert.deepEqual(lines, ['word/document.xml, paragraph 2',
    '- Minimum turning basin depth is maintained at 18 meters below chart datum.', '+ Minimum turning basin depth is maintained at 22 meters below chart datum.'])
  assert.doesNotMatch(text, /also changed|part changed/)

  const body = 'word/document.xml'
  const mutated = await edited('rw05-strict-after.docx', [[body, '<w:delText>quarterly</w:delText>', '<w:delText>annually</w:delText>']])
  const both = await compare('survey.docx', bytes('rw05-strict-before.docx'), mutated)
  assert.deepEqual(both.details.textChanges.map((change) => change.after), ['Minimum turning basin depth is maintained at 22 meters below chart datum.'])
  assert.deepEqual(both.details.mixedParts, [{ part: body, sheetName: null, aspects: ['trackedChanges'] }])
  assert.match(both.text, /word\/document\.xml {3}also changed beside the text: tracked changes/)
  const alone = await compare('survey.docx', bytes('rw05-strict-after.docx'), mutated)
  assert.deepEqual([alone.details.textChanges, alone.details.otherParts], [[], [body]])
})

test('RW-08: an edited cell in a real Excel file does not hide an edited conditional format', async () => {
  const sheet = 'xl/worksheets/sheet1.xml'
  const cell = [sheet, '<c r="A3"><v>5</v></c>', '<c r="A3"><v>9</v></c>']
  const rule = [sheet, '<formula>3</formula>', '<formula>4</formula>']
  const run = async (...edits) => (await compare('book.xlsx', bytes('rw08-msexcel-cf.xlsx'), await edited('rw08-msexcel-cf.xlsx', edits))).details
  const both = await run(cell, rule)
  assert.deepEqual(both.cells.map((c) => [c.afterRef, c.beforeValue, c.afterValue]), [['A3', 5, 9]])
  assert.deepEqual(both.mixedParts?.map((m) => m.aspects), [['conditionalFormatting']])
  assert.equal((await run(cell)).mixedParts, undefined)
  const alone = await run(rule)
  assert.deepEqual([alone.cells, alone.otherParts], [[], [sheet]])
})

test('RW-10: an inserted column is one line beside the one edited price, in every format and both ways', async () => {
  assert.deepEqual(cliPair('rw10-col-insert.xlsx').lines, ['Supplies   column C (Region) added', 'Supplies!D3 (was C3)   145 -> 160'])
  assert.deepEqual(cliPair('rw10-col-insert.xlsx', '--align-columns').lines, cliPair('rw10-col-insert.xlsx').lines)
  assert.match(cliPair('rw10-col-insert.xlsx', '--format', 'markdown').text, /\n {2}- Supplies {3}column C \(Region\) added\n {2}- Supplies!D3 \(was C3\) {3}145 -> 160\n$/)
  assert.deepEqual(cli('rw10-col-insert-after.xlsx', 'rw10-col-insert-before.xlsx').lines, ['Supplies   column C (Region) removed', 'Supplies!C3 (was D3)   160 -> 145'])

  const { report, details } = await compareNamed('rw10-col-insert.xlsx')
  assert.equal(report.complete, true)
  assert.deepEqual(details.columns.map((c) => [c.kind, c.sheetName, c.beforeCol, c.afterCol, c.header, c.cellCount, c.ambiguous]), [['inserted', 'Supplies', null, 'C', 'Region', 4, false]])
  assert.deepEqual(details.cells.map((c) => [c.beforeRef, c.afterRef, c.beforeValue, c.afterValue]), [['C3', 'D3', 145, 160]])
  assert.deepEqual([details.rows, details.sheets, details.otherParts, details.mixedParts, details.cellChangesOmitted], [[], [], undefined, undefined, 0])

  // The opt-out compares by letter, like `compareXlsxCells` does unless it is asked.
  const byLetter = cliPair('rw10-col-insert.xlsx', '--no-align-columns', '--format', 'json')
  const plain = JSON.parse(byLetter.text).renamed[0].details
  assert.equal(plain.columns, undefined)
  assert.deepEqual(plain.cells, JSON.parse(JSON.stringify((await compareXlsxCells(...pair('rw10-col-insert.xlsx').map(bytes))).cells)))
  assert.ok(plain.cells.length > 10)
})

test('RW-10: a new color beside an inserted column is still reported', async () => {
  const sheet = 'xl/worksheets/sheet1.xml'
  const after = await edited('rw10-col-insert-after.xlsx', [[sheet, '<c r="E2" t="n">', '<c r="E2" s="1" t="n">']])
  const { details } = await compare('book.xlsx', bytes('rw10-col-insert-before.xlsx'), after)
  assert.deepEqual([details.columns.length, details.cells.length, details.mixedParts.map((m) => m.aspects)], [1, 1, [['cellFormatting']]])
})

test('RW-11: a formula without a saved result says so, and a merged range that changed beside it is kept', async () => {
  const { lines } = cliPair('rw11-wide.xlsx')
  assert.deepEqual(lines, ['Telemetry!AM3   42 -> 58', 'Telemetry!AN4   =SUM(AA4:AM4) (no saved result) -> =AVERAGE(AA4:AM4) (no saved result)'])
  const after = await edited('rw11-wide-after.xlsx', [['xl/worksheets/sheet1.xml', '<mergeCell ref="A1:D1"/>', '<mergeCell ref="A1:F1"/>']])
  const { details, text } = await compare('book.xlsx', bytes('rw11-wide-before.xlsx'), after)
  assert.equal(details.cells.length, 2)
  assert.deepEqual(details.mixedParts.map((m) => m.aspects), [['mergedCells']])
  assert.match(text, /Telemetry {3}also changed beside the cells: merged cells/)
})

test('RW-12: an edited Excel note gives its cell, author and text, and a chart has a readable label', () => {
  const { lines, text } = cliPair('rw12-chart-notes.xlsx')
  assert.ok(lines.includes('Traffic!B3 note (Reviewer 1): Initial Q2 gate count. -> Revised Q2 gate count after ferry recount.'), text)
  assert.ok(lines.includes('chart changed (xl/charts/chart1.xml)'), text)
  assert.doesNotMatch(text, /comments|vmlDrawing/)
})

test('RW-14: an OpenDocument spreadsheet is not read, never unchanged and never complete', async () => {
  const { report } = await compareNamed('rw14-ods.ods')
  assert.equal(report.complete, false)
  assert.deepEqual(report.unread.map((u) => [u.reason, u.side, u.sameBytes]), [['unsupportedFormat', 'both', false]])
  assert.equal(report.unchangedCount, 0)
  assert.match(cliPair('rw14-ods.ods').text, /NOT READ[^]*unsupported document format; only raw bytes compared \(both\) \(different bytes\)/)
  assert.equal(cliPair('rw14-ods.ods', '--exit-code').status, 1)
  for (const name of pair('rw14-ods.ods')) assert.throws(() => extractDocument(bytes(name), { scope: 's', bundle: 'b', version: '1' }), { message: 'unsupported document format' })
})

test('RW-16: a page put into a Chrome file is the only change, although every later page was written with another offset', async () => {
  assert.deepEqual(cliPair('rw16-chrome-toc.pdf').lines, ['page 2: inserted'])
  const { report, details } = await compareNamed('rw16-chrome-toc.pdf')
  assert.equal(report.complete, true)
  assert.deepEqual(details.pages, [{ kind: 'inserted', beforePage: null, afterPage: 2, moved: false, ambiguous: false }])
  assert.deepEqual([details.textChanges, details.annotations, details.formFields], [[], undefined, undefined])
  assert.deepEqual(cli('rw16-chrome-toc-after.pdf', 'rw16-chrome-toc-before.pdf').lines, ['page 2: removed'])
})

test('RW-19: ASCII85 with its opening mark and LZW are read, and a page that is not decoded never counts as a change without text', async () => {
  const { lines } = cliPair('rw19-filters.pdf')
  assert.deepEqual(lines, ['page 3', '- Page 3 ASCII85 plus LZW stream Batch 402.', '+ Page 3 ASCII85 plus LZW stream Batch 409.', 'page 3: edited'])

  // A filter that nobody knows. Both files keep their length, so every offset in them still fits.
  const unknown = pair('rw19-filters.pdf').map((name) => Buffer.from(bytes(name).toString('latin1').replace('/LZWDecode', '/XYZDecode'), 'latin1'))
  const { report, details, text } = await compare('log.pdf', ...unknown)
  assert.deepEqual(details.pages.map((p) => [p.kind, p.afterPage]), [['textNotRead', 3]])
  assert.deepEqual(report.unread.map((u) => [u.reason, u.unreadPages]), [['textNotDecoded', { before: [3], after: [3] }]])
  assert.equal(report.complete, false)
  assert.match(text, /page 3: changed \(text could not be read\)/)
  assert.doesNotMatch(text, /non-text/)
})

test('RW-20: a note that a reviewer added to a PDF is shown with its page and its text', async () => {
  assert.deepEqual(cliPair('rw20-incremental.pdf').lines, ['page 2 note added: Reviewer 1: confirm gauge calibration on page 2.'])
  const { details } = await compareNamed('rw20-incremental.pdf')
  assert.deepEqual(details.annotations, [{ kind: 'added', subtype: 'Text', beforePage: null, afterPage: 2, beforeAuthor: null, afterAuthor: null,
    before: null, after: 'Reviewer 1: confirm gauge calibration on page 2.' }])
  assert.deepEqual(details.pages, [{ kind: 'annotations', beforePage: 2, afterPage: 2, moved: false, ambiguous: false }])
  assert.deepEqual(cli('rw20-incremental-after.pdf', 'rw20-incremental-before.pdf').lines, ['page 2 note removed: Reviewer 1: confirm gauge calibration on page 2.'])
})

test('RW-22: a filled form gives each field with its old and new value', async () => {
  const { lines, text } = cliPair('rw22-acroform.pdf')
  assert.deepEqual(lines, ['page 1 field berthStatus: Pending -> Cleared', 'page 1 field cleared: Off -> Yes'])
  assert.doesNotMatch(text, /non-text/)
  assert.match(cliPair('rw22-acroform.pdf', '--format', 'markdown').text, /\n {2}- page 1 field berthStatus: Pending -> Cleared\n {2}- page 1 field cleared: Off -> Yes\n$/)
  const { details } = await compareNamed('rw22-acroform.pdf')
  assert.deepEqual(details.formFields, [
    { kind: 'changed', name: 'berthStatus', fieldType: 'Tx', beforePage: 1, afterPage: 1, beforeValue: 'Pending', afterValue: 'Cleared', beforeState: null, afterState: null },
    { kind: 'changed', name: 'cleared', fieldType: 'Btn', beforePage: 1, afterPage: 1, beforeValue: 'Off', afterValue: 'Yes', beforeState: 'Off', afterState: 'Yes' },
  ])
  assert.deepEqual(details.pages.map((p) => p.kind), ['annotations'])
})

test('RW-26: a corrected OCR word is one edit, and another picture beside it is not hidden', async () => {
  const [before, after] = pair('rw26-ocr.pdf').map(bytes)
  const sentences = ['- Buoy 07 light: operatlonal at 06:00 UTC.', '+ Buoy 07 light: operational at 06:00 UTC.']
  assert.deepEqual(cliPair('rw26-ocr.pdf').lines, ['page 1', ...sentences, 'page 1: edited'])
  // One byte of the scan. The file keeps its length, so every offset in it still fits.
  const at = after.indexOf('stream\n', after.indexOf('/DCTDecode')) + 2000
  const scan = Buffer.from(after)
  scan[at] = scan[at] === 0x41 ? 0x42 : 0x41
  const both = await compare('scan.pdf', before, scan)
  assert.deepEqual(both.details.textChanges.map((change) => change.after), ['Buoy 07 light: operational at 06:00 UTC.'])
  assert.deepEqual(both.details.pages, [{ kind: 'edited', beforePage: 1, afterPage: 1, moved: false, ambiguous: false, alsoChanged: ['images'] }])
  assert.match(both.text, /^ {4}page 1: edited \(images also changed\)$/m)
  assert.deepEqual((await compare('scan.pdf', after, scan)).details.pages.map((p) => [p.kind, p.alsoChanged]), [['otherContent', undefined]])
})

test('RW-27: RTF reads as text without its codes, and an OpenDocument text is not read', async () => {
  const { lines, text } = cliPair('rw27-memo.rtf')
  assert.deepEqual(lines, ['line 2', '- Inspect crane cables every 14 days and record torque readings in the logbook.', '+ Inspect crane cables every 10 days and record torque readings in the logbook.'])
  assert.doesNotMatch(text, /\\|cocoa|fonttbl|par\b/)
  const odt = await compare('memo.odt', bytes('rw27-memo.odt'), await edited('rw27-memo.odt', [['content.xml', 'crane', 'winch']]))
  assert.deepEqual([odt.report.complete, odt.report.unchangedCount, odt.report.unread.map((u) => u.reason)], [false, 0, ['unsupportedFormat']])
  assert.throws(() => extractDocument(bytes('rw27-memo.odt'), { scope: 's', bundle: 'b', version: '1' }), { message: 'unsupported document format' })
})

test('RW-30: other line endings alone are a change with a name of its own, also beside an edit', async () => {
  const [before] = await Promise.all(openZipBundle(bytes('rw30-encodings-before.zip')).entries.filter(({ path }) => path === 'crlf-vs-lf.csv').map(({ read }) => read()))
  const crlf = Buffer.from(before).toString()
  assert.ok(crlf.includes('\r\n'))
  const { report, details, text } = await compare('crlf-vs-lf.csv', crlf, crlf.replaceAll('\r\n', '\n'))
  assert.deepEqual([report.unchangedCount, details.textChanges, details.lineEndings], [0, [], { before: 'CRLF', after: 'LF' }])
  assert.match(text, /^ {4}line endings changed \(CRLF -> LF\)$/m)
  assert.deepEqual(cliPair('rw30-encodings.zip').lines.slice(0, 4), ['line endings changed (CRLF -> LF)', 'line 2', '- North,10', '+ North,12'])
})

test('single files from the command line: each format gives its own changes, and a locked file is never compared', () => {
  for (const [name, line] of [
    ['rw04-comments-before.docx rw04-comments-after-body.docx', /^word\/document\.xml, paragraph \d+$/], ['rw03-textutil-before.docx rw03-textutil-after.docx', /^\+ /],
    ['rw11-wide-before.xlsx rw11-wide-after.xlsx', /^Telemetry!AM3 {3}42 -> 58$/], ['rw15-chrome-multicol-before.pdf rw15-chrome-multicol-after.pdf', /^\+ .*72 hours/],
    ['rw26-ocr-before.pdf rw26-ocr-after.pdf', /^\+ .*operational/], ['rw27-memo-before.rtf rw27-memo-after.rtf', /10 days/],
  ]) {
    const { text, lines } = cli(...name.split(' '))
    assert.match(text, /^0 changed, 0 added, 0 removed, 1 renamed \(1 also edited\), 0 not read, 0 unchanged$/m, name)
    assert.ok(lines.some((entry) => line.test(entry)), text)
  }
  for (const name of ['rw06-encrypted.docx', 'rw13-locked.xlsx']) {
    const { text } = cliPair(name)
    assert.match(text, /the document is password protected \((?:after|both)\)/, name)
    assert.match(text, /, 1 not read, 0 unchanged$/m)
    assert.doesNotMatch(text, /also edited|REMOVED|Entry|EncryptedPackage/)
    assert.equal(cliPair(name, '--exit-code').status, 1)
  }
})

test('the entries that were right or honest from the start stay so', async () => {
  // Files that exist once are the same as themselves, unless nobody can read them.
  for (const name of ['rw01-msword-sample.docx', 'rw02-libreoffice-errors.docx', 'rw09-libreoffice-countifs.xlsx']) {
    const { report } = await compare(`file.${name.split('.')[1]}`, bytes(name), bytes(name))
    assert.deepEqual([report.complete, report.unchangedCount, report.unread], [true, 1, []], name)
  }
  for (const [before, after, reason, side, unreadPages] of [
    ['rw07-damaged-before.docx', 'rw07-damaged-after.docx', 'damaged', 'after', undefined],
    ['rw21-linearized-before.pdf', 'rw21-aes128-r4.pdf', 'encrypted', 'after', undefined],
    ['rw23-skewed-scan.pdf', 'rw23-skewed-scan.pdf', 'scanned', 'both', { before: [1], after: [1] }],
    ['rw24-ccitt-g4-scan.pdf', 'rw24-ccitt-g4-scan.pdf', 'scanned', 'both', { before: [1, 2, 3], after: [1, 2, 3] }],
    ['rw25-mixed-before.pdf', 'rw25-mixed-after.pdf', 'scanned', 'both', { before: [2], after: [2] }],
  ]) {
    const { report } = await compare(`file.${before.split('.')[1]}`, bytes(before), bytes(after))
    assert.deepEqual([report.complete, report.unchangedCount, report.removed, report.unread.map((u) => [u.reason, u.side, u.unreadPages])], [false, 0, [], [[reason, side, unreadPages]]], after)
  }
  // Saved again for the web: other bytes, the same document.
  const saved = await compareNamed('rw21-linearized.pdf')
  assert.deepEqual([saved.report.complete, saved.report.unchangedCount], [true, 1])

  assert.deepEqual(cliPair('rw17-typst-cjk.pdf').lines, ['page 1', '- 本次测量显示接缝宽度为 14 毫米,未发现明显沉降或位移。', '+ 本次测量显示接缝宽度为 19 毫米,未发现明显沉降或位移。',
    'page 1', '- 修订后水位警戒线调整至 3.8 米,所有值班人员须按新规记录读数。', '+ 修订后水位警戒线调整至 4.1 米,所有值班人员须按新规记录读数。', 'page 1: edited'])
  assert.deepEqual(cliPair('rw18-fpdf2-orient.pdf').lines, ['page 2', '- Main manifold steady pressure: 240 kPa at valve B2.', '+ Main manifold steady pressure: 265 kPa at valve B2.', 'page 2: edited'])
  assert.deepEqual(cliPair('rw25-mixed.pdf').lines.slice(0, 4), ['page 3', '- Gate B closes at 19:00 on weekdays.', '+ Gate B closes at 20:30 on weekdays.', 'page 3: edited'])

  const exports = cliPair('rw28-exports.zip').text
  assert.match(exports, /^4 changed, 0 added, 0 removed, 0 renamed, 0 not read, 3 unchanged$/m)
  for (const text of ['+ "pollSeconds": 30,', '+ B-01,Life Ring,18', '+ SUMMARY:Quarterly Crane Test (Extended)', '+ Line 2: Two coats marine grey",medium']) assert.ok(exports.includes(text), text)
  const release = cliPair('rw29-release.zip').text
  assert.match(release, /^2 changed, 0 added, 1 removed, 1 renamed, 0 not read, 2 unchanged$/m)
  assert.match(release, /REMOVED\n {2}legacy-notice\.txt\n\nRENAMED\n {2}notes\.md -> archive\/notes-v1\.md/)
})
