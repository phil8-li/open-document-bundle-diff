// The npm half of generate.py: node generate-node.mjs <folder with node_modules> <output folder>
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import path from 'node:path'

const [tools, out] = process.argv.slice(2)
const require = createRequire(path.join(path.resolve(tools), 'package.json'))
const date = new Date('2026-01-05T09:00:00Z')

const PDFDocument = require('pdfkit')
const map = new PDFDocument({ size: 'A5', info: { CreationDate: date } })
const stream = map.pipe(createWriteStream(path.join(out, 'pdfkit-map.pdf')))
for (const [i, title] of ['Ground floor', 'First floor', 'Garden'].entries()) {
  if (i > 0) map.addPage()
  map.fontSize(16).text(title).fontSize(11).text(`Doors: ${3 + i * 2}`)
  map.moveTo(60, 200).lineTo(300, 200 + 40 * i).stroke()
}
map.end()
await once(stream, 'finish')

const { PDFDocument: Editor, StandardFonts, degrees } = require('pdf-lib')
const edited = await Editor.load(readFileSync(path.join(out, 'pdfkit-map.pdf')), { updateMetadata: false })
edited.getPage(1).setRotation(degrees(90))
const cover = edited.insertPage(0, [419.53, 595.28])
cover.drawText('Building map', { x: 60, y: 500, size: 20, font: await edited.embedFont(StandardFonts.Helvetica) })
writeFileSync(path.join(out, 'pdf-lib-map-edited.pdf'), await edited.save({ useObjectStreams: true }))

const D = require('docx')
const change = { id: 1, author: 'Example', date: date.toISOString() }
const minutes = new D.Document({
  footnotes: { 1: { children: [new D.Paragraph('Counted twice.')] } },
  sections: [{
    footers: { default: new D.Footer({ children: [new D.Paragraph('Minutes, page footer')] }) },
    children: [
      new D.Paragraph({ text: 'Minutes', heading: D.HeadingLevel.HEADING_1 }),
      new D.Paragraph({ children: [new D.TextRun('Present: 14'), new D.FootnoteReferenceRun(1)] }),
      new D.Paragraph({ children: [new D.TextRun('Budget is '), new D.DeletedTextRun({ ...change, text: '300' }), new D.InsertedTextRun({ ...change, id: 2, text: '350' })] }),
    ],
  }],
})
writeFileSync(path.join(out, 'docxjs-minutes.docx'), await D.Packer.toBuffer(minutes))

const Excel = require('exceljs')
const stock = new Excel.Workbook()
stock.created = stock.modified = date
const shelf = stock.addWorksheet('Shelf')
shelf.addRows([['Item', 'Count'], ['Pencils', 120], ['Paper', 40]])
shelf.getCell('A4').value = { richText: [{ text: 'In ' }, { font: { bold: true }, text: 'total' }] }
shelf.getCell('B4').value = { formula: 'SUM(B2:B3)', result: 160 }
stock.addWorksheet('Orders').addRow(['None yet'])
await stock.xlsx.writeFile(path.join(out, 'exceljs-stock.xlsx'))
