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

export const copyOf = ({ objects, root }) => ({ root, objects: new Map([...objects].map(([number, { dict, data }]) => [number, { dict, data: data && Buffer.from(data) }])) })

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

export function writeTables(tables) {
  const count = tables.size
  const power = Math.floor(Math.log2(count))
  const head = Buffer.alloc(12 + 16 * count)
  head.writeUInt32BE(0x00010000, 0)
  ;[count, 16 * 2 ** power, power, 16 * (count - 2 ** power)].forEach((value, i) => head.writeUInt16BE(value, 4 + 2 * i))
  const parts = [head]
  let at = head.length
  ;[...tables].sort(([a], [b]) => (a < b ? -1 : 1)).forEach(([tag, table], i) => {
    const padded = Buffer.concat([table, Buffer.alloc((4 - (table.length % 4)) % 4)])
    let sum = 0
    for (let k = 0; k < padded.length; k += 4) sum = (sum + padded.readUInt32BE(k)) >>> 0
    head.write(tag, 12 + 16 * i, 'latin1')
    ;[sum, at, table.length].forEach((value, k) => head.writeUInt32BE(value, 16 + 16 * i + 4 * k))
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
  const tables = readTables(stream.data)
  change(tables)
  stream.data = writeTables(tables)
}

const number = (value) => {
  if (value >= -107 && value <= 107) return [value + 139]
  return [28, (value >> 8) & 255, value & 255]
}
const wide = (value) => [29, (value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
const index = (entries) => {
  if (entries.length === 0) return Buffer.from([0, 0])
  const head = Buffer.alloc(3 + 2 * (entries.length + 1))
  head.writeUInt16BE(entries.length, 0)
  head[2] = 2
  entries.reduce((at, entry, i) => {
    head.writeUInt16BE(at + entry.length, 5 + 2 * i)
    return at + entry.length
  }, head.writeUInt16BE(1, 3) && 1)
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
  const select = Buffer.from([3, 0, 1, 0, 0, 0, 0, glyphs.length + 1])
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
