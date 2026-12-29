// Regenerate the two sample folders without an Office suite, PDF writer or clock.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { makeZip, xlsxFiles } from '../test/document-fixtures.js'

const { values } = parseArgs({ options: { check: { type: 'boolean' } } })
function sample(path, data) {
  const file = new URL(`../examples/${path}`, import.meta.url)
  if (values.check) {
    assert.ok(readFileSync(file).equals(Buffer.from(data)), `${path}: run node scripts/make-examples.mjs`)
  } else {
    mkdirSync(new URL('.', file), { recursive: true })
    writeFileSync(file, data)
  }
}

function weatherLog(after) {
  const readings = [
    ['March', 'Sky', 'High (C)'], [1, 'Cloudy', 11], [2, 'Rain', 9], [3, 'Cloudy', 12],
    [4, 'Clear', after ? 13.5 : 12.5], [5, 'Rain', 10], [6, 'Wind', 10], [7, 'Clear', 13],
    [9, 'Clear', 16], [10, 'Rain', 12],
  ]
  if (after) readings.splice(8, 0, [8, 'Cloudy', 14])
  const strings = [...new Set(readings.flat().filter((value) => typeof value === 'string'))]
  const rows = readings.map((values, i) => {
    const cells = values.map((value, j) => {
      const ref = 'ABC'[j] + (i + 1)
      return typeof value === 'string'
        ? `<c r="${ref}" t="s"><v>${strings.indexOf(value)}</v></c>`
        : `<c r="${ref}"><v>${value}</v></c>`
    })
    return `<row r="${i + 1}">${cells.join('')}</row>`
  }).join('')
  const files = xlsxFiles([{ id: 1, name: 'March', rows }], strings, {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
    </Types>`,
  })
  return storedZip(files)
}

function storedZip(files) {
  // Store uncompressed so that regenerating with a different zlib yields the same bytes.
  const patch = Object.fromEntries(Object.keys(files).map((name) => [name, { method: 0 }]))
  const zip = makeZip(files, { patch })
  // The fixture builder writes sizes and CRCs only in the central directory. Also put
  // them in the local headers, along with the ZIP version and DOS epoch date.
  let at = zip.readUInt32LE(zip.length - 6)
  for (const name of Object.keys(files)) {
    const local = zip.readUInt32LE(at + 42)
    zip.writeUInt16LE(10, at + 4)
    zip.writeUInt16LE(10, at + 6)
    zip.writeUInt16LE(33, at + 14)
    zip.copy(zip, local + 4, at + 6, at + 28)
    at += 46 + Buffer.byteLength(name)
  }
  return zip
}

// These PDFs use only ASCII operators and Latin-1 bytes. Build a real cross-reference
// table so the examples also open in viewers that don't repair incomplete PDFs.
const stream = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`
function page(resources, content, resource) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 288] /Resources << ${resources} >> /Contents 4 0 R >>`,
    stream('', content), resource,
  ]
  // The binary comment also prevents line-ending conversion invalidating the offsets.
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\x00\n'
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  objects.forEach((body, i) => {
    xref += `${String(pdf.length).padStart(10, '0')} 00000 n \n`
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  return Buffer.from(`${pdf}${xref}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${pdf.length}\n%%EOF\n`, 'latin1')
}

function releaseNotes(after) {
  return page('/Font << /F1 5 0 R >>', [
    '0.05 0.38 0.34 rg 32 230 36 4 re f',
    'BT /F1 23 Tf 32 190 Td (Trail guide | Release notes) Tj',
    '0.12 0.17 0.21 rg /F1 13 Tf 0 -44 Td (You can now save a route and use it offline.) Tj',
    `0 -24 Td (The guide keeps your last ${after ? 'ten' : 'five'} routes on this device.) Tj`,
    '0 -24 Td (Tap the star on a map to keep it in your favorites.) Tj ET',
  ].join('\n'), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
}

function scannedMap() {
  // A little trail around a lake, painted as a single indexed image. No text layer.
  let pixels = ''
  for (let y = 0; y < 72; y++) {
    for (let x = 0; x < 120; x++) {
      const lake = (x - 61) ** 2 + 3 * (y - 35) ** 2
      const path = (x - 58) ** 2 + 3 * (y - 37) ** 2
      const marker = (x - 20) ** 2 + (y - 37) ** 2
      let color = x + y < 58 || x + y > 125 ? 1 : 0
      if (lake < 560) color = 2
      if (Math.abs(path - 1444) < 110) color = 3
      if (marker < 28) color = marker < 9 ? 0 : 4
      pixels += String.fromCharCode(color)
    }
  }
  return page('/XObject << /Map 5 0 R >>', 'q 480 0 0 288 0 0 cm /Map Do Q',
    stream('/Type /XObject /Subtype /Image /Width 120 /Height 72 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 4 <e3f0d3a7cf9b60b5cfbe5618324039>]', pixels))
}

for (const side of ['before', 'after']) {
  const after = side === 'after'
  sample(`${side}/reading-notes.md`, `# Reading notes\n\n## A walk through spring\n\nRead one chapter each week.\n\nThe second chapter takes ${after ? 'three' : 'two'} evenings.\n`)
  sample(`${side}/release-notes.pdf`, releaseNotes(after))
  sample(`${side}.zip`, storedZip({ 'release-notes.pdf': releaseNotes(after) }))
  sample(`${side}/weather-log.xlsx`, weatherLog(after))
  sample(`${side}/${after ? 'plans/' : ''}garden-plan.txt`, 'Plant sage by the gate and thyme along the sunny path.\n')
  sample(`${side}/scanned-map.pdf`, scannedMap())
}
sample('before/old-checklist.txt', 'Return the library books.\n')
sample('after/packing-list.txt', 'Hiking boots\nRain jacket\nWater bottle\n')
