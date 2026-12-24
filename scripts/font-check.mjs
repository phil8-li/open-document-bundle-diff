#!/usr/bin/env node
// Checks that an equal page key means an equal picture. It changes fonts, encodings, widths and strings at random, and
// draws every page that kept its key before and after the change: with PDF.js in Chrome, and with Quartz on macOS.
// Checkout tooling, not packed. Playwright and pdfjs-dist are not dependencies: name a folder that has them.
// Usage: node scripts/font-check.mjs --tools <folder> [--count 400] [--seed 1] [--only name] [--quartz] [--out file.json] [--save folder]
// --only uses the mutations whose name holds this text, such as "way to a glyph". With --out, the results so far are saved after every 25 mutations.
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { extractPdf } from '../src/adapters.js'
import { glyphName } from '../src/adapters/pdf-fonts.js'
import { addDrawing, box, cffPage, charstring, copyOf, editOutlines, editTables, find, findAll, isComposite, keepPages, pageNumbers, putTogether, renumber, seeded, simplePages, takeApart, target } from '../test/font-files.js'

const args = process.argv.slice(2)
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const tools = flag('--tools')
if (!tools) {
  console.error('usage: node scripts/font-check.mjs --tools <folder with playwright and pdfjs-dist> [--count 400] [--seed 1] [--only name] [--quartz] [--out file.json] [--save folder]')
  process.exit(2)
}
const need = createRequire(path.join(path.resolve(tools), 'package.json'))
const [count, seed] = [Number(flag('--count', 400)), Number(flag('--seed', 1))]
const SCALES = [1, 3]

const pages = (name, wanted) => keepPages(takeApart(readFileSync(new URL(`../fixtures/subsets/files/${name}.pdf`, import.meta.url))), wanted)
const chrome = () => pages('chrome-report-2', [0, 1, 131])
const bases = {
  'Chrome TrueType': chrome(), 'Quartz TrueType': pages('quartz-report-2', [0, 1, 131]), 'pdfkit TrueType': pages('pdfkit-report-2', [3, 4, 5]),
  'pdfkit CFF': pages('pdfkit-chinese-2', [20, 21, 22]), 'Chrome Type 3': pages('chrome-chinese-2', [20, 21, 22]),
  'CFF with subroutines': cffPage({}, { extra: [[9, charstring(20, 0, 'rmoveto', -107, 'callsubr', 'endchar')], [11, charstring(...box.slice(0, -1), 'endchar')]] }),
  ...Object.fromEntries(['form', 'pattern', 'mask', 'glyph', 'annotation'].map((at) => [`text in: ${at}`, addDrawing(chrome(), { at })])),
}

/**
 * Settings for `simplePages`: eight characters, and at random which maps, names, encoding and flags the font has, and
 * which of these lead to the right glyph, to another one or to none.
 */
function waysToGlyphs(random) {
  const [encoding, label] = pick([['/WinAnsiEncoding', 'windows-1252'], ['/WinAnsiEncoding', 'windows-1252'], ['/MacRomanEncoding', 'macintosh'], ['', 'macintosh']], random)
  const [own, mac] = [label, 'macintosh'].map((name) => [...new TextDecoder(name).decode(Uint8Array.from({ length: 256 }, (_, code) => code))])
  const codes = [65, 66, 67, 0x80, 0x8a, 0xa5, 0xa6, 0xf6]
  const maps = {}
  for (const kind of pick([['1 0'], ['1 0'], ['1 0'], ['3 0'], ['3 0'], ['3 1'], ['1 0', '3 0'], ['1 0', '3 1'], ['3 0', '3 1']], random)) {
    maps[kind] = random() < 0.5 ? { 0: 9 } : {}
    codes.forEach((code, i) => {
      const places = { '1 0': [mac.indexOf(own[code]), code], '3 0': [0xf000 + code, code], '3 1': [own[code].codePointAt(0), code] }[kind].filter((place) => place >= 0)
      for (const place of places) if (random() < 0.85) maps[kind][place] ??= random() < 0.9 ? i + 1 : 1 + Math.floor(random() * 9)
    })
  }
  const names = random() < 0.25 ? null : ['.notdef', ...codes.map((code) => (random() < 0.9 ? glyphName(own[code], mac.indexOf(own[code])) : 'none')), 'other']
  return { maps, names, encoding, flags: encoding === '' ? 4 : pick([4, 32, 32, 32, 0, 36], random), count: 10, boxes: random() < 0.5 ? { 0: [700, 90] } : {}, texts: codes.map((code) => `<${code.toString(16)}>`), codes: codes.flatMap((code) => [code, 0xf000 + code, own[code].codePointAt(0), mac.indexOf(own[code])]).filter((code) => code >= 0) }
}

// Each mutation changes a file in place, and gives false when the file has nothing of its kind.
const pick = (list, random) => list[Math.floor(random() * list.length)]
const byte = (data, random, from = 0, to = data.length) => {
  if (to <= from) return false
  data[from + Math.floor(random() * (to - from))] = random() < 0.5 ? Math.floor(random() * 256) : data[from + Math.floor(random() * (to - from))] ^ (1 << Math.floor(random() * 8))
}
/** Give one match of a pattern another text. */
const inText = (text, pattern, random, change) => {
  const found = [...text.matchAll(pattern)]
  if (found.length === 0) return text
  const match = pick(found, random)
  return text.slice(0, match.index) + change(match[0]) + text.slice(match.index + match[0].length)
}
const inDict = (object, pattern, random, change) => {
  if (!object) return false
  const next = inText(object.dict, pattern, random, change)
  if (next === object.dict) return false
  object.dict = next
}
const inData = (object, pattern, random, change) => {
  if (!object) return false
  object.data = Buffer.from(inText(object.data.toString('latin1'), pattern, random, change), 'latin1')
}
const fonts = (f) => findAll(f, /\/Type ?\/Font[\s/]/)
const program = (f, key, random) => {
  const owners = findAll(f, new RegExp(`/${key} `))
  return owners.length === 0 ? null : target(f, pick(owners, random).dict, key)
}
const table = (tag) => (f, random) => {
  const stream = program(f, 'FontFile2', random)
  if (!stream) return false
  let result
  editTables(stream, (tables) => { result = tables.has(tag) ? byte(tables.get(tag), random) : false })
  return result
}
const outlines = (change) => (f, random) => {
  const stream = program(f, 'FontFile2', random)
  if (!stream) return false
  editOutlines(stream, (list, tables) => change(list, random, tables))
}
const contents = (f, random) => target(f, f.objects.get(pick(pageNumbers(f), random)).dict, 'Contents')
const procedure = (f, random) => {
  const font = pick(findAll(f, /\/CharProcs/), random)
  return font && f.objects.get(Number(pick([.../\/CharProcs ?<<([^>]*)>>/.exec(font.dict)[1].matchAll(/ (\d+) 0 R/g)], random)[1]))
}
const digit = (random) => (text) => `${Number(text) + pick([-100, -10, -1, 1, 10, 100], random)}`
const hex = (random) => (text) => {
  const at = Math.floor(random() * text.length)
  return text.slice(0, at) + Math.floor(random() * 16).toString(16) + text.slice(at + 1)
}
const mutations = {
  'glyf byte': table('glyf'), 'hmtx byte': table('hmtx'), 'loca byte': table('loca'), 'head byte': table('head'), 'hhea byte': table('hhea'),
  'maxp byte': table('maxp'), 'cmap byte': table('cmap'), 'fpgm byte': table('fpgm'), 'prep byte': table('prep'), 'cvt byte': table('cvt '),
  'OS/2 byte': table('OS/2'), 'post byte': table('post'), 'name byte': table('name'),
  'outline byte': outlines((list, random) => byte(pick(list.filter((o) => o.length > 0), random), random, 10)),
  'outlines swapped': outlines((list, random) => { const [a, b] = [0, 0].map(() => Math.floor(random() * list.length)); [list[a], list[b]] = [list[b], list[a]] }),
  'outline emptied': outlines((list, random) => { list[Math.floor(random() * list.length)] = Buffer.alloc(0) }),
  'component byte': outlines((list, random) => { const parts = list.filter(isComposite); if (parts.length > 0) byte(pick(parts, random), random, 10, 22) }),
  'glyph added': outlines((list, random, tables) => {
    list.push(Buffer.from(pick(list.filter((o) => o.length > 0 && !isComposite(o)), random)))
    const full = tables.get('hhea').readUInt16BE(34)
    if (full !== list.length - 1) return
    tables.get('maxp').writeUInt16BE(list.length, 4)
    tables.set('hmtx', Buffer.concat([tables.get('hmtx'), Buffer.from([2, 0, 0, 0])]))
    tables.get('hhea').writeUInt16BE(full + 1, 34)
  }),
  'table removed': (f, random) => {
    const stream = program(f, 'FontFile2', random)
    if (!stream) return false
    editTables(stream, (tables) => { tables.delete(pick([...tables.keys()], random)) })
  },
  'one way to a glyph': (f, random) => {
    if (!f.settings) return false
    const { maps, names, boxes, codes } = f.settings = structuredClone(f.settings)
    const map = maps[pick(Object.keys(maps), random)]
    const some = () => Math.floor(random() * 10)
    const kind = Math.floor(random() * 7)
    if (kind === 0) map[pick(Object.keys(map), random)] = 1 + Math.floor(random() * 9)
    else if (kind === 1 && Object.keys(map).length > 1) delete map[pick(Object.keys(map), random)]
    else if (kind === 2) map[pick(codes, random)] = 1 + Math.floor(random() * 9)
    else if (kind === 3) boxes[0] = [500 + some(), 300 + some()]
    else if (kind === 4 || names === null) boxes[some()] = [500 + some(), 300 + some()]
    else if (kind === 5) names[some()] = random() < 0.3 ? 'none' : names[some()]
    else {
      const [a, b] = [some(), some()]
      ;[names[a], names[b]] = [names[b], names[a]]
    }
    f.objects.set(7, simplePages(f.settings).objects.get(7))
  },
  'font cut': (f, random) => {
    const stream = program(f, pick(['FontFile2', 'FontFile3'], random), random)
    if (!stream) return false
    stream.data = stream.data.subarray(0, Math.floor(stream.data.length * random()))
  },
  'CFF byte': (f, random) => { const stream = program(f, 'FontFile3', random); return stream ? byte(stream.data, random) : false },
  'CFF byte in the first 300': (f, random) => { const stream = program(f, 'FontFile3', random); return stream ? byte(stream.data, random, 0, Math.min(300, stream.data.length)) : false },
  'Type 3 number': (f, random) => inData(procedure(f, random), /(?<= |^)-?\d+(?= )/g, random, digit(random)),
  'Type 3 operator': (f, random) => inData(procedure(f, random), /(?<= )(?:l|c|h|f|m)(?=\s)/g, random, () => pick(['l', 'h', 'f', 'S', 'n'], random)),
  'Type 3 names': (f, random) => { const names = /\/g[0-9A-F]+(?= )/g; return inDict(find(f, /\/Type ?\/Font[\s/]/) && pick(findAll(f, /\/CharProcs/), random), names, random, () => pick(['/g0', '/g1', '/none'], random)) },
  'Type 3 numbers of the font': (f, random) => inDict(pick(findAll(f, /\/CharProcs/), random), /(?<=\/(?:FontBBox|FontMatrix|Widths) ?\[[^\]]*)-?\d+(?=[ \]])/g, random, digit(random)),
  width: (f, random) => inDict(pick(findAll(f, /\/(?:W|Widths) ?\[/), random), /(?<=\/(?:W|Widths) ?\[[^/]*)\d+(?=[ \]])/g, random, digit(random)),
  'usual width': (f, random) => inDict(pick(findAll(f, /\/W \[/), random), /(?:\/DW \d+)?\s*>>$/g, random, () => ` /DW ${Math.floor(random() * 1200)} >>`),
  'number of the font': (f, random) => inDict(pick(fonts(f), random), /(?<=\/(?:FirstChar|LastChar|Supplement) )\d+/g, random, digit(random)),
  // The first and the last code, and how many widths there are. Quartz refuses some of these tables.
  'table of widths': (f, random) => inDict(pick(findAll(f, /\/LastChar/), random), pick([/\/(?:FirstChar|LastChar) \d+/g, /\/LastChar \d+/g, /(?<=\/Widths ?\[)/g], random), random, (text) => {
    if (text === '') return pick(['500 ', '/Bad ', '0 0 '], random)
    const [key, number] = text.split(' ')
    return pick(['', `${key} /Bad`, `${key} ${number}.0`, `${key} ${number}.5`, `${key} -1`, `${key} 0`, `${key} 255`, `${key} 256`, `${key} 999`], random)
  }),
  'decimal point': (f, random) => inDict(pick(findAll(f, /\/(?:Font|FontDescriptor|FontName|CharProcs|W|Widths|XObject)\b/), random), /(?<=[ [])\d+(?=[ \]/>])(?! \d+ R)(?! R)/g, random, (text) => `${text}.0`),
  'number of the descriptor': (f, random) => inDict(pick(findAll(f, /\/FontDescriptor[\s/][^]*\/FontName/), random), /(?<=[ [])-?\d+(?=[ \]>\s])(?! \d+ R)(?! R)/g, random, digit(random)),
  'text map': (f, random) => { const owner = pick(findAll(f, /\/ToUnicode \d/), random); return owner ? inData(target(f, owner.dict, 'ToUnicode'), /(?<=<)[0-9A-Fa-f]+(?=>)/g, random, hex(random)) : false },
  'no text map': (f, random) => inDict(pick(findAll(f, /\/ToUnicode \d/), random), /\/ToUnicode \d+ 0 R/g, random, () => ''),
  'font name': (f, random) => inDict(pick(findAll(f, /\+/), random), /[A-Z]{6}\+\w/g, random, (text) => (random() < 0.5 ? `QWERTY+${text[7]}` : `${text}x`)),
  'names of all fonts': (f) => { for (const object of f.objects.values()) object.dict = object.dict.replace(/[A-Z]{6}\+/g, 'QWERTY+') },
  encoding: (f, random) => inDict(pick(fonts(f), random), /\/Encoding ?\/[\w-]+|(?<=\/Type0)|(?<=\/TrueType)/g, random, () => ` /Encoding ${pick(['/Identity-H', '/Identity-V', '/WinAnsiEncoding', '/MacRomanEncoding', '<< /Differences [65 /B /A] >>'], random)}`),
  'glyph map': (f, random) => {
    const font = findAll(f, /\/CIDToGIDMap/)[0]
    if (!font) return false
    const map = Buffer.alloc(1024)
    for (let cid = 0; cid < 512; cid += 1) map.writeUInt16BE(cid, 2 * cid)
    if (random() < 0.6) map.writeUInt16BE(Math.floor(random() * 90), 2 * Math.floor(random() * 90))
    f.objects.set(9100, { dict: '<< >>', data: map })
    return inDict(font, /\/CIDToGIDMap ?\/Identity/g, random, () => '/CIDToGIDMap 9100 0 R')
  },
  'no font program': (f, random) => inDict(pick(findAll(f, /\/FontFile/), random), /\/FontFile\d \d+ 0 R/g, random, () => ''),
  'string code': (f, random) => inData(contents(f, random), /(?<=<)[0-9A-Fa-f]{4,}(?=>)/g, random, hex(random)),
  'text setting': (f, random) => inData(contents(f, random), /BT/g, random, () => `BT ${pick(['5 Tw', '1 Tc', '80 Tz', '1 Tr', '3 Ts', '12 TL'], random)}`),
  'resource name': (f) => {
    for (const number of pageNumbers(f)) {
      const page = f.objects.get(number)
      const [name] = /\/(?:F|TT)\d+/.exec(page.dict) ?? []
      if (!name || page.done) return false
      page.dict = page.dict.replaceAll(`${name} `, '/Renamed ')
      const stream = target(f, page.dict, 'Contents')
      stream.data = Buffer.from(stream.data.toString('latin1').replaceAll(`${name} `, '/Renamed '), 'latin1')
    }
  },
  'glyphs renumbered': (f) => {
    if (!findAll(f, /\/CIDToGIDMap ?\/Identity/)[0] || pageNumbers(f).length !== 1 || !findAll(f, /AAAAAA\+SubsetFixtureTTF/)[0] || f.objects.has(9000)) return false
    renumber(f)
  },
}
bases['one Chrome page'] = pages('chrome-report-2', [131])
const ways = seeded(seed + 1000)
for (let i = 1; i <= 60; i += 1) {
  const settings = waysToGlyphs(ways)
  bases[`codes of one byte ${i}`] = { ...simplePages(settings), settings }
}

const read = (bytes) => {
  const { pageSet, fontKeys } = extractPdf(bytes, { scope: 's', bundle: 'b', version: '1', fontKeys: 'glyphs' })
  return { keys: pageSet.pages.map((page) => page.content), fontKeys }
}
const random = seeded(seed)
const names = Object.keys(mutations).filter((name) => name.includes(flag('--only', '')))
const before = Object.fromEntries(Object.entries(bases).map(([name, f]) => {
  const bytes = putTogether(copyOf(f))
  return [name, { bytes, ...read(bytes) }]
}))
const cases = []
const kindsOfBase = Object.values(Object.groupBy(Object.keys(bases), (name) => name.replace(/ \d+$/, '')))
for (let i = 0; cases.length < count; i += 1) {
  const name = pick(pick(kindsOfBase, random), random)
  const f = copyOf(bases[name])
  // Every kind of mutation comes up, and a third of the files get a second one.
  const kinds = [names[i % names.length], ...(random() < 0.33 ? [pick(names, random)] : [])]
  try {
    if (kinds.map((kind) => mutations[kind](f, random)).some((result) => result === false)) continue
  } catch (error) {
    // The first mutation can take away what the second one looks for.
    if (kinds.length === 1) throw new Error(`${kinds[0]} in ${name}: ${error.message}`, { cause: f.objects })
    continue
  }
  const bytes = putTogether(f)
  if (bytes.equals(before[name].bytes)) continue
  cases.push({ base: name, kinds, bytes, ...read(bytes) })
}

const pdfjs = path.dirname(need.resolve('pdfjs-dist/package.json'))
const server = createServer((request, response) => {
  const file = { '/pdf.mjs': 'build/pdf.min.mjs', '/worker.mjs': 'build/pdf.worker.min.mjs' }[request.url]
  response.setHeader('content-type', file ? 'text/javascript' : 'text/html')
  response.end(file ? readFileSync(path.join(pdfjs, file)) : '<!doctype html><title>Font check</title>')
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await need('playwright').chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
await page.goto(`http://127.0.0.1:${server.address().port}/`)
await page.evaluate(async (scales) => {
  const pdfjs = await import('/pdf.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc = '/worker.mjs'
  const worker = new pdfjs.PDFWorker()
  const draw = async (base64, index) => {
    const task = pdfjs.getDocument({ data: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)), worker, verbosity: 0 })
    try {
      const sheet = await (await task.promise).getPage(index + 1)
      const images = []
      for (const scale of scales) {
        const viewport = sheet.getViewport({ scale })
        const canvas = Object.assign(document.createElement('canvas'), { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) })
        await sheet.render({ canvas, viewport }).promise
        images.push(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data)
      }
      return { images, text: (await sheet.getTextContent()).items.map((item) => item.str).join('') }
    } catch (error) {
      return { error: String(error), images: [], text: '' }
    } finally {
      await task.destroy()
    }
  }
  const known = new Map()
  window.compare = async (name, a, b, index) => {
    const base = `${name} ${index}`
    if (!known.has(base)) known.set(base, await draw(a, index))
    const [left, right] = [known.get(base), await draw(b, index)]
    const pixels = scales.map((_, i) => {
      const [x, y] = [left.images[i], right.images[i]]
      if (!x || !y) return x === y ? 0 : -1
      let different = 0
      for (let at = 0; at < x.length; at += 4) different += x[at] !== y[at] || x[at + 1] !== y[at + 1] || x[at + 2] !== y[at + 2]
      return different
    })
    return { pixels, isText: left.text === right.text, error: left.error ?? right.error ?? null, ink: left.images[0]?.some((value, at) => at % 4 !== 3 && value !== 255) ?? false }
  }
}, SCALES)

const report = {
  date: new Date().toISOString(), seed, mutations: cases.length, browser: browser.version(), pdfjs: need('pdfjs-dist/package.json').version, scales: SCALES,
  pairs: 0, equalKeys: 0, otherKeys: 0, defects: [], textDefects: [], errors: [],
  // How well the check sees: pages with another key whose picture changed, and those that kept their picture.
  otherKeysOtherPicture: 0, otherKeysSamePicture: 0, blank: 0, byBase: {}, byKind: {}, quartz: null,
}
const save = flag('--save')
const equal = []
const encoded = new Map(Object.entries(before).map(([name, { bytes }]) => [name, bytes.toString('base64')]))
for (const [i, entry] of cases.entries()) {
  if (i % 25 === 0 && flag('--out')) writeFileSync(flag('--out'), `${JSON.stringify({ ...report, unfinished: i }, null, 2)}\n`)
  for (const [index, key] of before[entry.base].keys.entries()) {
    const isEqual = entry.keys[index] === key
    const result = await page.evaluate(([name, a, b, at]) => window.compare(name, a, b, at), [entry.base, encoded.get(entry.base), entry.bytes.toString('base64'), index])
    const label = { case: i, base: entry.base, kinds: entry.kinds, page: index, pixels: result.pixels }
    const isSame = result.pixels.every((value) => value === 0)
    report.pairs += 1
    report[isEqual ? 'equalKeys' : 'otherKeys'] += 1
    if (!result.ink) report.blank += 1
    if (result.error) report.errors.push({ ...label, isEqual, error: result.error })
    const rows = [[report.byBase, entry.base], ...entry.kinds.map((kind) => [report.byKind, kind])].map(([group, name]) => (group[name] ??= { equalKeys: 0, otherKeys: 0, otherPicture: 0 }))
    for (const row of rows) {
      row[isEqual ? 'equalKeys' : 'otherKeys'] += 1
      row.otherPicture += !isSame
    }
    if (isEqual) {
      equal.push({ i, index, entry })
      if (!isSame) report.defects.push(label)
      if (!result.isText) report.textDefects.push(label)
      if (save && (!isSame || !result.isText)) {
        mkdirSync(save, { recursive: true })
        writeFileSync(path.join(save, `${seed}-${i}-before.pdf`), before[entry.base].bytes)
        writeFileSync(path.join(save, `${seed}-${i}-after.pdf`), entry.bytes)
      }
    } else report[isSame ? 'otherKeysSamePicture' : 'otherKeysOtherPicture'] += 1
  }
}
await browser.close()
server.close()

if (args.includes('--quartz')) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'font-check-'))
  try {
    for (const [name, { bytes }] of Object.entries(before)) writeFileSync(path.join(folder, `${Object.keys(before).indexOf(name)}-base.pdf`), bytes)
    for (const { i, entry } of equal) writeFileSync(path.join(folder, `${i}.pdf`), entry.bytes)
    writeFileSync(path.join(folder, 'pairs.json'), JSON.stringify(equal.map(({ i, index, entry }) => [`${folder}/${Object.keys(before).indexOf(entry.base)}-base.pdf`, `${folder}/${i}.pdf`, index + 1])))
    writeFileSync(path.join(folder, 'draw.js'), QUARTZ())
    const all = JSON.parse(readFileSync(path.join(folder, 'pairs.json')))
    const draw = (pairs) => {
      writeFileSync(path.join(folder, 'some.json'), JSON.stringify(pairs))
      return JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', path.join(folder, 'draw.js'), path.join(folder, 'some.json')], { encoding: 'utf8', maxBuffer: 2 ** 26, stdio: ['ignore', 'pipe', 'ignore'] }))
    }
    const results = []
    for (let at = 0; at < all.length; at += 40) results.push(...draw(all.slice(at, at + 40)))
    // Quartz loads each new font through a system service, which fails now and then on a busy machine. A font that it
    // refuses never draws the same picture, so a pair that differs is drawn again, up to 12 times over a minute.
    let unstable = 0
    for (const [k, [same]] of results.entries()) {
      if (!same && save) {
        mkdirSync(save, { recursive: true })
        writeFileSync(path.join(save, `${seed}-${equal[k].i}-before.pdf`), before[equal[k].entry.base].bytes)
        writeFileSync(path.join(save, `${seed}-${equal[k].i}-after.pdf`), equal[k].entry.bytes)
      }
      if (!same) console.error(`Quartz draws case ${equal[k].i} (${equal[k].entry.kinds}) on ${equal[k].entry.base} in another way. Drawing it again.`)
      for (let tries = 0; !same && tries < 12 && !results[k][0]; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000))
        if (draw([all[k]])[0][0]) {
          unstable += 1
          results[k][0] = true
        }
      }
    }
    report.quartz = { pairs: results.length, unstable, blank: results.filter(([, ink]) => !ink).length, defects: results.flatMap(([same], k) => (same ? [] : [{ case: equal[k].i, base: equal[k].entry.base, kinds: equal[k].entry.kinds, page: equal[k].index }])) }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** Draws both pages of each pair at two sizes, and says whether the bytes of the pictures are the same. */
function QUARTZ() {
  return `
ObjC.import('CoreGraphics'); ObjC.import('Foundation'); ObjC.import('AppKit')
const open = {}
function draw(file, number, scale) {
  const name = file + ' ' + number + ' ' + scale
  if (open[name]) return open[name]
  const page = $.CGPDFDocumentGetPage($.CGPDFDocumentCreateWithURL($.NSURL.fileURLWithPath(file)), number)
  const box = $.CGPDFPageGetBoxRect(page, 0)
  const [width, height] = [Math.ceil(box.size.width * scale), Math.ceil(box.size.height * scale)]
  const data = $.NSMutableData.dataWithLength(width * height * 4)
  const context = $.CGBitmapContextCreate(data.mutableBytes, width, height, 8, width * 4, $.CGColorSpaceCreateDeviceRGB(), 1)
  $.CGContextScaleCTM(context, scale, scale)
  $.CGContextDrawPDFPage(context, page)
  $.CGContextFlush(context)
  const result = { data, blank: data.isEqualToData($.NSMutableData.dataWithLength(width * height * 4)) }
  if (file.endsWith('-base.pdf')) open[name] = result
  return result
}
function run([list]) {
  const pairs = JSON.parse($.NSString.stringWithContentsOfFileEncodingError(list, $.NSUTF8StringEncoding, $()).js)
  return JSON.stringify(pairs.map(([a, b, number]) => {
    const both = ${JSON.stringify(SCALES)}.map((scale) => [draw(a, number, scale), draw(b, number, scale)])
    return [both.every(([x, y]) => x.data.isEqualToData(y.data)), !both[0][0].blank]
  }))
}`
}

if (flag('--out')) writeFileSync(flag('--out'), `${JSON.stringify(report, null, 2)}\n`)
const { defects, textDefects, errors, byBase, byKind, quartz, ...totals } = report
console.log(JSON.stringify({ ...totals, defects: defects.length, textDefects: textDefects.length, errors: errors.length, quartz: quartz && { ...quartz, defects: quartz.defects.length } }, null, 2))
for (const defect of [...defects, ...textDefects, ...(quartz?.defects ?? [])].slice(0, 20)) console.log('DEFECT', JSON.stringify(defect))
if (defects.length + textDefects.length + (quartz?.defects.length ?? 0) > 0) process.exitCode = 1
