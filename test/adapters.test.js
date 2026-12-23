import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { compare, compareAdjacent, comparePdfPages } from '../index.js'
import { extractDocument, extractDocx, extractPdf, extractXlsx } from '../src/adapters.js'
import { docxFiles, makePdf, makeZip, rels, xlsxFiles } from './document-fixtures.js'
import { countHashedBytes, countRegexExecs } from './perf-harness.js'

const v = (n) => ({ scope: 's', bundle: 'file', version: `${n}`, revision: `r${n}`, parentRevision: n === 1 ? null : `r${n - 1}` })
const kinds = (manifest) => manifest.unsupportedContent.map((u) => [u.kind, u.location, u.count])
const p = (text, attrs = '') => `<w:p ${attrs}><w:r><w:t>${text}</w:t></w:r></w:p>`

test('BD-11: provenance is explicit, matches the package version and never depends on the clock', () => {
  const bytes = makeZip(docxFiles(p('Hello')))
  const manifest = extractDocx(bytes, v(1))
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.deepEqual(manifest.provenance, {
    format: 'docx',
    parser: 'open-document-bundle-diff/adapters',
    parserVersion: version,
    byteLength: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    extractedAt: null,
  })
  assert.deepEqual(extractDocument(bytes, v(1)), manifest)
  assert.equal(extractDocx(bytes, { ...v(1), extractedAt: '2026-01-01T00:00:00Z' }).provenance.extractedAt, '2026-01-01T00:00:00Z')
})

test('BD-11 DOCX: saving again is no change, a word edit is, and the manifests feed compareAdjacent', () => {
  const body = p('Total: 40', 'w:rsidR="00A1" w14:paraId="1A2B"') + p('End')
  const resaved = p('Total: 40', 'w:rsidR="00FF" w14:paraId="1A2B"').replace('<w:r>', '<w:proofErr w:type="spellStart"/><w:r>') + p('End')
  const first = extractDocx(makeZip(docxFiles(body)), v(1))
  assert.deepEqual(compare(first, extractDocx(makeZip(docxFiles(resaved)), v(2))).changes, [])

  const edited = compareAdjacent(first, extractDocx(makeZip(docxFiles(body.replace('40', '41'))), v(2)))
  assert.deepEqual(edited.transitions.map((t) => [t.id, t.reasons]), [['part:word/document.xml', ['replaced']]])
  // Formatting is content too.
  const bold = body.replace('<w:r>', '<w:r><w:rPr><w:b/></w:rPr>')
  assert.equal(compare(first, extractDocx(makeZip(docxFiles(bold)), v(2))).changes.length, 1)
})

test('BD-11 DOCX: paragraphs carry their own IDs, and tracked changes are read once and reported', () => {
  const body =
    `<w:p w14:paraId="0A"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>A &amp; B</w:t><w:tab/><w:t>&#x43;</w:t></w:r></w:p>` +
    '<w:p><w:ins><w:r><w:t>new</w:t></w:r></w:ins><w:del><w:r><w:delText>old</w:delText></w:r></w:del>' +
    '<w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom></w:p>' +
    '<w:p><mc:AlternateContent><mc:Choice><w:r><w:t>once</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>once</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>'
  const manifest = extractDocx(makeZip(docxFiles(body)), v(1))
  assert.deepEqual(manifest.paragraphs, [
    { part: 'word/document.xml', index: 0, paragraphId: '0A', style: 'Heading1', text: 'A & B\tC' },
    { part: 'word/document.xml', index: 1, paragraphId: null, style: null, text: 'new' },
    { part: 'word/document.xml', index: 2, paragraphId: null, style: null, text: 'once' },
  ])
  assert.deepEqual(kinds(manifest), [['trackedChange', 'word/document.xml', 3]])
})

test('BD-11 Office: macros, embedded files, charts, controls and external links are reported and still tracked', () => {
  const extra = {
    'word/_rels/document.xml.rels': rels([
      ['r1', 'hyperlink', 'https://example.com/SECRET', 'External'],
      ['r2', 'attachedTemplate', 'file:///share/SECRET.dotm', 'External'],
      ['r3', 'oleObject', 'embeddings/oleObject1.bin'],
      ['r4', 'http://schemas.microsoft.com/office/2006/relationships/vbaProject', 'renamed.bin'],
      ['r5', 'chart', 'charts/chart1.xml'],
    ]),
    'word/renamed.bin': 'macro bytes',
    'word/embeddings/oleObject1.bin': 'ole bytes',
    'word/charts/chart1.xml': '<c/>',
    'word/activeX/activeX1.bin': 'control',
  }
  const manifest = extractDocx(makeZip(docxFiles(p('x'), extra)), v(1))
  assert.deepEqual(kinds(manifest), [
    ['activeX', 'word/activeX/activeX1.bin', 1],
    ['chart', 'word/charts/chart1.xml', 1],
    ['embeddedObject', 'word/embeddings/oleObject1.bin', 1],
    ['externalLink', 'word/_rels/document.xml.rels', 2],
    ['macro', 'word/renamed.bin', 1],
  ])
  assert.ok(!JSON.stringify(manifest).includes('SECRET'))
  // Not understood is not the same as not compared.
  const changed = extractDocx(makeZip(docxFiles(p('x'), { ...extra, 'word/renamed.bin': 'other macro' })), v(2))
  assert.deepEqual(compare(manifest, changed).changes, [{ id: 'part:word/renamed.bin', kind: 'replaced' }])
})

test('BD-11: small files built to waste time are refused or finish quickly', () => {
  for (const unclosed of ['1 0 obj (', '1 0 obj <', '1 0 obj %', '1 0 obj <<>> stream\n']) {
    const bytes = Buffer.from(`%PDF-1.7\n${unclosed.repeat(200_000)}`)
    const { error, execCalls } = countRegexExecs(() => extractPdf(bytes, v(1)))
    assert.ok(error instanceof Error && error.message === 'document exceeds parsing limit')
    // Parse allowance aborts after a handful of scans instead of scanning all 200,000 objects.
    assert.ok(execCalls <= 32, `expected bounded PDF parse scans <= 32, got ${execCalls}`)
  }
  const long = 'x'.repeat(500_000)
  const rows = Array.from({ length: 50_000 }, (_, i) => cell(`A${i + 1}`, 's', 0)).join('')
  const zip = makeZip(xlsxFiles([{ id: 1, name: 'S', rows }], [long]))
  const { result: manifest, hashedBytes } = countHashedBytes(() => extractXlsx(zip, v(1)))
  assert.equal(manifest.sheets[0].cellCount, 50_000)
  // Pre-hashing shared strings keeps hashed bytes ~6 MB instead of 50,000 * 500 KB = 25 GB (BD-14).
  assert.ok(hashedBytes < 10_000_000, `expected bounded hashed bytes < 10MB, got ${hashedBytes}`)
})

const cell = (ref, type, value, formula = '') => `<c r="${ref}"${type ? ` t="${type}"` : ''}>${formula && `<f>${formula}</f>`}<v>${value}</v></c>`

test('BD-11 XLSX: sheets keep their ID across renames, and shared string order does not matter', () => {
  const rows = `<row r="1">${cell('A1', 's', 0)}${cell('B1', '', 5)}${cell('C1', '', 10, 'B1*2')}</row>`
  const first = extractXlsx(makeZip(xlsxFiles([{ id: 7, name: 'Costs', rows }], ['Rent', 'Food'])), v(1))
  assert.deepEqual(first.sheets, [
    { sheetId: '7', name: 'Costs', state: 'visible', part: 'xl/worksheets/sheet1.xml', cellCount: 3, formulaCount: 1 },
  ])
  assert.deepEqual(kinds(first), [['formula', 'xl/worksheets/sheet1.xml', 1]])

  const sheetChanges = (after) => compareAdjacent(first, after).transitions.filter((t) => t.id === 'sheet:7')
  const reordered = rows.replace('<v>0</v>', '<v>1</v>')
  const renamed = extractXlsx(makeZip(xlsxFiles([{ id: 7, name: 'Spend', rows: reordered }], ['Food', 'Rent'])), v(2))
  assert.deepEqual(sheetChanges(renamed).map((t) => [t.reasons, t.contentChanged]), [[['renamed'], false]])

  // Same index, different text: the sheet XML is identical but the cell is not.
  const retitled = extractXlsx(makeZip(xlsxFiles([{ id: 7, name: 'Costs', rows }], ['Mortgage', 'Food'])), v(2))
  assert.deepEqual(sheetChanges(retitled).map((t) => t.reasons), [['replaced']])
  const recalculated = extractXlsx(makeZip(xlsxFiles([{ id: 7, name: 'Costs', rows: rows.replace('B1*2', 'B1*3') }], ['Rent', 'Food'])), v(2))
  assert.deepEqual(sheetChanges(recalculated).map((t) => t.reasons), [['replaced']])
})

test('BD-11: malformed and oversized Office files fail with fixed messages', () => {
  const files = docxFiles(p('x'))
  const read = (zip, limits) => () => extractDocx(zip, { ...v(1), ...(limits && { limits }) })
  const doc = (xml) => makeZip({ ...files, 'word/document.xml': xml })
  const big = '0'.repeat(3 * 1024 * 1024)
  for (const [name, run, message] of [
    ['truncated', read(makeZip(files).subarray(0, -30)), 'invalid zip archive'],
    ['appended data', read(Buffer.concat([makeZip(files), Buffer.from('x')])), 'invalid zip archive'],
    ['bad checksum', read(makeZip(files, { patch: { 'word/document.xml': { crc: 1 } } })), 'invalid zip archive'],
    ['understated size', read(makeZip(files, { patch: { 'word/document.xml': { size: 10 } } })), 'invalid zip archive'],
    ['two names for one entry', read(makeZip(files, { patch: { 'word/document.xml': { centralName: 'word/SECRET.xml.' } } })), 'invalid zip archive'],
    ['overlapping entries', read(makeZip({ a: 'same', ...files, b: 'same' }, { patch: { b: { offset: 0, centralName: 'a' } } })), 'invalid zip archive'],
    ['parent path', read(makeZip({ ...files, '../evil': 'x' })), 'invalid zip archive'],
    ['names differing by case', read(makeZip({ ...files, 'WORD/document.xml': 'x' })), 'invalid zip archive'],
    ['encrypted entry', read(makeZip(files, { patch: { 'word/document.xml': { flags: 1 } } })), 'unsupported encrypted archive entry'],
    ['other compression', read(makeZip(files, { patch: { 'word/document.xml': { method: 12 } } })), 'unsupported compression method'],
    ['too many entries', read(makeZip(files), { maxEntries: 2 }), 'document exceeds maxEntries'],
    ['high compression ratio', read(makeZip({ ...files, big })), 'document exceeds maxCompressionRatio'],
    ['too large unpacked', read(makeZip(files), { maxUncompressedBytes: 100 }), 'document exceeds maxUncompressedBytes'],
    ['too large packed', read(makeZip(files), { maxBytes: 10 }), 'document exceeds maxBytes'],
    ['document type declaration', read(doc('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>')), 'unsupported xml declaration'],
    ['unknown entity', read(doc(files['word/document.xml'].replace('>x<', '>&SECRET;<'))), 'invalid xml'],
    ['unclosed element', read(doc(files['word/document.xml'].replace('</w:body>', ''))), 'invalid xml'],
    ['deep nesting', read(doc(files['word/document.xml'].replace(p('x'), '<w:p>'.repeat(300) + '</w:p>'.repeat(300)))), 'document exceeds nesting limit'],
    ['no main part', read(makeZip({ '[Content_Types].xml': '<a/>' })), 'invalid office document'],
    ['plain zip', read(makeZip({ a: 'b' })), 'invalid office document'],
    ['workbook given to DOCX', read(makeZip(xlsxFiles([{ id: 1, name: 'S', rows: '' }]))), 'unexpected document format'],
  ]) {
    assert.throws(run, { message }, name)
  }
  const book = (sheets, strings) => makeZip(xlsxFiles(sheets, strings))
  const two = [{ id: 1, name: 'A', rows: cell('A1', '', 1) }, { id: 2, name: 'B', rows: cell('A1', '', 1) }]
  assert.throws(() => extractXlsx(book(two), { ...v(1), limits: { maxSheets: 1 } }), { message: 'document exceeds maxSheets' })
  assert.throws(() => extractXlsx(book(two), { ...v(1), limits: { maxCells: 1 } }), { message: 'document exceeds maxCells' })
  assert.throws(() => extractXlsx(book([two[0], { ...two[1], id: 1 }]), v(1)), { message: 'invalid office document' })
  assert.throws(() => extractXlsx(book([{ id: 1, name: 'A', rows: cell('A1', 's', 9) }]), v(1)), { message: 'invalid office document' })
  for (const options of [undefined, { ...v(1), typo: 1 }, { ...v(1), version: '' }, { ...v(1), limits: { maxBytes: 0 } }, { ...v(1), limits: { typo: 1 } }]) {
    assert.throws(() => extractDocx(makeZip(files), options), { message: 'invalid options' })
  }
  assert.throws(() => extractDocument('text', v(1)), { message: 'invalid document input' })
  assert.throws(() => extractDocument(Buffer.from('plain text'), v(1)), { message: 'unsupported document format' })
})

test('BD-11: a password-protected Office file is incomplete, so nothing looks removed', () => {
  const locked = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600), Buffer.from('EncryptedPackage', 'utf16le')])
  const manifest = extractDocx(locked, v(2))
  assert.equal(manifest.complete, false)
  assert.deepEqual(kinds(manifest), [['encrypted', 'document', 1]])
  const before = extractDocx(makeZip(docxFiles(p('x'))), v(1))
  assert.ok(compare(before, manifest).changes.every((c) => c.kind === 'unknownAfter'))
  assert.equal(extractDocument(locked, v(1)).provenance.format, 'office-encrypted')
})

const pages = [{ text: 'one' }, { text: 'two' }, { text: 'three' }]

test('BD-11 PDF: page keys survive renumbering, object streams and recompression', () => {
  const base = extractPdf(makePdf(pages), v(1))
  assert.equal(base.complete, true)
  assert.equal(base.pageSet.pages.length, 3)
  assert.equal(new Set(base.pageSet.pages.map((page) => page.content)).size, 3)
  for (const options of [{ firstObject: 50 }, { compress: true }, { flate: false }, { compress: true, firstObject: 9 }]) {
    const other = extractPdf(makePdf(pages, options), v(2))
    const { layoutChanges, contentChanges, extractionChanges, complete } = comparePdfPages(base.pageSet, other.pageSet)
    assert.deepEqual([layoutChanges, contentChanges, extractionChanges, complete], [[], [], [], true])
    // The bytes did change, and the manifest says so without claiming the pages did.
    assert.deepEqual(compare(base, other).changes, [{ id: 'pdf:file', kind: 'replaced' }])
  }
})

test('BD-11 PDF: edits, rotation, inserts and later updates reach comparePdfPages', () => {
  const base = extractPdf(makePdf(pages), v(1))
  const next = extractPdf(
    makePdf([{ text: 'one' }, { text: 'inserted' }, { text: 'two', rotate: 90 }, { text: 'three', box: '0 0 300 400' }]),
    v(2),
  )
  const result = comparePdfPages(base.pageSet, next.pageSet)
  assert.deepEqual(result.contentChanges.map((c) => [c.kind, c.afterIndex]), [['inserted', 1]])
  assert.deepEqual(result.layoutChanges.map((c) => [c.kind, c.beforeIndex]), [['rotated', 1], ['resized', 2]])

  // An incremental update appends a new definition of an existing object.
  const content = Buffer.from('BT (changed) Tj ET')
  const updated = Buffer.concat([
    makePdf(pages),
    Buffer.from(`7 0 obj\n<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n'),
  ])
  const update = comparePdfPages(base.pageSet, extractPdf(updated, v(2)).pageSet)
  assert.deepEqual(update.contentChanges.map((c) => [c.kind, c.beforeIndex]), [['replaced', 1]])

  const annotated = extractPdf(makePdf([{ text: 'one', annots: '[<< /Subtype /Text /Contents (note) >>]' }, ...pages.slice(1)]), v(2))
  assert.deepEqual(comparePdfPages(base.pageSet, annotated.pageSet).contentChanges.map((c) => c.beforeIndex), [0])
})

test('BD-11 PDF: active and external content is reported, even inside object streams or behind escaped names', () => {
  const objects = {
    100: '<< /S /JavaScript /JS (app.alert) >>',
    101: '<< /S /Launch /F (SECRET.exe) >>',
    102: '<< /S /URI /URI (https://example.com/SECRET) >>',
    103: '<< /Type /Filespec /F (a.bin) /EF << >> >>',
    104: '<< /XFA (form) >>',
    105: '<< /J#53 (hidden) >>',
    106: '<< /Subtype /RichMedia >>',
  }
  const expected = [
    ['embeddedFile', 'document', 1], ['externalLink', 'document', 1], ['javascript', 'document', 2],
    ['launchAction', 'document', 1], ['richMedia', 'document', 1], ['textNotExtracted', 'document', 3], ['xfa', 'document', 1],
  ]
  for (const compress of [false, true]) {
    const manifest = extractPdf(makePdf(pages, { objects, compress }), v(1))
    assert.deepEqual(kinds(manifest), expected)
    assert.ok(!JSON.stringify(manifest).includes('SECRET'))
  }
})

test('BD-11 PDF: damage, encryption and limits never look like a complete reading', () => {
  const locked = extractPdf(makePdf(pages, { trailer: '/Encrypt 99 0 R' }), v(2))
  assert.equal(locked.complete, false)
  assert.equal(locked.pageSet.complete, false)
  assert.deepEqual(kinds(locked), [['encrypted', 'document', 1]])

  const wrongCount = extractPdf(makePdf(pages, { count: 9 }), v(1))
  assert.equal(wrongCount.pageSet.complete, false)
  const loop = extractPdf(makePdf(pages, { objects: { 2: '<< /Type /Pages /Count 2 /Kids [2 0 R 4 0 R] >>' } }), v(1))
  assert.equal(loop.pageSet.complete, false)

  const intact = makePdf(pages)
  const at = intact.indexOf('stream\n', intact.indexOf('7 0 obj')) + 9
  const corrupt = Buffer.from(intact)
  corrupt.fill(0xff, at, at + 6)
  const damaged = extractPdf(corrupt, v(2))
  assert.equal(damaged.complete, false)
  assert.equal(damaged.pageSet.pages[1].content, null)
  const result = comparePdfPages(extractPdf(intact, v(1)).pageSet, damaged.pageSet)
  assert.deepEqual(result.contentChanges.map((c) => [c.kind, c.beforeIndex]), [['unknownAfter', 1]])

  const bomb = deflateSync(Buffer.alloc(3 * 1024 * 1024))
  const bombPdf = Buffer.concat([intact, Buffer.from(`7 0 obj\n<< /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`), bomb, Buffer.from('\nendstream\nendobj\n')])
  assert.throws(() => extractPdf(bombPdf, v(1)), { message: 'document exceeds maxCompressionRatio' })
  for (const [limits, message] of [
    [{ maxPages: 2 }, 'document exceeds maxPages'],
    [{ maxObjects: 3 }, 'document exceeds maxObjects'],
    [{ maxUncompressedBytes: 20 }, 'document exceeds maxUncompressedBytes'],
  ]) {
    assert.throws(() => extractPdf(intact, { ...v(1), limits }), { message })
  }
  const nested = makePdf(pages, { objects: { 100: '['.repeat(200) + ']'.repeat(200) } })
  assert.throws(() => extractPdf(nested, v(1)), { message: 'document exceeds nesting limit' })
  assert.throws(() => extractPdf(Buffer.from('not a pdf'), v(1)), { message: 'invalid pdf structure' })
  assert.equal(extractPdf(Buffer.from('%PDF-1.7\n'), v(1)).complete, false)
})
