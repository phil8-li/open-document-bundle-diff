// Shared deterministic helpers for independent acceptance oracles and spreadsheet benchmarks.
// All generated prose is synthetic, generic, and redistributable under the repository MIT license.
import { createHash } from 'node:crypto'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { docxFiles, makePdf, rels, xlsxFiles } from './document-fixtures.js'
import { putTogether, simplePages } from './font-files.js'

export { docxFiles, makePdf, rels, xlsxFiles }

/** Deterministic PRNG (mulberry32). Returns floats in [0, 1). */
export function createRng(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  next.int = (min, max) => min + Math.floor(next() * (max - min + 1))
  next.pick = (list) => list[Math.floor(next() * list.length)]
  next.shuffle = (list) => {
    const out = [...list]
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1))
      ;[out[i], out[j]] = [out[j], out[i]]
    }
    return out
  }
  return next
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex')

export const escapeXml = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

export const escapePdf = (text) =>
  String(text).replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')

/** Convert 0-based column index to Excel column letters (0 -> A, 25 -> Z, 26 -> AA). */
export function colToLetter(index) {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/**
 * Raw ZIP builder taking an ordered array of `{ name, data, ...opts }` entries.
 * Unlike object-map builders, this preserves duplicate names (including exact and case variants),
 * supports pre-compressed payloads (for fast zip-bomb fixtures and 1M-cell workbooks),
 * and sets Unix `versionMadeBy` / `externalAttr` (for symlink attack fixtures).
 */
export function makeRawZip(entries, { comment = '', trailing = Buffer.alloc(0), deflateLevel } = {}) {
  const locals = []
  const directory = []
  let offset = 0
  for (const entry of entries) {
    const data = entry.data instanceof Uint8Array ? Buffer.from(entry.data) : Buffer.from(entry.data ?? '')
    const method = entry.method ?? 8
    const packed =
      entry.packed !== undefined
        ? Buffer.from(entry.packed)
        : method === 8
          ? deflateRawSync(data, deflateLevel === undefined && entry.level === undefined ? undefined : { level: entry.level ?? deflateLevel })
          : data
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8')
    const centralName = Buffer.from(entry.centralName ?? entry.name, 'utf8')
    const crc = entry.crc ?? crc32(data)
    const size = entry.size ?? data.length
    const flags = entry.flags ?? 0
    const versionMadeBy = entry.versionMadeBy ?? (3 << 8) | 20
    const externalAttr = entry.externalAttr ?? 0
    const skipLocal = entry.skipLocal === true
    const entryOffset = entry.offset ?? offset

    if (!skipLocal) {
      const local = Buffer.alloc(30)
      local.writeUInt32LE(entry.localSig ?? 0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(flags, 6)
      local.writeUInt16LE(method, 8)
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(packed.length, 18)
      local.writeUInt32LE(size, 22)
      local.writeUInt16LE(localName.length, 26)
      locals.push(local, localName, packed)
      offset += 30 + localName.length + packed.length
    }

    const central = Buffer.alloc(46)
    central.writeUInt32LE(entry.centralSig ?? 0x02014b50, 0)
    central.writeUInt16LE(versionMadeBy, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(centralName.length, 28)
    central.writeUInt32LE(externalAttr >>> 0, 38)
    central.writeUInt32LE(entryOffset, 42)
    directory.push(central, centralName)
  }

  const body = Buffer.concat(locals)
  const central = Buffer.concat(directory)
  const commentBytes = Buffer.from(comment, 'utf8')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(body.length, 16)
  end.writeUInt16LE(commentBytes.length, 20)
  return Buffer.concat([body, central, end, commentBytes, Buffer.from(trailing)])
}

/**
 * Minimal OOXML EncryptedPackage OLE2/CFB stub matching the MS-OFFCRYPTO container signature.
 * Contains no real secrets; it is strictly a synthetic encrypted-container sentinel.
 */
export function makeEncryptedOffice(seedLabel = 'encrypted-sample') {
  const header = Buffer.from('d0cf11e0a1b11ae1', 'hex')
  const padding = Buffer.alloc(504, 0)
  const marker1 = Buffer.from('EncryptionInfo', 'utf16le')
  const marker2 = Buffer.from('EncryptedPackage', 'utf16le')
  const digest = createHash('sha256').update(seedLabel).digest()
  const payload = Buffer.alloc(1024, 0)
  for (let i = 0; i < payload.length; i += digest.length) digest.copy(payload, i)
  return Buffer.concat([header, padding, marker1, Buffer.alloc(64), marker2, Buffer.alloc(64), payload])
}

/**
 * Build a minimal valid PDF 1.7 with a cross-reference table.
 * Each page accepts `{ lines, text, rotate, box, imageOnly, imageSeed, rawStream }`.
 * Multi-line text emits one `Tj` per line with explicit `Td` spacing.
 * `imageOnly: true` emits a tiny RGB image XObject drawn with `Do` and ZERO text operators.
 */
export function buildXrefPdf(
  pages,
  {
    firstObject = 1,
    flate = true,
    level,
    encrypt = false,
    compress = false,
    extraObjects = {},
    trailerExtra = '',
  } = {},
) {
  if (compress) {
    return makePdf(
      pages.map((p) => ({
        text: escapePdf(p.text ?? (p.lines ? p.lines.join(' ') : '')),
        rotate: p.rotate,
        box: p.box,
      })),
      { firstObject, compress: true, flate, trailer: trailerExtra },
    )
  }

  let nextId = firstObject
  const alloc = () => {
    const id = nextId
    nextId += 1
    return id
  }
  const catalogId = alloc()
  const pagesId = alloc()
  const fontId = alloc()
  const encryptId = encrypt ? alloc() : null

  const objects = new Map()
  objects.set(catalogId, { dict: `<< /Type /Catalog /Pages ${pagesId} 0 R >>`, data: null })
  objects.set(fontId, { dict: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', data: null })
  if (encryptId !== null) {
    objects.set(encryptId, {
      dict: '<< /Filter /Standard /V 2 /R 3 /Length 128 /P -1028 /O <00112233445566778899AABBCCDDEEFF00112233445566778899AABBCCDDEEFF> /U <FFEEDDCCBBAA99887766554433221100FFEEDDCCBBAA99887766554433221100> >>',
      data: null,
    })
  }

  const kidIds = []
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]
    const pageId = alloc()
    const contentId = alloc()
    kidIds.push(pageId)
    let resources = `/Font << /F1 ${fontId} 0 R >>`
    let streamBytes
    if (page.imageOnly) {
      const imgId = alloc()
      const pixels = createHash('sha256').update(page.imageSeed ?? `scan-page-${i}`).digest()
      const rgb = Buffer.concat([pixels, pixels.subarray(0, 16)]) // 4x4 RGB = 48 bytes
      objects.set(imgId, {
        dict: '<< /Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8 >>',
        data: rgb,
      })
      resources = `/XObject << /Im0 ${imgId} 0 R >>`
      streamBytes = Buffer.from('q 468 0 0 648 72 72 cm /Im0 Do Q', 'latin1')
    } else if (page.rawStream !== undefined) {
      streamBytes = Buffer.from(page.rawStream, 'latin1')
    } else {
      const lines = page.lines ?? (page.text !== undefined ? String(page.text).split('\n') : [''])
      const ops = ['BT', '/F1 12 Tf', '72 720 Td', '16 TL']
      for (const line of lines) {
        ops.push(`(${escapePdf(line)}) Tj T*`)
      }
      ops.push('ET')
      streamBytes = Buffer.from(ops.join('\n'), 'latin1')
    }
    const pageParts = [
      '/Type /Page',
      `/Parent ${pagesId} 0 R`,
      `/MediaBox [0 0 612 792]`,
      `/Resources << ${resources} >>`,
      `/Contents ${contentId} 0 R`,
    ]
    if (page.rotate !== undefined) pageParts.push(`/Rotate ${page.rotate}`)
    if (page.box) pageParts.push(`/CropBox [${page.box}]`)
    objects.set(pageId, { dict: `<< ${pageParts.join(' ')} >>`, data: null })
    objects.set(contentId, {
      dict: '<< >>',
      data: streamBytes,
      rawCompressed: page.corruptStream ? Buffer.from('not-valid-flate-payload!!', 'latin1') : null,
      flate: page.flate ?? flate,
    })
  }
  objects.set(pagesId, {
    dict: `<< /Type /Pages /Count ${kidIds.length} /Kids [${kidIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
    data: null,
  })
  for (const [id, spec] of Object.entries(extraObjects)) {
    objects.set(Number(id), spec)
  }

  const out = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')]
  const offsets = new Map()
  let pos = out[0].length
  const push = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'latin1')
    out.push(buf)
    pos += buf.length
  }
  const sortedIds = [...objects.keys()].sort((a, b) => a - b)
  for (const id of sortedIds) {
    const obj = objects.get(id)
    offsets.set(id, pos)
    if (obj.data === null || obj.data === undefined) {
      push(`${id} 0 obj\n${obj.dict}\nendobj\n`)
    } else if (obj.rawCompressed) {
      const body = obj.rawCompressed
      const dict = obj.dict.replace(/>>$/, ` /Length ${body.length} /Filter /FlateDecode >>`)
      push(`${id} 0 obj\n${dict}\nstream\n`)
      push(body)
      push('\nendstream\nendobj\n')
    } else if (obj.flate !== false && flate) {
      const body = deflateSync(obj.data, level === undefined ? undefined : { level })
      const dict = obj.dict.replace(/>>$/, ` /Length ${body.length} /Filter /FlateDecode >>`)
      push(`${id} 0 obj\n${dict}\nstream\n`)
      push(body)
      push('\nendstream\nendobj\n')
    } else {
      const dict = obj.dict.replace(/>>$/, ` /Length ${obj.data.length} >>`)
      push(`${id} 0 obj\n${dict}\nstream\n`)
      push(obj.data)
      push('\nendstream\nendobj\n')
    }
  }
  const maxId = sortedIds.at(-1) ?? 0
  const xrefPos = pos
  const rows = []
  for (let id = 0; id <= maxId; id += 1) {
    if (offsets.has(id)) rows.push(`${String(offsets.get(id)).padStart(10, '0')} 00000 n \n`)
    else rows.push(`0000000000 ${id === 0 ? '65535' : '00001'} f \n`)
  }
  const encRef = encryptId !== null ? ` /Encrypt ${encryptId} 0 R /ID [<0123456789ABCDEF> <0123456789ABCDEF>]` : ''
  push(`xref\n0 ${maxId + 1}\n${rows.join('')}trailer\n<< /Size ${maxId + 1} /Root ${catalogId} 0 R${encRef}${trailerExtra ? ` ${trailerExtra}` : ''} >>\nstartxref\n${xrefPos}\n%%EOF\n`)
  return Buffer.concat(out)
}

/**
 * Build a synthetic TrueType font-subset PDF where each ASCII character maps to a deterministic glyph.
 * Passing `extraCodes` grows the font subset with additional glyphs without altering existing glyphs.
 */
export function buildSubsetFontPdf(pageStrings, { extraCodes = [], prefix = 'ABCDEF' } = {}) {
  const codes = new Set(extraCodes)
  for (const str of pageStrings) {
    for (const ch of str) codes.add(ch.charCodeAt(0))
  }
  const sorted = [...codes].sort((a, b) => a - b)
  const map = {}
  const boxes = {}
  sorted.forEach((code, idx) => {
    const gid = idx + 1
    map[code] = gid
    // Deterministic per-character box size so every glyph has the exact same outline regardless of subset size.
    boxes[gid] = [100 + ((code * 17) % 300), 120 + ((code * 29) % 400)]
  })
  const doc = simplePages({
    maps: { '3 1': map },
    texts: pageStrings.map((s) => `(${escapePdf(s)})`),
    count: sorted.length + 1,
    boxes,
  })
  for (const obj of doc.objects.values()) {
    obj.dict = obj.dict.replaceAll('ABCDEF+Boxes', `${prefix}+Boxes`)
  }
  return putTogether(doc)
}

/** Word paragraph XML builder with optional volatile attributes and style. */
export function wPara(text, { style, rsid, paraId, textId, proofErr, pageBreak } = {}) {
  const attrs = []
  if (rsid) attrs.push(`w:rsidR="${rsid}"`, `w:rsidP="${rsid}"`)
  if (paraId) attrs.push(`w14:paraId="${paraId}"`)
  if (textId) attrs.push(`w14:textId="${textId}"`)
  const pPr = style ? `<w:pPr><w:pStyle w:val="${escapeXml(style)}"/></w:pPr>` : ''
  const proof = proofErr ? '<w:proofErr w:type="spellStart"/><w:proofErr w:type="spellEnd"/>' : ''
  const lrp = pageBreak ? '<w:lastRenderedPageBreak/>' : ''
  return `<w:p${attrs.length ? ` ${attrs.join(' ')}` : ''}>${pPr}${proof}<w:r>${lrp}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
}

/** Build a DOCX buffer from body XML and optional headers/footers/extra parts. */
export function buildDocxBuffer(bodyXml, { header, footer, extra = {}, reverseOrder = false, patch = {} } = {}) {
  const docRels = []
  const more = { ...extra }
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  if (header !== undefined) {
    docRels.push(['rIdH1', 'header', 'header1.xml'])
    more['word/header1.xml'] = `<?xml version="1.0"?><w:hdr xmlns:w="${W}">${header}</w:hdr>`
  }
  if (footer !== undefined) {
    docRels.push(['rIdF1', 'footer', 'footer1.xml'])
    more['word/footer1.xml'] = `<?xml version="1.0"?><w:ftr xmlns:w="${W}">${footer}</w:ftr>`
  }
  if (docRels.length > 0) {
    more['word/_rels/document.xml.rels'] = rels(docRels)
  }
  const files = docxFiles(bodyXml, more)
  const keys = Object.keys(files)
  if (reverseOrder) keys.reverse()
  return makeRawZip(keys.map((name) => ({ name, data: files[name], ...(patch[name] ?? {}) })))
}

/** Build an XLSX cell XML string from a typed cell spec. */
export function renderCellXml(ref, cell, sharedIndex) {
  if (cell === null || cell === undefined) return ''
  switch (cell.t) {
    case 'n':
      return `<c r="${ref}"><v>${cell.v}</v></c>`
    case 's': {
      const idx = sharedIndex ? sharedIndex.get(cell.v) : cell.v
      if (idx === undefined) throw new Error(`missing shared string: ${cell.v}`)
      return `<c r="${ref}" t="s"><v>${idx}</v></c>`
    }
    case 'inlineStr':
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell.v)}</t></is></c>`
    case 'b':
      return `<c r="${ref}" t="b"><v>${cell.v ? 1 : 0}</v></c>`
    case 'e':
      return `<c r="${ref}" t="e"><v>${escapeXml(cell.v)}</v></c>`
    case 'f': {
      const vPart = cell.v === undefined || cell.v === null ? '' : `<v>${escapeXml(cell.v)}</v>`
      const typeAttr = cell.vt ? ` t="${cell.vt}"` : ''
      return `<c r="${ref}"${typeAttr}><f>${escapeXml(cell.f)}</f>${vPart}</c>`
    }
    default:
      throw new Error(`unknown cell type: ${cell.t}`)
  }
}

/**
 * Build an XLSX buffer from sheets `[{ id, name, state, rows, sheetViews }]`
 * where `rows` is an array of arrays of typed cell specs (or raw XML string).
 * `sharedStrings` is an ordered array of strings for `xl/sharedStrings.xml`.
 */
export function buildXlsxBuffer(sheets, sharedStrings = [], { extra = {}, deflateLevel, includeEmptySharedStrings = true } = {}) {
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const sharedIndex = new Map()
  sharedStrings.forEach((s, i) => {
    if (!sharedIndex.has(s)) sharedIndex.set(s, i)
  })
  const xmlSheets = sheets.map((sheet) => {
    if (typeof sheet.rows === 'string') return sheet
    const rowXml = []
    for (let r = 0; r < sheet.rows.length; r += 1) {
      const row = sheet.rows[r]
      if (!row || row.length === 0) continue
      const rowNum = sheet.rowNumbers ? sheet.rowNumbers[r] : r + 1
      const cells = []
      if (Array.isArray(row)) {
        for (let c = 0; c < row.length; c += 1) {
          const rendered = renderCellXml(`${colToLetter(c)}${rowNum}`, row[c], sharedIndex)
          if (rendered) cells.push(rendered)
        }
      } else {
        for (const [colIdx, cell] of Object.entries(row)) {
          const rendered = renderCellXml(`${colToLetter(Number(colIdx))}${rowNum}`, cell, sharedIndex)
          if (rendered) cells.push(rendered)
        }
      }
      if (cells.length > 0) rowXml.push(`<row r="${rowNum}">${cells.join('')}</row>`)
    }
    return { ...sheet, rows: rowXml.join('') }
  })
  const files = xlsxFiles(xmlSheets, sharedStrings.map(escapeXml), extra)
  if (!includeEmptySharedStrings && sharedStrings.length === 0) {
    delete files['xl/sharedStrings.xml']
    files['xl/_rels/workbook.xml.rels'] = rels(
      xmlSheets.map((_, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]),
    )
  }
  sheets.forEach((sheet, i) => {
    if (sheet.sheetViews) {
      const key = `xl/worksheets/sheet${i + 1}.xml`
      files[key] = files[key].replace('<sheetData>', `<sheetViews>${sheet.sheetViews}</sheetViews><sheetData>`)
    }
    if (sheet.attrs) {
      const key = `xl/worksheets/sheet${i + 1}.xml`
      files[key] = files[key].replace(`<worksheet xmlns="${S}">`, `<worksheet xmlns="${S}" ${sheet.attrs}>`)
    }
  })
  return makeRawZip(
    Object.entries(files).map(([name, data]) => ({ name, data })),
    { deflateLevel },
  )
}

/** Curated, strictly synthetic vocabulary for generic public-repo fixtures. */
export const VOCAB = {
  stations: [
    'Harbor Point', 'Cedar Ridge', 'Pine Valley', 'Meadow Brook', 'Lantern Hill',
    'North Pier', 'Birch Hollow', 'Pebble Cove', 'Oak Terrace', 'Clover Field',
    'Willow Bend', 'Granite Bluff', 'Maple Crossing', 'Alder Creek', 'Fern Basin',
  ],
  conditions: ['clear', 'partly cloudy', 'overcast', 'light rain', 'steady drizzle', 'morning fog', 'breezy', 'frost'],
  windDirs: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
  books: [
    'Coastal Tides', 'Botanical Sketchbook', 'Northern Railways', 'Timber Bridges',
    'Alpine Weather', 'Stone Lanterns', 'Orchard Care', 'River Cartography',
    'Clockwork Basics', 'Pottery Glazes', 'Forest Ferns', 'Harbor Signals',
    'Mountain Trails', 'Paper Folding', 'Seed Saving', 'Glassblowing Notes',
  ],
  plants: [
    'basil', 'rosemary', 'thyme', 'lavender', 'marigold', 'snapdragon',
    'radish', 'spinach', 'chamomile', 'parsley', 'zinnia', 'chives',
    'fennel', 'dill', 'nasturtium', 'kale',
  ],
  places: [
    'Kyoto', 'Lisbon', 'Bergen', 'Oaxaca', 'Kanazawa', 'Edinburgh',
    'Ghent', 'Nelson', 'Troms', 'Ljubljana', 'Victoria', 'Salzburg',
  ],
  topics: ['reading', 'weather', 'travel', 'releases', 'catalog', 'garden'],
}
