import assert from 'node:assert/strict'
import { deflateSync, inflateSync } from 'node:zlib'

// Takes a small PDF apart, so that a test can change one thing in a font and put the file together again.

/** Numbers between 0 and 1 from a seed (mulberry32). */
export function seeded(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

/** Objects by number: `dict` is the text of the object, and `data` its decoded stream or null. Needs a file without object streams. */
export function takeApart(bytes) {
  const source = Buffer.from(bytes).toString('latin1')
  const objects = new Map()
  const start = /(\d+) 0 obj\s*/g
  for (let match = start.exec(source); match; match = start.exec(source)) {
    const end = source.indexOf('endobj', start.lastIndex)
    const stream = /stream\r?\n/g
    stream.lastIndex = start.lastIndex
    const begin = stream.exec(source)
    if (!begin || begin.index > end) {
      objects.set(Number(match[1]), { dict: source.slice(start.lastIndex, end).trim(), data: null })
      start.lastIndex = end
      continue
    }
    const dict = source.slice(start.lastIndex, begin.index)
    const length = Number(/\/Length (\d+)(?! \d+ R)/.exec(dict)?.[1] ?? new RegExp(`(?:^|\\s)${/\/Length (\d+) 0 R/.exec(dict)?.[1]} 0 obj\\s*(\\d+)`).exec(source)[1])
    const raw = Buffer.from(bytes).subarray(stream.lastIndex, stream.lastIndex + length)
    objects.set(Number(match[1]), {
      dict: dict.replace(/\/Length \d+(?: 0 R)?/, '').replace(/\/Filter ?\/FlateDecode/, '').trim(),
      data: dict.includes('/FlateDecode') ? inflateSync(raw) : Buffer.from(raw),
    })
    start.lastIndex = stream.lastIndex + length
  }
  const root = Number([...source.matchAll(/\/Root (\d+) 0 R/g)].at(-1)[1])
  return { objects, root }
}

export const copyOf = ({ objects, ...rest }) => ({ ...rest, objects: new Map([...objects].map(([number, { dict, data }]) => [number, { dict, data: data && Buffer.from(data) }])) })

/** A whole file with a cross-reference table. */
export function putTogether({ objects, root }) {
  const out = [Buffer.from('%PDF-1.7\n')]
  const places = new Map()
  let at = out[0].length
  const put = (text) => {
    const bytes = Buffer.isBuffer(text) ? text : Buffer.from(text, 'latin1')
    out.push(bytes)
    at += bytes.length
  }
  for (const [number, { dict, data }] of objects) {
    places.set(number, at)
    if (data === null) put(`${number} 0 obj\n${dict}\nendobj\n`)
    else {
      const packed = deflateSync(data)
      put(`${number} 0 obj\n${dict.replace(/>>$/, ` /Length ${packed.length} /Filter /FlateDecode >>`)}\nstream\n`)
      put(packed)
      put('\nendstream\nendobj\n')
    }
  }
  const size = Math.max(...objects.keys()) + 1
  const table = at
  const rows = Array.from({ length: size }, (_, i) => (places.has(i) ? `${`${places.get(i)}`.padStart(10, '0')} 00000 n \n` : `0000000000 ${i === 0 ? '65535' : '00001'} f \n`))
  put(`xref\n0 ${size}\n${rows.join('')}trailer\n<< /Size ${size} /Root ${root} 0 R >>\nstartxref\n${table}\n%%EOF\n`)
  return Buffer.concat(out)
}

/** Keep some pages of a file, by index. The others stay in it without a way to reach them. */
export function keepPages(file, wanted) {
  const pages = pageNumbers(file)
  const kept = wanted.map((i) => pages[i])
  const top = Number(/\/Pages (\d+) 0 R/.exec(file.objects.get(file.root).dict)[1])
  const reached = file.objects.get(top)
  reached.dict = reached.dict.replace(/\/Kids ?\[[^\]]*\]/, `/Kids [${kept.map((number) => `${number} 0 R`).join(' ')}]`).replace(/\/Count \d+/, `/Count ${kept.length}`)
  for (const number of kept) file.objects.get(number).dict = file.objects.get(number).dict.replace(/\/Parent \d+ 0 R/, `/Parent ${top} 0 R`)
  for (const number of pages) if (!kept.includes(number)) file.objects.delete(number)
  return file
}

export function pageNumbers({ objects, root }) {
  const visit = (number) => {
    const kids = /\/Kids ?\[([^\]]*)\]/.exec(objects.get(number).dict)
    return kids ? [...kids[1].matchAll(/(\d+) 0 R/g)].flatMap(([, kid]) => visit(Number(kid))) : [number]
  }
  return visit(Number(/\/Pages (\d+) 0 R/.exec(objects.get(root).dict)[1]))
}

/** The first object whose text matches. */
export function find({ objects }, pattern) {
  for (const object of objects.values()) if (pattern.test(object.dict)) return object
  throw new Error(`no object for ${pattern}`)
}

export const findAll = ({ objects }, pattern) => [...objects.values()].filter(({ dict }) => pattern.test(dict))
export const target = ({ objects }, dict, key) => objects.get(Number(new RegExp(`/${key} (\\d+) 0 R`).exec(dict)[1]))

/** The tables of a TrueType font program, by tag. */
export function readTables(data) {
  return new Map(Array.from({ length: data.readUInt16BE(4) }, (_, i) => {
    const at = 12 + 16 * i
    return [data.toString('latin1', at, at + 4), Buffer.from(data.subarray(data.readUInt32BE(at + 8), data.readUInt32BE(at + 8) + data.readUInt32BE(at + 12)))]
  }))
}

export function writeTables(tables, version = 0x00010000, areSumsRight = true) {
  const count = tables.size
  const power = Math.floor(Math.log2(count))
  const head = Buffer.alloc(12 + 16 * count)
  head.writeUInt32BE(version, 0)
  ;[count, 16 * 2 ** power, power, 16 * (count - 2 ** power)].forEach((value, i) => head.writeUInt16BE(value, 4 + 2 * i))
  const parts = [head]
  let at = head.length
  ;[...tables].sort(([a], [b]) => (a < b ? -1 : 1)).forEach(([tag, table], i) => {
    const padded = Buffer.concat([table, Buffer.alloc((4 - (table.length % 4)) % 4)])
    let sum = 0
    for (let k = 0; k < padded.length; k += 4) if (tag !== 'head' || k !== 8) sum = (sum + padded.readUInt32BE(k)) >>> 0
    head.write(tag, 12 + 16 * i, 'latin1')
    ;[areSumsRight ? sum : 0, at, table.length].forEach((value, k) => head.writeUInt32BE(value, 16 + 16 * i + 4 * k))
    parts.push(padded)
    at += padded.length
  })
  return Buffer.concat(parts)
}

/** The outlines of a font, by glyph number, and a way to store them again. */
export function readOutlines(tables) {
  const long = tables.get('head').readUInt16BE(50) === 1
  const loca = tables.get('loca')
  const starts = Array.from({ length: loca.length / (long ? 4 : 2) }, (_, i) => (long ? loca.readUInt32BE(4 * i) : 2 * loca.readUInt16BE(2 * i)))
  return starts.slice(0, -1).map((start, i) => Buffer.from(tables.get('glyf').subarray(start, starts[i + 1])))
}

export function writeOutlines(tables, outlines) {
  const padded = outlines.map((outline) => Buffer.concat([outline, Buffer.alloc((4 - (outline.length % 4)) % 4)]))
  const loca = Buffer.alloc(4 * (outlines.length + 1))
  padded.reduce((at, outline, i) => {
    loca.writeUInt32BE(at + outline.length, 4 * (i + 1))
    return at + outline.length
  }, 0)
  tables.get('head').writeUInt16BE(1, 50)
  tables.set('loca', loca).set('glyf', Buffer.concat(padded))
}

/** Change the tables of a font program in place. */
export function editTables(stream, change) {
  // Quartz and pdfkit write `true` as the version, and wrong checksums. Both must stay, or every change would count.
  const version = stream.data.readUInt32BE(0)
  const tables = readTables(stream.data)
  change(tables)
  stream.data = writeTables(tables, version, version === 0x00010000)
}

const number = (value) => {
  if (value >= -107 && value <= 107) return [value + 139]
  return [28, (value >> 8) & 255, value & 255]
}
const wide = (value) => [29, (value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
const index = (entries) => {
  if (entries.length === 0) return Buffer.from([0, 0])
  const head = Buffer.alloc(3 + 4 * (entries.length + 1))
  head.writeUInt16BE(entries.length, 0)
  head[2] = 4
  let at = 1
  head.writeUInt32BE(at, 3)
  entries.forEach((entry, i) => head.writeUInt32BE(at += entry.length, 7 + 4 * i))
  return Buffer.concat([head, ...entries])
}

/** One glyph: numbers, and operators by name. */
export function charstring(...parts) {
  const codes = { hstem: [1], vmoveto: [4], rlineto: [5], hlineto: [6], vlineto: [7], rrcurveto: [8], callsubr: [10], return: [11], endchar: [14], hintmask: [19], rmoveto: [21], hmoveto: [22], callgsubr: [29], flex: [12, 35] }
  return Buffer.from(parts.flatMap((part) => (typeof part === 'number' ? number(part) : codes[part])))
}

/**
 * A CFF font program for a font that chooses glyphs by CID. `glyphs` holds [CID, charstring], and glyph 0 comes first
 * without being named. `matrix` and `hint` stand for the settings that count for every glyph.
 */
export function makeCff(glyphs, { local = [], shared = [], hint = 60, nominal = 0, matrix = null } = {}) {
  const start = Buffer.from([1, 0, 4, 2])
  const names = index([Buffer.from('Made')])
  const strings = index([Buffer.from('Adobe'), Buffer.from('Identity')])
  const globals = index(shared)
  const real = (text) => [30, ...Buffer.from(`${text.replace('.', 'a')}${text.length % 2 ? 'f' : 'ff'}`, 'hex')]
  const settings = Buffer.from([...number(hint), 10, ...number(0), 20, ...number(nominal), 21, ...number(9), 19])
  // The size of the settings, which the entry of the subroutines points past.
  settings[settings.length - 2] = 139 + settings.length
  const outlines = index([charstring('endchar'), ...glyphs.map(([, code]) => code)])
  const charset = Buffer.from([0, ...glyphs.flatMap(([cid]) => [cid >> 8, cid & 255])])
  const select = Buffer.from([3, 0, 1, 0, 0, 0, (glyphs.length + 1) >> 8, (glyphs.length + 1) & 255])
  const top = (places) => Buffer.from([
    ...number(391), ...number(392), ...number(0), 12, 30, ...(matrix ? [...matrix.flatMap(real), 12, 7] : []),
    ...wide(places.charset), 15, ...wide(places.outlines), 17, ...wide(places.select), 12, 37, ...wide(places.groups), 12, 36,
  ])
  const group = (place) => index([Buffer.from([...number(settings.length), ...wide(place), 18])])
  const sizeOfTop = index([top({ charset: 0, outlines: 0, select: 0, groups: 0 })]).length
  let at = start.length + names.length + sizeOfTop + strings.length + globals.length
  const places = {}
  for (const [key, size] of [['charset', charset.length], ['select', select.length], ['outlines', outlines.length], ['groups', group(0).length], ['settings', settings.length]]) {
    places[key] = at
    at += size
  }
  return Buffer.concat([start, names, index([top(places)]), strings, globals, charset, select, outlines, group(places.settings), settings, index(local)])
}

export const replace = (object, from, to) => {
  const next = object.dict.replace(from, to)
  assert.notEqual(next, object.dict, `${from}`)
  object.dict = next
}
export const swapText = (object, from, to) => {
  const text = object.data.toString('latin1')
  const next = text.replace(from, to)
  assert.notEqual(next, text, `${from}`)
  object.data = Buffer.from(next, 'latin1')
}
export const content = (f) => target(f, f.objects.get(pageNumbers(f)[0]).dict, 'Contents')

export const isComposite = (outline) => outline.length > 0 && outline.readInt16BE(0) < 0
export const isSimple = (outline) => outline.length > 0 && outline.readInt16BE(0) > 0

/** Change the outlines of a font program in place. */
export const editOutlines = (stream, change) => editTables(stream, (tables) => {
  const list = readOutlines(tables)
  change(list, tables)
  writeOutlines(tables, list)
})

export const box = [100, 'vlineto', 100, 'hlineto', -100, 'vlineto', 'return']
const usual = { local: [charstring(...box)], shared: [charstring(0, 'hmoveto', 'return')], glyph: [50, 0, 'rmoveto', -107, 'callsubr', -107, 'callgsubr', 'endchar'], matrix: null }
/** One page with a CFF font that is made here, because no exporter in the fixtures uses subroutines. */
export const cffPage = (settings = {}, { text = '<00050007>', extra = [], hint } = {}) => {
  const { local, shared, glyph, matrix } = { ...usual, ...settings }
  return {
    root: 1,
    objects: new Map(Object.entries({
      1: { dict: '<< /Type /Catalog /Pages 2 0 R >>', data: null },
      2: { dict: '<< /Type /Pages /Count 1 /Kids [3 0 R] >>', data: null },
      3: { dict: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', data: null },
      4: { dict: '<< >>', data: Buffer.from(`BT /F1 40 Tf 20 60 Td ${text} Tj ET`) },
      5: { dict: '<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Made /Encoding /Identity-H /DescendantFonts [6 0 R] >>', data: null },
      6: { dict: '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /ABCDEF+Made /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /FontDescriptor 7 0 R >>', data: null },
      7: { dict: '<< /Type /FontDescriptor /FontName /ABCDEF+Made /Flags 4 /FontBBox [0 0 500 500] /ItalicAngle 0 /Ascent 500 /Descent 0 /CapHeight 500 /StemV 60 /FontFile3 8 0 R >>', data: null },
      8: { dict: '<< /Subtype /CIDFontType0C >>', data: makeCff([[5, charstring(...glyph)], [7, charstring(10, 'hmoveto', 90, 'hlineto', 200, 'vlineto', 'endchar')], ...extra], { local, shared, matrix, hint }) },
    }).map(([number, object]) => [Number(number), object])),
  }
}

/** A character map of format 4 with one segment for each code. `map` holds glyph numbers by code. */
function segmentMap(map) {
  const segments = [...Object.entries(map).map(([code, id]) => [Number(code), (id - code) & 0xffff]).sort(([a], [b]) => a - b), [0xffff, 1]]
  const size = segments.length
  const power = Math.floor(Math.log2(size))
  const values = [4, 16 + 8 * size, 0, 2 * size, 2 ** (power + 1), power, 2 * size - 2 ** (power + 1), ...segments.map(([code]) => code), 0, ...segments.map(([code]) => code), ...segments.map(([, delta]) => delta), ...segments.map(() => 0)]
  return Buffer.from(values.flatMap((value) => [value >> 8, value & 255]))
}

/** The `cmap` table of a font, from its maps by kind, such as `{ '3 1': { 65: 1 } }`. */
export function characterMaps(maps) {
  const tables = Object.values(maps).map(segmentMap)
  const head = Buffer.alloc(4 + 8 * tables.length)
  head.writeUInt16BE(tables.length, 2)
  Object.keys(maps).forEach((kind, i) => {
    kind.split(' ').forEach((value, k) => head.writeUInt16BE(Number(value), 4 + 8 * i + 2 * k))
    head.writeUInt32BE(head.length + tables.slice(0, i).reduce((sum, { length }) => sum + length, 0), 8 + 8 * i)
  })
  return Buffer.concat([head, ...tables])
}

/** The `post` table of a font, with one name for each glyph, or without names. */
export function glyphNames(names) {
  const head = Buffer.alloc(names === null ? 32 : 34 + 2 * names.length)
  head.writeUInt32BE(names === null ? 0x00030000 : 0x00020000, 0)
  if (names === null) return head
  head.writeUInt16BE(names.length, 32)
  names.forEach((_, i) => head.writeUInt16BE(258 + i, 34 + 2 * i))
  return Buffer.concat([head, ...names.flatMap((name) => [Buffer.from([name.length]), Buffer.from(name)])])
}

/** A box, as the outline of a glyph. */
export function boxGlyph(width, height) {
  const outline = Buffer.alloc(34)
  ;[1, 0, 0, width, height, 3, 0].forEach((value, i) => outline.writeInt16BE(value, 2 * i))
  outline.fill(1, 14, 18)
  ;[0, width, 0, -width, 0, 0, height, 0].forEach((value, i) => outline.writeInt16BE(value, 18 + 2 * i))
  return outline
}

/**
 * Pages with a TrueType font that has codes of one byte and is made here, one page for each text. Every glyph is a box
 * of its own size, and glyph 0 has none. `maps`, `names` and `encoding` are the ways from a code to a glyph.
 */
export function simplePages({ maps, names = null, encoding = '/WinAnsiEncoding', flags = 32, texts, count = 4, boxes = {}, text = null }) {
  const glyphs = Array.from({ length: count }, (_, id) => (boxes[id] ? boxGlyph(...boxes[id]) : id === 0 ? Buffer.alloc(0) : boxGlyph(100 + 37 * (id % 13), 100 + 53 * (id % 11) + id)))
  const head = Buffer.alloc(54)
  for (const [value, at] of [[0x00010000, 0], [0x5f0f3cf5, 12], [0x000b03e8, 16], [0x03e803e8, 40]]) head.writeUInt32BE(value, at)
  const hhea = Buffer.alloc(36)
  for (const [value, at] of [[1, 0], [800, 4], [-200, 6], [1000, 10], [count, 34]]) hhea.writeInt16BE(value, at)
  const maxp = Buffer.alloc(32)
  for (const [value, at] of [[1, 0], [count, 4], [4, 6], [1, 8]]) maxp.writeUInt16BE(value, at)
  const tables = new Map([
    ['head', head], ['hhea', hhea], ['maxp', maxp], ['hmtx', Buffer.concat(glyphs.map(() => Buffer.from([2, 88, 0, 0])))],
    ['cmap', characterMaps(maps)], ['post', glyphNames(names)], ['name', Buffer.from([0, 0, 0, 0, 0, 6])],
  ])
  writeOutlines(tables, glyphs)
  const object = (dict, data = null) => ({ dict, data })
  return {
    root: 1,
    objects: new Map([
      [1, object('<< /Type /Catalog /Pages 2 0 R >>')],
      [2, object(`<< /Type /Pages /Count ${texts.length} /Kids [${texts.map((_, i) => `${20 + 2 * i} 0 R`).join(' ')}] >>`)],
      [5, object(`<< /Type /Font /Subtype /TrueType /BaseFont /ABCDEF+Boxes /FirstChar 32 /LastChar 255 /Widths [${Array(224).fill(600).join(' ')}] ${encoding && `/Encoding ${encoding}`} /FontDescriptor 6 0 R ${text === null ? '' : '/ToUnicode 8 0 R'} >>`)],
      [6, object(`<< /Type /FontDescriptor /FontName /ABCDEF+Boxes /Flags ${flags} /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R >>`)],
      [7, object('<< >>', writeTables(tables))],
      ...(text === null ? [] : [[8, object('<< >>', Buffer.from(text))]]),
      ...texts.flatMap((shown, i) => [
        [20 + 2 * i, object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 90 60] /Contents ${21 + 2 * i} 0 R /Resources << /Font << /F1 5 0 R >> >> >>`)],
        [21 + 2 * i, object('<< >>', Buffer.from(`BT /F1 40 Tf 5 9 Td 3 Tw ${shown} Tj ET`))],
      ]),
    ]),
  }
}

/** Draw text in a form, a pattern, a mask, an annotation, a Type 3 glyph, or with the font of a graphics state. */
export const addDrawing = (f, { inside = 'BT /F9 20 Tf <0028> Tj ET', at = 'form', looks = '' } = {}) => {
  const [name] = /\/F\d+/.exec(f.objects.get(pageNumbers(f)[0]).dict)
  const font = new RegExp(`${name} (\\d+) 0 R`).exec(f.objects.get(pageNumbers(f)[0]).dict)[1]
  const page = f.objects.get(pageNumbers(f)[0])
  const resources = `/Resources << /Font << /F9 ${font} 0 R >> ${looks} >>`
  f.objects.set(9000, { dict: `<< /Type /XObject /Subtype /Form /BBox [0 0 90 90] ${resources} >>`, data: Buffer.from(inside) })
  f.objects.set(9001, { dict: `<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /XStep 90 /YStep 90 /BBox [0 0 90 90] ${resources} >>`, data: Buffer.from(inside) })
  f.objects.set(9002, { dict: '<< /Type /Annot /Subtype /Stamp /Rect [10 10 99 99] /AP << /N 9000 0 R >> >>', data: null })
  f.objects.set(9003, { dict: `<< /Type /ExtGState /Font [${font} 0 R 12] >>`, data: null })
  f.objects.set(9004, { dict: '<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 9000 0 R >> >>', data: null })
  f.objects.set(9005, { dict: `<< /Type /Font /Subtype /Type3 /FontMatrix [.01 0 0 .01 0 0] /FontBBox [0 0 90 90] /FirstChar 65 /LastChar 65 /Widths [90] /Encoding << /Differences [65 /a] >> /CharProcs << /a 9006 0 R >> ${resources} >>`, data: null })
  f.objects.set(9006, { dict: '<< >>', data: Buffer.from(`90 0 d0 ${inside}`) })
  if (at === 'annotation') page.dict = page.dict.replace(/\/Annots ?\[[^\]]*\]/, '').replace(/>>$/, '/Annots [9002 0 R] >>')
  replace(page, /\/Font ?<</, `/XObject << /X9 9000 0 R >> /Pattern << /P9 9001 0 R >> /Font << /T9 9005 0 R `)
  page.dict = page.dict.replace(/\/ExtGState ?<</, '/ExtGState << /G9 9003 0 R /M9 9004 0 R ')
  const added = { form: '/X9 Do', pattern: '/Pattern cs /P9 scn 0 0 99 99 re f', mask: 'q /M9 gs 0 0 99 99 re f Q', glyph: 'BT /T9 12 Tf (A) Tj ET', state: '/G9 gs BT <0028> Tj ET', 'state after a font': `${name} 12 Tf /G9 gs BT <0028> Tj ET`, annotation: '' }[at]
  const stream = content(f)
  stream.data = Buffer.concat([stream.data, Buffer.from(`\n${added}`)])
  return f
}

/** Give the glyphs 40 to 90 of a Chrome page the opposite order, in the font, in the page and in every list that names them. */
export function renumber(f) {
  const turn = (id) => (id >= 40 && id <= 90 ? 130 - id : id)
  const inHex = (text) => text.replace(/<([0-9A-F]+)>/gi, (_, hex) => `<${hex.replace(/..../g, (code) => turn(parseInt(code, 16)).toString(16).padStart(4, '0'))}>`)
  editOutlines(target(f, find(f, /\/FontFile2/).dict, 'FontFile2'), (list, tables) => {
    const old = list.slice()
    const metrics = Buffer.from(tables.get('hmtx'))
    assert.ok(tables.get('hhea').readUInt16BE(34) > 90)
    old.forEach((outline, i) => {
      list[turn(i)] = outline
      metrics.copy(tables.get('hmtx'), 4 * turn(i), 4 * i, 4 * i + 4)
    })
    for (const outline of list.filter(isComposite)) {
      let at = 10
      for (let flags = 0x20; flags & 0x20;) {
        flags = outline.readUInt16BE(at)
        outline.writeUInt16BE(turn(outline.readUInt16BE(at + 2)), at + 2)
        at += flags & 1 ? 8 : 6
      }
    }
  })
  content(f).data = Buffer.from(inHex(content(f).data.toString('latin1')).replace(/\/F4 /g, '/Other '))
  replace(f.objects.get(pageNumbers(f)[0]), '/F4 ', '/Other ')
  const widths = new Map()
  const list = find(f, /\/W \[/)
  const text = /\/W \[(.*)\]\s*\/DW/.exec(list.dict)[1]
  for (const [, first, inner, last, width] of text.matchAll(/(\d+) (?:\[([^\]]*)\]|(\d+) (\d+))/g)) {
    if (inner !== undefined) inner.split(' ').forEach((value, i) => widths.set(Number(first) + i, value))
    else for (let cid = Number(first); cid <= Number(last); cid += 1) widths.set(cid, width)
  }
  replace(list, /\/W \[.*\]\s*\/DW/, `/W [${[...widths].map(([cid, width]) => [turn(cid), width]).sort(([a], [b]) => a - b).map(([cid, width]) => `${cid} [${width}]`).join(' ')}] /DW`)
  const map = target(f, find(f, /\/ToUnicode/).dict, 'ToUnicode')
  const pairs = []
  for (const [, first, second, third] of map.data.toString('latin1').matchAll(/^<(....)> <(....+?)>(?: <(....)>)?$/gm)) {
    if (first === '0000' && second.toUpperCase() === 'FFFF') continue
    if (third === undefined) pairs.push([parseInt(first, 16), second])
    else for (let code = parseInt(first, 16); code <= parseInt(second, 16); code += 1) pairs.push([code, (parseInt(third, 16) + code - parseInt(first, 16)).toString(16).padStart(4, '0')])
  }
  const four = (value) => value.toString(16).padStart(4, '0')
  map.data = Buffer.from(`begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange ${pairs.length} beginbfchar ${pairs.map(([code, to]) => `<${four(turn(code))}> <${to}>`).join('\n')} endbfchar endcmap`)
}
