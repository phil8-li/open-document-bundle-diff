// Two versions of a report from three exporters, where one word on one page brings new characters into the font subset.
//   uv run fixtures/subsets/make-fonts.py <fonts folder>
//   node fixtures/subsets/generate.mjs <folder with node_modules> <fonts folder> <output folder> [part of a file name]
// The folder needs `playwright` and `pdfkit`. Google Chrome and, for the Quartz files, macOS must be installed.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [tools, fonts, out] = process.argv.slice(2, 5).map((folder) => path.resolve(folder))
const wanted = ([name]) => name.includes(process.argv[5] ?? '')
const require = createRequire(path.join(tools, 'package.json'))
const fontFile = (kind) => path.join(fonts, `subset.${kind}`)

const places = ['outer mole', 'inner basin', 'north slipway', 'fuel berth', 'tide gate', 'ferry ramp']
const english = (count, at, who) => Array.from({ length: count }, (_, i) => [
  `${i + 1}. Findings at the ${places[i % 6]}`,
  `Divers measured a thickness of ${((i + 1) * 7.3).toFixed(1)} mm.`,
  ...(i === at ? [`Checked by ${who}.`] : []),
])
const chinese = (count, at, who) => Array.from({ length: count }, (_, i) => [
  `第${i + 1}页 外堤检查结果`,
  `潜水员清洁了北坡道附近的接缝，剩余厚度为${((i + 1) * 7.3).toFixed(1)}毫米。`,
  ...(i === at ? [`本次检查由${who}负责。`] : []),
])
const record = path.join(out, 'provenance.json')
const dated = (date) => english(20, -1).map((lines, i) => (i === 0 ? [`Signed on ${date}.`, ...lines] : lines))
const provenance = existsSync(record) ? JSON.parse(readFileSync(record)) : {}
const save = (name, tool, version, bytes) => {
  if (bytes) writeFileSync(path.join(out, name), bytes)
  const sha256 = createHash('sha256').update(readFileSync(path.join(out, name))).digest('hex')
  provenance[name] = { tool, version, command: 'node fixtures/subsets/generate.mjs', date: new Date().toISOString().slice(0, 10), sha256, contentLicense: 'MIT', embeddedFonts: ['subset.ttf or subset.otf from make-fonts.py (MIT)'] }
}

const { chromium } = require('playwright')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
for (const [name, kind, pages] of [
  ['chrome-report-1.pdf', 'ttf', english(200, 131, 'Smith')], ['chrome-report-2.pdf', 'ttf', english(200, 131, 'Zoë')],
  ['chrome-chinese-1.pdf', 'otf', chinese(40, 21, '张伟')], ['chrome-chinese-2.pdf', 'otf', chinese(40, 21, '李娜')],
].filter(wanted)) {
  const font = `data:font/${kind};base64,${readFileSync(fontFile(kind)).toString('base64')}`
  await page.setContent(`<!doctype html><meta charset="utf-8"><title>Report</title><style>@font-face{font-family:F;src:url(${font})}body{font:12pt F}section{break-after:page}</style>${pages.map((lines) => `<section>${lines.map((line) => `<p>${line}</p>`).join('')}</section>`).join('')}`)
  await page.evaluate(() => document.fonts.ready)
  save(name, 'Google Chrome', browser.version(), await page.pdf({ format: 'A6', timeout: 0 }))
}
await browser.close()

const PDFDocument = require('pdfkit')
for (const [name, kind, pages] of [
  ['pdfkit-report-1.pdf', 'ttf', english(40, 4, 'Smith')], ['pdfkit-report-2.pdf', 'ttf', english(40, 4, 'Zoë')],
  ['pdfkit-chinese-1.pdf', 'otf', chinese(40, 21, '张伟')], ['pdfkit-chinese-2.pdf', 'otf', chinese(40, 21, '李娜')],
  // No new character, but pdfkit numbers glyphs in the order of first use, so every page after the first gets other codes.
  ['pdfkit-date-1.pdf', 'ttf', dated('14 May 2026')], ['pdfkit-date-2.pdf', 'ttf', dated('22 May 2026')],
].filter(wanted)) {
  const doc = new PDFDocument({ size: 'A6', margin: 20, info: { CreationDate: new Date('2026-01-05T09:00:00Z') } })
  const stream = doc.pipe(createWriteStream(path.join(out, name)))
  doc.font(fontFile(kind)).fontSize(11)
  for (const [i, lines] of pages.entries()) {
    if (i > 0) doc.addPage()
    for (const line of lines) doc.text(line)
  }
  doc.end()
  await once(stream, 'finish')
  save(name, 'pdfkit', require('pdfkit/package.json').version)
}

if (process.platform === 'darwin') {
  const version = execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim()
  for (const [name, who] of [['quartz-report-1.pdf', 'Smith'], ['quartz-report-2.pdf', 'Zoë']].filter(wanted)) {
    const lists = path.join(out, `${name}.json`)
    writeFileSync(lists, JSON.stringify(english(200, 131, who).map((lines) => lines.join('\n'))))
    execFileSync('osascript', ['-l', 'JavaScript', fileURLToPath(new URL('quartz.js', import.meta.url)), lists, fontFile('ttf'), path.join(out, name)])
    execFileSync('rm', [lists])
    save(name, 'Quartz PDFContext', `macOS ${version}`)
  }
}
writeFileSync(record, `${JSON.stringify(provenance, null, 2)}\n`)
