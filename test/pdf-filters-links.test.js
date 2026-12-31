import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { compare, comparePdfPages } from '../index.js'
import { extractDocument, extractDocx, extractPdf, extractXlsx } from '../src/adapters.js'
import { docxFiles, makeZip, xlsxFiles } from './document-fixtures.js'

const folder = new URL('../fixtures/documents/files/', import.meta.url)
const fixture = (name) => readFileSync(new URL(name, folder))
const v = (n, extra = {}) => ({ scope: 's', bundle: 'file', version: `${n}`, ...extra })
const sha = (data) => createHash('sha256').update(data).digest('hex')
const unread = (manifest) => manifest.unsupportedContent.filter((u) => u.coverage === 'none')
const kinds = (manifest) => manifest.unsupportedContent.map((u) => [u.kind, u.location])
const pageRows = (a, b) => {
  const diff = comparePdfPages(a.pageSet, b.pageSet)
  return [...diff.contentChanges, ...diff.layoutChanges].map((c) => [c.kind, c.beforeIndex, c.afterIndex])
}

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

function encodeAscii85(buf) {
  let out = ''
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

const BASELINE_23_FIXTURES = {
  'chrome-notice-1-again.pdf': 'ae2febb536376f363d795868480844d42ba4d8900fa48f647945978467153dfa',
  'chrome-notice-1.pdf': '775e9d2750a64bd0be400e2d85a29b534f4a21d46afc6044e6dcc7cdd7619a39',
  'chrome-notice-2.pdf': '4f85d0d10a205416241ff3a4c1abe2f2ee7ca5fe605e120ce5023eafc56b066b',
  'docxjs-minutes.docx': '35f786b62cabd30c0aee7ddba45dec32d71b843600c007d738a7ca37d9fc53b2',
  'exceljs-stock.xlsx': '56880ac73daee7e218a0484a9e7834198a475111118e5ac4c1f3e7d666bb41f7',
  'msoffcrypto-locked.docx': '2335fc318ee6812140379b37e4b26fcc441fd55bdc5dcf21bfecc848444c2076',
  'msoffcrypto-locked.xlsx': '722c6c980e08eace23495e697c3653e2f8651599fb0733fb8177d284434fd4f5',
  'openpyxl-prices-1.xlsx': 'a4e9209017db7d728388f8d98812ea67a26a542a02e46de94fe603126981bce7',
  'openpyxl-prices-2.xlsx': '949bfd13e50f301e4022e4a8d5fc8b212a00ec20a765f18fe7e2d8c31f2eb814',
  'pdf-lib-map-edited.pdf': '109e3c8ff1116ccae761dd99fadeceacb370269ed8338363e4c32919361a91aa',
  'pdfkit-map.pdf': '44755933c205b2faad0447a0f0b704bb8e8064a087b0fff89b55e32fdac160d1',
  'pikepdf-active.pdf': 'fc18b28c10633d59c08d9f0cfeec50ecfc7b796bcb96f676ce5769f57327cac1',
  'pikepdf-linearized.pdf': 'eaffdf611eb2423c1ee6d2a58162230d85c9f192e534ea4512275d96e89d642b',
  'pikepdf-locked.pdf': '4461c64c36988467e7c131e66529905ffd4677b47b65b185a026023623e57a9c',
  'python-docx-macro.docm': 'f6b9244bcb476cdd264fc4518a29dc18a2e9ca26416f7de5e27c3c02dc0bc091',
  'python-docx-seating-1.docx': '4e0a8fd60250e8e652dcfaed090bbc51782e17656a41de339b7b028b0e9892ef',
  'python-docx-seating-2.docx': 'adf29d99a7bc795685a93dbcb47273a92f14b5439945cd3fee5700db00cabd97',
  'quartz-scan.pdf': 'cd41086928c1aa077af07710d2cfdae8d4476628abd4134a2e7bbc6c3b8d4a1e',
  'reportlab-rota-1.pdf': '24994649de935756e007ab2fe88693ac6dc5f38751a5ed839e0628ed5385c94b',
  'reportlab-rota-2.pdf': '06d81192e4cdc5ce89f9439ef6567a8aa7814528478293030f315d8d5fe1a82a',
  'textutil-letter.docx': 'acd2c6f54bef9aa8465812e0bfd3e712fd3f61d5a3d47a8ae7b540b7745d2870',
  'typst-loans.pdf': 'f7e50fbb03dd75101d6791d2e899fafb7558c935586b1903d3524b655a2d5c4a',
  'xlsxwriter-visits.xlsm': 'cc02a94f02d1c2fc3a171279554ca19160a87c5bfdf9b60a460e86848851b7e7',
}

test('PDF roadmap: all 23 fixtures produce byte-identical manifests under default options', () => {
  const names = readdirSync(folder).sort()
  assert.equal(names.length, 23)
  assert.deepEqual(names, Object.keys(BASELINE_23_FIXTURES).sort())
  for (const name of names) {
    const bytes = fixture(name)
    const manifest = extractDocument(bytes, v(1))
    assert.equal(sha(JSON.stringify(manifest)), BASELINE_23_FIXTURES[name], name)
    if (name.endsWith('.pdf')) {
      assert.ok(!('pageLinks' in manifest), name)
      const explicitDefaults = extractPdf(bytes, v(1, { decodeFilters: 'flate', pageLinks: false }))
      assert.deepEqual(explicitDefaults, manifest, name)
      assert.ok(!('pageLinks' in explicitDefaults), name)
    }
  }
})

test('PDF roadmap: decodeFilters "all" matches Flate-only keys, decodes reportlab content, and normalizes all filters to one key', () => {
  // Flate-only real PDFs keep exact same page keys under decodeFilters: 'all'.
  for (const name of ['chrome-notice-1.pdf', 'typst-loans.pdf', 'pdfkit-map.pdf', 'pikepdf-linearized.pdf', 'quartz-scan.pdf']) {
    const bytes = fixture(name)
    const flateOnly = extractPdf(bytes, v(1))
    const allFilters = extractPdf(bytes, v(1, { decodeFilters: 'all' }))
    assert.deepEqual(allFilters.pageSet, flateOnly.pageSet, name)
    assert.deepEqual(allFilters.items, flateOnly.items, name)
  }

  // reportlab-rota-1.pdf vs reportlab-rota-2.pdf: 1 replaced page, content decoded instead of streamFilter on pages 1 & 2,
  // while the page 2 image resource ([ASCII85Decode DCTDecode]) stays compared by stored bytes.
  const rota1 = extractPdf(fixture('reportlab-rota-1.pdf'), v(1, { decodeFilters: 'all' }))
  const rota2 = extractPdf(fixture('reportlab-rota-2.pdf'), v(2, { decodeFilters: 'all' }))
  assert.deepEqual(pageRows(rota1, rota2), [['replaced', 0, 0]])
  assert.equal(rota1.complete, true)
  assert.equal(rota2.complete, true)
  assert.deepEqual(kinds(rota1), [
    ['streamFilter', 'page 2 resources'],
    ['textNotExtracted', 'document'],
  ])

  // Identical page content encoded across every supported filter and chain yields the EXACT same page content key.
  const rawContent = Buffer.from('BT /F1 12 Tf 20 700 Td (AAAA\x00\x00\x00\x00Clause 100: AAAA BBBB CCCC) Tj ET', 'latin1')
  const variants = [
    ['uncompressed', '', rawContent],
    ['FlateDecode', '/Filter /FlateDecode', deflateSync(rawContent)],
    ['Fl', '/Filter /Fl', deflateSync(rawContent)],
    ['ASCIIHexDecode', '/Filter /ASCIIHexDecode', encodeAsciiHex(rawContent)],
    ['AHx', '/Filter /AHx', encodeAsciiHex(rawContent)],
    ['ASCII85Decode', '/Filter /ASCII85Decode', encodeAscii85(rawContent)],
    ['A85', '/Filter /A85', encodeAscii85(rawContent)],
    ['RunLengthDecode', '/Filter /RunLengthDecode', encodeRunLength(rawContent)],
    ['RL', '/Filter /RL', encodeRunLength(rawContent)],
    ['LZWDecode (EarlyChange 1)', '/Filter /LZWDecode', encodeLzw(rawContent, 1)],
    ['LZW (EarlyChange 0)', '/Filter /LZW /DecodeParms << /EarlyChange 0 >>', encodeLzw(rawContent, 0)],
    ['[ASCII85Decode FlateDecode]', '/Filter [/ASCII85Decode /FlateDecode]', encodeAscii85(deflateSync(rawContent))],
    ['[ASCII85Decode LZWDecode]', '/Filter [/ASCII85Decode /LZWDecode]', encodeAscii85(encodeLzw(rawContent, 1))],
    ['[ASCIIHexDecode RunLengthDecode]', '/Filter [/ASCIIHexDecode /RunLengthDecode]', encodeAsciiHex(encodeRunLength(rawContent))],
  ]
  const baselineKey = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('', rawContent)]]), v(1, { decodeFilters: 'all' })).pageSet.pages[0].content
  assert.ok(baselineKey !== null)
  for (const [label, filterDict, encoded] of variants) {
    const doc = pdfBuf(['/Contents 9 0 R'], [[9, stream(filterDict, encoded)]])
    const manifest = extractPdf(doc, v(1, { decodeFilters: 'all' }))
    assert.equal(manifest.complete, true, label)
    assert.equal(manifest.pageSet.pages[0].content, baselineKey, label)
    assert.ok(!manifest.unsupportedContent.some((u) => u.kind === 'streamFilter'), label)
  }

  // Filter chains ending in image filters stay compared by stored bytes and record streamFilter.
  for (const imageFilter of ['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'JBIG2Decode']) {
    const img1 = pdfBuf(['/Resources << /XObject << /Im1 9 0 R >> >>'], [[9, stream(`/Subtype /Image /Filter [/ASCII85Decode /${imageFilter}]`, encodeAscii85(Buffer.from('fake-image-v1')))]])
    const img2 = pdfBuf(['/Resources << /XObject << /Im1 9 0 R >> >>'], [[9, stream(`/Subtype /Image /Filter [/ASCII85Decode /${imageFilter}]`, encodeAscii85(Buffer.from('fake-image-v2')))]])
    const m1 = extractPdf(img1, v(1, { decodeFilters: 'all' }))
    const m2 = extractPdf(img2, v(2, { decodeFilters: 'all' }))
    assert.equal(m1.complete, true, imageFilter)
    assert.ok(m1.unsupportedContent.some((u) => u.kind === 'streamFilter' && u.location === 'page 1 resources'), imageFilter)
    assert.deepEqual(pageRows(m1, m2), [['replaced', 0, 0]], imageFilter)
  }

  // Decompression limits still apply under decodeFilters: 'all'.
  const rlBomb = Buffer.concat([Buffer.alloc(200, 0x81), Buffer.from([128])])
  const bombDoc = pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /RunLengthDecode', rlBomb)]])
  assert.throws(
    () => extractPdf(bombDoc, v(1, { decodeFilters: 'all', limits: { maxUncompressedBytes: 1000 } })),
    { message: 'document exceeds maxUncompressedBytes' },
  )
  // LZW decompression bomb exceeding maxCompressionRatio (> 1 MiB output from small input).
  const lzwBomb = encodeLzw(Buffer.alloc(1_200_000, 0x41), 1)
  assert.ok(lzwBomb.length * 200 < 1_200_000)
  const lzwBombDoc = pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /LZWDecode', lzwBomb)]])
  assert.throws(
    () => extractPdf(lzwBombDoc, v(1, { decodeFilters: 'all' })),
    { message: 'document exceeds maxCompressionRatio' },
  )
})

test('PDF roadmap: doubtful non-Flate streams stay unread, corrupted filter streams mark page unread, and 200+ byte damage sweep yields 0 false removals', () => {
  const payload = Buffer.from('BT (Clause: pay $100) Tj ET', 'latin1')
  const nonFlateCases = [
    ['ASCII85Decode', '/Filter /ASCII85Decode', encodeAscii85(payload)],
    ['ASCIIHexDecode', '/Filter /ASCIIHexDecode', encodeAsciiHex(payload)],
    ['RunLengthDecode', '/Filter /RunLengthDecode', encodeRunLength(payload)],
    ['LZWDecode', '/Filter /LZWDecode', encodeLzw(payload, 1)],
    ['[ASCII85Decode LZWDecode]', '/Filter [/ASCII85Decode /LZWDecode]', encodeAscii85(encodeLzw(payload, 1))],
  ]
  for (const [label, filterDict, encoded] of nonFlateCases) {
    // Missing /Length makes the stream doubtful; without a Flate checksum it MUST stay unread!
    const doubtfulStream = Buffer.concat([
      Buffer.from(`<< ${filterDict} >>\nstream\n`, 'latin1'),
      encoded,
      Buffer.from('\nendstream', 'latin1'),
    ])
    const doubtfulPdf = pdfBuf(['/Contents 9 0 R'], [[9, doubtfulStream]])
    const manifest = extractPdf(doubtfulPdf, v(1, { decodeFilters: 'all' }))
    assert.equal(manifest.complete, false, label)
    assert.equal(manifest.pageSet.pages[0].content, null, label)
    assert.deepEqual(
      unread(manifest).map((u) => [u.kind, u.location]),
      [['damagedStream', 'page 1'], ['damagedStructure', 'document']],
      label,
    )
  }

  // Leftover `endstream` makes earlier non-Flate streams doubtful and therefore unread.
  const leftoverPdf = Buffer.concat([
    Buffer.from('%PDF-1.5\n', 'latin1'),
    Buffer.from(obj(1, '<< /Type /Catalog /Pages 2 0 R >>'), 'latin1'),
    Buffer.from(obj(2, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>'), 'latin1'),
    Buffer.from(obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 9 0 R >>'), 'latin1'),
    Buffer.from('9 0 obj ', 'latin1'),
    stream('/Filter /ASCII85Decode', encodeAscii85(payload)),
    Buffer.from(' endobj\n(trailing) endstream\n', 'latin1'),
    Buffer.from(TRAILER, 'latin1'),
  ])
  const leftoverManifest = extractPdf(leftoverPdf, v(1, { decodeFilters: 'all' }))
  assert.equal(leftoverManifest.complete, false)
  assert.equal(leftoverManifest.pageSet.pages[0].content, null)
  assert.deepEqual(
    unread(leftoverManifest).map((u) => [u.kind, u.location]),
    [['damagedStream', 'page 1'], ['damagedStructure', 'document']],
  )

  // A doubtful stream WITH a verified Flate layer still verifies its page key while reporting damagedStructure.
  const doubtfulA85Flate = Buffer.concat([
    Buffer.from('<< /Filter [/ASCII85Decode /FlateDecode] >>\nstream\n', 'latin1'),
    encodeAscii85(deflateSync(payload)),
    Buffer.from('\nendstream', 'latin1'),
  ])
  const doubtfulWithFlate = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, doubtfulA85Flate]]), v(1, { decodeFilters: 'all' }))
  const soundFlate = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /FlateDecode', deflateSync(payload))]]), v(1, { decodeFilters: 'all' }))
  assert.equal(doubtfulWithFlate.complete, false)
  assert.equal(doubtfulWithFlate.pageSet.pages[0].content, soundFlate.pageSet.pages[0].content)
  assert.deepEqual(unread(doubtfulWithFlate).map((u) => [u.kind, u.location]), [['damagedStructure', 'document']])

  // Corrupted non-Flate streams MUST mark the page unread (damagedStream), never edited or removed.
  const goodDoc = pdfBuf(['/Contents 9 0 R'], [[9, stream('/Filter /FlateDecode', deflateSync(payload))]])
  const goodBefore = extractPdf(goodDoc, v(1, { decodeFilters: 'all' }))
  const corruptedCases = [
    ['corrupt ASCII85 (missing ~>)', '/Filter /ASCII85Decode', Buffer.from('87cURD]i,"Ebo7', 'latin1')],
    ['corrupt ASCII85 (bad char)', '/Filter /ASCII85Decode', Buffer.from('87cUR\xffD]i~>', 'latin1')],
    ['corrupt ASCIIHex (missing >)', '/Filter /ASCIIHexDecode', Buffer.from('4254204554', 'latin1')],
    ['corrupt ASCIIHex (bad char)', '/Filter /ASCIIHexDecode', Buffer.from('4254ZZ>', 'latin1')],
    ['corrupt RunLength (missing 128)', '/Filter /RunLengthDecode', Buffer.from([2, 65, 66, 67])],
    ['corrupt RunLength (truncated literal)', '/Filter /RunLengthDecode', Buffer.from([10, 65, 66])],
    ['corrupt LZW (invalid code)', '/Filter /LZWDecode', Buffer.from([0x80, 0x7f, 0xff, 0xff])],
    ['corrupt LZW (bad EarlyChange)', '/Filter /LZWDecode /DecodeParms << /EarlyChange 2 >>', encodeLzw(payload, 1)],
    ['corrupt LZW (bad DecodeParms)', '/Filter /LZWDecode /DecodeParms 123', encodeLzw(payload, 1)],
  ]
  for (const [label, filterDict, badBytes] of corruptedCases) {
    const broken = extractPdf(pdfBuf(['/Contents 9 0 R'], [[9, stream(filterDict, badBytes)]]), v(2, { decodeFilters: 'all' }))
    assert.equal(broken.complete, false, label)
    assert.equal(broken.pageSet.pages[0].content, null, label)
    assert.deepEqual(unread(broken).map((u) => [u.kind, u.location]), [['damagedStream', 'page 1']], label)
    assert.deepEqual(pageRows(goodBefore, broken), [['unknownAfter', 0, null]], label)
  }

  // Damage sweep (>= 200 byte mutations) on ASCII85+Flate (reportlab-rota-1.pdf) and ASCII85+LZW multi-page PDF.
  const lzwPage1 = encodeAscii85(encodeLzw(Buffer.from('BT /F1 12 Tf 20 700 Td (Page one terms and conditions for review.) Tj ET'), 1))
  const lzwPage2 = encodeAscii85(encodeLzw(Buffer.from('BT /F1 12 Tf 20 700 Td (Page two schedule and delivery dates.) Tj ET'), 1))
  const lzwDoc = pdfBuf(
    ['/Contents 9 0 R', '/Contents 10 0 R'],
    [
      [9, stream('/Filter [/ASCII85Decode /LZWDecode]', lzwPage1)],
      [10, stream('/Filter [/ASCII85Decode /LZWDecode]', lzwPage2)],
    ],
  )
  let mutations = 0
  let falseRemovals = 0
  for (const [name, intact] of [['reportlab-rota-1.pdf', fixture('reportlab-rota-1.pdf')], ['synthetic-a85-lzw.pdf', lzwDoc]]) {
    const before = extractPdf(intact, v(1, { decodeFilters: 'all' }))
    const step = Math.max(1, Math.floor((intact.length - 16) / 150))
    for (let at = 8; at + 8 <= intact.length; at += step) {
      const mutated = Buffer.from(intact).fill(0xff, at, at + 8)
      const after = extractPdf(mutated, v(2, { decodeFilters: 'all' }))
      assert.equal(after.complete, unread(after).length === 0, `${name} at ${at}`)
      const manifestRemoved = compare(before, after).changes.some((c) => c.kind === 'removed')
      const rowsRemoved = pageRows(before, after).some(([kind]) => kind === 'removed')
      if (manifestRemoved || rowsRemoved) falseRemovals += 1
      mutations += 1
    }
  }
  assert.ok(mutations >= 200, `expected >= 200 mutations, got ${mutations}`)
  assert.equal(falseRemovals, 0)
})

test('PDF roadmap: pageLinks resolves direct Dest, GoTo, Catalog Dests, multi-level Names tree, cycles, broken refs, and stays out of page keys', () => {
  // Build a 4-page PDF with:
  // Page 0 (obj 3):
  //   Annot 0: non-Link (/Subtype /Text) -> ignored
  //   Annot 1: Link #0 -> direct /Dest [4 0 R /XYZ 0 792 0] (targetPage: 1)
  //   Annot 2: Link #1 -> external /A << /S /URI /URI (https://example.com) >> -> ignored
  //   Annot 3: Link #2 -> /A << /S /GoTo /D [5 0 R /Fit] >> (targetPage: 2)
  //   Annot 4: Link #3 -> /Dest /chap-three (Catalog /Dests array -> page 3)
  //   Annot 5: Link #4 -> /A << /S /GoTo /D (sec-dict) >> (Catalog /Dests dict { /D [4 0 R /Fit] } -> page 1)
  // Page 1 (obj 4):
  //   Annot 0: Link #0 -> /Dest (tree-leaf-a) (multi-level /Names /Dests -> page 2)
  //   Annot 1: Link #1 -> /A << /S /GoTo /D (tree-leaf-b) >> (multi-level /Names /Dests dict -> page 3)
  //   Annot 2: Link #2 -> /Dest [99 0 R /Fit] (broken ref -> unresolved)
  //   Annot 3: Link #3 -> /Dest [1 0 R /Fit] (non-page ref -> unresolved)
  //   Annot 4: Link #4 -> /A << /S /GoTo /D (missing-name) >> (missing named dest -> unresolved)
  //   Annot 5: Link #5 -> /A << /S /GoTo /D 99 0 R >> (broken indirect /D -> unresolved)
  const doc = pdfBuf(
    [
      '/Contents 30 0 R /Annots [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R]',
      '/Contents 31 0 R /Annots [16 0 R 17 0 R 18 0 R 19 0 R 20 0 R 21 0 R]',
      '/Contents 32 0 R',
      '/Contents 33 0 R',
    ],
    [
      [10, '<< /Type /Annot /Subtype /Text /Contents (Note) >>'],
      [11, '<< /Type /Annot /Subtype /Link /Dest [4 0 R /XYZ 0 792 0] >>'],
      [12, '<< /Type /Annot /Subtype /Link /A << /S /URI /URI (https://example.com) >> >>'],
      [13, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D [5 0 R /Fit] >> >>'],
      [14, '<< /Type /Annot /Subtype /Link /Dest /chap-three >>'],
      [15, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D (sec-dict) >> >>'],
      [16, '<< /Type /Annot /Subtype /Link /Dest (tree-leaf-a) >>'],
      [17, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D (tree-leaf-b) >> >>'],
      [18, '<< /Type /Annot /Subtype /Link /Dest [99 0 R /Fit] >>'],
      [19, '<< /Type /Annot /Subtype /Link /Dest [1 0 R /Fit] >>'],
      [20, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D (missing-name) >> >>'],
      [21, '<< /Type /Annot /Subtype /Link /A << /S /GoTo /D 99 0 R >> >>'],
      [30, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (P0) Tj ET')))],
      [31, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (P1) Tj ET')))],
      [32, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (P2) Tj ET')))],
      [33, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (P3) Tj ET')))],
      // Catalog /Dests dictionary
      [40, '<< /chap-three [6 0 R /Fit] /sec-dict << /D [4 0 R /FitH 500] >> >>'],
      // Multi-level /Names -> /Dests name tree
      [41, '<< /Dests 42 0 R >>'],
      [42, '<< /Kids [43 0 R 44 0 R] >>'],
      [43, '<< /Kids [45 0 R] >>'],
      [44, '<< /Names [(tree-leaf-b) << /D [6 0 R /Fit] >>] >>'],
      [45, '<< /Names [(tree-leaf-a) [5 0 R /XYZ 0 700 0]] >>'],
    ],
    '/Dests 40 0 R /Names 41 0 R',
  )

  const withoutLinks = extractPdf(doc, v(1))
  assert.ok(!('pageLinks' in withoutLinks))
  const withLinksFalse = extractPdf(doc, v(1, { pageLinks: false }))
  assert.ok(!('pageLinks' in withLinksFalse))

  const withLinks = extractPdf(doc, v(1, { pageLinks: true }))
  assert.deepEqual(withLinks.pageSet, withoutLinks.pageSet)
  assert.deepEqual(withLinks.items, withoutLinks.items)
  assert.deepEqual(withLinks.unsupportedContent, withoutLinks.unsupportedContent)
  assert.deepEqual(withLinks.pageLinks, [
    { page: 0, link: 0, kind: 'page', targetPage: 1 },
    { page: 0, link: 2, kind: 'page', targetPage: 2 },
    { page: 0, link: 3, kind: 'named', targetPage: 3 },
    { page: 0, link: 4, kind: 'named', targetPage: 1 },
    { page: 1, link: 0, kind: 'named', targetPage: 2 },
    { page: 1, link: 1, kind: 'named', targetPage: 3 },
    { page: 1, link: 2, kind: 'unresolved', targetPage: null },
    { page: 1, link: 3, kind: 'unresolved', targetPage: null },
    { page: 1, link: 4, kind: 'unresolved', targetPage: null },
    { page: 1, link: 5, kind: 'unresolved', targetPage: null },
  ])

  // Cycle in /Names -> /Dests tree terminates cleanly and reports unresolved.
  const cyclic = pdfBuf(
    ['/Annots [<< /Type /Annot /Subtype /Link /Dest (nowhere) >> << /Type /Annot /Subtype /Link /Dest (good) >>]'],
    [
      [41, '<< /Dests 42 0 R >>'],
      [42, '<< /Kids [42 0 R 43 0 R] >>'],
      [43, '<< /Kids [42 0 R] /Names [(good) [3 0 R /Fit]] >>'],
    ],
    '/Names 41 0 R',
  )
  const cyclicResult = extractPdf(cyclic, v(1, { pageLinks: true }))
  assert.deepEqual(cyclicResult.pageLinks, [
    { page: 0, link: 0, kind: 'unresolved', targetPage: null },
    { page: 0, link: 1, kind: 'named', targetPage: 0 },
  ])

  // Inserting a page shifts resolved targetPage without altering linking page's content key!
  const beforeInsert = pdfBuf(
    [
      '/Contents 30 0 R /Annots [<< /Type /Annot /Subtype /Link /Dest [4 0 R /Fit] >>]',
      '/Contents 31 0 R',
    ],
    [
      [30, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (Cover) Tj ET')))],
      [31, stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (Appendix) Tj ET')))],
    ],
  )
  // Insert a new page (obj 5) between page 0 (obj 3) and the appendix (obj 4 -> now index 2).
  const afterInsert = Buffer.concat([
    Buffer.from('%PDF-1.5\n', 'latin1'),
    Buffer.from(obj(1, '<< /Type /Catalog /Pages 2 0 R >>'), 'latin1'),
    Buffer.from(obj(2, '<< /Type /Pages /Count 3 /Kids [3 0 R 5 0 R 4 0 R] >>'), 'latin1'),
    Buffer.from(obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 30 0 R /Annots [<< /Type /Annot /Subtype /Link /Dest [4 0 R /Fit] >>] >>'), 'latin1'),
    Buffer.from(obj(5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 32 0 R >>'), 'latin1'),
    Buffer.from(obj(4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 31 0 R >>'), 'latin1'),
    Buffer.from('30 0 obj ', 'latin1'), stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (Cover) Tj ET'))), Buffer.from(' endobj\n', 'latin1'),
    Buffer.from('31 0 obj ', 'latin1'), stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (Appendix) Tj ET'))), Buffer.from(' endobj\n', 'latin1'),
    Buffer.from('32 0 obj ', 'latin1'), stream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (Inserted) Tj ET'))), Buffer.from(' endobj\n', 'latin1'),
    Buffer.from(TRAILER, 'latin1'),
  ])
  const mBefore = extractPdf(beforeInsert, v(1, { pageLinks: true }))
  const mAfter = extractPdf(afterInsert, v(2, { pageLinks: true }))
  assert.deepEqual(mBefore.pageLinks, [{ page: 0, link: 0, kind: 'page', targetPage: 1 }])
  assert.deepEqual(mAfter.pageLinks, [{ page: 0, link: 0, kind: 'page', targetPage: 2 }])
  assert.equal(mBefore.pageSet.pages[0].content, mAfter.pageSet.pages[0].content)
  assert.deepEqual(pageRows(mBefore, mAfter), [['inserted', null, 1]])

  // Encrypted PDF with pageLinks: true yields an empty array cleanly.
  const locked = extractPdf(fixture('pikepdf-locked.pdf'), v(1, { pageLinks: true }))
  assert.deepEqual(locked.pageLinks, [])

  // Deep /Names /Dests tree (> MAX_DEPTH) and self-referencing Ref in /Dest terminate cleanly as unresolved.
  const deepObjects = [[41, '<< /Dests 100 0 R >>'], [50, '50 0 R']]
  for (let d = 0; d < 110; d += 1) {
    deepObjects.push([100 + d, d < 109 ? `<< /Kids [${101 + d} 0 R] >>` : '<< /Names [(too-deep) [3 0 R /Fit]] >>'])
  }
  const deepDoc = pdfBuf(
    ['/Annots [<< /Type /Annot /Subtype /Link /Dest (too-deep) >> << /Type /Annot /Subtype /Link /Dest 50 0 R >>]'],
    deepObjects,
    '/Names 41 0 R',
  )
  const deepResult = extractPdf(deepDoc, v(1, { pageLinks: true }))
  assert.deepEqual(deepResult.pageLinks, [
    { page: 0, link: 0, kind: 'unresolved', targetPage: null },
    { page: 0, link: 1, kind: 'unresolved', targetPage: null },
  ])

  // Combining all PDF opt-in options together works cleanly without altering page keys.
  const combined = extractPdf(fixture('reportlab-rota-1.pdf'), v(1, {
    fontKeys: 'glyphs', decodeFilters: 'all', pdfText: 'builtin', pageLinks: true,
  }))
  assert.equal(combined.complete, true)
  assert.ok(Array.isArray(combined.pageLinks))
  assert.equal(combined.fontKeys.kind, 'glyphs')
  assert.ok(combined.textStatus.pages.includes('text'))
})

test('PDF roadmap: invalid decodeFilters and pageLinks options are rejected with static fixed error messages', () => {
  const sample = fixture('typst-loans.pdf')
  for (const decodeFilters of [null, '', 'Flate', 'ALL', 'ascii85', 'secret-filter', true, false, 1, {}, []]) {
    assert.throws(
      () => extractPdf(sample, v(1, { decodeFilters })),
      (err) => err instanceof Error && err.message === 'invalid options',
      String(decodeFilters),
    )
  }
  for (const pageLinks of [null, '', 'true', 'false', 'secret-link', 0, 1, {}, []]) {
    assert.throws(
      () => extractPdf(sample, v(1, { pageLinks })),
      (err) => err instanceof Error && err.message === 'invalid options',
      String(pageLinks),
    )
  }
  // PDF-only options are rejected by non-PDF adapters and extractDocument.
  const word = makeZip(docxFiles(''))
  const book = makeZip(xlsxFiles([{ id: 1, name: 'S', rows: '' }]))
  for (const extra of [{ decodeFilters: 'all' }, { pageLinks: true }]) {
    assert.throws(() => extractDocument(sample, v(1, extra)), { message: 'invalid options' })
    assert.throws(() => extractDocx(word, v(1, extra)), { message: 'invalid options' })
    assert.throws(() => extractXlsx(book, v(1, extra)), { message: 'invalid options' })
  }
})
