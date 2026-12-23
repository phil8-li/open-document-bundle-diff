// Builds small synthetic PDF, DOCX and XLSX files for exact edge cases. Files made by other tools are in fixtures/documents.
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'

/** `files` maps entry names to content. `patch` may change one entry's headers to build a bad archive. */
export function makeZip(files, { patch = {}, comment = '' } = {}) {
  const locals = []
  const directory = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const p = patch[name] ?? {}
    const method = p.method ?? 8
    const packed = method === 8 ? deflateRawSync(data) : data
    const nameBytes = Buffer.from(p.centralName ?? name)
    const localName = Buffer.from(name)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(method, 8)
    header.writeUInt16LE(localName.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(p.flags ?? 0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(p.crc ?? crc32(data), 16)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(p.size ?? data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(p.offset ?? offset, 42)
    locals.push(header, localName, packed)
    directory.push(central, nameBytes)
    offset += 30 + localName.length + packed.length
  }
  const body = Buffer.concat(locals)
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(body.length, 16)
  end.writeUInt16LE(comment.length, 20)
  return Buffer.concat([body, central, end, Buffer.from(comment)])
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const rels = (list) =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(([id, type, target, mode]) => `<Relationship Id="${id}" Type="${type.includes(':') ? type : `${REL}/${type}`}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`)
    .join('')}</Relationships>`

const TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'

export function docxFiles(body, extra = {}) {
  return {
    '[Content_Types].xml': TYPES,
    '_rels/.rels': rels([['rId1', 'officeDocument', 'word/document.xml']]),
    'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="mc"><w:body>${body}</w:body></w:document>`,
    ...extra,
  }
}

/** `sheets` is a list of `{ id, name, rows, state }`, where `rows` is sheetData XML. */
export function xlsxFiles(sheets, strings = [], extra = {}) {
  const files = {
    '[Content_Types].xml': TYPES,
    '_rels/.rels': rels([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${S}" xmlns:r="${REL}"><sheets>${sheets
      .map((s, i) => `<sheet name="${s.name}" sheetId="${s.id}" r:id="rId${i + 1}"${s.state ? ` state="${s.state}"` : ''}/>`)
      .join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([
      ...sheets.map((s, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]),
      ['rIdS', 'sharedStrings', 'sharedStrings.xml'],
    ]),
    'xl/sharedStrings.xml': `<sst xmlns="${S}">${strings.map((t) => `<si><t>${t}</t></si>`).join('')}</sst>`,
    ...extra,
  }
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns="${S}"><sheetData>${s.rows}</sheetData></worksheet>`
  })
  return files
}

const streamObject = (dict, data) =>
  Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')])

/**
 * `pages` is a list of `{ text, rotate, box, annots }`. `firstObject` renumbers every object and
 * `compress` packs dictionaries into an object stream, which must not change any page key.
 */
export function makePdf(pages, { firstObject = 1, compress = false, flate = true, trailer = '', catalog = '', objects = {}, count } = {}) {
  const n = (i) => firstObject + i
  const plain = {}
  const streams = {}
  plain[n(0)] = `<< /Type /Catalog /Pages ${n(1)} 0 R ${catalog} >>`
  plain[n(1)] = `<< /Type /Pages /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${n(2)} 0 R >> >> /Count ${count ?? pages.length} /Kids [${pages.map((_, i) => `${n(3 + 2 * i)} 0 R`).join(' ')}] >>`
  plain[n(2)] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  pages.forEach((page, i) => {
    plain[n(3 + 2 * i)] = `<< /Type /Page /Parent ${n(1)} 0 R /Contents ${n(4 + 2 * i)} 0 R${page.rotate === undefined ? '' : ` /Rotate ${page.rotate}`}${page.box ? ` /CropBox [${page.box}]` : ''}${page.annots ? ` /Annots ${page.annots}` : ''} >>`
    const content = Buffer.from(`BT /F1 12 Tf (${page.text}) Tj ET`)
    streams[n(4 + 2 * i)] = flate
      ? streamObject('/Filter /FlateDecode', deflateSync(content))
      : streamObject('', content)
  })
  Object.assign(plain, objects)

  const out = [Buffer.from('%PDF-1.7\n')]
  const put = (number, body) => out.push(Buffer.from(`${number} 0 obj\n`), Buffer.from(body), Buffer.from('\nendobj\n'))
  for (const [number, body] of Object.entries(streams)) put(number, body)
  if (compress) {
    const bodies = Object.entries(plain)
    let offset = 0
    const header = bodies.map(([number, body]) => {
      const entry = `${number} ${offset}`
      offset += body.length + 1
      return entry
    })
    const first = `${header.join(' ')} `
    const data = deflateSync(Buffer.from(first + bodies.map(([, body]) => body).join(' ')))
    put(9000, streamObject(`/Type /ObjStm /N ${bodies.length} /First ${first.length} /Filter /FlateDecode`, data))
  } else {
    for (const [number, body] of Object.entries(plain)) put(number, body)
  }
  out.push(Buffer.from(`trailer\n<< /Root ${n(0)} 0 R ${trailer} >>\nstartxref\n0\n%%EOF\n`))
  return Buffer.concat(out)
}
