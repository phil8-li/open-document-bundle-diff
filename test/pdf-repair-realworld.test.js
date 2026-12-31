import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { comparePdfPages } from '../index.js'
import { extractDocument, extractDocx, extractPdf, extractXlsx } from '../src/adapters.js'
import { docxFiles, makeZip, xlsxFiles } from './document-fixtures.js'
import { cffPage, content, copyOf, keepPages, putTogether, swapText, takeApart } from './font-files.js'

const docFolder = new URL('../fixtures/documents/files/', import.meta.url)
const subsetFolder = new URL('../fixtures/subsets/files/', import.meta.url)
const docFixture = (name) => readFileSync(new URL(name, docFolder))
const subsetFixture = (name) => readFileSync(new URL(name, subsetFolder))
const v = (n, extra = {}) => ({ scope: 's', bundle: 'file', version: `${n}`, ...extra })
const sha = (data) => createHash('sha256').update(data).digest('hex')
const unread = (manifest) => manifest.unsupportedContent.filter((u) => u.coverage === 'none')

const TRAILER = 'trailer << /Root 1 0 R >>\n'
const obj = (number, body) => `${number} 0 obj ${body} endobj\n`
const stream = (dict, data) => {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'latin1') : Buffer.from(data)
  return Buffer.concat([
    Buffer.from(`<< ${dict} /Length ${bytes.length} >>\nstream\n`, 'latin1'),
    bytes,
    Buffer.from('\nendstream', 'latin1'),
  ])
}
const pdfBuf = (pages, objects = [], catalogExtra = '') => {
  const parts = [
    Buffer.from('%PDF-1.5\n', 'latin1'),
    Buffer.from(obj(1, `<< /Type /Catalog /Pages 2 0 R ${catalogExtra} >>`), 'latin1'),
    Buffer.from(obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i} 0 R`).join(' ')}] >>`), 'latin1'),
    ...pages.map((page, i) => Buffer.from(obj(3 + i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${page} >>`), 'latin1')),
  ]
  for (const [number, body] of objects) {
    parts.push(Buffer.from(`${number} 0 obj `, 'latin1'))
    parts.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body)
    parts.push(Buffer.from(' endobj\n', 'latin1'))
  }
  parts.push(Buffer.from(TRAILER, 'latin1'))
  return Buffer.concat(parts)
}

function encodeAsciiHex(buf) {
  return Buffer.from(`${buf.toString('hex').toUpperCase()}>`, 'latin1')
}

function encodeAscii85(buf, adobe = false) {
  let out = adobe ? '<~' : ''
  for (let i = 0; i < buf.length; i += 4) {
    const rem = Math.min(4, buf.length - i)
    if (rem === 4 && buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 0) {
      out += 'z'
      continue
    }
    let val = 0
    for (let j = 0; j < 4; j += 1) val = val * 256 + (j < rem ? buf[i + j] : 0)
    const digits = []
    for (let j = 0; j < 5; j += 1) {
      digits.push(String.fromCharCode(33 + (val % 85)))
      val = Math.floor(val / 85)
    }
    digits.reverse()
    out += digits.slice(0, rem + 1).join('')
  }
  return Buffer.from(`${out}~>`, 'latin1')
}

function encodeRunLength(buf) {
  const out = []
  let i = 0
  while (i < buf.length) {
    let run = 1
    while (i + run < buf.length && run < 128 && buf[i + run] === buf[i]) run += 1
    if (run >= 3) {
      out.push(257 - run, buf[i])
      i += run
    } else {
      const start = i
      let len = 0
      while (i < buf.length && len < 128) {
        if (i + 2 < buf.length && buf[i] === buf[i + 1] && buf[i] === buf[i + 2]) break
        i += 1
        len += 1
      }
      out.push(len - 1)
      for (let k = start; k < start + len; k += 1) out.push(buf[k])
    }
  }
  out.push(128)
  return Buffer.from(out)
}

function encodeLzw(buf, early = 1) {
  let bits = ''
  const write = (code, width) => { bits += code.toString(2).padStart(width, '0') }
  const dict = new Map()
  const reset = () => {
    dict.clear()
    for (let i = 0; i < 256; i += 1) dict.set(String.fromCharCode(i), i)
  }
  reset()
  let next = 258
  let width = 9
  write(256, width)
  let current = ''
  for (let i = 0; i < buf.length; i += 1) {
    const ch = String.fromCharCode(buf[i])
    const combined = current + ch
    if (dict.has(combined)) {
      current = combined
    } else {
      write(dict.get(current), width)
      if (next < 4096) {
        dict.set(combined, next++)
        if (width < 12 && next - 1 + early === 1 << width) width += 1
      } else {
        write(256, width)
        reset()
        next = 258
        width = 9
      }
      current = ch
    }
  }
  if (current) write(dict.get(current), width)
  write(257, width)
  while (bits.length % 8 !== 0) bits += '0'
  const out = Buffer.alloc(bits.length / 8)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2)
  return out
}

function pngUpEncode(buf, columns) {
  assert.equal(buf.length % columns, 0)
  const rows = buf.length / columns
  const out = Buffer.alloc(rows * (columns + 1))
  for (let r = 0; r < rows; r += 1) {
    out[r * (columns + 1)] = 2 // PNG Up filter
    for (let c = 0; c < columns; c += 1) {
      const cur = buf[r * columns + c]
      const up = r > 0 ? buf[(r - 1) * columns + c] : 0
      out[r * (columns + 1) + 1 + c] = (cur - up) & 0xff
    }
  }
  return out
}

test('Repair 1: shared /Annots DoS in pageLinks fails cleanly with fixed error in milliseconds', () => {
  // Case A: 300 pages sharing one /Annots array of 200 Link annotations -> 60,000 reported links (> 50,000 cap).
  const pagesA = Array.from({ length: 300 }, () => '/Annots 500 0 R')
  const sharedLinks = `[${Array(200).fill('501 0 R').join(' ')}]`
  const docA = pdfBuf(pagesA, [
    [500, sharedLinks],
    [501, '<< /Type /Annot /Subtype /Link /Dest [3 0 R /Fit] >>'],
  ])
  const t0 = Date.now()
  assert.throws(
    () => extractPdf(docA, v(1, { pageLinks: true })),
    { message: 'document exceeds page link limit' },
  )
  assert.ok(Date.now() - t0 < 2000, 'should fail quickly without OOM')

  // Case B: 500 pages sharing one /Annots array of 500 non-Link annotations -> 250,000 scanned entries (> 200,000 cap).
  const pagesB = Array.from({ length: 500 }, () => '/Annots 600 0 R')
  const sharedNonLinks = `[${Array(500).fill('601 0 R').join(' ')}]`
  const docB = pdfBuf(pagesB, [
    [600, sharedNonLinks],
    [601, '<< /Type /Annot /Subtype /Text >>'],
  ])
  const t1 = Date.now()
  assert.throws(
    () => extractPdf(docB, v(1, { pageLinks: true })),
    { message: 'document exceeds page link limit' },
  )
  assert.ok(Date.now() - t1 < 2000, 'should fail quickly on scanned entry cap')
})

test('Repair 2: shared /Kids and /Names arrays in /Names /Dests tree run in linear time', () => {
  // 1,200 name-tree nodes all sharing the same 1,200-entry /Kids array AND the same 1,200-pair /Names array.
  // Without array memoization, this scans 1200 * (1200 + 2400) = 4,320,000 entries.
  const N = 1200
  const baseObj = 100
  const objects = [
    [41, '<< /Dests 42 0 R >>'],
    [42, '<< /Kids 50 0 R /Names 51 0 R >>'],
    [50, `[${Array.from({ length: N }, (_, i) => `${baseObj + i} 0 R`).join(' ')}]`],
    [51, `[${Array.from({ length: N }, (_, i) => `(k${i}) [4 0 R /Fit]`).join(' ')} (target) [4 0 R /Fit]]`],
  ]
  for (let i = 0; i < N; i += 1) {
    objects.push([baseObj + i, '<< /Kids 50 0 R /Names 51 0 R >>'])
  }
  const doc = pdfBuf(
    ['/Annots [<< /Type /Annot /Subtype /Link /Dest (target) >>]', ''],
    objects,
    '/Names 41 0 R',
  )
  const origMapSet = Map.prototype.set
  const origSetHas = Set.prototype.has
  let mapSets = 0
  let setHases = 0
  Map.prototype.set = function (...args) { mapSets += 1; return origMapSet.apply(this, args) }
  Set.prototype.has = function (...args) { setHases += 1; return origSetHas.apply(this, args) }
  let manifest
  try {
    manifest = extractPdf(doc, v(1, { pageLinks: true }))
  } finally {
    Map.prototype.set = origMapSet
    Set.prototype.has = origSetHas
  }
  assert.deepEqual(manifest.pageLinks, [{ page: 0, link: 0, kind: 'named', targetPage: 1 }])
  // Strictly O(N) linear work: without array memoization, mapSets and setHases both exceed 1,440,000 (N^2).
  assert.ok(mapSets < 50_000, `expected linear Map.set count (< 50000), got ${mapSets}`)
  assert.ok(setHases < 50_000, `expected linear Set.has count (< 50000), got ${setHases}`)
})

test('Repair 3: Catalog /Dests (Name) and /Names /Dests (Text) stay separate on name collision', () => {
  const doc = pdfBuf(
    [
      '/Annots [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R]',
      '',
      '',
    ],
    [
      [10, '<< /Type /Annot /Subtype /Link /Dest /same >>'],
      [11, '<< /Type /Annot /Subtype /Link /Dest (same) >>'],
      [12, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D /same >> >>'],
      [13, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D (same) >> >>'],
      [14, '<< /Type /Annot /Subtype /Link /Dest /only-tree >>'],
      [15, '<< /Type /Annot /Subtype /Link /Dest (only-catalog) >>'],
      // Catalog /Dests -> page 1 (obj 4)
      [40, '<< /same [4 0 R /Fit] /only-catalog [4 0 R /Fit] >>'],
      // /Names /Dests -> page 2 (obj 5)
      [41, '<< /Dests 42 0 R >>'],
      [42, '<< /Names [(same) [5 0 R /Fit] (only-tree) [5 0 R /Fit]] >>'],
    ],
    '/Dests 40 0 R /Names 41 0 R',
  )
  const manifest = extractPdf(doc, v(1, { pageLinks: true }))
  assert.deepEqual(manifest.pageLinks, [
    { page: 0, link: 0, kind: 'named', targetPage: 1 },
    { page: 0, link: 1, kind: 'named', targetPage: 2 },
    { page: 0, link: 2, kind: 'named', targetPage: 1 },
    { page: 0, link: 3, kind: 'named', targetPage: 2 },
    { page: 0, link: 4, kind: 'named', targetPage: 2 },
    { page: 0, link: 5, kind: 'named', targetPage: 1 },
  ])
})

test('Repair 4: trailing non-whitespace/non-NUL bytes after early end marker fail all 4 filters', () => {
  const payload = Buffer.from('BT (Hello) Tj ET', 'latin1')
  const tailBad = [
    ['RunLength early 0x80 + data', '/Filter /RunLengthDecode', Buffer.concat([encodeRunLength(payload), Buffer.from([0, 66, 128])])],
    ['RunLength early 0x80 + garbage', '/Filter /RunLengthDecode', Buffer.concat([encodeRunLength(payload), Buffer.from([0x42])])],
    ['ASCII85 early ~> + data', '/Filter /ASCII85Decode', Buffer.concat([encodeAscii85(payload), encodeAscii85(payload)])],
    ['ASCII85 early ~> + garbage', '/Filter /ASCII85Decode', Buffer.concat([encodeAscii85(payload), Buffer.from(' \nX', 'latin1')])],
    ['ASCIIHex early > + data', '/Filter /ASCIIHexDecode', Buffer.concat([encodeAsciiHex(payload), encodeAsciiHex(payload)])],
    ['ASCIIHex early > + garbage', '/Filter /ASCIIHexDecode', Buffer.concat([encodeAsciiHex(payload), Buffer.from(' \n41', 'latin1')])],
    ['LZW early 257 + data', '/Filter /LZWDecode', Buffer.concat([encodeLzw(payload, 1), Buffer.from([0x80, 0x41])])],
    ['LZW early 257 + garbage byte', '/Filter /LZWDecode', Buffer.concat([encodeLzw(payload, 1), Buffer.from([0x0a, 0x58])])],
  ]
  for (const [label, filterDict, bytes] of tailBad) {
    const manifest = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream(filterDict, bytes)]]), v(1, { decodeFilters: 'all' }))
    assert.equal(manifest.complete, false, label)
    assert.equal(manifest.pageSet.pages[0].content, null, label)
    assert.deepEqual(unread(manifest).map((u) => [u.kind, u.location]), [['damagedStream', 'page 1']], label)
  }

  // Trailing whitespace and NUL bytes after the end marker remain valid in all 4 filters.
  const baseline = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('', payload)]]), v(1, { decodeFilters: 'all' })).pageSet.pages[0].content
  const tailGood = [
    ['RunLength + space/NUL', '/Filter /RunLengthDecode', Buffer.concat([encodeRunLength(payload), Buffer.from([0x20, 0x0a, 0x0d, 0x09, 0x00])])],
    ['ASCII85 + space/NUL', '/Filter /ASCII85Decode', Buffer.concat([encodeAscii85(payload), Buffer.from(' \t\r\n\0', 'latin1')])],
    ['ASCIIHex + space/NUL', '/Filter /ASCIIHexDecode', Buffer.concat([encodeAsciiHex(payload), Buffer.from(' \t\r\n\0', 'latin1')])],
    ['LZW + space/NUL', '/Filter /LZWDecode', Buffer.concat([encodeLzw(payload, 1), Buffer.from([0x00, 0x0a, 0x20])])],
  ]
  for (const [label, filterDict, bytes] of tailGood) {
    const manifest = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream(filterDict, bytes)]]), v(1, { decodeFilters: 'all' }))
    assert.equal(manifest.complete, true, label)
    assert.equal(manifest.pageSet.pages[0].content, baseline, label)
  }
})

test('Repair 5: /Predictor is applied only after FlateDecode or LZWDecode', () => {
  const payload = Buffer.from('BT (Row1Row2) Tj ET ', 'latin1') // 20 bytes = 5 rows x 4 columns
  const baseline = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('', payload)]]), v(1, { decodeFilters: 'all' })).pageSet.pages[0].content

  // Non-Flate/non-LZW filters ignore /Predictor in /DecodeParms per PDF spec.
  const nonPredictorCases = [
    ['ASCII85 with Predictor', '/Filter /ASCII85Decode /DecodeParms << /Predictor 12 /Columns 4 >>', encodeAscii85(payload)],
    ['ASCIIHex with Predictor', '/Filter /ASCIIHexDecode /DecodeParms << /Predictor 12 /Columns 4 >>', encodeAsciiHex(payload)],
    ['RunLength with Predictor', '/Filter /RunLengthDecode /DecodeParms << /Predictor 12 /Columns 4 >>', encodeRunLength(payload)],
  ]
  for (const [label, filterDict, encoded] of nonPredictorCases) {
    const m = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream(filterDict, encoded)]]), v(1, { decodeFilters: 'all' }))
    assert.equal(m.complete, true, label)
    assert.equal(m.pageSet.pages[0].content, baseline, label)
  }

  // FlateDecode and LZWDecode DO apply /Predictor and match the uncompressed baseline key.
  const predicted = pngUpEncode(payload, 4)
  for (const [label, filterDict, encoded] of [
    ['FlateDecode + Predictor 12', '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >>', deflateSync(predicted)],
    ['LZWDecode + Predictor 12', '/Filter /LZWDecode /DecodeParms << /Predictor 12 /Columns 4 >>', encodeLzw(predicted, 1)],
  ]) {
    const m = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream(filterDict, encoded)]]), v(1, { decodeFilters: 'all' }))
    assert.equal(m.complete, true, label)
    assert.equal(m.pageSet.pages[0].content, baseline, label)
  }
})

test('Bug 4A (RW-19): ASCII85 allows optional leading <~ prefix while rejecting stray ~ and trailing garbage', () => {
  const payload = Buffer.from('BT /F1 12 Tf 72 700 Td (Invoice 4200 approved) Tj ET', 'latin1')
  const fontDict = '<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>'
  const plainDoc = pdfBuf([`/Resources ${fontDict} /Contents 9 0 R`], [[9, stream('', payload)]])
  const baseline = extractPdf(plainDoc, v(1, { decodeFilters: 'all', pdfText: 'builtin' }))

  // Leading <~ and leading whitespace + <~ work for BOTH decodeFilters: 'all' AND pdfText: 'builtin'.
  for (const [label, encoded] of [
    ['<~...~>', encodeAscii85(payload, true)],
    ['ws + <~...~> + ws', Buffer.concat([Buffer.from('  \r\n\t', 'latin1'), encodeAscii85(payload, true), Buffer.from(' \n\0', 'latin1')])],
  ]) {
    const doc = pdfBuf([`/Resources ${fontDict} /Contents 9 0 R`], [[9, stream('/Filter /ASCII85Decode', encoded)]])
    const allM = extractPdf(doc, v(1, { decodeFilters: 'all', pdfText: 'builtin' }))
    assert.equal(allM.complete, true, label)
    assert.equal(allM.pageSet.pages[0].content, baseline.pageSet.pages[0].content, label)
    assert.equal(allM.pageSet.pages[0].text, 'Invoice 4200 approved', label)
    // Default decodeFilters ('flate') + pdfText: 'builtin' also decodes <~...~> for text extraction!
    const textOnlyM = extractPdf(doc, v(1, { pdfText: 'builtin' }))
    assert.equal(textOnlyM.textStatus.pages[0], 'text', label)
    assert.equal(textOnlyM.pageSet.pages[0].text, 'Invoice 4200 approved', label)
  }

  // Empty Adobe ASCII85 stream <~~> decodes to empty content.
  const emptyBaseline = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('', Buffer.alloc(0))]]), v(1, { decodeFilters: 'all' })).pageSet.pages[0].content
  const emptyAdobe = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /ASCII85Decode', Buffer.from(' <~~> ', 'latin1'))]]), v(1, { decodeFilters: 'all' }))
  assert.equal(emptyAdobe.complete, true)
  assert.equal(emptyAdobe.pageSet.pages[0].content, emptyBaseline)

  // Stray ~, mid-stream <~, double <~<~, and trailing garbage after ~> MUST still be rejected.
  const rawBody = encodeAscii85(payload, false).toString('latin1')
  const invalidCases = [
    ['stray ~ inside', Buffer.from(`<~${rawBody.slice(0, 5)}~${rawBody.slice(5)}`, 'latin1')],
    ['mid-stream <~', Buffer.from(`${rawBody.slice(0, 5)}<~${rawBody.slice(5)}`, 'latin1')],
    ['double <~<~', Buffer.from(`<~<~${rawBody}`, 'latin1')],
    ['<~...~> + trailing garbage', Buffer.concat([encodeAscii85(payload, true), Buffer.from(' !', 'latin1')])],
    ['<~> incomplete', Buffer.from('<~>', 'latin1')],
  ]
  for (const [label, bad] of invalidCases) {
    const m = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /ASCII85Decode', bad)]]), v(1, { decodeFilters: 'all' }))
    assert.equal(m.complete, false, label)
    assert.equal(m.pageSet.pages[0].content, null, label)
    assert.deepEqual(unread(m).map((u) => [u.kind, u.location]), [['damagedStream', 'page 1']], label)
  }
})

test('Bug 1 (RW-20, RW-22): opt-in annotations extracts notes (including incremental updates) and AcroForm fields without changing default output', () => {
  // UTF-16BE string for "Café €" -> FE FF 0043 0061 0066 00E9 0020 20AC
  const utf16Hex = '<FEFF00430061006600E9002020AC>'
  // PDFDocEncoding string: bullet (0x80), space, em-dash (0x84), space, Euro (0xA0)
  const pdfDocStr = '(\\200 \\204 \\240 50)'

  const v1 = pdfBuf(
    ['/Contents 30 0 R /Annots [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R]'],
    [
      [10, `<< /Type /Annot /Subtype /Text /T (Alice) /Contents ${pdfDocStr} >>`],
      [11, `<< /Type /Annot /Subtype /FreeText /T ${utf16Hex} /Contents ${utf16Hex} >>`],
      [12, '<< /Type /Annot /Subtype /Highlight /Contents () >>'], // empty -> skipped
      [13, '<< /Type /Annot /Subtype /Widget /T (status) /FT /Tx /V (Pending) >>'],
      [14, '<< /Type /Annot /Subtype /Widget /Parent 20 0 R /AS /Off >>'],
      [15, '<< /Type /Annot /Subtype /Widget /T (orphan_note) /FT /Tx /V (Initial) >>'], // not in /AcroForm /Fields
      [20, '<< /T (approved) /FT /Btn /V /Off /Kids [14 0 R] >>'],
      [21, '<< /T (billing) /FT /Tx /Kids [22 0 R] >>'],
      [22, '<< /T (code) /V (INV-100) /P 3 0 R >>'],
      [30, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (Body) Tj ET')))],
      [40, '<< /Fields [13 0 R 20 0 R 21 0 R] >>'],
    ],
    '/AcroForm 40 0 R',
  )

  // Default extractPdf omits annotations and formFields.
  const def1 = extractPdf(v1, v(1))
  assert.ok(!('annotations' in def1))
  assert.ok(!('formFields' in def1))
  const explicitFalse = extractPdf(v1, v(1, { annotations: false }))
  assert.deepEqual(explicitFalse, def1)

  // Opt-in annotations: true preserves pageSet, items, unsupportedContent identically.
  const opt1 = extractPdf(v1, v(1, { annotations: true }))
  assert.deepEqual(opt1.pageSet, def1.pageSet)
  assert.deepEqual(opt1.items, def1.items)
  assert.deepEqual(opt1.unsupportedContent, def1.unsupportedContent)
  assert.deepEqual(opt1.annotations, [
    { page: 0, subtype: 'Text', author: 'Alice', contents: '\u2022 \u2014 \u20ac 50' },
    { page: 0, subtype: 'FreeText', author: 'Caf\u00e9 \u20ac', contents: 'Caf\u00e9 \u20ac' },
  ])
  assert.deepEqual(opt1.formFields, [
    { page: 0, name: 'status', fieldType: 'Tx', value: 'Pending', state: null },
    { page: 0, name: 'approved', fieldType: 'Btn', value: 'Off', state: 'Off' },
    { page: 0, name: 'billing.code', fieldType: 'Tx', value: 'INV-100', state: null },
    { page: 0, name: 'orphan_note', fieldType: 'Tx', value: 'Initial', state: null },
  ])

  // Incremental update: edit annotation 10, add new Stamp annotation 16, flip status Pending -> Cleared and checkbox /Off -> /Yes!
  const v2 = Buffer.concat([
    v1,
    Buffer.from(
      obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 30 0 R /Annots [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R 16 0 R] >>') +
      obj(10, '<< /Type /Annot /Subtype /Text /T (Alice) /Contents (Updated review note) >>') +
      obj(13, '<< /Type /Annot /Subtype /Widget /T (status) /FT /Tx /V (Cleared) >>') +
      obj(14, '<< /Type /Annot /Subtype /Widget /Parent 20 0 R /AS /Yes >>') +
      obj(20, '<< /T (approved) /FT /Btn /V /Yes /Kids [14 0 R] >>') +
      obj(16, '<< /Type /Annot /Subtype /Stamp /Contents (APPROVED) >>') +
      TRAILER,
      'latin1',
    ),
  ])
  const opt2 = extractPdf(v2, v(2, { annotations: true }))
  assert.deepEqual(opt2.annotations, [
    { page: 0, subtype: 'Text', author: 'Alice', contents: 'Updated review note' },
    { page: 0, subtype: 'FreeText', author: 'Caf\u00e9 \u20ac', contents: 'Caf\u00e9 \u20ac' },
    { page: 0, subtype: 'Stamp', author: null, contents: 'APPROVED' },
  ])
  assert.deepEqual(opt2.formFields, [
    { page: 0, name: 'status', fieldType: 'Tx', value: 'Cleared', state: null },
    { page: 0, name: 'approved', fieldType: 'Btn', value: 'Yes', state: 'Yes' },
    { page: 0, name: 'billing.code', fieldType: 'Tx', value: 'INV-100', state: null },
    { page: 0, name: 'orphan_note', fieldType: 'Tx', value: 'Initial', state: null },
  ])

  // Cyclic field parents and cyclic /Kids terminate cleanly without stack overflow.
  const cyclicFields = pdfBuf(
    ['/Annots [10 0 R]'],
    [
      [10, '<< /Type /Annot /Subtype /Widget /T (leaf) /Parent 11 0 R /AS /Yes >>'],
      [11, '<< /T (group) /FT /Btn /V /Yes /Parent 10 0 R /Kids [12 0 R] >>'],
      [12, '<< /T (loop) /Kids [11 0 R] >>'],
      [40, '<< /Fields [11 0 R] >>'],
    ],
    '/AcroForm 40 0 R',
  )
  const cyclicRes = extractPdf(cyclicFields, v(1, { annotations: true }))
  assert.ok(Array.isArray(cyclicRes.formFields))
  assert.ok(cyclicRes.formFields.some((f) => f.state === 'Yes' && f.fieldType === 'Btn'))

  // Encrypted PDF returns empty arrays cleanly.
  const locked = extractPdf(docFixture('pikepdf-locked.pdf'), v(1, { annotations: true }))
  assert.deepEqual(locked.annotations, [])
  assert.deepEqual(locked.formFields, [])

  // Strict annotation cap throws static fixed error quickly on shared /Annots.
  const spamPages = Array.from({ length: 300 }, () => '/Annots 500 0 R')
  const spamDoc = pdfBuf(spamPages, [
    [500, `[${Array(200).fill('501 0 R').join(' ')}]`],
    [501, '<< /Type /Annot /Subtype /Text /Contents (Spam note) >>'],
  ])
  assert.throws(
    () => extractPdf(spamDoc, v(1, { annotations: true })),
    { message: 'document exceeds annotation limit' },
  )

  // Strict form field cap throws static fixed error quickly on huge /Fields array.
  const spamFieldsDoc = pdfBuf(
    [''],
    [
      [40, `<< /Fields [${Array(110_000).fill('41 0 R').join(' ')}] >>`],
      [41, '<< /T (f) /FT /Tx /V (x) >>'],
    ],
    '/AcroForm 40 0 R',
  )
  assert.throws(
    () => extractPdf(spamFieldsDoc, v(1, { annotations: true })),
    { message: 'document exceeds form field limit' },
  )

  // Invalid annotations options rejected with static fixed error.
  for (const bad of [null, 'true', 1, {}, []]) {
    assert.throws(() => extractPdf(v1, v(1, { annotations: bad })), { message: 'invalid options' })
  }
  assert.throws(() => extractDocument(v1, v(1, { annotations: true })), { message: 'invalid options' })
  assert.throws(() => extractDocx(makeZip(docxFiles('')), v(1, { annotations: true })), { message: 'invalid options' })
  assert.throws(() => extractXlsx(makeZip(xlsxFiles([{ id: 1, name: 'S', rows: '' }])), v(1, { annotations: true })), { message: 'invalid options' })
})

test('Bug 5 (RW-16): Chrome cancelling cm + Tm y-offset produces identical glyph key, while 0.5pt shift produces different key', () => {
  const makeGlyphPage = (ops) => {
    const f = cffPage()
    f.objects.get(4).data = Buffer.from(ops, 'latin1')
    return extractPdf(putTogether(f), v(1, { fontKeys: 'glyphs', normalizeOffsets: true }))
  }

  // Pure translation cm + cancelling Tm (e.g. 1 0 0 1 0 -1915.625 cm vs 1 0 0 1 0 -4018.75 cm).
  const pureA = makeGlyphPage('q 1 0 0 1 0 -1915.625 cm BT /F1 12 Tf 1 0 0 1 72 2629.625 Tm <0005> Tj ET Q')
  const pureB = makeGlyphPage('q 1 0 0 1 0 -4018.75 cm BT /F1 12 Tf 1 0 0 1 72 4732.75 Tm <0005> Tj ET Q')
  const pureDiff = makeGlyphPage('q 1 0 0 1 0 -4018.75 cm BT /F1 12 Tf 1 0 0 1 72 4733.25 Tm <0005> Tj ET Q') // +0.5 pt
  assert.equal(pureA.fontKeys.pagesByBytes, 0)
  assert.equal(pureB.fontKeys.pagesByBytes, 0)
  assert.equal(pureA.pageSet.pages[0].content, pureB.pageSet.pages[0].content)
  assert.notEqual(pureA.pageSet.pages[0].content, pureDiff.pageSet.pages[0].content)

  // Scaled Chrome Skia cm (3.125 = 300/96) + cancelling Tm and re table rule!
  const skiaA = makeGlyphPage('.24 0 0 -.24 0 792 cm q 3.125 0 0 3.125 0 -1915.625 cm 8 715 100 1 re f BT /F1 12 Tf 1 0 0 -1 72 714 Tm <0005> Tj ET Q')
  const skiaB = makeGlyphPage('.24 0 0 -.24 0 792 cm q 3.125 0 0 3.125 0 -4018.75 cm 8 1388 100 1 re f BT /F1 12 Tf 1 0 0 -1 72 1387 Tm <0005> Tj ET Q')
  const skiaDiffText = makeGlyphPage('.24 0 0 -.24 0 792 cm q 3.125 0 0 3.125 0 -4018.75 cm 8 1388 100 1 re f BT /F1 12 Tf 1 0 0 -1 72 1387.5 Tm <0005> Tj ET Q')
  const skiaDiffRect = makeGlyphPage('.24 0 0 -.24 0 792 cm q 3.125 0 0 3.125 0 -4018.75 cm 8 1388.5 100 1 re f BT /F1 12 Tf 1 0 0 -1 72 1387 Tm <0005> Tj ET Q')
  assert.equal(skiaA.fontKeys.pagesByBytes, 0)
  assert.equal(skiaB.fontKeys.pagesByBytes, 0)
  assert.equal(skiaA.pageSet.pages[0].content, skiaB.pageSet.pages[0].content)
  assert.notEqual(skiaA.pageSet.pages[0].content, skiaDiffText.pageSet.pages[0].content)
  assert.notEqual(skiaA.pageSet.pages[0].content, skiaDiffRect.pageSet.pages[0].content)

  // Real Chrome fixture page 2 shifted to page 3 offset (-1750 -> -3500, Tm y += 560) keeps identical glyph key!
  const chromePage2 = keepPages(takeApart(subsetFixture('chrome-report-1.pdf')), [1])
  const shifted = copyOf(chromePage2)
  const streamObj = content(shifted)
  const originalSrc = streamObj.data.toString('latin1')
  assert.ok(originalSrc.includes('3.125 0 0 3.125 0 -1750 cm'))
  const shiftedSrc = originalSrc
    .replace('3.125 0 0 3.125 0 -1750 cm', '3.125 0 0 3.125 0 -3500 cm')
    .replace(/1 0 0 -1 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) Tm/g, (_, x, y) => `1 0 0 -1 ${x} ${Number(y) + 560} Tm`)
  streamObj.data = Buffer.from(shiftedSrc, 'latin1')
  const shiftedBad = copyOf(chromePage2)
  content(shiftedBad).data = Buffer.from(
    originalSrc
      .replace('3.125 0 0 3.125 0 -1750 cm', '3.125 0 0 3.125 0 -3500 cm')
      .replace(/1 0 0 -1 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) Tm/g, (_, x, y) => `1 0 0 -1 ${x} ${Number(y) + 560.5} Tm`),
    'latin1',
  )
  const mOrig = extractPdf(putTogether(chromePage2), v(1, { fontKeys: 'glyphs', normalizeOffsets: true }))
  const mShifted = extractPdf(putTogether(shifted), v(2, { fontKeys: 'glyphs', normalizeOffsets: true }))
  const mShiftedBad = extractPdf(putTogether(shiftedBad), v(3, { fontKeys: 'glyphs', normalizeOffsets: true }))
  assert.equal(mOrig.fontKeys.pagesByBytes, 0)
  assert.equal(mShifted.fontKeys.pagesByBytes, 0)
  assert.equal(mOrig.pageSet.pages[0].content, mShifted.pageSet.pages[0].content)
  assert.notEqual(mOrig.pageSet.pages[0].content, mShiftedBad.pageSet.pages[0].content)

  // BT without explicit Tm (using Td directly under shifted cm) must NOT collide when visual y differs!
  const tdA = makeGlyphPage('q 1 0 0 1 0 -100 cm BT /F1 12 Tf 10 120 Td <0005> Tj ET Q')
  const tdB = makeGlyphPage('q 1 0 0 1 0 -200 cm BT /F1 12 Tf 10 220 Td <0005> Tj ET Q')
  const tdDiff = makeGlyphPage('q 1 0 0 1 0 -200 cm BT /F1 12 Tf 10 120 Td <0005> Tj ET Q')
  assert.notEqual(tdA.pageSet.pages[0].content, tdDiff.pageSet.pages[0].content)
  assert.notEqual(tdB.pageSet.pages[0].content, tdDiff.pageSet.pages[0].content)

  // Image XObject (Do) inside Chrome shifted cm + cancelling inner cm matches, while 0.5pt shift differs!
  const makeImageGlyphPage = (ops) => {
    const f = cffPage()
    f.objects.get(3).dict = f.objects.get(3).dict.replace('/Resources <<', '/Resources << /XObject << /Im1 90 0 R >>')
    f.objects.set(90, { dict: '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 >>', data: Buffer.from([128]) })
    f.objects.get(4).data = Buffer.from(ops, 'latin1')
    return extractPdf(putTogether(f), v(1, { fontKeys: 'glyphs', normalizeOffsets: true }))
  }
  const imgA = makeImageGlyphPage('q 3.125 0 0 3.125 0 -1750 cm q 100 0 0 -50 10 600 cm /Im1 Do Q BT /F1 12 Tf 1 0 0 -1 8 590 Tm <0005> Tj ET Q')
  const imgB = makeImageGlyphPage('q 3.125 0 0 3.125 0 -3500 cm q 100 0 0 -50 10 1160 cm /Im1 Do Q BT /F1 12 Tf 1 0 0 -1 8 1150 Tm <0005> Tj ET Q')
  const imgDiff = makeImageGlyphPage('q 3.125 0 0 3.125 0 -3500 cm q 100 0 0 -50 10 1160.5 cm /Im1 Do Q BT /F1 12 Tf 1 0 0 -1 8 1150 Tm <0005> Tj ET Q')
  assert.equal(imgA.fontKeys.pagesByBytes, 0)
  assert.equal(imgB.fontKeys.pagesByBytes, 0)
  assert.equal(imgA.pageSet.pages[0].content, imgB.pageSet.pages[0].content)
  assert.notEqual(imgA.pageSet.pages[0].content, imgDiff.pageSet.pages[0].content)
})

test('Bug 7 (RW-14, RW-27): OpenDocument ZIP archives throw unsupported document format in extractDocument', () => {
  for (const mime of [
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.presentation',
  ]) {
    const odf = makeZip({
      mimetype: mime,
      'content.xml': '<office:document-content/>',
      'META-INF/manifest.xml': '<manifest:manifest/>',
    })
    assert.throws(
      () => extractDocument(odf, v(1)),
      { message: 'unsupported document format' },
      mime,
    )
  }
  // Plain ZIP without ODF mimetype still throws invalid office document.
  assert.throws(
    () => extractDocument(makeZip({ mimetype: 'application/epub+zip', 'content.xml': '<a/>' }), v(1)),
    { message: 'invalid office document' },
  )
  assert.throws(
    () => extractDocument(makeZip({ a: 'b' }), v(1)),
    { message: 'invalid office document' },
  )
})

test('Polish 1 (Collision A): unexpected operand counts on re, m, l, Tm under cm offset fall back to bytes and stay distinct', () => {
  const makeGlyphPage = (ops) => {
    const f = cffPage()
    f.objects.get(4).data = Buffer.from(ops, 'latin1')
    return extractPdf(putTogether(f), v(1, { fontKeys: 'glyphs', normalizeOffsets: true }))
  }

  const pairs = [
    [
      '5-operand re',
      'q 1 0 0 1 0 -100 cm 99 8 715 100 1 re f Q',
      'q 1 0 0 1 0 -200 cm 99 8 715 100 1 re f Q',
    ],
    [
      '3-operand m',
      'q 1 0 0 1 0 -100 cm 99 8 715 m 100 715 l S Q',
      'q 1 0 0 1 0 -200 cm 99 8 715 m 100 715 l S Q',
    ],
    [
      '3-operand l',
      'q 1 0 0 1 0 -100 cm 8 715 m 99 100 715 l S Q',
      'q 1 0 0 1 0 -200 cm 8 715 m 99 100 715 l S Q',
    ],
    [
      '7-operand Tm',
      'q 1 0 0 1 0 -100 cm BT /F1 12 Tf 99 1 0 0 1 72 714 Tm <0005> Tj ET Q',
      'q 1 0 0 1 0 -200 cm BT /F1 12 Tf 99 1 0 0 1 72 714 Tm <0005> Tj ET Q',
    ],
  ]

  for (const [label, opsA, opsB] of pairs) {
    const a = makeGlyphPage(opsA)
    const b = makeGlyphPage(opsB)
    assert.equal(a.fontKeys.pagesByBytes, 1, `${label} A falls back to bytes`)
    assert.equal(b.fontKeys.pagesByBytes, 1, `${label} B falls back to bytes`)
    assert.notEqual(a.pageSet.pages[0].content, b.pageSet.pages[0].content, `${label} stays distinct`)
  }
})

test('Polish 2 (Collision B): text operators outside BT/ET during or after cm offset tracking fall back to bytes and stay distinct', () => {
  const makeGlyphPage = (ops) => {
    const f = cffPage()
    f.objects.get(4).data = Buffer.from(ops, 'latin1')
    return extractPdf(putTogether(f), v(1, { fontKeys: 'glyphs', normalizeOffsets: true }))
  }

  const pairs = [
    [
      'cm ... Tf <0005> Tj outside BT/ET',
      'q 1 0 0 1 0 -100 cm /F1 12 Tf <0005> Tj Q',
      'q 1 0 0 1 0 -200 cm /F1 12 Tf <0005> Tj Q',
    ],
    [
      'cm between ET and Tj',
      'q BT /F1 12 Tf 1 0 0 1 72 700 Tm ET 1 0 0 1 0 -100 cm <0005> Tj Q',
      'q BT /F1 12 Tf 1 0 0 1 72 700 Tm ET 1 0 0 1 0 -200 cm <0005> Tj Q',
    ],
    [
      'TJ outside BT/ET under cm offset',
      'q 1 0 0 1 0 -100 cm /F1 12 Tf [<0005>] TJ Q',
      'q 1 0 0 1 0 -200 cm /F1 12 Tf [<0005>] TJ Q',
    ],
    [
      'Tm outside BT/ET under cm offset',
      'q 1 0 0 1 0 -100 cm /F1 12 Tf 1 0 0 1 72 200 Tm <0005> Tj Q',
      'q 1 0 0 1 0 -200 cm /F1 12 Tf 1 0 0 1 72 300 Tm <0005> Tj Q',
    ],
    [
      'Td outside BT/ET under cm offset',
      'q 1 0 0 1 0 -100 cm /F1 12 Tf 10 120 Td <0005> Tj Q',
      'q 1 0 0 1 0 -200 cm /F1 12 Tf 10 220 Td <0005> Tj Q',
    ],
    [
      'Tj outside BT/ET after cancelled cm offset block',
      'q 1 0 0 1 0 -100 cm BT /F1 12 Tf 1 0 0 1 72 200 Tm <0005> Tj ET Q /F1 12 Tf <0005> Tj',
      'q 1 0 0 1 0 -200 cm BT /F1 12 Tf 1 0 0 1 72 300 Tm <0005> Tj ET Q /F1 12 Tf <0005> Tj',
    ],
  ]

  for (const [label, opsA, opsB] of pairs) {
    const a = makeGlyphPage(opsA)
    const b = makeGlyphPage(opsB)
    assert.equal(a.fontKeys.pagesByBytes, 1, `${label} A falls back to bytes`)
    assert.equal(b.fontKeys.pagesByBytes, 1, `${label} B falls back to bytes`)
    assert.notEqual(a.pageSet.pages[0].content, b.pageSet.pages[0].content, `${label} stays distinct`)
  }
})

test('Polish 3 (Collision C): huge 1e21 and float32-imprecise cm offsets are never cancelled and stay distinct', () => {
  const makeGlyphPage = (ops) => {
    const f = cffPage()
    f.objects.get(4).data = Buffer.from(ops, 'latin1')
    return extractPdf(putTogether(f), v(1, { fontKeys: 'glyphs', normalizeOffsets: true }))
  }

  const base = makeGlyphPage('q BT /F1 12 Tf 1 0 0 1 72 72 Tm <0005> Tj ET Q')
  const huge1e21 = makeGlyphPage('q 1 0 0 1 0 -1000000000000000000000 cm BT /F1 12 Tf 1 0 0 1 72 1000000000000000000072 Tm <0005> Tj ET Q')
  const huge1e8 = makeGlyphPage('q 1 0 0 1 0 -100000000 cm BT /F1 12 Tf 1 0 0 1 72 100000072 Tm <0005> Tj ET Q')
  const nonDyadic = makeGlyphPage('q 1 0 0 1 0 -419.53 cm BT /F1 12 Tf 1 0 0 1 72 491.53 Tm <0005> Tj ET Q')

  assert.equal(base.fontKeys.pagesByBytes, 0)
  assert.equal(huge1e21.fontKeys.pagesByBytes, 0)
  assert.equal(huge1e8.fontKeys.pagesByBytes, 0)
  assert.equal(nonDyadic.fontKeys.pagesByBytes, 0)
  assert.notEqual(huge1e21.pageSet.pages[0].content, base.pageSet.pages[0].content, '1e21 offset must stay distinct')
  assert.notEqual(huge1e8.pageSet.pages[0].content, base.pageSet.pages[0].content, '1e8 float32-lossy offset must stay distinct')
  assert.notEqual(nonDyadic.pageSet.pages[0].content, base.pageSet.pages[0].content, 'non-dyadic offset must stay distinct')
})

test('Polish 4: LZW early EOD 257 checks unused padding bits in partial byte across 1..40 code streams (0 false complete pages)', () => {
  const packLzwCodes9 = (codes) => {
    let bits = ''
    for (const c of codes) bits += c.toString(2).padStart(9, '0')
    while (bits.length % 8 !== 0) bits += '0'
    const out = Buffer.alloc(bits.length / 8)
    for (let i = 0; i < out.length; i += 1) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2)
    return out
  }

  let tested = 0
  let falseComplete = 0
  for (let n = 1; n <= 40; n += 1) {
    const dataCodes = Array.from({ length: n }, (_, i) => 65 + (i % 26))
    const intact = packLzwCodes9([256, ...dataCodes, 257])
    const intactManifest = extractPdf(
      pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /LZWDecode', intact)]]),
      v(1, { decodeFilters: 'all' }),
    )
    assert.equal(intactManifest.complete, true, `intact n=${n}`)

    for (let k = 0; k < n; k += 1) {
      const mutatedCodes = [256, ...dataCodes, 257]
      mutatedCodes[1 + k] = 257
      const mutated = packLzwCodes9(mutatedCodes)
      const m = extractPdf(
        pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /LZWDecode', mutated)]]),
        v(1, { decodeFilters: 'all' }),
      )
      tested += 1
      if (m.complete || m.pageSet.pages[0].content !== null) {
        falseComplete += 1
      } else {
        assert.deepEqual(unread(m).map((u) => [u.kind, u.location]), [['damagedStream', 'page 1']], `n=${n} k=${k}`)
      }
    }
  }
  assert.equal(tested, (40 * 41) / 2)
  assert.equal(falseComplete, 0, 'expected 0 false complete pages when mutating any data code to 257')

  // Also test flipping a single unused padding bit to 1 in the final partial byte after EOD 257.
  const oneCode = packLzwCodes9([256, 65, 257]) // 27 bits -> 4 bytes, bottom 5 bits of byte 3 are padding
  const badPad = Buffer.from(oneCode)
  badPad[3] |= 0x01
  const badPadManifest = extractPdf(
    pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /LZWDecode', badPad)]]),
    v(1, { decodeFilters: 'all' }),
  )
  assert.equal(badPadManifest.complete, false)
  assert.equal(badPadManifest.pageSet.pages[0].content, null)
  assert.deepEqual(unread(badPadManifest).map((u) => [u.kind, u.location]), [['damagedStream', 'page 1']])
})

test('Polish 5: parent form field with large /T and /V inherited by 2,000 child fields throws form field limit in milliseconds', () => {
  const bigName = 'A'.repeat(5000)
  const bigValue = 'B'.repeat(5000)
  const childCount = 2000
  const objects = [
    [40, '<< /Fields [41 0 R] >>'],
    [41, `<< /T (${bigName}) /FT /Tx /V (${bigValue}) /Kids [${Array.from({ length: childCount }, (_, i) => `${100 + i} 0 R`).join(' ')}] >>`],
  ]
  for (let i = 0; i < childCount; i += 1) {
    objects.push([100 + i, `<< /T (c${i}) /P 3 0 R >>`])
  }
  const doc = pdfBuf([''], objects, '/AcroForm 40 0 R')
  const t0 = Date.now()
  assert.throws(
    () => extractPdf(doc, v(1, { annotations: true })),
    { message: 'document exceeds form field limit' },
  )
  assert.ok(Date.now() - t0 < 2000, 'should fail quickly without materializing >8MB of inherited field text')
})

test('Final 3: bytes after an end marker do not stop builtin text, and still fail decodeFilters "all"', () => {
  const payload = Buffer.from('BT /F1 12 Tf 72 700 Td (Hello there) Tj ET', 'latin1')
  const resources = '/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 9 0 R'
  const tail = Buffer.from('zz', 'latin1')
  // The bits that fill up the last byte of LZW data are 0. Here one of them is not.
  const lzw = encodeLzw(payload, 1)
  const padded = Buffer.from(lzw)
  padded[padded.length - 1] |= 0x01
  assert.notDeepEqual(padded, lzw)
  const cases = [
    ['RunLength', '/Filter /RunLengthDecode', Buffer.concat([encodeRunLength(payload), tail])],
    ['ASCIIHex', '/Filter /ASCIIHexDecode', Buffer.concat([encodeAsciiHex(payload), tail])],
    ['ASCII85', '/Filter /ASCII85Decode', Buffer.concat([encodeAscii85(payload), tail])],
    ['ASCII85 with a vertical tab', '/Filter /ASCII85Decode', Buffer.concat([Buffer.from('\v'), encodeAscii85(payload)])],
    ['LZW', '/Filter /LZWDecode', Buffer.concat([lzw, tail])],
    ['LZW with a padding bit', '/Filter /LZWDecode', padded],
  ]
  for (const [label, filterDict, bytes] of cases) {
    const doc = pdfBuf([resources], [[9, stream(filterDict, bytes)]])
    const lenient = extractPdf(doc, v(1, { pdfText: 'builtin' }))
    assert.deepEqual(lenient.textStatus.pages, ['text'], label)
    assert.equal(lenient.pageSet.pages[0].text, 'Hello there', label)
    assert.notEqual(lenient.pageSet.pages[0].content, null, label)
    const strict = extractPdf(doc, v(1, { decodeFilters: 'all', pdfText: 'builtin' }))
    assert.equal(strict.complete, false, label)
    assert.equal(strict.pageSet.pages[0].content, null, label)
    assert.deepEqual(strict.textStatus.pages, ['unread'], label)
    assert.deepEqual(unread(strict).map((u) => [u.kind, u.location]).filter(([kind]) => kind !== 'textNotExtracted'), [['damagedStream', 'page 1']], label)
  }

  // Data without its end marker stays unread in both.
  for (const [filterDict, bytes] of [['/Filter /RunLengthDecode', encodeRunLength(payload).subarray(0, -1)], ['/Filter /ASCIIHexDecode', encodeAsciiHex(payload).subarray(0, -1)]]) {
    const cut = extractPdf(pdfBuf([resources], [[9, stream(filterDict, bytes)]]), v(1, { pdfText: 'builtin' }))
    assert.deepEqual(cut.textStatus.pages, ['unread'], filterDict)
  }
})
