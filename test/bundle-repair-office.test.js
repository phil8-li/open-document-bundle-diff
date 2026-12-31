import test from 'node:test'
import assert from 'node:assert/strict'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { docxFiles, makeZip, rels, xlsxFiles } from './document-fixtures.js'

const compareFiles = async (name, before, after, options) =>
  compareBundles(openZipBundle(makeZip({ [name]: before })), openZipBundle(makeZip({ [name]: after })), options)
const docx = (body, extra) => makeZip(docxFiles(body, extra))
const p = (inner, props = '') => `<w:p>${props}${inner}</w:p>`
const r = (text, props = '') => `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`
const del = (text, id = 1) => `<w:del w:id="${id}" w:author="Reviewer 1"><w:r><w:delText>${text}</w:delText></w:r></w:del>`
const ins = (text, id = 2) => `<w:ins w:id="${id}" w:author="Reviewer 1">${r(text)}</w:ins>`
const depth = (n) => p(r(`Keep a depth of ${n} meters.`))

async function word(before, after, extra = [{}, {}]) {
  const report = await compareFiles('a.docx', docx(before, extra[0]), docx(after, extra[1]))
  return { report, details: report.changed[0]?.details, text: formatBundleReport(report) }
}

test('Word: a tracked deletion next to a text edit is not hidden', async () => {
  const survey = (word) => p(r('Survey cadence: ') + del(word) + ins('monthly'))
  const { details, text } = await word(depth(18) + survey('quarterly'), depth(22) + survey('annually'))
  assert.deepEqual(details.textChanges.map((c) => c.after), ['Keep a depth of 22 meters.'])
  assert.deepEqual(details.otherParts, ['word/document.xml'])
  assert.deepEqual(details.mixedParts, [{ part: 'word/document.xml', sheetName: null, aspects: ['trackedChanges'] }])
  assert.match(text, /word\/document\.xml {3}also changed beside the text: tracked changes/)
})

test('Word: formatting, tables, pictures and moved text next to a text edit are not hidden', async () => {
  const cell = (inner) => `<w:tc>${inner}</w:tc>`
  const cells = (one, two) => `<w:tbl><w:tr>${cell(one)}${cell(two)}</w:tr></w:tbl>`
  const other = p(r('Berth fees apply.'))
  for (const [name, before, after, aspects] of [
    ['bold in another paragraph', other, p(r('Berth fees apply.', '<w:b/>')), ['formatting']],
    ['bold on another word', p(r('Berth', '<w:b/>') + r(' fees apply.')), p(r('Berth fees', '<w:b/>') + r(' apply.')), ['formatting']],
    ['a paragraph style', other, p(r('Berth fees apply.'), '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'), ['formatting']],
    ['a table border', cells(other, other), cells(other, other).replace('<w:tr>', '<w:tblPr><w:tblBorders/></w:tblPr><w:tr>'), ['structure']],
    ['text in the next cell', cells(other + p(r('Moor here.')), p(r('Pier'))), cells(other, p(r('Moor here.')) + p(r('Pier'))), ['structure']],
    ['a picture', other, p(r('Berth fees apply.') + '<w:r><w:drawing><pic id="7"/></w:drawing></w:r>'), ['objects']],
    ['a field', p(r('See ') + '<w:r><w:instrText>REF a</w:instrText></w:r>'), p(r('See ') + '<w:r><w:instrText>REF b</w:instrText></w:r>'), ['objects']],
    ['page margins', `${other}<w:sectPr><w:pgMar w:top="1"/></w:sectPr>`, `${other}<w:sectPr><w:pgMar w:top="2"/></w:sectPr>`, ['structure']],
    ['a tracked deletion that is gone', other + p(del('Old rule.')), other, ['trackedChanges']],
  ]) {
    const { details } = await word(depth(18) + before, depth(22) + after)
    assert.ok(details.textChanges.some((c) => c.after === 'Keep a depth of 22 meters.'), name)
    assert.deepEqual(details.mixedParts?.map((m) => m.aspects), [aspects], name)
    assert.deepEqual(details.otherParts, ['word/document.xml'], name)
  }
  // Bold that moved to another word of the edited paragraph itself.
  const pay = (n, one, two) => p(r('Pay', one) + r(` ${n} coins `) + r('now', two))
  assert.deepEqual((await word(pay(5, '<w:b/>', '<w:i/>'), pay(6, '<w:i/>', '<w:b/>'))).details.mixedParts[0].aspects, ['formatting'])
})

test('Word: a text edit alone, or with save noise, says nothing about other changes', async () => {
  const other = p(r('Berth fees apply.'))
  for (const [name, before, after] of [
    ['an edit', other, other],
    ['a new paragraph', other, other + p(r('Moor here.', '<w:b/>'), '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>')],
    ['a removed paragraph', p(r('Moor here.')) + other, other],
    ['runs split by a save', other, `<w:p w:rsidR="00AA">${r('Berth ')}<w:proofErr w:type="x"/>${r('fees')}${r(' apply.')}</w:p>`],
    ['new numbers of tracked changes', p(del('a', 1) + ins('b', 2)), p(del('a', 11) + ins('b', 12))],
    ['the last cursor position', other, p('<w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/>' + r('Berth fees apply.'))],
  ]) {
    const { details, text } = await word(depth(18) + before, depth(22) + after)
    assert.ok(details.textChanges.some((c) => c.after === 'Keep a depth of 22 meters.'), name)
    assert.deepEqual([details.otherParts, details.mixedParts], [undefined, undefined], name)
    assert.doesNotMatch(text, /also changed/, name)
  }
})

// --- Excel -----------------------------------------------------------------

const num = (ref, v, style = '') => `<c r="${ref}"${style && ` s="${style}"`}><v>${v}</v></c>`
const row = (n, ...cells) => `<row r="${n}">${cells.join('')}</row>`
const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
function book({ rows = '', head = '', tail = '', strings = [], extra = {}, name = 'Traffic', sheetRels } = {}) {
  const files = xlsxFiles([{ id: 1, name, rows }], strings, { ...extra, ...(sheetRels && { 'xl/worksheets/_rels/sheet1.xml.rels': rels(sheetRels) }) })
  files['xl/worksheets/sheet1.xml'] = `<worksheet xmlns="${S}">${head}<sheetData>${rows}</sheetData>${tail}</worksheet>`
  return makeZip(files)
}
async function excel(before, after, options) {
  const report = await compareFiles('a.xlsx', book(before), book(after), options)
  return { report, details: report.changed[0]?.details, text: formatBundleReport(report) }
}
const grid = (a1 = 2, b2 = '') => row(1, num('A1', a1), num('B1', 5)) + row(2, num('A2', 6), num('B2', 7, b2))

test('Excel: other sheet settings next to a cell edit are not hidden', async () => {
  const rule = '<conditionalFormatting sqref="A1:B2"><cfRule type="cellIs" priority="1"><formula>A1&gt;3</formula></cfRule></conditionalFormatting>'
  for (const [part, xml, aspect, label] of [
    ['tail', rule, 'conditionalFormatting', 'conditional formatting'],
    ['tail', '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>', 'mergedCells', 'merged cells'],
    ['tail', '<dataValidations count="1"><dataValidation type="whole" sqref="A1"><formula1>1</formula1></dataValidation></dataValidations>', 'dataValidation', 'data validation'],
    ['tail', '<autoFilter ref="A1:B2"/>', 'filter', 'filter or sort'],
    ['tail', '<sheetProtection sheet="1"/>', 'protection', 'protection'],
    ['head', '<cols><col min="1" max="1" width="30" customWidth="1"/></cols>', 'columnWidths', 'column widths'],
    ['tail', '<unknownThing x="1"/>', 'other', 'other settings'],
  ]) {
    for (const [before, after] of [[{ [part]: xml }, {}], [{}, { [part]: xml }], [{ [part]: xml }, { [part]: xml.replace(/"1"/, '"0"').replace('B2"', 'B3"') }]]) {
      const { details, text } = await excel({ rows: grid(2), ...before }, { rows: grid(777), ...after })
      assert.equal(details.cells.length, 1, aspect)
      assert.deepEqual(details.otherParts, ['xl/worksheets/sheet1.xml'], aspect)
      assert.deepEqual(details.mixedParts, [{ part: 'xl/worksheets/sheet1.xml', sheetName: 'Traffic', aspects: [aspect] }], aspect)
      assert.ok(text.includes(`Traffic   also changed beside the cells: ${label}`), text)
    }
  }
})

test('Excel: a cell color and a hidden row next to a cell edit are not hidden, and a plain edit has no notice', async () => {
  const styled = await excel({ rows: grid(2) }, { rows: grid(777, '3') })
  assert.deepEqual(styled.details.mixedParts[0].aspects, ['cellFormatting'])
  const hidden = await excel({ rows: grid(2) }, { rows: grid(777).replace('<row r="2">', '<row r="2" hidden="1">') })
  assert.deepEqual(hidden.details.mixedParts[0].aspects, ['rowLayout'])
  const rich = (props) => ({ 'xl/sharedStrings.xml': `<sst xmlns="${S}"><si><r>${props}<t>Rent</t></r></si></sst>` })
  const cell = (v) => row(1, num('A1', v), '<c r="B1" t="s"><v>0</v></c>')
  assert.deepEqual((await excel({ rows: cell(1), extra: rich('') }, { rows: cell(2), extra: rich('<rPr><b/></rPr>') })).details.mixedParts[0].aspects, ['cellFormatting'])
  for (const [before, after] of [[grid(2), grid(777)], [grid(2), grid(2) + row(3, num('A3', 9))], [grid(2), grid(2).replace('<c r="B1"><v>5</v></c>', '')],
    [grid(2), `<dimension/>${grid(777)}`.replace('<dimension/>', '')]]) {
    const { details } = await excel({ rows: before }, { rows: after })
    assert.deepEqual([details.otherParts, details.mixedParts], [undefined, undefined])
  }
})

test('Excel: ranges and styles that only move along with an inserted or a removed row are no other change', async () => {
  const list = (values, shift) => {
    const rows = values.map((v, i) => row(i + 1, num(`A${i + 1}`, v), num(`B${i + 1}`, v * 10, v === 30 ? '4' : ''))).join('')
    const [from, to] = shift
    return { rows, tail: `<autoFilter ref="A1:B${values.length}"/><mergeCells><mergeCell ref="A${from}:B${to}"/></mergeCells><conditionalFormatting sqref="A${from}"><cfRule><formula>A${from}&gt;3</formula></cfRule></conditionalFormatting>` }
  }
  const [short, long] = [list([10, 20, 30, 40, 50], [3, 4]), list([10, 15, 20, 30, 40, 50], [4, 5])]
  for (const [before, after] of [[short, long], [long, short]]) {
    const { details } = await excel(before, after)
    assert.deepEqual(details.rows.length, 1)
    assert.deepEqual([details.otherParts, details.mixedParts], [undefined, undefined])
  }
  // The merged range moved on its own here.
  assert.deepEqual((await excel(short, list([10, 15, 20, 30, 40, 50], [3, 4]))).details.mixedParts[0].aspects, ['conditionalFormatting', 'mergedCells'])
})

test('Excel: styles with new numbers after a save are the same formatting', async () => {
  const links = rels([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'styles', 'styles.xml'], ['rIdS', 'sharedStrings', 'sharedStrings.xml']])
  const styles = (...fonts) => ({ 'xl/_rels/workbook.xml.rels': links, 'xl/styles.xml': `<styleSheet xmlns="${S}"><fonts>${fonts.map((f) => `<font>${f}</font>`).join('')}</fonts><fills><fill/></fills><borders><border/></borders><cellXfs>${fonts.map((_, i) => `<xf numFmtId="0" fontId="${i}" fillId="0" borderId="0"/>`).join('')}</cellXfs></styleSheet>` })
  const same = await excel({ rows: grid(2, '1'), extra: styles('', '<b/>') }, { rows: grid(3, '2'), extra: styles('', '<i/>', '<b/>') })
  assert.equal(same.details.mixedParts, undefined)
  const other = await excel({ rows: grid(2, '1'), extra: styles('', '<b/>') }, { rows: grid(3, '1'), extra: styles('', '<i/>', '<b/>') })
  assert.deepEqual(other.details.mixedParts[0].aspects, ['cellFormatting'])
})

// --- Notes -------------------------------------------------------------------

const notes = (list, authors = ['Reviewer 1'], format = '') => `<comments xmlns="${S}"><authors>${authors.map((a) => `<author>${a}</author>`).join('')}</authors><commentList>${list
  .map(([ref, text, author = 0]) => `<comment ref="${ref}" authorId="${author}"><text><r><rPr><sz val="8"/>${format}</rPr><t>${text}</t></r></text></comment>`).join('')}</commentList></comments>`
const noted = (rows, list, ...more) => ({ rows, sheetRels: [['rId3', 'comments', '../comments1.xml']], extra: { 'xl/comments1.xml': notes(list, ...more) } })

test('Excel: an edited note names its sheet, cell and author', async () => {
  const { details, text } = await excel(noted(grid(2), [['B3', 'Initial Q2 gate count.']]), noted(grid(3), [['B3', 'Revised Q2 gate count after ferry recount.']]))
  assert.deepEqual(details.notes, [{ kind: 'edited', sheetName: 'Traffic', beforeCell: 'B3', afterCell: 'B3', beforeAuthor: 'Reviewer 1', afterAuthor: 'Reviewer 1',
    before: 'Initial Q2 gate count.', after: 'Revised Q2 gate count after ferry recount.' }])
  assert.equal(details.otherParts, undefined)
  assert.match(text, /^ {4}Traffic!B3 note \(Reviewer 1\): Initial Q2 gate count\. -> Revised Q2 gate count after ferry recount\.$/m)
  assert.doesNotMatch(text, /comments1/)
})

test('Excel: added, removed, moved and shifted notes are told apart', async () => {
  const changes = async (...sides) => (await excel(...sides)).details.notes?.map((n) => [n.kind, n.beforeCell, n.afterCell, n.before, n.after])
  const base = [['A1', 'One.'], ['A2', 'Two.']]
  assert.deepEqual(await changes(noted(grid(), base), noted(grid(), [...base, ['B2', 'Three.']])), [['added', null, 'B2', null, 'Three.']])
  assert.deepEqual(await changes(noted(grid(), base), noted(grid(), base.slice(1))), [['removed', 'A1', null, 'One.', null]])
  assert.deepEqual(await changes(noted(grid(), base), noted(grid(), [base[0], ['B1', 'Two.']])), [['moved', 'A2', 'B1', 'Two.', 'Two.']])
  assert.deepEqual(await changes({ rows: grid() }, noted(grid(), [['A1', 'First.']])), [['added', null, 'A1', null, 'First.']])
  // A row above them pushes both notes down, which is no edit of the notes.
  const pushed = row(1, num('A1', 99)) + row(2, num('A2', 2), num('B2', 5)) + row(3, num('A3', 6), num('B3', 7))
  const { details } = await excel(noted(grid(), base), noted(pushed, [['A2', 'One.'], ['A3', 'Two, edited.']]))
  assert.equal(details.rows.length, 1)
  assert.deepEqual(details.notes.map((n) => [n.kind, n.beforeCell, n.afterCell, n.after]), [['edited', 'A2', 'A3', 'Two, edited.']])
  assert.match((await excel(noted(grid(), base), noted(grid(), [...base, ['B2', 'Three.']]))).text, /Traffic!B2 note \(Reviewer 1\) added: Three\./)
})

test('Excel: a note part stays listed when the notes do not explain its change', async () => {
  for (const [name, before, after, count] of [
    ['bold note', noted(grid(), [['A1', 'One.']]), noted(grid(), [['A1', 'One.']], ['Reviewer 1'], '<b/>'), 0],
    ['edited and bold note', noted(grid(), [['A1', 'One.']]), noted(grid(), [['A1', 'Two.']], ['Reviewer 1'], '<b/>'), 1],
    ['damaged author', noted(grid(), [['A1', 'One.']]), noted(grid(), [['A1', 'Two.', 7]]), 1],
  ]) {
    const { details } = await excel(before, after)
    assert.deepEqual(details.otherParts, ['xl/comments1.xml'], name)
    assert.equal(details.notes?.length ?? 0, count, name)
  }
  const { details } = await excel(noted(grid(), [['A1', 'One.', 0]], ['Ann', 'Bob']), noted(grid(), [['A1', 'One.', 1]], ['Ann', 'Bob']))
  assert.deepEqual(details.notes.map((n) => [n.kind, n.beforeAuthor, n.afterAuthor]), [['edited', 'Ann', 'Bob']])
  // Two notes on one cell, or text outside a note, can't be read with certainty.
  const twice = await excel(noted(grid(), [['A1', 'One.']]), noted(grid(), [['A1', 'One.'], ['A1', 'Two.']]))
  assert.ok(twice.details.otherParts.includes('xl/comments1.xml'))
})

test('Excel: notes follow a renamed sheet and respect the limit for listed changes', async () => {
  const list = (word) => Array.from({ length: 30 }, (_, i) => [`A${i + 1}`, `${word} ${i}.`])
  const { details, text } = await excel(noted(grid(), list('Old')), noted(grid(), list('New')), { maxTextChanges: 5 })
  assert.deepEqual([details.notes.length, details.textChangesOmitted], [5, 25])
  assert.match(text, /25 changes omitted/)
  const renamed = await excel(noted(grid(), [['A1', 'One.']]), { ...noted(grid(), [['A1', 'Two.']]), name: 'Gates' })
  assert.deepEqual(renamed.details.notes.map((n) => [n.sheetName, n.after]), [['Gates', 'Two.']])
})

test('Excel: a chart has a readable label, and its part name', async () => {
  const chart = (v) => ({ rows: grid(), extra: { 'xl/charts/chart1.xml': `<c>${v}</c>`, 'xl/theme/theme1.xml': `<t>${v}</t>` } })
  const { details, text } = await excel(chart(1), chart(2))
  assert.deepEqual(details.otherParts, ['xl/charts/chart1.xml', 'xl/theme/theme1.xml'])
  assert.match(text, /^ {4}chart changed \(xl\/charts\/chart1\.xml\)$/m)
  assert.match(text, /^ {4}xl\/theme\/theme1\.xml {3}part changed$/m)
})

test('Excel: a formula without a saved result says so', async () => {
  const sum = (fn) => ({ rows: row(1, num('A1', 1), `<c r="B1"><f>${fn}(A1:A1)</f></c>`) })
  const { text } = await excel(sum('SUM'), sum('AVERAGE'))
  assert.match(text, /Traffic!B1 {3}=SUM\(A1:A1\) \(no saved result\) -> =AVERAGE\(A1:A1\) \(no saved result\)/)
  assert.doesNotMatch(text, /\(\(/)
})
