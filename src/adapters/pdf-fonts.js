import { sha256 } from './common.js'

// Reads the parts of an embedded font that decide how one character looks. Every reader here is strict: it throws on
// anything that is missing, damaged, repeated or unknown, and the caller then compares the whole font by its bytes.
// Every glyph is checked, also the ones no page draws, because one bad glyph can make a viewer refuse the whole font.

const MAX_COMPONENT_DEPTH = 8
const MAX_SUBR_DEPTH = 10
const MAX_STACK = 48
// Numbers and operators of one glyph, after its subroutines are put in their places. Large glyphs have a few thousand.
const MAX_GLYPH_PARTS = 50_000

/** Something that is not understood completely. */
export function fail() {
  throw new Error('font not readable')
}
const need = (condition) => condition || fail()
/** Up to three zeros may follow what was read. Anything else is data that is not understood. */
const checkEnd = (data, end) => need(end <= data.length && data.length - end < 4 && data.subarray(end).every((byte) => byte === 0))
export const digest = (...facts) => sha256(JSON.stringify(facts))

/** A lookup in ranges that must not overlap. `ranges` holds [first, last, value]. */
function rangeLookup(ranges) {
  ranges.sort((a, b) => a[0] - b[0])
  ranges.forEach(([first, last], i) => need(first <= last && (i === 0 || first > ranges[i - 1][1])))
  return (code) => {
    let low = 0
    for (let high = ranges.length; low < high;) {
      const middle = (low + high) >> 1
      if (ranges[middle][1] < code) low = middle + 1
      else high = middle
    }
    return low < ranges.length && ranges[low][0] <= code ? ranges[low] : null
  }
}

/** The widths of a CID font (ISO 32000-1, 9.7.4.3). `list` holds codes, widths and lists of widths, and `read` gives the number of a width. */
export function readCidWidths(list, usual, read, spend) {
  need(Number.isFinite(usual))
  const ranges = []
  spend(list.length)
  for (let at = 0; at < list.length;) {
    const [first, next, width] = list.slice(at, at + 3)
    need(Number.isSafeInteger(first))
    if (Array.isArray(next)) {
      spend(next.length)
      const widths = next.map(read)
      need(widths.every(Number.isFinite))
      if (widths.length > 0) ranges.push([first, first + widths.length - 1, widths])
      at += 2
    } else {
      need(Number.isSafeInteger(next) && Number.isFinite(read(width)))
      ranges.push([first, next, read(width)])
      at += 3
    }
  }
  const find = rangeLookup(ranges)
  return (cid) => {
    const found = find(cid)
    return found === null ? usual : Array.isArray(found[2]) ? found[2][cid - found[0]] : found[2]
  }
}

const CMAP_TOKEN = /%[^\r\n]*|\((?:[^()\\]|\\.)*\)|<<|>>|<([0-9A-Fa-f\s]*)>|\[|\]|\/?[^\s<>[\](){}/%]+|\s+/gy

/** What each code stands for, from a ToUnicode CMap whose codes have `size` bytes. */
export function readToUnicode(source, size, spend) {
  spend(source.length)
  const tokens = []
  let end = 0
  for (const match of source.matchAll(CMAP_TOKEN)) {
    end = match.index + match[0].length
    if (/^[%\s]/.test(match[0])) continue
    tokens.push(match[1] === undefined ? match[0] : { hex: match[1].replace(/\s/g, '').toLowerCase() })
  }
  need(end === source.length)
  const ranges = []
  let at = 0
  const code = () => {
    const { hex } = tokens[at++] ?? {}
    need(hex?.length === size * 2)
    return parseInt(hex, 16)
  }
  const text = (token) => (token?.hex && token.hex.length % 2 === 0 ? token.hex : fail())
  while (at < tokens.length) {
    const token = tokens[at++]
    if (token === 'begincodespacerange') {
      // Viewers don't agree on a code outside of this range, so it must hold all of them.
      need(code() === 0 && code() === 256 ** size - 1 && tokens[at] === 'endcodespacerange')
    } else if (token === 'beginbfchar') {
      while (tokens[at] !== 'endbfchar') {
        const from = code()
        ranges.push([from, from, [text(tokens[at++])]])
      }
    } else if (token === 'beginbfrange') {
      while (tokens[at] !== 'endbfrange') {
        const [first, last] = [code(), code()]
        if (tokens[at] !== '[') {
          ranges.push([first, last, text(tokens[at++])])
          continue
        }
        const list = []
        for (at += 1; tokens[at] !== ']'; at += 1) list.push(text(tokens[at]))
        need(list.length === last - first + 1)
        ranges.push([first, last, list])
        at += 1
      }
    } else {
      // Codes that come from another map, or that stand for glyphs.
      need(token !== 'usecmap' && !/^begin(?:cid|notdef)/.test(token))
    }
  }
  const find = rangeLookup(ranges)
  return (value) => {
    const found = find(value)
    if (found === null) return null
    const [first, , to] = found
    if (Array.isArray(to)) return to[value - first]
    // Only the last byte counts up. Viewers don't agree on what comes after 255.
    const last = parseInt(to.slice(-2), 16) + value - first
    return last <= 255 ? `${to.slice(0, -2)}${last.toString(16).padStart(2, '0')}` : `${to}+${value - first}`
  }
}

// What differs between two subsets of one font without a change to any glyph: checksums, counts, how places are
// stored, and which characters are there. The rest of each table counts for the whole font.
const SUBSET_FIELDS = {
  head: [[8, 12], [50, 52]], hhea: [[34, 36]], vhea: [[34, 36]], maxp: [[4, 14], [28, 32]], 'OS/2': [[2, 4], [42, 58], [64, 68]],
}
// These hold one entry for each glyph or character. What matters in them is read apart, and the rest must be whole:
// Quartz draws no text at all with a font that has a table it refuses, also when no glyph needs that table.
const GLYPH_TABLES = ['glyf', 'loca', 'hmtx', 'vmtx', 'hdmx', 'LTSH', 'cmap', 'post', 'Zapf']

// The glyph names that a font can give by number (OpenType, table `post`, version 2). After the first three they follow
// the codes of the Mac character set, without 0x7f, up to 0xff.
const MAC_NAMES = `
.notdef .null nonmarkingreturn space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft
parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon
less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright
asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde
Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla
eacute egrave ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis
otilde uacute ugrave ucircumflex udieresis dagger degree cent sterling section bullet paragraph germandbls registered
copyright trademark acute dieresis notequal AE Oslash infinity plusminus lessequal greaterequal yen mu partialdiff
summation product pi integral ordfeminine ordmasculine Omega ae oslash questiondown exclamdown logicalnot radical
florin approxequal Delta guillemotleft guillemotright ellipsis nonbreakingspace Agrave Atilde Otilde OE oe endash
emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency
guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex
Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute
Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron Lslash
lslash Scaron scaron Zcaron zcaron brokenbar Eth eth Yacute yacute Thorn thorn minus multiply onesuperior twosuperior
threesuperior onehalf onequarter threequarters franc Gbreve gbreve Idotaccent Scedilla scedilla Cacute cacute Ccaron
ccaron dcroat
`.trim().split(/\s/)
const OTHER_NAMES = new Map([...'€ŠšŽž¤¦²³¹¼½¾Ð×ÝÞðýþ'].map((char, i) => [char, 'Euro Scaron scaron Zcaron zcaron currency brokenbar twosuperior threesuperior onesuperior onequarter onehalf threequarters Eth multiply Yacute Thorn eth yacute thorn'.split(' ')[i]]))

/** The name of a character in WinAnsiEncoding or MacRomanEncoding. `mac` is its code in the Mac character set. */
export const glyphName = (char, mac) => OTHER_NAMES.get(char) ?? MAC_NAMES[mac < 0x7f ? mac - 29 : mac - 30]

/** A TrueType font program. `named` gives the glyph with a name, or 0, and is null in a font without names. `glyph` gives a digest of the outline, hints and metrics, and `cmap` the character maps. */
export function readTrueType(data, spend) {
  need([0x00010000, 0x74727565].includes(data.readUInt32BE(0)))
  const tables = new Map()
  const places = []
  const sums = []
  for (let i = 0; i < data.readUInt16BE(4); i += 1) {
    const entry = 12 + 16 * i
    const tag = data.toString('latin1', entry, entry + 4)
    const [offset, length] = [data.readUInt32BE(entry + 8), data.readUInt32BE(entry + 12)]
    need(!tables.has(tag) && offset + length <= data.length)
    tables.set(tag, data.subarray(offset, offset + length))
    places.push([offset, offset + length])
    // Quartz and pdfkit write wrong checksums, so a wrong one is allowed, but it is not the same font as with a right one.
    sums.push([tag, isSumRight(tag, tables.get(tag), data.readUInt32BE(entry + 4))])
  }
  places.sort((a, b) => a[0] - b[0])
  // Quartz leaves gaps between tables, but only with zeros in them.
  ;[...places, [data.length]].forEach(([start], i) => {
    const end = i === 0 ? 12 + 16 * tables.size : places[i - 1][1]
    need(start >= end && data.subarray(end, start).every((byte) => byte === 0))
  })
  const [head, hhea, maxp, loca, glyf, hmtx] = ['head', 'hhea', 'maxp', 'loca', 'glyf', 'hmtx'].map((tag) => tables.get(tag) ?? fail())
  need(!tables.has('CFF ') && !tables.has('CFF2'))
  need(head.length === 54 && hhea.length === 36 && maxp.length === 32 && maxp.readUInt32BE(0) === 0x00010000)
  need(head.readUInt32BE(0) === 0x00010000 && head.readUInt32BE(12) === 0x5f0f3cf5)

  const count = maxp.readUInt16BE(4)
  const long = head.readUInt16BE(50)
  need(count > 0 && count < 0xffff && long <= 1 && loca.length === (count + 1) * (long ? 4 : 2))
  spend(count)
  const starts = Array.from({ length: count + 1 }, (_, i) => (long ? loca.readUInt32BE(4 * i) : 2 * loca.readUInt16BE(2 * i)))
  starts.forEach((start, i) => need(start <= glyf.length && (i === 0 || start >= starts[i - 1])))
  need(starts[0] === 0)
  checkEnd(glyf, starts[count])
  const outline = (id) => glyf.subarray(starts[id], starts[id + 1])

  const metrics = [readMetrics(hmtx, hhea, count)]
  if (tables.has('vmtx')) metrics.push(readMetrics(tables.get('vmtx'), tables.get('vhea') ?? fail(), count))
  if (tables.has('hdmx')) metrics.push(readDeviceWidths(tables.get('hdmx'), count, spend))
  if (tables.has('LTSH')) {
    const limits = tables.get('LTSH')
    need(limits.readUInt16BE(2) === count)
    checkEnd(limits, 4 + count)
    metrics.push((id) => limits[4 + id])
  }

  const maps = tables.has('cmap') ? readCmap(tables.get('cmap'), count, spend) : null
  const post = tables.has('post') ? readNames(tables.get('post'), count, spend) : null
  if (tables.has('Zapf')) checkZapf(tables.get('Zapf'), count)

  // Glyphs that are made of others, with the places where they name them.
  const parts = new Map()
  const sizes = []
  spend(glyf.length)
  for (let id = 0; id < count; id += 1) {
    const found = checkOutline(outline(id), count)
    if (found.parts) parts.set(id, found.parts)
    // A viewer may take its memory from these numbers of the font, so they must be large enough.
    need(found.points <= maxp.readUInt16BE(6) && found.contours <= maxp.readUInt16BE(8) && (found.parts?.length ?? 0) <= maxp.readUInt16BE(28))
    sizes.push(found)
  }
  const depths = new Map()
  const depthOf = (id, level) => {
    need(level <= MAX_COMPONENT_DEPTH)
    if (!parts.has(id)) return 0
    if (!depths.has(id)) {
      depths.set(id, 1 + Math.max(...parts.get(id).map((part) => depthOf(part.id, level + 1))))
      for (const key of ['points', 'contours']) sizes[id][key] = parts.get(id).reduce((sum, part) => sum + sizes[part.id][key], 0)
      need(sizes[id].points <= maxp.readUInt16BE(10) && sizes[id].contours <= maxp.readUInt16BE(12) && depths.get(id) <= maxp.readUInt16BE(30))
    }
    need(level + depths.get(id) <= MAX_COMPONENT_DEPTH)
    return depths.get(id)
  }
  for (const id of parts.keys()) depthOf(id, 0)

  const known = new Map()
  const glyph = (id) => {
    need(id < count)
    if (!known.has(id)) {
      const whole = outline(id)
      const { end } = sizes[id]
      // Up to three zeros fill the place up to the next outline, and how many depends on how places are stored.
      const isFilled = whole.length - end < 4 && whole.subarray(end).every((byte) => byte === 0)
      const bytes = Buffer.from(isFilled ? whole.subarray(0, end) : whole)
      const inside = parts.get(id) ?? []
      for (const { at } of inside) bytes.writeUInt16BE(0, at)
      known.set(id, digest(sha256(bytes), metrics.map((read) => read(id)), inside.map((part) => glyph(part.id))))
    }
    return known.get(id)
  }

  const frame = [...tables].filter(([tag]) => !GLYPH_TABLES.includes(tag)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([tag, table]) => {
    const kept = Buffer.from(table)
    if (tag === 'OS/2') need(table.length >= 78 && table.readUInt16BE(64) <= table.readUInt16BE(66))
    for (const [from, to] of SUBSET_FIELDS[tag] ?? []) kept.fill(0, from, to)
    return [tag, sha256(kept)]
  })
  const rows = tables.has('hdmx') ? metrics.at(tables.has('LTSH') ? -2 : -1).sizes : null
  return { frame: digest('truetype', data.toString('hex', 0, 12), sums.sort(), post?.facts ?? null, maps?.map(({ kind, format }) => [kind, format]) ?? null, frame, rows, tables.has('vmtx'), tables.has('LTSH')), glyph, named: post?.named ?? null, cmap: () => maps ?? fail() }
}

function isSumRight(tag, table, expected) {
  let sum = 0
  for (let at = 0; at < table.length; at += 4) {
    // The head table has a checksum of the whole file inside, which counts as 0 here.
    if (tag === 'head' && at === 8) continue
    sum = (sum + (at + 4 <= table.length ? table.readUInt32BE(at) : table.readUIntBE(at, table.length - at) * 256 ** (4 - table.length + at))) >>> 0
  }
  return sum === expected
}

/** The names of the glyphs. `facts` is what counts for the whole font, without the memory a printer needs. */
function readNames(table, count, spend) {
  const version = table.readUInt32BE(0)
  const facts = table.toString('hex', 0, 16)
  if (version === 0x00030000) {
    need(table.length === 32)
    return { facts, named: null }
  }
  need(version === 0x00020000 && table.readUInt16BE(32) === count && table.length >= 34 + 2 * count)
  spend(table.length)
  const numbers = Array.from({ length: count }, (_, id) => table.readUInt16BE(34 + 2 * id))
  const names = [...MAC_NAMES]
  const total = numbers.reduce((most, number) => Math.max(most, number + 1), 0)
  let at = 34 + 2 * count
  while (names.length < total) {
    const end = at + 1 + (table[at] ?? fail())
    names.push(table.toString('latin1', at + 1, end))
    at = end
  }
  checkEnd(table, at)
  const ids = new Map()
  // Viewers take the first or the last of two glyphs with one name, so such a name finds nothing.
  numbers.forEach((number, id) => ids.set(names[number], ids.has(names[number]) ? 0 : id))
  return { facts, named: (name) => ids.get(name) ?? 0 }
}

/** Apple's table about the use of each glyph. No viewer needs it to draw, so only its places are checked. */
function checkZapf(table, count) {
  need([0x00010000, 0x00020000].includes(table.readUInt32BE(0)) && table.readUInt32BE(4) <= table.length && table.length >= 8 + 4 * count)
  for (let id = 0; id < count; id += 1) {
    const place = table.readUInt32BE(8 + 4 * id)
    need(place === 0xffffffff || (place >= 8 + 4 * count && place < table.length))
  }
}

/** The width and the side bearing of each glyph. The last glyphs may share one width. */
function readMetrics(table, header, count) {
  const full = header.readUInt16BE(34)
  need(full >= 1 && full <= count)
  checkEnd(table, full * 4 + (count - full) * 2)
  return (id) => (id < full ? [table.readUInt16BE(4 * id), table.readInt16BE(4 * id + 2)] : [table.readUInt16BE(4 * full - 4), table.readInt16BE(4 * full + 2 * (id - full))])
}

function readDeviceWidths(table, count, spend) {
  const [records, size] = [table.readUInt16BE(2), table.readUInt32BE(4)]
  need(table.readUInt16BE(0) === 0 && records <= 256 && size >= count + 2 && size < count + 6)
  checkEnd(table, 8 + records * size)
  const rows = Array.from({ length: records }, (_, i) => 8 + i * size)
  const read = (id) => {
    spend(records)
    return rows.map((row) => table[row + 2 + id])
  }
  read.sizes = rows.map((row) => table[row])
  return read
}

/** Check one glyph of a `glyf` table. Gives its size, and the glyphs it is made of when it has no outline of its own. */
function checkOutline(bytes, count) {
  if (bytes.length === 0) return { points: 0, contours: 0, end: 0 }
  const contours = bytes.readInt16BE(0)
  need(bytes.readInt16BE(2) <= bytes.readInt16BE(6) && bytes.readInt16BE(4) <= bytes.readInt16BE(8))
  let at = 10
  if (contours < 0) {
    need(contours === -1)
    const parts = []
    let flags
    do {
      flags = bytes.readUInt16BE(at)
      const id = bytes.readUInt16BE(at + 2)
      need(id < count && parts.length < 256)
      parts.push({ id, at: at + 2 })
      at += 4 + (flags & 0x0001 ? 4 : 2) + (flags & 0x0008 ? 2 : flags & 0x0040 ? 4 : flags & 0x0080 ? 8 : 0)
    } while (flags & 0x0020)
    if (flags & 0x0100) at += 2 + bytes.readUInt16BE(at)
    need(at <= bytes.length)
    return { points: 0, contours: 0, end: at, parts }
  }
  need(contours > 0)
  let points = 0
  for (let i = 0; i < contours; i += 1, at += 2) {
    const next = bytes.readUInt16BE(at) + 1
    need(next > points)
    points = next
  }
  at += 2 + bytes.readUInt16BE(at)
  let coordinates = 0
  for (let read = 0; read < points;) {
    const flag = bytes[at++]
    need(flag !== undefined && !(flag & 0x80))
    const repeat = flag & 8 ? bytes[at++] : 0
    read += 1 + repeat
    need(read <= points)
    coordinates += (1 + repeat) * ((flag & 2 ? 1 : flag & 16 ? 0 : 2) + (flag & 4 ? 1 : flag & 32 ? 0 : 2))
  }
  need(at + coordinates <= bytes.length)
  return { points, contours, end: at + coordinates }
}

/** The character maps of a font, in file order: `kind` names the map, and `find` gives a glyph number or 0. */
function readCmap(table, count, spend) {
  need(table.readUInt16BE(0) === 0)
  const ends = []
  const maps = Array.from({ length: table.readUInt16BE(2) }, (_, i) => {
    const entry = 4 + 8 * i
    const map = table.subarray(table.readUInt32BE(entry + 4))
    const format = map.readUInt16BE(0)
    const read = { 0: readByteMap, 4: readSegmentMap, 6: readTrimmedMap, 12: readGroupMap }[format] ?? fail()
    const length = format === 12 ? map.readUInt32BE(4) : map.readUInt16BE(2)
    // A language other than 0 is only for old Macs.
    need(length <= map.length && length % 2 === 0 && (format === 12 ? map.readUInt32BE(8) : map.readUInt16BE(4)) === 0)
    ends.push(table.readUInt32BE(entry + 4) + length)
    const find = read(map.subarray(0, length), spend, count)
    return {
      kind: `${table.readUInt16BE(entry)} ${table.readUInt16BE(entry + 2)}`, format,
      find: (code) => {
        const id = find(code)
        return id < count ? id : fail()
      },
    }
  })
  need(maps.length > 0 && new Set(maps.map(({ kind }) => kind)).size === maps.length)
  checkEnd(table, Math.max(...ends))
  return maps
}

function readByteMap(map, spend, count) {
  need(map.length === 262 && map.subarray(6).every((id) => id < count))
  return (code) => (code < 256 ? map[6 + code] : 0)
}

function readTrimmedMap(map, spend, count) {
  const [first, size] = [map.readUInt16BE(6), map.readUInt16BE(8)]
  need(first + size <= 65536)
  checkEnd(map, 10 + 2 * size)
  spend(size)
  for (let i = 0; i < size; i += 1) need(map.readUInt16BE(10 + 2 * i) < count)
  return (code) => (code >= first && code < first + size ? map.readUInt16BE(10 + 2 * (code - first)) : 0)
}

function readGroupMap(map, spend, count) {
  const size = map.readUInt32BE(12)
  need(map.length === 16 + 12 * size)
  spend(size)
  const find = rangeLookup(Array.from({ length: size }, (_, i) => {
    const [first, last, id] = [0, 4, 8].map((at) => map.readUInt32BE(16 + 12 * i + at))
    need(last <= 0x10ffff && id + last - first < count)
    return [first, last, id]
  }))
  return (code) => {
    const found = find(code)
    return found === null ? 0 : found[2] + code - found[0]
  }
}

function readSegmentMap(map, spend, count) {
  const size = map.readUInt16BE(6)
  need(size > 0 && size % 2 === 0 && map.length >= 16 + 4 * size && map.readUInt16BE(14 + size) === 0)
  // Fields for a search by halves, which follow from the size.
  const power = Math.floor(Math.log2(size / 2))
  need(map.readUInt16BE(8) === 2 * 2 ** power && map.readUInt16BE(10) === power && map.readUInt16BE(12) === size - 2 * 2 ** power)
  spend(size)
  const ranges = Array.from({ length: size / 2 }, (_, i) => [map.readUInt16BE(16 + size + 2 * i), map.readUInt16BE(14 + 2 * i), i])
  ranges.forEach(([first, last], i) => need(first <= last && (i === 0 || first > ranges[i - 1][1])))
  need(ranges.at(-1)[1] === 0xffff)
  const find = rangeLookup(ranges)
  const glyphOf = (code) => {
    const found = find(code)
    if (found === null || code === 0xffff) return 0
    const [first, , i] = found
    const delta = map.readUInt16BE(16 + 2 * size + 2 * i)
    const place = 16 + 3 * size + 2 * i
    const offset = map.readUInt16BE(place)
    if (offset === 0) return (code + delta) & 0xffff
    const id = map.readUInt16BE(place + offset + 2 * (code - first))
    return id === 0 ? 0 : (id + delta) & 0xffff
  }
  spend(ranges.reduce((sum, [first, last]) => sum + last - first + 1, 0))
  for (const [first, last] of ranges) for (let code = first; code <= last; code += 1) need(glyphOf(code) < count)
  return glyphOf
}

// Operators of a CFF dictionary, with 1200 added to the ones of two bytes.
const CFF_NAMES = [0, 1, 2, 3, 4, 13, 14, 1200, 1221, 1222, 1223, 1230, 1231, 1232, 1233, 1234, 1235, 1238]
const CFF_KEPT = [5, 1201, 1202, 1203, 1204, 1205, 1206, 1207, 1208]
const PRIVATE_KEPT = [6, 7, 8, 9, 10, 11, 20, 21, 1209, 1210, 1211, 1212, 1213, 1214, 1217, 1218, 1219]

/** A CFF font program whose glyphs are chosen by CID (Adobe technical note 5176). */
export function readCidCff(data, spend) {
  need(data[0] === 1 && data[2] >= 4)
  const names = readIndex(data, data[2], spend)
  const tops = readIndex(data, names.end, spend)
  const strings = readIndex(data, tops.end, spend)
  const shared = readIndex(data, strings.end, spend)
  need(names.count === 1 && tops.count === 1)
  const top = readDict(tops.at(0), [...CFF_NAMES, ...CFF_KEPT, 15, 17, 1236, 1237])
  need(top.has(1230) && (top.get(1206)?.numbers[0] ?? 2) === 2)
  const [cidCount] = top.get(1234)?.numbers ?? [8720]
  const offset = (dict, key) => {
    const [value] = dict.get(key)?.numbers ?? fail()
    return Number.isSafeInteger(value) && value > 0 && value < data.length ? value : fail()
  }
  const kept = (dict, keys) => keys.filter((key) => dict.has(key)).map((key) => [key, dict.get(key).raw])

  // The names say nothing about a glyph, but a viewer can refuse a font for them. The tag of a subset is made up.
  const texts = [names.at(0).toString('latin1').replace(/^[A-Z]{6}\+/, ''), ...Array.from({ length: strings.count }, (_, i) => strings.at(i).toString('latin1'))]
  const glyphs = readIndex(data, offset(top, 17), spend)
  need(glyphs.count > 0)
  const byCid = readCharset(data, offset(top, 15), glyphs.count)
  const groupOf = readGroups(data, offset(top, 1237), glyphs.count)
  const list = readIndex(data, offset(top, 1236), spend)
  need(list.count > 0 && list.count <= 256)
  const groups = Array.from({ length: list.count }, (_, i) => {
    const dict = readDict(list.at(i), [...CFF_NAMES, ...CFF_KEPT, 18])
    const [size, start] = dict.get(18)?.numbers ?? fail()
    need([size, start].every((value) => Number.isSafeInteger(value) && value >= 0) && start + size <= data.length)
    const settings = readDict(data.subarray(start, start + size), [...PRIVATE_KEPT, 19])
    const own = settings.has(19) ? readIndex(data, start + offset(settings, 19), spend) : null
    return { own, facts: digest(kept(dict, [...CFF_NAMES, ...CFF_KEPT]), kept(settings, PRIVATE_KEPT)) }
  })
  const read = (id) => {
    const group = groups[groupOf(id)] ?? fail()
    return digest(sha256(flatten(glyphs.at(id), group.own, shared, spend)), group.facts)
  }
  for (let id = 0; id < glyphs.count; id += 1) read(id)
  return { frame: digest('cff', data.toString('hex', 0, 4), texts, kept(top, [...CFF_NAMES, ...CFF_KEPT])), glyph: (cid) => read(cid < cidCount ? byCid.get(cid) ?? fail() : fail()) }
}

function readIndex(data, start, spend) {
  const count = data.readUInt16BE(start)
  if (count === 0) return { count, end: start + 2, at: fail }
  const size = data[start + 2]
  need(size >= 1 && size <= 4)
  spend(count)
  const base = start + 2 + (count + 1) * size
  const place = (i) => base + data.readUIntBE(start + 3 + i * size, size)
  need(place(0) === base + 1)
  for (let i = 0; i < count; i += 1) need(place(i) <= place(i + 1))
  need(place(count) <= data.length)
  return { count, end: place(count), at: (i) => (i >= 0 && i < count ? data.subarray(place(i), place(i + 1)) : fail()) }
}

function readDict(data, allowed) {
  const dict = new Map()
  let numbers = []
  let from = 0
  for (let at = 0; at < data.length;) {
    const byte = data[at++]
    if (byte <= 21) {
      const key = byte === 12 ? 1200 + data[at++] : byte
      need(allowed.includes(key) && !dict.has(key))
      dict.set(key, { numbers, raw: data.toString('hex', from, at) })
      numbers = []
      from = at
    } else if (byte === 28) {
      numbers.push(data.readInt16BE(at))
      at += 2
    } else if (byte === 29) {
      numbers.push(data.readInt32BE(at))
      at += 4
    } else if (byte === 30) {
      // A number with a decimal point ends with a half byte of 15.
      while (at < data.length && (data[at] & 15) !== 15 && data[at] >> 4 !== 15) at += 1
      need(at < data.length)
      at += 1
      numbers.push(NaN)
    } else {
      need(byte >= 32 && byte <= 254)
      numbers.push(byte <= 246 ? byte - 139 : byte <= 250 ? (byte - 247) * 256 + data[at++] + 108 : -(byte - 251) * 256 - data[at++] - 108)
    }
  }
  need(numbers.length === 0)
  return dict
}

/** Which glyph each CID has. */
function readCharset(data, start, count) {
  const format = data[start]
  need(format <= 2)
  const byCid = new Map([[0, 0]])
  for (let id = 1, at = start + 1; id < count;) {
    const first = data.readUInt16BE(at)
    const more = format === 0 ? 0 : format === 1 ? data[at + 2] : data.readUInt16BE(at + 2)
    at += 2 + format
    need(id + more < count)
    for (let i = 0; i <= more; i += 1, id += 1) {
      need(!byCid.has(first + i))
      byCid.set(first + i, id)
    }
  }
  return byCid
}

/** Which group of settings each glyph uses. */
function readGroups(data, start, count) {
  if (data[start] === 0) return (id) => data[start + 1 + id]
  need(data[start] === 3)
  const size = data.readUInt16BE(start + 1)
  const at = (i) => data.readUInt16BE(start + 3 + 3 * i)
  need(size > 0 && at(0) === 0 && at(size) === count)
  return ((find) => (id) => data[start + 5 + 3 * find(id)[2]])(rangeLookup(Array.from({ length: size }, (_, i) => [at(i), at(i + 1) - 1, i])))
}

/**
 * The operators of one glyph (Adobe technical note 5177) with every subroutine put in its place, so that numbers of
 * subroutines don't count and their content does.
 */
function flatten(program, own, shared, spend) {
  const out = []
  let stack = 0
  let stems = 0
  // The last number, when nothing came after it. A call takes the number of its subroutine from there.
  let last = null
  let ended = false
  const call = (index, depth) => {
    need(last !== null && index !== null && depth < MAX_SUBR_DEPTH)
    const bias = index.count < 1240 ? 107 : index.count < 33900 ? 1131 : 32768
    const code = index.at(last.value + bias)
    out.pop()
    stack -= 1
    last = null
    run(code, depth + 1)
  }
  const run = (code, depth) => {
    spend(code.length + 1)
    for (let at = 0; at < code.length;) {
      need(!ended && out.length < MAX_GLYPH_PARTS)
      const from = at
      const byte = code[at++]
      if (byte >= 32 || byte === 28) {
        const size = byte === 28 ? 2 : byte < 247 ? 0 : byte < 255 ? 1 : 4
        at += size
        need(at <= code.length && stack < MAX_STACK)
        const value = byte === 28 ? code.readInt16BE(from + 1) : byte < 247 ? byte - 139 : byte < 251 ? (byte - 247) * 256 + code[from + 1] + 108 : byte < 255 ? -(byte - 251) * 256 - code[from + 1] - 108 : NaN
        stack += 1
        last = { value }
        out.push(code.subarray(from, at))
        continue
      }
      if (byte === 10 || byte === 29) {
        call(byte === 10 ? own : shared, depth)
        continue
      }
      if (byte === 11) {
        need(depth > 0 && at === code.length)
        return
      }
      last = null
      if ([1, 3, 18, 23, 19, 20].includes(byte)) stems += stack >> 1
      if (byte === 19 || byte === 20) at += Math.ceil(stems / 8)
      else if (byte === 12) need(code[at] >= 34 && code[at++] <= 37)
      else if (byte === 14) {
        // Four numbers more would add an accent from another glyph.
        need(stack <= 1)
        ended = true
      } else need([1, 3, 4, 5, 6, 7, 8, 18, 21, 22, 23, 24, 25, 26, 27, 30, 31].includes(byte))
      need(at <= code.length)
      stack = 0
      out.push(code.subarray(from, at))
    }
    // Every subroutine must end with `return` or with the end of the glyph.
    need(ended)
  }
  run(program, 0)
  return Buffer.concat(out)
}
