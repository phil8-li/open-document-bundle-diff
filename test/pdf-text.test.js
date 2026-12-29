import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPdftotextExtractor, extractDocument, extractDocx, extractPdf } from '../src/adapters.js'
import { docxFiles, makePdf, makeZip } from './document-fixtures.js'

const identity = { scope: 'demo', bundle: 'notes', version: '1' }
const options = { ...identity, pdfText: 'builtin' }
const file = (name) => readFileSync(new URL(`../fixtures/documents/files/${name}.pdf`, import.meta.url))
const stream = (data, dict = '') => Buffer.concat([
  Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), Buffer.from(data), Buffer.from('\nendstream'),
])
const pdf = (operators, objects = {}, filters = '') => makePdf([{}], {
  objects: { 4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>', 6: stream(operators, filters), ...objects },
})
const first = (bytes) => extractPdf(bytes, options).pageSet.pages[0].text
const show = (text) => `BT /F1 12 Tf ${text} Tj ET`

test('BD-20: extracting text is opt-in, changes no keys and spends no shared stream budget twice', () => {
  const bytes = makePdf([{ text: 'Reading' }, { text: 'Garden' }])
  for (const fontKeys of ['bytes', 'glyphs']) {
    const opts = { ...identity, fontKeys, limits: { maxUncompressedBytes: show('(Reading)').length + show('(Garden)').length } }
    const old = extractPdf(bytes, opts)
    assert.ok(!('textStatus' in old))
    const result = extractPdf(bytes, { ...opts, pdfText: 'builtin' })
    assert.deepEqual(result.textStatus, { extractor: 'open-document-bundle-diff/pdf-text', pages: ['text', 'text'] })
    assert.equal(result.outcome, 'partial')
    assert.equal(result.complete, old.complete)
    assert.deepEqual(result.items, old.items)
    assert.deepEqual(result.unsupportedContent, [])
    assert.deepEqual(result.pageSet.pages, old.pageSet.pages.map((page, i) => ({
      ...page, text: ['Reading', 'Garden'][i], extractor: result.textStatus.extractor,
    })))
  }
  assert.deepEqual(extractDocument(bytes, options), extractPdf(bytes, options))
  const word = makeZip(docxFiles(''))
  assert.deepEqual(extractDocument(word, options), extractDocx(word, identity))
  assert.throws(() => extractDocx(word, options), /invalid options/)
  for (const pdfText of [null, '', false, 1, 'none', { extractorName: 'custom' }]) {
    assert.throws(() => extractDocument(bytes, { ...identity, pdfText }), /invalid options/)
  }
})

test('BD-20: external extraction validates every page and does not turn missing text into a blank', () => {
  const bytes = makePdf([{ text: 'Reading' }, { text: 'Garden' }])
  for (const answer of [Promise.resolve([]), null, {}, ['a'], ['a', 2], Array(2)]) {
    assert.throws(() => extractPdf(bytes, { ...identity, pdfText: () => answer }), /invalid pdf text/)
  }
  const pdfText = Object.assign((input) => { assert.deepEqual(input, bytes); return ['Book', null] }, { extractorName: 'reader' })
  const result = extractPdf(bytes, { ...identity, pdfText })
  assert.deepEqual(result.textStatus, { extractor: 'reader', pages: ['text', 'undecoded'] })
  assert.deepEqual(result.pageSet.pages.map(({ text, extractor }) => [text, extractor]), [['Book', 'reader'], [null, null]])
  assert.equal(result.unsupportedContent.find((u) => u.kind === 'textNotExtracted').count, 1)
  const scan = extractPdf(file('quartz-scan'), { ...identity, pdfText: () => [''] })
  assert.deepEqual(scan.textStatus, { extractor: 'custom', pages: ['image'] })
  const locked = extractPdf(file('pikepdf-locked'), { ...identity, pdfText: () => assert.fail('locked') })
  assert.deepEqual(locked.textStatus.pages, [])
})

test('BD-20: blank, image, drawing and unsupported stream are distinct; an OCR layer counts', () => {
  for (const [data, status, text, filters] of [
    ['q 0 0 10 10 re W n Q', 'blank', ''], ['0 0 20 20 re f', 'drawing', null],
    ['BI /W 1 /H 1 /BPC 8 /CS /G ID x EI', 'image', null], ['x', 'unread', null, '/Filter /DCTDecode'],
    ['0 0 10 10 re S BT /F1 10 Tf 3 Tr (North) Tj ET', 'text', 'North'],
  ]) {
    const result = extractPdf(pdf(data, {}, filters), options)
    assert.deepEqual(result.textStatus.pages, [status])
    assert.equal(result.pageSet.pages[0].text, text)
  }
  const missing = makePdf([{}], { objects: { 4: '<< /Type /Page /Parent 2 0 R /Contents 100 0 R >>' } })
  assert.deepEqual(extractPdf(missing, options).textStatus.pages, ['unread'])
})

test('BD-20: character maps take precedence, including ranges, multiple characters and surrogate pairs', () => {
  const map = '1 begincodespacerange <0000> <00ff> endcodespacerange\n1 beginbfchar <0001> <00660069> endbfchar\n2 beginbfrange <0002> <0003> <0061> <0004> <0005> [<D83CDF31> <0063>] endbfrange'
  const font = '<< /Type /Font /Subtype /Type0 /Encoding /Identity-H'
  assert.equal(first(pdf(show('<00010002000300040005>'), { 3: `${font} /ToUnicode 7 0 R >>`, 7: stream(map) })), 'fiab🌱c')
  const unknown = pdf(show('<0041>'), { 3: `${font} >>` })
  assert.deepEqual(extractPdf(unknown, options).textStatus.pages, ['undecoded'])
  const unicode = '<< /Subtype /Type0 /Encoding /UniJIS-UTF16-H >>'
  assert.equal(first(pdf(show('<67714EAC>'), { 3: unicode })), '東京')
  assert.equal(first(pdf(show('<938C8B9E>'), { 3: '<< /Subtype /Type0 /Encoding /90ms-RKSJ-H >>' })), '東京')
})

test('BD-20: WinAnsi, MacRoman, Differences, and a two percent unknown-code threshold', () => {
  const font = '<< /Subtype /Type1 /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [65 /eacute /uni0153 /u1F331 /unknown] >> >>'
  assert.equal(first(pdf(show('<80414243>'), { 3: font })), '€éœ🌱')
  assert.equal(first(pdf(show('<8E>'), { 3: '<< /Subtype /Type1 /Encoding /MacRomanEncoding >>' })), 'é')
  assert.equal(first(pdf(show(`(${'a'.repeat(49)}D)`), { 3: font })), 'a'.repeat(49) + '�')
  assert.equal(first(pdf(show(`(${'a'.repeat(48)}D)`), { 3: font })), null)
})

test('BD-20: keep painting order, read forms, separate runs by position and respect explicit spacing', () => {
  const data = 'q 1 0 0 1 0 100 cm BT /F1 10 Tf 12 TL [(Go) -250 (east)] TJ (Walk) \' 0 0 (Stop) " ET Q /Note Do'
  const objects = {
    4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /Note 7 0 R >> >> >>',
    7: stream('BT /F1 10 Tf 10 500 Td (A) Tj 6 0 Td (B) Tj 10 0 Td (C) Tj ET', '/Subtype /Form'),
  }
  assert.equal(first(pdf(data, objects)), 'Go east\nWalk\nStop\nAB C')
})

test('BD-20: text-only filters, including chained ASCII85 and Flate, preserve the stored key', () => {
  const content = Buffer.from(show('(East)'))
  const bits = [256, ...content, 257].map((code) => code.toString(2).padStart(9, '0')).join('') + '0000000'
  const lzw = Buffer.from(bits.match(/.{8}/g).map((chunk) => parseInt(chunk, 2)))
  for (const [filter, encoded] of [
    ['ASCIIHexDecode', content.toString('hex') + '>'], ['LZWDecode', lzw],
    ['RunLengthDecode', Buffer.from([content.length - 1, ...content, 128])],
  ]) assert.equal(first(pdf(encoded, {}, `/Filter /${filter}`)), 'East')
  for (const name of ['reportlab-rota-1', 'chrome-notice-1', 'typst-loans', 'pdfkit-map']) {
    const bytes = file(name)
    const result = extractPdf(bytes, options)
    assert.ok(result.textStatus.pages.includes('text'), name)
    assert.deepEqual(result.items, extractPdf(bytes, identity).items, name)
  }
})

test('BD-20: pdftotext only runs on demand and does not echo paths or diagnostics', () => {
  for (const options of [{ command: '' }, { timeoutMs: 0 }, { maxOutputBytes: -1 }, { raw: 'yes' }, { shell: true }]) {
    assert.throws(() => createPdftotextExtractor(options), /invalid options/)
  }
  const extractor = createPdftotextExtractor({ command: 'no-such-extractor-for-reading-notes' })
  assert.equal(extractor.extractorName, 'pdftotext')
  assert.throws(() => extractor(Buffer.alloc(0)), { message: 'pdftotext is not available' })
  assert.throws(() => createPdftotextExtractor({ command: process.execPath })(Buffer.alloc(0)), { message: 'pdftotext failed' })
  try {
    const rawResult = extractPdf(file('typst-loans'), { ...identity, pdfText: createPdftotextExtractor() })
    assert.deepEqual(rawResult.textStatus, { extractor: 'pdftotext', pages: ['text', 'text'] })
    assert.ok(rawResult.pageSet.pages[0].text.includes('205'))
    const spatialResult = extractPdf(file('typst-loans'), { ...identity, pdfText: createPdftotextExtractor({ raw: false }) })
    assert.deepEqual(spatialResult.textStatus, { extractor: 'pdftotext', pages: ['text', 'text'] })
    const scanResult = extractPdf(file('quartz-scan'), { ...identity, pdfText: createPdftotextExtractor() })
    assert.deepEqual(scanResult.textStatus, { extractor: 'pdftotext', pages: ['image'] })
  } catch (error) {
    if (error.message !== 'pdftotext is not available') throw error
  }
})

test('BD-20: NFKC normalization, Real widths, Type 3 scaling, unreadable forms, and filter limits', () => {
  // Ligatures, Kangxi radicals, and NBSP normalize via NFKC.
  const nfkcMap = '1 begincodespacerange <0000> <00ff> endcodespacerange\n3 beginbfchar <0001> <FB01> <0002> <2F2F> <0003> <00A0> endbfchar'
  const nfkcFont = '<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 7 0 R /DescendantFonts [8 0 R] >>'
  const cid = '<< /Type /Font /Subtype /CIDFontType2 /DW 600.0 /W [1 [500.0 1000.0 250.0]] >>'
  assert.equal(first(pdf(show('<000100030002>'), { 3: nfkcFont, 7: stream(nfkcMap), 8: cid })), 'fi 工')

  // Chrome Type 3 headings keep spaces and NFKC Kangxi radicals; Typst preserves table row order.
  const chrome = extractPdf(file('chrome-notice-1'), { ...options, fontKeys: 'glyphs' })
  assert.equal(chrome.pageSet.pages[0].text, 'Visitor notice 访客须知\nThe library opens at 9:30 on weekdays. 图书馆工作日 9:30 开放。\nDetails are at example.com/rooms.')
  const typst = extractPdf(file('typst-loans'), { ...options, fontKeys: 'glyphs' })
  assert.ok(typst.pageSet.pages[0].text.includes('Shelf Loans Days\nTravel 312 14\nMusic 205 7'))

  // A page whose only Form XObject cannot be decoded is unread, never blank.
  const badForm = pdf('/Bad Do', {
    4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /XObject << /Bad 7 0 R >> >> >>',
    7: stream('not-dct', '/Subtype /Form /Filter /DCTDecode'),
  })
  assert.deepEqual(extractPdf(badForm, options).textStatus.pages, ['unread'])

  // A text-only filter decompression bomb still throws document exceeds limits.
  const rlBomb = Buffer.concat([Buffer.alloc(200, 0x81), Buffer.from([128])])
  const bombPdf = pdf(rlBomb, {}, '/Filter /RunLengthDecode')
  assert.throws(() => extractPdf(bombPdf, { ...options, limits: { maxUncompressedBytes: 1000 } }), /document exceeds maxUncompressedBytes/)
})

test('BD-20: ToUnicode expansion, cumulative text-only stream budgets, and form depth/cycles stay bounded', () => {
  // 1) Multi-char ToUnicode expansion bomb charges work/output limits and yields undecoded.
  const hugeDest = '0041'.repeat(200)
  const expandMap = `1 begincodespacerange <01> <01> endcodespacerange\n1 beginbfchar <01> <${hugeDest}> endbfchar`
  const expandFont = '<< /Type /Font /Subtype /Type1 /ToUnicode 7 0 R >>'
  const repeatedCodes = Buffer.from(`BT /F1 12 Tf (${'\x01'.repeat(45000)}) Tj ET`, 'latin1')
  const expandPdf = makePdf([{}], {
    objects: {
      3: expandFont,
      4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>',
      6: stream(repeatedCodes),
      7: stream(expandMap),
    },
  })
  assert.deepEqual(extractPdf(expandPdf, options).textStatus.pages, ['undecoded'])

  // 2) Multiple individually valid text-only streams must share one cumulative maxUncompressedBytes budget.
  const makeRl = (n) => {
    const out = []
    for (let rem = n; rem > 0;) {
      const chunk = Math.min(128, rem)
      out.push(257 - chunk, 32)
      rem -= chunk
    }
    out.push(128)
    return Buffer.from(out)
  }
  const twoStreams = makePdf([{}, {}], {
    objects: {
      4: '<< /Type /Page /Parent 2 0 R /Contents 8 0 R >>',
      6: '<< /Type /Page /Parent 2 0 R /Contents 9 0 R >>',
      8: stream(makeRl(600), '/Filter /RunLengthDecode'),
      9: stream(makeRl(600), '/Filter /RunLengthDecode'),
    },
  })
  assert.throws(() => extractPdf(twoStreams, { ...options, limits: { maxUncompressedBytes: 1000 } }), /document exceeds maxUncompressedBytes/)

  // 3) Cyclic Form XObject and Form XObject exceeding MAX_FORM_DEPTH return undecoded, never blank.
  const cyclic = pdf('/Loop Do', {
    4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /XObject << /Loop 7 0 R >> >> >>',
    7: stream('/Loop Do', '/Subtype /Form /Resources << /XObject << /Loop 7 0 R >> >>'),
  })
  assert.deepEqual(extractPdf(cyclic, options).textStatus.pages, ['undecoded'])

  const chainObjects = {
    4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /F0 10 0 R >> >> >>',
  }
  for (let d = 0; d < 13; d += 1) {
    chainObjects[10 + d] = d < 12
      ? stream(`/F${d + 1} Do`, `/Subtype /Form /Resources << /Font << /F1 3 0 R >> /XObject << /F${d + 1} ${11 + d} 0 R >> >>`)
      : stream(show('(Deep)'), '/Subtype /Form')
  }
  const deepForms = pdf('/F0 Do', chainObjects)
  assert.deepEqual(extractPdf(deepForms, options).textStatus.pages, ['undecoded'])
})
