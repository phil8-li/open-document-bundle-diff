import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { compare, comparePdfPages } from '../index.js'
import { extractDocument, extractDocx, extractPdf } from '../src/adapters.js'
import { openZip } from '../src/adapters/zip.js'
import { docxFiles, makePdf, makeZip, rels, xlsxFiles } from './document-fixtures.js'

// Files made by common tools. fixtures/documents/README.md says how; expected.json is what other parsers read in them.
const folder = new URL('../fixtures/documents/', import.meta.url)
const json = (name) => JSON.parse(readFileSync(new URL(name, folder), 'utf8'))
const provenance = json('provenance.json')
const expected = json('expected.json')
const file = (name) => readFileSync(new URL(`files/${name}`, folder))
const v = (n) => ({ scope: 's', bundle: 'file', version: `${n}` })
const read = (name, n = 1) => extractDocument(file(name), v(n))
const kinds = (manifest) => manifest.unsupportedContent.map((u) => [u.kind, u.location, u.coverage])
const unread = (manifest) => manifest.unsupportedContent.filter((u) => u.coverage === 'none')
const pageRows = (a, b) => {
  const diff = comparePdfPages(a.pageSet, b.pageSet)
  return [...diff.contentChanges, ...diff.layoutChanges].map((c) => [c.kind, c.beforeIndex, c.afterIndex])
}

test('BD-15: every committed file has provenance, and its bytes are the ones the other readers saw', () => {
  const names = readdirSync(new URL('files/', folder)).sort()
  assert.deepEqual(Object.keys(provenance).sort(), names)
  assert.deepEqual(Object.keys(expected).sort(), names)
  for (const name of names) {
    const sha256 = createHash('sha256').update(file(name)).digest('hex')
    assert.equal(provenance[name].sha256, sha256, name)
    assert.equal(expected[name].sha256, sha256, name)
    for (const key of ['tool', 'version', 'command', 'date', 'contentLicense']) assert.ok(provenance[name][key], `${name} ${key}`)
  }
  assert.ok(new Set(Object.values(provenance).map((entry) => entry.tool)).size >= 12)
})

test('BD-15: pages, paragraphs and sheets match pypdf, python-docx and openpyxl', () => {
  let compared = 0
  for (const [name, seen] of Object.entries(expected)) {
    const manifest = read(name)
    if (seen.encrypted) {
      assert.equal(manifest.outcome, 'unsupported', name)
      continue
    }
    compared += 1
    if (seen.pages) {
      const round = (value) => Math.round(value * 100) / 100
      assert.deepEqual(
        manifest.pageSet.pages.map((p) => [round(p.width), round(p.height), p.rotation]),
        seen.pages.map((p) => [p.width, p.height, p.rotation]), name)
    } else if (seen.sheets) {
      assert.deepEqual(manifest.sheets.map((s) => [s.name, s.state, s.cellCount, s.formulaCount]), seen.sheets.map((s) => [s.name, s.state, s.cells, s.formulas]), name)
      assert.equal(kinds(manifest).filter(([kind]) => kind === 'chart').length, seen.sheets.reduce((n, s) => n + s.charts, 0), name)
    } else {
      const texts = (part) => manifest.paragraphs.filter((p) => part.test(p.part)).map((p) => p.text)
      assert.deepEqual(texts(/document\.xml$/), seen.body, name)
      assert.deepEqual(texts(/(?:header|footer)\d*\.xml$/), seen.headersAndFooters, name)
    }
  }
  assert.equal(compared, 20)
})

test('BD-15: saving again is no page change, and a real edit reaches the page, part or sheet that holds it', () => {
  assert.deepEqual(pageRows(read('chrome-notice-1.pdf'), read('chrome-notice-1-again.pdf', 2)), [])
  assert.deepEqual(pageRows(read('typst-loans.pdf'), read('pikepdf-linearized.pdf', 2)), [])
  assert.deepEqual(pageRows(read('pdfkit-map.pdf'), read('pdf-lib-map-edited.pdf', 2)), [['inserted', null, 0], ['rotated', 1, 2]])
  assert.deepEqual(pageRows(read('reportlab-rota-1.pdf'), read('reportlab-rota-2.pdf', 2)), [['replaced', 0, 0]])
  // Chrome embeds one font subset for the whole file. A new digit changes it, so page 1 is reported too: too much, never too little.
  assert.deepEqual(pageRows(read('chrome-notice-1.pdf'), read('chrome-notice-2.pdf', 2)), [['replaced', 0, 0], ['replaced', 1, 1]])
  // The embedded workbook was saved again with a new time inside. It is compared by its stored bytes, so it counts as changed.
  assert.deepEqual(compare(read('python-docx-seating-1.docx'), read('python-docx-seating-2.docx', 2)).changes, [
    { id: 'part:word/document.xml', kind: 'replaced' }, { id: 'part:word/embeddings/seats.xlsx', kind: 'replaced' },
  ])
  assert.deepEqual(compare(read('openpyxl-prices-1.xlsx'), read('openpyxl-prices-2.xlsx', 2)).changes, [{ id: 'sheet:1', kind: 'replaced' }])
})

test('BD-15: every portion that was not read has an explicit outcome in the manifest', () => {
  for (const [name, outcome, complete, entries] of [
    ['pikepdf-locked.pdf', 'unsupported', false, [['encrypted', 'document', 'none']]],
    ['msoffcrypto-locked.docx', 'unsupported', false, [['encrypted', 'document', 'none']]],
    ['msoffcrypto-locked.xlsx', 'unsupported', false, [['encrypted', 'document', 'none']]],
    ['quartz-scan.pdf', 'partial', true, [['textNotExtracted', 'document', 'bytes']]],
    ['reportlab-rota-1.pdf', 'partial', true, [
      ['streamFilter', 'page 1', 'bytes'], ['streamFilter', 'page 2', 'bytes'], ['streamFilter', 'page 2 resources', 'bytes'], ['textNotExtracted', 'document', 'bytes'],
    ]],
    ['pikepdf-active.pdf', 'partial', true, [['embeddedFile', 'document', 'bytes'], ['javascript', 'document', 'bytes'], ['textNotExtracted', 'document', 'bytes']]],
    ['chrome-notice-1.pdf', 'partial', true, [['externalLink', 'document', 'address'], ['textNotExtracted', 'document', 'bytes']]],
    ['python-docx-seating-1.docx', 'partial', true, [['embeddedObject', 'word/embeddings/seats.xlsx', 'bytes'], ['externalLink', 'word/_rels/document.xml.rels', 'address']]],
    ['python-docx-macro.docm', 'partial', true, [['macro', 'word/vbaProject.bin', 'bytes']]],
    ['openpyxl-prices-1.xlsx', 'partial', true, [
      ['externalLink', 'xl/externalLinks/_rels/externalLink1.xml.rels', 'address'], ['externalLink', 'xl/externalLinks/externalLink1.xml', 'address'], ['formula', 'xl/worksheets/sheet1.xml', 'content'],
    ]],
    ['xlsxwriter-visits.xlsm', 'partial', true, [
      ['chart', 'xl/charts/chart1.xml', 'bytes'], ['externalLink', 'xl/worksheets/_rels/sheet1.xml.rels', 'address'], ['formula', 'xl/worksheets/sheet1.xml', 'content'], ['macro', 'xl/vbaProject.bin', 'bytes'],
    ]],
    ['docxjs-minutes.docx', 'full', true, [['trackedChange', 'word/document.xml', 'content']]],
    ['textutil-letter.docx', 'full', true, []],
  ]) {
    const manifest = read(name)
    assert.deepEqual([manifest.outcome, manifest.complete, kinds(manifest)], [outcome, complete, entries], name)
  }
  // A locked later version proves nothing about what was in the earlier one.
  for (const [before, after] of [['textutil-letter.docx', 'msoffcrypto-locked.docx'], ['exceljs-stock.xlsx', 'msoffcrypto-locked.xlsx'], ['typst-loans.pdf', 'pikepdf-locked.pdf']]) {
    const changes = compare(read(before), read(after, 2)).changes
    assert.ok(changes.length > 0 && !changes.some((c) => c.kind === 'removed'), after)
  }
  assert.deepEqual(pageRows(read('typst-loans.pdf'), read('pikepdf-locked.pdf', 2)), [['unknownAfter', 0, null], ['unknownAfter', 1, null]])
})

test('BD-15: extra unread content is named: imported parts, old macro sheets, data connections, pictures, equations', () => {
  const p = '<w:p><w:r><w:t>x</w:t><w:sym w:font="Symbol" w:char="F061"/></w:r><m:oMath xmlns:m="m"><m:r><m:t>y</m:t></m:r></m:oMath></w:p>'
  const word = extractDocx(makeZip(docxFiles(p, {
    'word/_rels/document.xml.rels': rels([['r1', 'aFChunk', 'chunk.html'], ['r2', 'image', 'media/scan%201.png'], ['r3', 'diagramData', 'diagrams/data1.xml'], ['r4', 'hyperlink', '#top']]),
    'word/chunk.html': '<p>imported</p>', 'word/media/scan 1.png': 'png', 'word/diagrams/data1.xml': '<d/>',
  })), v(1))
  assert.deepEqual(kinds(word), [
    ['embeddedObject', 'word/chunk.html', 'bytes'], ['image', 'word/media/scan 1.png', 'bytes'],
    ['textNotExtracted', 'word/diagrams/data1.xml', 'bytes'], ['textNotExtracted', 'word/document.xml', 'bytes'],
  ])
  assert.equal(word.unsupportedContent.at(-1).count, 2)
  const files = xlsxFiles([{ id: 1, name: 'S', rows: '' }])
  const book = extractDocument(makeZip({
    ...files, 'xl/_rels/workbook.xml.rels': files['xl/_rels/workbook.xml.rels'].replace('</Relationships>', `${rels([['m', 'http://schemas.microsoft.com/office/2006/relationships/xlMacrosheet', 'macrosheets/sheet1.xml'], ['c', 'connections', 'connections.xml']]).match(/<Relationship .*\/>/)[0]}</Relationships>`),
    'xl/macrosheets/sheet1.xml': '<m/>', 'xl/connections.xml': '<c/>',
  }), v(1))
  assert.deepEqual(kinds(book), [['externalLink', 'xl/connections.xml', 'address'], ['macro', 'xl/macrosheets/sheet1.xml', 'bytes']])
})

test('BD-15 regression: a listed Office part that is missing from the file is not a removal', () => {
  const entries = openZip(file('python-docx-seating-1.docx'), { maxEntries: 100, maxUncompressedBytes: 1e8, maxCompressionRatio: 200 }, { spend() {} })
  const parts = Object.fromEntries([...entries].map(([name, entry]) => [name, entry.read()]))
  const before = extractDocx(makeZip(parts), v(1))
  delete parts['word/header1.xml']
  const after = extractDocx(makeZip(parts), v(2))
  assert.equal(after.outcome, 'partial')
  assert.deepEqual(unread(after), [{ kind: 'missingPart', location: 'word/header1.xml', count: 1, coverage: 'none' }])
  assert.deepEqual(compare(before, after).changes, [{ id: 'part:word/header1.xml', kind: 'unknownAfter' }])
})

test('BD-15 regression: a page whose content, font or picture is lost or damaged is unread, not edited', () => {
  const intact = file('pdfkit-map.pdf')
  const before = extractPdf(intact, v(1))
  const damage = (marker, at, fill) => {
    const bytes = Buffer.from(intact)
    fill.copy(bytes, bytes.indexOf(marker) + at)
    return extractPdf(bytes, v(2))
  }
  const contents = [...intact.toString('latin1').matchAll(/\/Contents (\d+) 0 R/g)].map((m) => m[1])
  // The header of page 2's content object is lost, so the page would otherwise look blank.
  const lost = damage(`\n${contents[1]} 0 obj`, 1, Buffer.from('#'))
  assert.deepEqual(unread(lost).map((u) => [u.kind, u.location]), [['missingPart', 'page 2']])
  assert.deepEqual(pageRows(before, lost), [['unknownAfter', 1, null]])

  const broken = extractPdf(makePdf([{ text: 'one' }, { text: 'two' }], { objects: { 3: '<< /Type /Font /FontFile 50 0 R >>', 50: '<< /Filter /FlateDecode /Length 4 >>\nstream\nxxxx\nendstream' } }), v(2))
  assert.deepEqual(unread(broken).map((u) => [u.kind, u.location]), [['damagedStream', 'page 1'], ['damagedStream', 'page 2']])
  assert.equal(broken.outcome, 'unsupported')
  assert.ok(broken.pageSet.pages.every((page) => page.content === null))

  // A page group that lost its list of pages is not a page.
  const list = damage('/Kids [', 0, Buffer.from('/Kidz '))
  assert.deepEqual([list.pageSet.pages.length, unread(list).map((u) => u.kind)], [0, ['damagedStructure']])
  // Lost bytes turn object 11 into a second object 1, or into a second object 21, and hide the first one.
  const report = file('typst-loans.pdf')
  const at = report.indexOf('endobj\n11 0 obj')
  for (const [text, from] of [['        ', at], ['2', at + 7]]) {
    const bytes = Buffer.from(report)
    bytes.write(text, from)
    const renamed = extractPdf(bytes, v(2))
    assert.deepEqual(unread(renamed).map((u) => u.kind), ['damagedStructure'])
    assert.ok(!pageRows(extractPdf(report, v(1)), renamed).some(([kind]) => kind === 'removed'))
  }
  // A page that never had content is blank, and that is fully read.
  const blank = extractPdf(Buffer.from('%PDF-1.4 1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj 2 0 obj <</Type/Pages/Count 1/Kids[3 0 R]>> endobj 3 0 obj <</Type/Page/Parent 2 0 R>> endobj trailer <</Root 1 0 R>>'), v(1))
  assert.equal(blank.complete, true)
})

test('BD-15 property: damage anywhere in a real PDF never proves a removal, and an incomplete manifest says why', () => {
  let tried = 0
  let unreadable = 0
  for (const name of ['pdfkit-map.pdf', 'pdf-lib-map-edited.pdf', 'typst-loans.pdf', 'pikepdf-linearized.pdf', 'quartz-scan.pdf', 'reportlab-rota-1.pdf']) {
    const intact = file(name)
    const before = extractPdf(intact, v(1))
    const inStream = streamRanges(intact)
    for (let at = 8; at + 8 <= intact.length; at += intact.length > 5000 ? 56 : 8) {
      const bytes = Buffer.from(intact).fill(0xff, at, at + 8)
      const after = extractPdf(bytes, v(2))
      assert.equal(after.complete, unread(after).length === 0, `${name} at ${at}`)
      assert.equal(after.outcome === 'unsupported', !after.complete && after.pageSet.pages.every((page) => page.content === null))
      assert.ok(!compare(before, after).changes.some((c) => c.kind === 'removed'), `${name} at ${at}`)
      const rows = pageRows(before, after)
      assert.ok(!rows.some(([kind]) => kind === 'removed'), `${name} at ${at}`)
      // Broken Flate data can always be told from an edit. An ASCII85 stream is compared as stored.
      if (inStream(at) && !name.startsWith('reportlab')) assert.ok(!rows.some(([kind]) => kind === 'replaced'), `${name} at ${at}`)
      tried += 1
      if (!after.complete) unreadable += 1
    }
  }
  assert.ok(tried > 1000 && unreadable > 500, `${tried} ${unreadable}`)
})

function streamRanges(bytes) {
  const ranges = [...bytes.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\n?endstream/g)].map((m) => [m.index + 7, m.index + m[0].length - 10])
  return (at) => ranges.some(([start, end]) => at > start && at + 8 < end)
}
