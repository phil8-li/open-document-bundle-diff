import { ByteBudget, UnsupportedContent, buildManifest, sha256 } from './common.js'
import { decodePdfFilter, isFlateFilter, isSupportedFilter } from './pdf-filters.js'
import { GlyphKeys } from './pdf-glyphs.js'
import { readPageText } from './pdf-text.js'

// Reads PDF structure: objects, streams and the page tree. It does not run
// scripts, follow links or render. Every object definition in the file is read in file order,
// so later updates replace earlier ones without trusting the cross-reference table.

const MAX_DEPTH = 100
// Characters parsed may exceed the input size, because damaged objects are read again, but only
// by this factor. Without a limit, a file full of unclosed strings takes quadratic time.
const MAX_REREAD = 4

// What went wrong below a value, as bits, so a shared resource is walked once.
const UNDECODED = 1
const DAMAGED = 2
const MISSING = 4
const EXTERNAL = 8
const MALFORMED = 16

class Name {
  constructor(value) {
    this.value = value
  }
}
/** A whole number written with a decimal point, such as 66.0. Quartz refuses it where a code or a size must stand. */
class Real {
  constructor(value) {
    this.value = value
  }
}
class Ref {
  constructor(number) {
    this.number = number
  }
}
class Stream {
  constructor(dict, raw) {
    this.dict = dict
    this.raw = raw
    // Set when the data may go on after the place where it was cut.
    this.doubtful = false
  }
}
class Text {
  constructor(value) {
    this.value = value
  }
}

// Trouble that leaves a page unread, and the entry that says so.
const UNREAD = [[DAMAGED, 'damagedStream'], [MISSING, 'missingPart'], [EXTERNAL, 'externalStream'], [MALFORMED, 'damagedStructure']]
// `decode` gives these reasons when a stream should be readable but is not. Any other reason is an unknown filter.
const STREAM_TROUBLE = new Map([
  ['damaged', DAMAGED], ['invalid', DAMAGED], ['predictor', DAMAGED], ['missing', MISSING], ['external', EXTERNAL],
])
// Filters of ISO 32000-1, table 6, that are not decoded here.
const KNOWN_FILTERS = ['ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85', 'LZWDecode', 'LZW', 'RunLengthDecode', 'RL', 'CCITTFaxDecode', 'CCF', 'JBIG2Decode', 'DCTDecode', 'DCT', 'JPXDecode', 'Crypt']
// Decoded content that reads like what `encoded` gives. It is marked, so that no page passes for another one.
const LIKE_ENCODED = new RegExp(`^(?:decoded |(?:${KNOWN_FILTERS.join('|')}) | [0-9a-f]{64} [0-9a-f]{64}$)`, 'gm')
// The end of a stream, after an optional line break.
const STREAM_END = /[\s\0]{0,4}endstream/y
// Rounds spent on telling apart the objects of one loop, before their numbers are used instead.
const MAX_LOOP_ROUNDS = 32
const MAX_LINK_ENTRIES = 200_000
const MAX_PAGE_LINKS = 50_000
const MAX_PAGE_IMAGES = 50_000
const MAX_ANNOT_ENTRIES = 200_000
const MAX_ANNOTATIONS = 50_000
const MAX_ANNOT_TEXT = 8_000_000
const MAX_FORM_FIELDS = 50_000
const MAX_FIELD_WORK = 200_000
const MAX_FIELD_TEXT = 8_000_000

// The entries that an edit of a note or a form field changes. Programs also stamp the time and draw it again.
const OWN_VALUES = {
  note: ['Contents', 'RC', 'T', 'AP'],
  field: ['V', 'DV', 'AS', 'AP'],
  other: [],
}
const STAMPS = ['M', 'NM', 'CreationDate', 'Popup']

const UTF16BE_DECODER = new TextDecoder('utf-16be')
const UTF16LE_DECODER = new TextDecoder('utf-16le')
const UTF8_DECODER = new TextDecoder('utf-8')
const PDF_DOC_18 = '\u02d8\u02c7\u02c6\u02d9\u02dd\u02db\u02da\u02dc'
const PDF_DOC_80 = '\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203a\u2212\u2030\u201e\u201c\u201d\u2018\u2019\u201a\u2122\ufb01\ufb02\u0141\u0152\u0160\u0178\u017d\u0131\u0142\u0153\u0161\u017e'

/** Decode a PDF text string (UTF-16BE, UTF-16LE, UTF-8 BOM, or ISO 32000-1 Table D.2 PDFDocEncoding). */
function decodePdfTextString(raw) {
  if (raw.length >= 2) {
    const b0 = raw.charCodeAt(0)
    const b1 = raw.charCodeAt(1)
    if (b0 === 0xfe && b1 === 0xff) {
      const buf = Buffer.from(raw, 'latin1').subarray(2)
      return UTF16BE_DECODER.decode(buf.subarray(0, buf.length & ~1)).replace(/\0/g, '')
    }
    if (b0 === 0xff && b1 === 0xfe) {
      const buf = Buffer.from(raw, 'latin1').subarray(2)
      return UTF16LE_DECODER.decode(buf.subarray(0, buf.length & ~1)).replace(/\0/g, '')
    }
    if (raw.length >= 3 && b0 === 0xef && b1 === 0xbb && raw.charCodeAt(2) === 0xbf) {
      return UTF8_DECODER.decode(Buffer.from(raw, 'latin1').subarray(3)).replace(/\0/g, '')
    }
  }
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i)
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126)) out += raw[i]
    else if (c >= 0x18 && c <= 0x1f) out += PDF_DOC_18[c - 0x18]
    else if (c >= 0x80 && c <= 0x9e) out += PDF_DOC_80[c - 0x80]
    else if (c === 0xa0) out += '\u20ac'
    else if (c >= 0xa1 && c <= 0xff && c !== 0xad) out += raw[i]
  }
  return out
}

const invalid = () => new Error('invalid pdf structure')
// ISO 32000-1, table 5: with `F`, the data is in another file and the bytes in this one don't count.
const isExternal = (dict) => (dict.get('F') ?? null) !== null
// An annotation points back to its page as `P` and to its group as `Parent`. In a list of fonts or pictures,
// where the keys are free names, those are a font or a picture like any other.
const isList = (dict) => !['Type', 'Subtype', 'FT', 'S'].some((key) => dict.get(key) instanceof Name) && !(dict.get('T') instanceof Text)
const asList = (value) => (Array.isArray(value) ? value : value === null ? [] : [value])
const numberOf = (value) => (value instanceof Real ? value.value : value)
const isSpace = (code) => code === 32 || (code >= 9 && code <= 13) || code === 0
const isDelimiter = (char) => '()<>[]{}/%'.includes(char)

class Parser {
  constructor(source, at = 0) {
    this.source = source
    this.at = at
  }

  skipSpace() {
    const { source } = this
    for (; this.at < source.length; this.at += 1) {
      if (source[this.at] === '%') {
        while (this.at < source.length && source[this.at] !== '\n' && source[this.at] !== '\r') this.at += 1
      } else if (!isSpace(source.charCodeAt(this.at))) {
        return
      }
    }
  }

  token() {
    const start = this.at
    const { source } = this
    while (this.at < source.length && !isSpace(source.charCodeAt(this.at)) && !isDelimiter(source[this.at])) {
      this.at += 1
    }
    return source.slice(start, this.at)
  }

  value(depth = 0) {
    if (depth > MAX_DEPTH) throw new Error('document exceeds nesting limit')
    this.skipSpace()
    const { source } = this
    const char = source[this.at]
    if (char === undefined) throw invalid()
    if (char === '/') {
      this.at += 1
      return new Name(
        this.token().replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
      )
    }
    if (char === '(') return this.literalString()
    if (char === '[') {
      this.at += 1
      const list = []
      for (;;) {
        this.skipSpace()
        if (source[this.at] === ']') {
          this.at += 1
          return list
        }
        list.push(this.value(depth + 1))
      }
    }
    if (char === '<' && source[this.at + 1] === '<') {
      this.at += 2
      const dict = new Map()
      for (;;) {
        this.skipSpace()
        if (source.startsWith('>>', this.at)) {
          this.at += 2
          return dict
        }
        const key = this.value(depth + 1)
        if (!(key instanceof Name)) throw invalid()
        dict.set(key.value, this.value(depth + 1))
      }
    }
    if (char === '<') {
      const end = source.indexOf('>', this.at)
      if (end === -1) {
        this.at = source.length
        throw invalid()
      }
      const hex = source.slice(this.at + 1, end).replace(/[\s\0]/g, '')
      if (/[^0-9a-fA-F]/.test(hex)) throw invalid()
      this.at = end + 1
      return new Text(Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex').toString('latin1'))
    }

    const token = this.token()
    if (token === 'true') return true
    if (token === 'false') return false
    if (token === 'null') return null
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) throw invalid()
    if (/^\d+$/.test(token)) {
      const reference = /[\s\0]{1,20}\d{1,5}[\s\0]{1,20}R(?![^\s\0()<>[\]{}/%])/y
      reference.lastIndex = this.at
      if (reference.test(source)) {
        this.at = reference.lastIndex
        return new Ref(Number(token))
      }
    }
    const number = Number(token)
    return token.includes('.') && Number.isInteger(number) ? new Real(number) : number
  }

  literalString() {
    const { source } = this
    const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }
    let out = ''
    let depth = 1
    this.at += 1
    for (; this.at < source.length; this.at += 1) {
      let char = source[this.at]
      if (char === '\\') {
        this.at += 1
        char = source[this.at]
        const octal = /[0-7]{1,3}/y
        octal.lastIndex = this.at
        const digits = octal.exec(source)?.[0]
        if (digits) {
          out += String.fromCharCode(parseInt(digits, 8) & 0xff)
          this.at += digits.length - 1
        } else if (char === '\r' || char === '\n') {
          if (char === '\r' && source[this.at + 1] === '\n') this.at += 1
        } else {
          out += escapes[char] ?? char
        }
        continue
      }
      if (char === '(') depth += 1
      if (char === ')') depth -= 1
      if (depth === 0) {
        this.at += 1
        return new Text(out)
      }
      out += char
    }
    throw invalid()
  }
}

/** The part of a box that is on the sheet (ISO 32000-1, 14.11.2.1). The box itself if they don't meet. */
function cutTo(sheet, box) {
  const shown = box.map((edge, i) => (i < 2 ? Math.max : Math.min)(edge, sheet[i]))
  return shown[0] < shown[2] && shown[1] < shown[3] ? { shown, apart: false } : { shown: box, apart: true }
}

/**
 * What part of its content a page shows, when `width` and `height` don't say it: a box that does not start at 0 0, or
 * a unit that makes a small part look like a large one. Other pages keep the keys they had before this was looked at.
 */
function placeOf({ shown, apart }, sheet, unit) {
  const place = unit === 1 ? [] : [`unit ${unit}`]
  // Viewers don't agree on a crop box that lies next to the sheet, so both boxes count.
  if (apart) place.push(`box ${[...shown, ...sheet].join(' ')}`)
  else if (shown && (shown[0] !== 0 || shown[1] !== 0)) place.push(`box ${shown.join(' ')}`)
  return place
}

/** The lengths one object number stood for that may fit a stream: the last one, and the ones next to it in the file. */
function lengthsNear(known, start) {
  let low = 0
  for (let high = known.length; low < high;) {
    const middle = (low + high) >> 1
    if (known[middle].at < start) low = middle + 1
    else high = middle
  }
  return [known.at(-1), known[low], known[low - 1]].filter(Boolean).map(({ value }) => value)
}

/**
 * Whether the text between two objects holds the end of a stream without its beginning. A comment counts too: after
 * a stream that was cut short, a `%` may be part of its data.
 */
function hasEndLeftOver(text, opened) {
  // An object that could not be read may hold a stream. Its own end is not left over.
  const begin = opened ? text.search(/(?<!end)stream[\r\n]/) : -1
  const own = begin === -1 ? -1 : text.indexOf('endstream', begin)
  return text.includes('endstream', own === -1 ? 0 : own + 'endstream'.length)
}

/** Where a stream of this length ends, or null if the length is not a length or does not lead to `endstream`. */
function streamEnd(source, start, length) {
  // A negative length would send the reader back to objects it has read.
  if (!Number.isSafeInteger(length) || length < 0 || start + length > source.length) return null
  STREAM_END.lastIndex = start + length
  return STREAM_END.test(source) ? STREAM_END.lastIndex : null
}

/** Undo the differences a tool stored instead of samples (ISO 32000-1, 7.4.4.4). Null if a setting or a row does not fit. */
function undoPredictor(data, param) {
  // A setting that is left out has its usual value. One that is not a count is malformed.
  const [predictor, colors, bits, columns] = [['Predictor', 1], ['Colors', 1], ['BitsPerComponent', 8], ['Columns', 1]].map(([key, usual]) => param(key) ?? usual)
  if (![predictor, colors, columns].every((value) => Number.isSafeInteger(value) && value > 0) || ![1, 2, 4, 8, 16].includes(bits)) return null
  if (predictor === 1) return data
  if (predictor !== 2 && (predictor < 10 || predictor > 15)) return null
  const rowBytes = Math.ceil((columns * colors * bits) / 8)
  if (predictor === 2) return data.length % rowBytes === 0 ? addSamples(data, rowBytes, columns * colors, colors, bits) : null
  const pixelBytes = Math.max(1, Math.floor((colors * bits) / 8))
  if (data.length % (rowBytes + 1) !== 0) return null
  const rows = data.length / (rowBytes + 1)
  const out = Buffer.alloc(rows * rowBytes)
  for (let row = 0; row < rows; row += 1) {
    const filter = data[row * (rowBytes + 1)]
    if (filter > 4) return null
    for (let i = 0; i < rowBytes; i += 1) {
      const at = row * rowBytes + i
      const left = i >= pixelBytes ? out[at - pixelBytes] : 0
      const up = row > 0 ? out[at - rowBytes] : 0
      const corner = row > 0 && i >= pixelBytes ? out[at - rowBytes - pixelBytes] : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const estimate = left + up - corner
        const [dl, du, dc] = [left, up, corner].map((v) => Math.abs(estimate - v))
        predicted = dl <= du && dl <= dc ? left : du <= dc ? up : corner
      }
      out[at] = data[row * (rowBytes + 1) + 1 + i] + predicted
    }
  }
  return out
}

/** Predictor 2, from TIFF: each sample is stored as the difference to the same color of the pixel before it. */
function addSamples(data, rowBytes, samples, colors, bits) {
  const out = Buffer.from(data)
  const perByte = 8 / bits
  const mask = 2 ** bits - 1
  for (let row = 0; row < out.length; row += rowBytes) {
    if (bits === 8) {
      for (let at = row + colors; at < row + rowBytes; at += 1) out[at] += out[at - colors]
      continue
    }
    if (bits === 16) {
      for (let at = row + 2 * colors; at < row + rowBytes; at += 2) out.writeUInt16BE((out.readUInt16BE(at) + out.readUInt16BE(at - 2 * colors)) & mask, at)
      continue
    }
    for (let i = colors; i < samples; i += 1) {
      const [at, from] = [i, i - colors].map((sample) => ({ byte: row + Math.floor(sample / perByte), shift: 8 - bits * ((sample % perByte) + 1) }))
      const sample = (out[at.byte] >> at.shift) + (out[from.byte] >> from.shift)
      out[at.byte] = (out[at.byte] & ~(mask << at.shift)) | ((sample & mask) << at.shift)
    }
  }
  return out
}

/** The pictures of one page, and how often it draws each one. */
class DrawnImages {
  constructor(keyOf) {
    this.keyOf = keyOf
    this.counts = new Map()
    this.complete = false
  }

  add(image) {
    if (this.counts.size > MAX_PAGE_IMAGES) return
    const key = this.keyOf(image)
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
  }

  /** The same for two pages that draw the same pictures. Null if that is not known. */
  digest() {
    if (!this.complete || this.counts.size > MAX_PAGE_IMAGES) return null
    return sha256([...this.counts].map(([key, count]) => `${key} ${count}`).sort().join('\n'))
  }
}

class PdfDocument {
  constructor(bytes, { limits, fontKeys, pdfText, decodeFilters = 'flate', normalizeOffsets = false, pageParts = false }) {
    this.pageText = pdfText ? [] : null
    this.pageParts = pageParts ? [] : null
    this.decodeFilters = decodeFilters
    this.bytes = bytes
    this.limits = limits
    this.budget = new ByteBudget(limits)
    this.objects = new Map()
    // Every definition, including replaced ones, so hidden active content is still reported.
    this.definitions = []
    this.trailer = new Map()
    this.damaged = false
    // Which revision of the file defined each object last.
    this.definedIn = new Map()
    this.revision = 0
    // Where each stream was cut, until its length is checked.
    this.cuts = []
    // The whole numbers that each object number stood for, because they may be such lengths.
    this.lengths = new Map()
    // Trouble met since the last reset. `resolve`, `hash` and `link` add to it.
    this.trouble = 0
    this.nodes = new Map()
    this.open = []
    this.low = 0
    this.streams = new Map()
    this.imageKeys = new Map()
    this.inspected = new Map()
    // Digests of lists and dictionaries without references, which are the same in every round of a loop.
    this.plain = new WeakMap()
    this.references = 0
    this.parseAllowance = MAX_REREAD * bytes.length + 1024
    this.readObjects(bytes.toString('latin1'))
    // The default keys take 66.0 for 66, and must stay as they are for stored manifests.
    this.glyphs = fontKeys === 'glyphs' ? new GlyphKeys(this, { Name, Stream, Parser }, normalizeOffsets) : null
  }

  spendParsing(characters) {
    this.parseAllowance -= Math.max(0, characters)
    if (this.parseAllowance < 0) throw new Error('document exceeds parsing limit')
  }

  define(number, value) {
    if (this.definitions.length >= this.limits.maxObjects) throw new Error('document exceeds maxObjects')
    // Damage to a number can give an object the number of another one and hide that one. Only a later
    // update may define an object again.
    if (this.definedIn.get(number) === this.revision) this.damaged = true
    this.definedIn.set(number, this.revision)
    this.definitions.push(value)
    if (Number.isSafeInteger(numberOf(value))) this.lengths.set(number, (this.lengths.get(number) ?? new Set()).add(numberOf(value)))
    this.objects.set(number, value)
  }

  readObjects(source) {
    // Lengths stored as separate objects, so a stream can be cut exactly.
    const integers = new Map()
    for (const match of source.matchAll(/(\d{1,10})[\s\0]{1,20}\d{1,5}[\s\0]{1,20}obj[\s\0]{0,20}(\d{1,10})[\s\0]{0,20}endobj/g)) {
      const known = integers.get(Number(match[1])) ?? []
      if (known.length === 0) integers.set(Number(match[1]), known)
      known.push({ at: match.index, value: Number(match[2]) })
    }
    // Found in a comment, a number and `obj` are not an object. `%PDF-1.7` and `%%EOF` end where they end,
    // because some files go on in the same line.
    const strict = /%PDF-\d\.\d|%%EOF|%[^\r\n]*|(?<!\d)(\d{1,10})[\s\0]{1,20}\d{1,5}[\s\0]{1,20}obj(?![a-zA-Z])|(?<![a-zA-Z])(trailer|obj)(?![a-zA-Z])/g
    // After damage, a `%` may be a byte of a broken stream, so objects are looked for everywhere.
    const loose = new RegExp(strict.source.slice(strict.source.indexOf('(?<!')), 'g')
    let at = 0
    let checked = 0
    // How many streams are known to be doubtful, so that each one is marked once.
    let doubted = 0
    // Whether the text after `checked` starts inside an object that could not be read.
    let opened = false
    for (;;) {
      const marker = this.damaged ? loose : strict
      marker.lastIndex = at
      const match = marker.exec(source)
      // A stream whose length points at the word `endstream` inside its data ends there. The real end is then left
      // over, and may belong to any stream before it.
      if (match?.[0][0] !== '%' && hasEndLeftOver(source.slice(checked, match?.index), opened)) {
        this.damaged = true
        for (; doubted < this.cuts.length; doubted += 1) this.cuts[doubted].stream.doubtful = true
      }
      if (!match) break
      at = marker.lastIndex
      if (match[0][0] === '%') {
        // Another reader might follow the cross-reference table to this object.
        if (/\d[\s\0]+\d+[\s\0]*obj(?![a-zA-Z])/.test(match[0])) this.damaged = true
        continue
      }
      const before = source.slice(checked, match.index)
      checked = at
      opened = true
      if (match[2] === 'obj') {
        // Two numbers came before it, but not in a form that is read here, for example with a comment between them.
        if (/\d[\s\0]+\d+[\s\0]*$/.test(before.replace(/%[^\r\n]*/g, ' '))) this.damaged = true
        continue
      }

      const parser = new Parser(source, at)
      let value
      try {
        value = parser.value()
        if (match[2] === 'trailer' && !(value instanceof Map)) throw invalid()
        if (match[1] !== undefined && value instanceof Map) value = this.readStream(parser, value, integers, Number(match[1]))
      } catch (error) {
        if (error.message !== 'invalid pdf structure') throw error
        this.damaged = true
        this.spendParsing(parser.at - at)
        continue
      }
      this.spendParsing(parser.at - at)
      at = parser.at
      checked = at
      opened = false
      if (match[2] === 'trailer') {
        this.mergeTrailer(value)
        this.revision += 1
        continue
      }
      // Two more signs that damage hid an object: digits cut off, and no `endobj` after the one before it.
      if (!/(?:^|[\s\0]|endobj|endstream)$/.test(source.slice(Math.max(0, match.index - 9), match.index))) this.damaged = true
      parser.skipSpace()
      if (!source.startsWith('endobj', parser.at)) this.damaged = true
      this.define(Number(match[1]), value)
      if (value instanceof Stream) {
        const type = value.dict.get('Type')
        if (type instanceof Name && type.value === 'XRef') {
          this.mergeTrailer(value.dict)
          this.revision += 1
        }
        if (type instanceof Name && type.value === 'ObjStm') this.readObjectStream(value)
      }
    }
    this.checkLengths(source)
  }

  doubt(stream) {
    this.damaged = true
    if (stream) stream.doubtful = true
  }

  /**
   * A stream without a length that fits was cut at the first `endstream`, which may be part of its data. A
   * length can be stored after the stream or in an object stream, so this waits until every object is read.
   */
  checkLengths(source) {
    for (const { number, stream, start, close } of this.cuts) {
      const declared = numberOf(stream.dict.get('Length'))
      let lengths = new Set([declared])
      if (declared instanceof Ref) {
        // A stream that was replaced had its length from its own revision, not from the last one.
        lengths = this.objects.get(number) === stream ? new Set([numberOf(this.objects.get(declared.number))]) : this.lengths.get(declared.number)
      }
      // Up to four spaces or line breaks may follow the data.
      const longest = close - 'endstream'.length - start
      const length = [0, 1, 2, 3, 4].map((spaces) => longest - spaces).find((fit) => lengths?.has(fit) && streamEnd(source, start, fit) === close)
      if (length === undefined) this.doubt(stream)
      else stream.raw = this.bytes.subarray(start, start + length)
    }
    this.cuts = []
  }

  mergeTrailer(dict) {
    for (const key of ['Root', 'Encrypt']) if (dict.has(key)) this.trailer.set(key, dict.get(key))
  }

  readStream(parser, dict, integers, number) {
    const { source } = parser
    const afterDict = parser.at
    parser.skipSpace()
    const opening = /stream(\r\n|\n|\r)/y
    opening.lastIndex = parser.at
    if (!opening.test(source)) {
      parser.at = afterDict
      return dict
    }
    const start = opening.lastIndex
    const declared = numberOf(dict.get('Length'))
    const lengths = declared instanceof Ref ? lengthsNear(integers.get(declared.number) ?? [], start) : [declared]
    const length = lengths.find((value) => streamEnd(source, start, value) !== null)
    let end = start + length
    let close = length === undefined ? null : streamEnd(source, start, length)
    if (close === null) {
      end = source.indexOf('endstream', start)
      if (end === -1) {
        parser.at = source.length
        throw invalid()
      }
      close = end + 'endstream'.length
      if (source[end - 1] === '\n') end -= 1
      if (source[end - 1] === '\r') end -= 1
      end = Math.max(start, end)
    }
    parser.at = close
    const stream = new Stream(dict, this.bytes.subarray(start, end))
    this.cuts.push({ number, stream, start, close })
    return stream
  }

  readObjectStream(stream) {
    const { data } = this.decode(stream)
    const count = this.resolve(stream.dict.get('N'))
    const first = this.resolve(stream.dict.get('First'))
    if (!data || !Number.isSafeInteger(count) || !Number.isSafeInteger(first) || first < 0 || first > data.length) {
      this.damaged = true
      return
    }
    this.parseAllowance += MAX_REREAD * data.length
    const source = data.toString('latin1')
    const header = source.slice(0, first).split(/[\s\0]+/).filter(Boolean)
    // A count that is too small would leave objects out. A sign or a letter is not part of a position.
    if (header.length !== count * 2 || !header.every((digits) => /^\d{1,10}$/.test(digits))) {
      this.damaged = true
      return
    }
    for (let i = 0; i < count; i += 1) {
      const [number, offset] = [Number(header[2 * i]), Number(header[2 * i + 1])]
      if (number === 0 || first + offset >= source.length) {
        this.damaged = true
        continue
      }
      const parser = new Parser(source, first + offset)
      try {
        this.define(number, parser.value())
      } catch (error) {
        if (error.message !== 'invalid pdf structure') throw error
        this.damaged = true
      }
      this.spendParsing(parser.at - first - offset)
    }
  }

  resolve(value) {
    return numberOf(this.follow(value))
  }

  /** Like `resolve`, but a whole number with a decimal point stays a `Real`. */
  follow(value) {
    for (let hops = 0; value instanceof Ref; hops += 1) {
      if (hops > 10) throw invalid()
      if (!this.objects.has(value.number)) this.trouble |= MISSING
      value = this.objects.get(value.number) ?? null
    }
    return value ?? null
  }

  // `data` is the decoded bytes, or null with `filter` naming what could not be decoded. `odd` names the settings with a
  // decimal point that must not have one. They are read here, but Quartz draws no picture with them, so glyph keys count them.
  // Page keys need `strictTail`, so that data cut short by a damaged end marker is not taken for a page.
  decode(stream, { mode = this.decodeFilters, strictTail = true } = {}) {
    if (isExternal(stream.dict)) return { data: null, filter: 'external' }
    const outer = this.trouble
    this.trouble = 0
    const result = this.applyFilters(stream, mode, strictTail)
    const missing = this.trouble & MISSING
    this.trouble = outer
    if (missing) return { data: null, filter: 'missing' }
    // Inflated data ends with a checksum, so it is whole wherever the stream was cut. Other data may lack its end.
    if (stream.doubtful && (!result.data || !result.hasChecksum)) return { data: null, filter: 'damaged' }
    return result
  }

  applyFilters(stream, mode, strictTail) {
    const filters = asList(this.resolve(stream.dict.get('Filter')))
    const params = asList(this.resolve(stream.dict.get('DecodeParms')))
    let data = stream.raw
    let hasChecksum = false
    const odd = []
    for (const [i, rawFilter] of filters.entries()) {
      const filter = this.resolve(rawFilter)
      if (!(filter instanceof Name)) return { data: null, filter: 'invalid' }
      if (!isSupportedFilter(filter.value, mode)) return { data: null, filter: filter.value }
      const allowed = Math.max(1024 * 1024, data.length * this.limits.maxCompressionRatio)
      const cap = Math.min(allowed, Math.max(1, this.budget.remaining))
      const param = this.resolve(params[i])
      if (param !== null && !(param instanceof Map)) return { data: null, filter: 'invalid' }
      let early = 1
      if (param && (filter.value === 'LZWDecode' || filter.value === 'LZW')) {
        const earlyValue = this.follow(param.get('EarlyChange'))
        if (earlyValue instanceof Real) odd.push(`${i} EarlyChange`)
        early = numberOf(earlyValue) ?? 1
      }
      try {
        data = decodePdfFilter(filter.value, data, cap, { early, strictTail })
      } catch (error) {
        if (error.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new Error(`document exceeds ${cap === allowed ? 'maxCompressionRatio' : 'maxUncompressedBytes'}`)
        }
        return { data: null, filter: 'damaged' }
      }
      if (!data) return { data: null, filter: 'damaged' }
      if (isFlateFilter(filter.value)) hasChecksum = true
      this.budget.spend(data.length)
      if (param && (isFlateFilter(filter.value) || filter.value === 'LZWDecode' || filter.value === 'LZW')) {
        data = undoPredictor(data, (key) => {
          const value = this.follow(param.get(key))
          if (value instanceof Real) odd.push(`${i} ${key}`)
          return numberOf(value)
        })
      }
      if (!data) return { data: null, filter: 'predictor' }
    }
    return { data, filter: null, odd: odd.join(' '), hasChecksum }
  }

  /** Hash a value and report what below it could not be read. Pages often inherit one resources dictionary. */
  inspect(value) {
    if (!this.inspected.has(value)) {
      const outer = this.trouble
      this.trouble = 0
      const digest = this.hash(value, 0, (number, depth) => this.link(number, depth))
      this.inspected.set(value, { digest, trouble: this.trouble })
      this.trouble = outer
    }
    return this.inspected.get(value)
  }

  /**
   * The digest of an object. Objects that refer to each other are found with Tarjan's algorithm and get
   * their digests together: one taken halfway round a loop would leave out what the rest of it holds.
   */
  link(number, depth) {
    const node = this.nodes.get(number) ?? this.visit(number, depth)
    if (node.digest === null) {
      node.looped = true
      this.low = Math.min(this.low, node.low)
      return 'cycle'
    }
    this.trouble |= node.trouble
    return node.digest
  }

  visit(number, depth) {
    const order = this.nodes.size
    const node = { number, value: this.objects.get(number) ?? null, low: order, digest: null, trouble: 0, looped: false }
    this.nodes.set(number, node)
    this.open.push(node)
    const outer = [this.low, this.trouble]
    this.low = order
    this.trouble = this.objects.has(number) ? 0 : MISSING
    const digest = this.hash(node.value, depth + 1, (next, at) => this.link(next, at))
    node.low = this.low
    node.trouble = this.trouble
    if (node.low === order) {
      const members = this.open.splice(this.open.lastIndexOf(node))
      if (members.length === 1 && !node.looped) node.digest = digest
      else this.closeLoop(members)
    }
    ;[this.low, this.trouble] = outer
    return node
  }

  /**
   * Every object of a loop reaches all the others, so its digest covers the whole loop. Objects are told
   * apart by what they hold and refer to, one step further in each round, until no round finds a new
   * difference. Object numbers are left out, because they change when a file is saved again.
   */
  closeLoop(members) {
    let names = new Map(members.map(({ number }) => [number, 'cycle']))
    for (let round = 1, kinds = 1; ; round += 1) {
      const numbered = round > MAX_LOOP_ROUNDS
      const name = (number) => (numbered && names.has(number) ? `object ${number}` : names.get(number) ?? this.nodes.get(number).digest)
      // Without a word for itself, an object that names itself would look like one that names an equal neighbor.
      const from = (owner) => (number) => (number === owner && members.length > 1 ? 'self' : name(number))
      names = new Map(members.map(({ number, value }) => [number, `${numbered ? `${number} ` : ''}${this.hash(value, 0, from(number))}`]))
      const found = new Set(names.values()).size
      if (numbered || found === kinds) break
      kinds = found
    }
    const all = sha256([...names.values()].sort().join(' '))
    const trouble = members.reduce((bits, node) => bits | node.trouble, 0)
    for (const node of members) Object.assign(node, { digest: sha256(`loop ${names.get(node.number)} ${all}`), trouble })
  }

  /**
   * Hash a value by meaning. Object numbers change when a file is saved again, so `link` gives the
   * digest of what a reference points to.
   */
  hash(value, depth, link) {
    if (depth > MAX_DEPTH) throw new Error('document exceeds nesting limit')
    if (value instanceof Ref) {
      this.references += 1
      return link(value.number, depth)
    }
    if (this.plain.has(value)) return this.plain.get(value)
    const before = this.references
    const keep = (digest) => {
      if (this.references === before) this.plain.set(value, digest)
      return digest
    }
    if (value instanceof Stream) {
      let known = this.streams.get(value)
      if (!known) {
        const { data, filter, odd } = this.decode(value)
        known = { trouble: data ? 0 : STREAM_TROUBLE.get(filter) ?? UNDECODED, encoding: data ? ['Length', 'Filter', 'DecodeParms'] : ['Length'], data: `${filter} ${sha256(data ?? value.raw)}${data && this.glyphs ? odd : ''}` }
        this.streams.set(value, known)
      }
      this.trouble |= known.trouble
      const dict = new Map([...value.dict].filter(([key]) => !known.encoding.includes(key)))
      return sha256(`stream ${this.hash(dict, depth + 1, link)} ${known.data}`)
    }
    if (value instanceof Map) {
      const type = this.resolve(value.get('Type'))
      if (type instanceof Name && (type.value === 'Page' || type.value === 'Pages')) return 'page'
      const view = this.isLayer(value, type) ? ` ${this.viewOf(value)}`.trimEnd() : ''
      const keys = [...value.keys()].filter((key) => isList(value) || !['Parent', 'P', 'StructParent', 'StructParents'].includes(key))
      const parts = keys.sort().map((key) => [key, this.hash(value.get(key), depth + 1, link)])
      return keep(sha256(`dict ${JSON.stringify(parts)}${view}`))
    }
    if (Array.isArray(value)) {
      return keep(sha256(`array ${JSON.stringify(value.map((entry) => this.hash(entry, depth + 1, link)))}`))
    }
    if (value instanceof Name) return `/${value.value}`
    if (value instanceof Text) return sha256(`text ${value.value}`)
    if (value instanceof Real) return this.glyphs === null ? String(value.value) : `${value.value}.0`
    return String(value)
  }

  /** Whether a dictionary is a layer (an optional content group). Some files leave out its type, and only list it. */
  isLayer(dict, type) {
    if (type instanceof Name && type.value === 'OCG') return true
    this.layers ??= this.readLayers()
    // If the list can't be read, anything with a name in it may be one.
    return this.layers.known.has(dict) || (this.layers.trouble !== 0 && type === null && this.resolve(dict.get('Name')) instanceof Text)
  }

  /** What the document says about a layer besides that it is shown, which is the usual case. */
  viewOf(layer) {
    this.layers ??= this.readLayers()
    this.trouble |= this.layers.trouble
    return this.layers.view(layer)
  }

  /**
   * The layers of a file, and the view it opens with (ISO 32000-1, 8.11.4). Both are stored in the catalog, far from the
   * pages they change. Only names and lists are read here: a layer that is hashed asks for this result.
   */
  readLayers() {
    const outer = this.trouble
    this.trouble = 0
    const dictOf = (value) => {
      if (value !== null && !(value instanceof Map)) this.trouble |= MALFORMED
      return value instanceof Map ? value : new Map()
    }
    const listOf = (value) => {
      if (value !== null && !Array.isArray(value)) this.trouble |= MALFORMED
      return Array.isArray(value) ? value.map((entry) => this.resolve(entry)) : []
    }
    const nameOf = (value) => {
      const name = this.resolve(value ?? null)
      if (name !== null && !(name instanceof Name)) this.trouble |= MALFORMED
      return name instanceof Name ? name : null
    }
    const properties = this.resolve(dictOf(this.resolve(this.trailer.get('Root'))).get('OCProperties'))
    const settings = this.resolve(dictOf(properties).get('D'))
    if (properties !== null && settings === null && this.trouble === 0) this.trouble = MALFORMED
    const get = (key) => this.resolve(dictOf(settings).get(key))
    const base = get('BaseState')
    if (base !== null && !(base instanceof Name)) this.trouble |= MALFORMED
    const [on, off] = ['ON', 'OFF'].map((key) => new Set(listOf(get(key))))
    const events = listOf(get('AS')).map(dictOf).map((entry) => {
      const [event, categories, layers] = [nameOf(entry.get('Event')), this.resolve(entry.get('Category')), listOf(this.resolve(entry.get('OCGs')))]
      return { layers, when: this.inspect([event, categories === null ? null : listOf(categories).map(nameOf)]).digest }
    })
    const intents = asList(get('Intent')).map(nameOf)
    const intent = intents.length === 0 || intents.some((entry) => ['View', 'All'].includes(entry?.value)) ? [] : [`intent ${this.inspect(intents).digest}`]
    const usual = base === null || base.value === 'ON' ? [] : [`base ${base.value}`]
    const all = this.resolve(dictOf(properties).get('OCGs'))
    if (all !== null && !Array.isArray(all)) this.trouble |= MALFORMED
    const { trouble } = this
    // A lost entry of this list says nothing about the other layers. A page that uses it misses it anyway.
    const known = new Set([...asList(all).map((entry) => this.resolve(entry)), ...on, ...off, ...events.flatMap(({ layers }) => layers)])
    this.trouble = outer
    return {
      trouble,
      known,
      view: (layer) => [
        ...(off.has(layer) ? ['base OFF'] : on.has(layer) ? [] : usual), ...intent,
        ...events.filter((event) => event.layers.includes(layer)).map((event) => `on ${event.when}`),
      ].join(' '),
    }
  }

  readPages(unsupported) {
    const pages = []
    const pageEntries = []
    const seen = new Set()
    let complete = !this.damaged

    const visit = (node, inherited, depth) => {
      if (depth > MAX_DEPTH) throw new Error('document exceeds nesting limit')
      const dict = this.resolve(node)
      if (!(node instanceof Ref) || seen.has(node.number) || !(dict instanceof Map)) {
        complete = false
        return
      }
      seen.add(node.number)
      const own = { ...inherited }
      for (const key of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
        if (dict.has(key)) own[key] = dict.get(key)
      }
      const kids = this.resolve(dict.get('Kids'))
      const type = this.resolve(dict.get('Type'))
      if (!Array.isArray(kids)) {
        // A page group whose list was lost is not a page.
        if (dict.has('Kids') || dict.has('Count') || (type instanceof Name && type.value === 'Pages')) {
          complete = false
          return
        }
        if (pages.length === this.limits.maxPages) throw new Error('document exceeds maxPages')
        const index = pages.length
        pageEntries.push({ index, number: node.number, dict })
        pages.push(this.readPage(dict, own, index, unsupported))
        return
      }
      const start = pages.length
      for (const kid of kids) visit(kid, own, depth + 1)
      const count = this.resolve(dict.get('Count'))
      if (count !== pages.length - start) complete = false
    }

    const root = this.resolve(this.trailer.get('Root'))
    if (!(root instanceof Map) || !root.has('Pages')) return { pages, pageEntries, complete: false }
    visit(root.get('Pages'), {}, 0)
    return { pages, pageEntries, complete }
  }

  /**
   * Resolve internal page links (`Dest` and `GoTo` Link annotations) to 0-based page indices.
   * Read-only pass separate from page keys so page insertions shift targets without marking links edited.
   */
  readPageLinks(pageEntries) {
    const outer = this.trouble
    const links = []
    const pageIndexByRef = new Map()
    const pageIndexByDict = new Map()
    for (const { index, number, dict } of pageEntries) {
      pageIndexByRef.set(number, index)
      pageIndexByDict.set(dict, index)
    }
    const safeResolve = (value) => {
      try {
        return this.resolve(value ?? null)
      } catch (error) {
        if (error.message === 'invalid pdf structure') return null
        throw error
      }
    }
    let namedDests = null
    const getNamedDests = () => {
      if (namedDests !== null) return namedDests
      const catalogDests = new Map()
      const treeDests = new Map()
      namedDests = { catalogDests, treeDests }
      const maxWork = this.limits.maxObjects
      let work = 0
      const root = safeResolve(this.trailer.get('Root'))
      if (!(root instanceof Map)) return namedDests
      const rawCatalogDests = safeResolve(root.get('Dests'))
      if (rawCatalogDests instanceof Map) {
        for (const [key, value] of rawCatalogDests) {
          work += 1
          if (work > maxWork) break
          catalogDests.set(key, value)
        }
      }
      const namesDict = safeResolve(root.get('Names'))
      const rawTree = namesDict instanceof Map ? namesDict.get('Dests') : null
      if (rawTree !== undefined && rawTree !== null && work < maxWork) {
        const visitedRefs = new Set()
        const visitedMaps = new Set()
        const visitedNamesArrays = new Set()
        const visitedKidsArrays = new Set()
        const walk = (rawNode, depth) => {
          if (depth > MAX_DEPTH || work >= maxWork) return
          if (rawNode instanceof Ref) {
            if (visitedRefs.has(rawNode.number)) return
            visitedRefs.add(rawNode.number)
          }
          const node = safeResolve(rawNode)
          if (!(node instanceof Map) || visitedMaps.has(node)) return
          visitedMaps.add(node)
          work += 1
          const entries = safeResolve(node.get('Names'))
          if (Array.isArray(entries) && !visitedNamesArrays.has(entries)) {
            visitedNamesArrays.add(entries)
            for (let i = 0; i + 1 < entries.length && work < maxWork; i += 2) {
              work += 2
              const key = safeResolve(entries[i])
              if (key instanceof Text || key instanceof Name) {
                treeDests.set(key.value, entries[i + 1])
              }
            }
          }
          if (depth < MAX_DEPTH && work < maxWork) {
            const kids = safeResolve(node.get('Kids'))
            if (Array.isArray(kids) && !visitedKidsArrays.has(kids)) {
              visitedKidsArrays.add(kids)
              for (const kid of kids) {
                if (work >= maxWork) break
                work += 1
                walk(kid, depth + 1)
              }
            }
          }
        }
        walk(rawTree, 0)
      }
      return namedDests
    }
    const pageIndexOf = (rawPage) => {
      if (rawPage instanceof Ref && pageIndexByRef.has(rawPage.number)) {
        return pageIndexByRef.get(rawPage.number)
      }
      const resolved = safeResolve(rawPage)
      if (resolved instanceof Map && pageIndexByDict.has(resolved)) {
        return pageIndexByDict.get(resolved)
      }
      return null
    }
    const resolveDestination = (rawDest) => {
      const dest = safeResolve(rawDest)
      if (Array.isArray(dest)) {
        const targetPage = dest.length > 0 ? pageIndexOf(dest[0]) : null
        return targetPage === null ? { kind: 'unresolved', targetPage: null } : { kind: 'page', targetPage }
      }
      if (dest instanceof Name || dest instanceof Text) {
        const { catalogDests, treeDests } = getNamedDests()
        const entry = dest instanceof Name
          ? (catalogDests.has(dest.value) ? catalogDests.get(dest.value) : treeDests.get(dest.value))
          : (treeDests.has(dest.value) ? treeDests.get(dest.value) : catalogDests.get(dest.value))
        if (entry === undefined) return { kind: 'unresolved', targetPage: null }
        let target = safeResolve(entry)
        if (target instanceof Map) target = safeResolve(target.get('D'))
        const targetPage = Array.isArray(target) && target.length > 0 ? pageIndexOf(target[0]) : null
        return targetPage === null ? { kind: 'unresolved', targetPage: null } : { kind: 'named', targetPage }
      }
      return { kind: 'unresolved', targetPage: null }
    }
    const pushLink = (item) => {
      if (links.length >= MAX_PAGE_LINKS) throw new Error('document exceeds page link limit')
      links.push(item)
    }
    let scannedEntries = 0
    try {
      for (const { index: page, dict } of pageEntries) {
        const annots = safeResolve(dict.get('Annots'))
        if (!Array.isArray(annots)) continue
        let linkIndex = 0
        for (const entry of annots) {
          scannedEntries += 1
          if (scannedEntries > MAX_LINK_ENTRIES) throw new Error('document exceeds page link limit')
          const annot = safeResolve(entry)
          if (!(annot instanceof Map)) continue
          const subtype = safeResolve(annot.get('Subtype'))
          if (!(subtype instanceof Name && subtype.value === 'Link')) continue
          const link = linkIndex
          linkIndex += 1
          const rawDest = annot.get('Dest')
          if (rawDest !== undefined && rawDest !== null) {
            pushLink({ page, link, ...resolveDestination(rawDest) })
            continue
          }
          const rawAction = annot.get('A')
          if (rawAction !== undefined && rawAction !== null) {
            const action = safeResolve(rawAction)
            if (action instanceof Map) {
              const actionType = safeResolve(action.get('S'))
              if (actionType instanceof Name && actionType.value === 'GoTo') {
                pushLink({ page, link, ...resolveDestination(action.get('D')) })
              }
            }
          }
        }
      }
    } finally {
      this.trouble = outer
    }
    return links
  }

  /**
   * Extract opt-in page annotation notes (`/Contents`) and AcroForm field values (`/Fields` + page `/Widget`s).
   * Read-only pass separate from page keys so enabling it never changes page content keys.
   */
  readAnnotationsAndForms(pageEntries) {
    const outer = this.trouble
    const annotations = []
    const formFields = []
    const pageIndexByRef = new Map()
    const pageIndexByDict = new Map()
    for (const { index, number, dict } of pageEntries) {
      pageIndexByRef.set(number, index)
      pageIndexByDict.set(dict, index)
    }
    const safeResolve = (value) => {
      try {
        return this.resolve(value ?? null)
      } catch (error) {
        if (error.message === 'invalid pdf structure') return null
        throw error
      }
    }
    const pageIndexOf = (rawPage) => {
      if (rawPage instanceof Ref && pageIndexByRef.has(rawPage.number)) {
        return pageIndexByRef.get(rawPage.number)
      }
      const resolved = safeResolve(rawPage)
      if (resolved instanceof Map && pageIndexByDict.has(resolved)) {
        return pageIndexByDict.get(resolved)
      }
      return null
    }
    let annotEntries = 0
    let annotChars = 0
    const decodeAnnotText = (raw) => {
      if (annotChars + raw.length > MAX_ANNOT_TEXT) throw new Error('document exceeds annotation limit')
      const text = decodePdfTextString(raw)
      annotChars += text.length
      if (annotChars > MAX_ANNOT_TEXT) throw new Error('document exceeds annotation limit')
      return text
    }
    let fieldWork = 0
    let fieldChars = 0
    const chargeFieldWork = (amount = 1) => {
      fieldWork += amount
      if (fieldWork > MAX_FIELD_WORK) throw new Error('document exceeds form field limit')
    }
    const decodeFieldText = (raw) => {
      if (fieldChars + raw.length > MAX_FIELD_TEXT) throw new Error('document exceeds form field limit')
      const text = decodePdfTextString(raw)
      fieldChars += text.length
      if (fieldChars > MAX_FIELD_TEXT) throw new Error('document exceeds form field limit')
      return text
    }
    const decodeFieldValue = (rawVal) => {
      const val = safeResolve(rawVal)
      if (val instanceof Text) return decodeFieldText(val.value)
      if (val instanceof Name) {
        fieldChars += val.value.length
        if (fieldChars > MAX_FIELD_TEXT) throw new Error('document exceeds form field limit')
        return val.value
      }
      if (Array.isArray(val)) {
        const parts = []
        for (const item of val) {
          chargeFieldWork()
          const resolved = safeResolve(item)
          if (resolved instanceof Text) parts.push(decodeFieldText(resolved.value))
          else if (resolved instanceof Name) {
            fieldChars += resolved.value.length
            if (fieldChars > MAX_FIELD_TEXT) throw new Error('document exceeds form field limit')
            parts.push(resolved.value)
          }
        }
        return parts.length > 0 ? parts.join(', ') : null
      }
      return null
    }
    const widgetPageByDict = new Map()
    const pageWidgets = []
    try {
      for (const { index: page, dict } of pageEntries) {
        const annots = safeResolve(dict.get('Annots'))
        if (!Array.isArray(annots)) continue
        for (const entry of annots) {
          annotEntries += 1
          if (annotEntries > MAX_ANNOT_ENTRIES) throw new Error('document exceeds annotation limit')
          const annot = safeResolve(entry)
          if (!(annot instanceof Map)) continue
          const subtypeObj = safeResolve(annot.get('Subtype'))
          const subtype = subtypeObj instanceof Name ? subtypeObj.value : 'Unknown'
          if (subtype === 'Widget') {
            if (!widgetPageByDict.has(annot)) widgetPageByDict.set(annot, page)
            pageWidgets.push({ page, dict: annot })
          }
          const rawContents = safeResolve(annot.get('Contents'))
          if (rawContents instanceof Text) {
            const contents = decodeAnnotText(rawContents.value)
            if (contents.trim().length > 0) {
              if (annotations.length >= MAX_ANNOTATIONS) throw new Error('document exceeds annotation limit')
              let author = null
              if (subtype !== 'Widget') {
                const rawAuthor = safeResolve(annot.get('T'))
                if (rawAuthor instanceof Text) author = decodeAnnotText(rawAuthor.value) || null
              }
              annotations.push({ page, subtype, author, contents })
            }
          }
        }
      }

      const visitedFieldDicts = new Set()
      const visitedKidsArrays = new Set()
      const pageOfField = (dict) => (widgetPageByDict.has(dict) ? widgetPageByDict.get(dict) : pageIndexOf(dict.get('P')))
      const pushField = (field) => {
        if (formFields.length >= MAX_FORM_FIELDS) throw new Error('document exceeds form field limit')
        fieldChars += field.name.length + (field.value ? field.value.length : 0) + (field.state ? field.state.length : 0)
        if (fieldChars > MAX_FIELD_TEXT) throw new Error('document exceeds form field limit')
        formFields.push(field)
      }
      const collectAncestors = (startDict) => {
        const ancestors = []
        const seen = new Set([startDict])
        let cur = startDict
        for (let hop = 0; hop < MAX_DEPTH; hop += 1) {
          const parent = safeResolve(cur.get('Parent'))
          if (!(parent instanceof Map) || seen.has(parent)) break
          chargeFieldWork()
          seen.add(parent)
          ancestors.push(parent)
          cur = parent
        }
        const nameParts = []
        let fieldType = null
        let value = null
        for (let i = ancestors.length - 1; i >= 0; i -= 1) {
          const node = ancestors[i]
          const rawT = safeResolve(node.get('T'))
          if (rawT instanceof Text) {
            const part = decodeFieldText(rawT.value)
            if (part) nameParts.push(part)
          }
          const rawFt = safeResolve(node.get('FT'))
          if (rawFt instanceof Name) fieldType = rawFt.value
          if (node.has('V') && safeResolve(node.get('V')) !== null) value = decodeFieldValue(node.get('V'))
        }
        return { parentName: nameParts.join('.'), inheritedFt: fieldType, inheritedV: value }
      }
      const walkField = (rawField, parentName, inheritedFt, inheritedV, depth) => {
        if (depth > MAX_DEPTH) return
        chargeFieldWork()
        const dict = safeResolve(rawField)
        if (!(dict instanceof Map) || visitedFieldDicts.has(dict)) return
        visitedFieldDicts.add(dict)
        if (depth === 0 && !parentName && dict.has('Parent')) {
          ({ parentName, inheritedFt, inheritedV } = collectAncestors(dict))
        }
        const rawT = safeResolve(dict.get('T'))
        const ownT = rawT instanceof Text ? decodeFieldText(rawT.value) : null
        if (ownT && parentName) {
          fieldChars += parentName.length + 1
          if (fieldChars > MAX_FIELD_TEXT) throw new Error('document exceeds form field limit')
        }
        const name = ownT ? (parentName ? `${parentName}.${ownT}` : ownT) : parentName
        const rawFt = safeResolve(dict.get('FT'))
        const fieldType = rawFt instanceof Name ? rawFt.value : inheritedFt
        const value = dict.has('V') && safeResolve(dict.get('V')) !== null ? decodeFieldValue(dict.get('V')) : inheritedV
        const rawAs = safeResolve(dict.get('AS'))
        const state = rawAs instanceof Name ? rawAs.value : null
        const kids = safeResolve(dict.get('Kids'))
        if (Array.isArray(kids) && kids.length > 0 && depth < MAX_DEPTH && !visitedKidsArrays.has(kids)) {
          visitedKidsArrays.add(kids)
          const before = formFields.length
          for (const kid of kids) {
            chargeFieldWork()
            walkField(kid, name, fieldType, value, depth + 1)
          }
          if (formFields.length > before) return
        }
        if (name || fieldType !== null || value !== null || state !== null) {
          pushField({ page: pageOfField(dict), name, fieldType, value, state })
        }
      }

      const root = safeResolve(this.trailer.get('Root'))
      const acroForm = root instanceof Map ? safeResolve(root.get('AcroForm')) : null
      const fields = acroForm instanceof Map ? safeResolve(acroForm.get('Fields')) : null
      if (Array.isArray(fields)) {
        for (const field of fields) {
          chargeFieldWork()
          walkField(field, '', null, null, 0)
        }
      }

      for (const { page, dict } of pageWidgets) {
        if (visitedFieldDicts.has(dict)) continue
        visitedFieldDicts.add(dict)
        chargeFieldWork()
        const { parentName, inheritedFt, inheritedV } = collectAncestors(dict)
        const rawT = safeResolve(dict.get('T'))
        const ownT = rawT instanceof Text ? decodeFieldText(rawT.value) : null
        const name = ownT ? (parentName ? `${parentName}.${ownT}` : ownT) : parentName
        const rawFt = safeResolve(dict.get('FT'))
        const fieldType = rawFt instanceof Name ? rawFt.value : inheritedFt
        const value = dict.has('V') && safeResolve(dict.get('V')) !== null ? decodeFieldValue(dict.get('V')) : inheritedV
        const rawAs = safeResolve(dict.get('AS'))
        const state = rawAs instanceof Name ? rawAs.value : null
        if (name || fieldType !== null || value !== null || state !== null) {
          pushField({ page, name, fieldType, value, state })
        }
      }
    } finally {
      this.trouble = outer
    }
    return { annotations, formFields }
  }

  readPage(dict, inherited, index, unsupported) {
    const location = `page ${index + 1}`
    const contents = dict.get('Contents') ?? null
    const resolved = this.resolve(contents)
    // A page without content is blank. A page whose content is not in the file is unread.
    const streams = Array.isArray(resolved) ? resolved.map((s) => this.resolve(s)) : contents === null ? [] : [resolved]
    this.trouble = 0
    let isDecoded = true
    const oddSettings = []
    const parts = streams.map((stream) => {
      if (!(stream instanceof Stream)) {
        this.trouble |= stream === null ? MISSING : DAMAGED
        return ''
      }
      const { data, filter, odd } = this.decode(stream)
      if (data) {
        if (odd && this.glyphs) oddSettings.push(odd)
        return data.toString('latin1').replace(LIKE_ENCODED, 'decoded $&')
      }
      if (STREAM_TROUBLE.has(filter)) this.trouble |= STREAM_TROUBLE.get(filter)
      else unsupported.add('streamFilter', location)
      isDecoded = false
      return this.encoded(stream, filter, streams.length === 1)
    })
    const { place, ...layout } = this.readLayout(dict, inherited)
    const resources = this.inspect(inherited.Resources ?? null)
    const annotations = this.inspect(dict.get('Annots') ?? null)
    const below = resources.trouble | annotations.trouble
    if (below & UNDECODED) unsupported.add('streamFilter', `${location} resources`)
    const unread = UNREAD.filter(([bit]) => (this.trouble | below) & bit)
    for (const [, kind] of unread) unsupported.add(kind, location)
    const drawn = [sha256(Buffer.from(parts.join('\n'), 'latin1')), resources.digest]
    const facts = [...drawn, annotations.digest, ...place, ...oddSettings]
    const keys = unread.length > 0 || !this.glyphs ? null : this.glyphs.page({
      parts: isDecoded && oddSettings.length === 0 ? parts : null, resources: inherited.Resources, annotations: dict.get('Annots'), group: dict.get('Group'),
      place, bytes: facts, drawnBytes: [...drawn, ...oddSettings],
    })
    const page = {
      index,
      content: unread.length > 0 ? null : keys?.content ?? `sha256:${sha256(facts.join(' '))}`,
      ...layout,
      text: null,
      extractor: null,
    }
    // Read the actual streams, not the escaped lines used for the page key.
    const images = this.pageParts && new DrawnImages((image) => this.imageKey(image))
    if (this.pageText) this.pageText.push(page.content === null ? { status: 'unread', text: null } :
      readPageText(this, { Name, Text, Parser, Stream }, { streams, resources: inherited.Resources, images }))
    if (this.pageParts) this.pageParts.push(keys && { drawn: keys.drawn, marks: this.readMarks(dict.get('Annots')), images: images.digest(), links: this.readWebLinks(dict.get('Annots')) })
    return page
  }

  /** What a picture shows, without the name and the notes that programs store with it. */
  imageKey(image) {
    if (!(image instanceof Stream)) return sha256(`inline ${image}`)
    let key = this.imageKeys.get(image)
    if (!key) {
      this.inspect(image)
      const { encoding, data } = this.streams.get(image)
      const settings = new Map([...image.dict].filter(([name]) => ![...encoding, 'Name', 'Metadata', 'PieceInfo', 'LastModified'].includes(name)))
      key = sha256(`image ${this.inspect(settings).digest} ${data}`)
      this.imageKeys.set(image, key)
    }
    return key
  }

  /** The web addresses that a page links to, each one once, because a link over two lines has two annotations. */
  readWebLinks(value) {
    const found = new Set()
    try {
      for (const entry of asList(this.resolve(value ?? null))) {
        const action = this.resolve(this.resolve(entry)?.get('A'))
        const address = action instanceof Map ? this.resolve(action.get('URI')) : null
        if (address instanceof Text) found.add(address.value)
      }
    } catch {
      return null
    }
    return JSON.stringify([...found].sort())
  }

  /**
   * What each annotation of a page is besides its text or value (`rest`), and how it looks. Null if that can't be read.
   * It shows whether edited notes and form fields are all that changed on a page.
   */
  readMarks(value) {
    try {
      const list = this.resolve(value ?? null)
      if (list === null) return []
      return list.map((entry) => this.resolve(entry)).flatMap((annotation) => {
        const subtype = this.resolve(annotation.get('Subtype'))?.value
        // The window that opens for a note comes and goes with it.
        if (subtype === 'Popup') return []
        const note = this.resolve(annotation.get('Contents'))
        const kind = subtype === 'Widget' ? 'field' : note instanceof Text && note.value.trim() ? 'note' : 'other'
        const rest = new Map([...annotation].filter(([key]) => !OWN_VALUES[kind].includes(key) && !STAMPS.includes(key)))
        return [{ kind, rest: this.inspect(rest).digest, look: this.inspect([kind, ...OWN_VALUES[kind]].map((key) => annotation.get(key) ?? null)).digest }]
      })
    } catch {
      return null
    }
  }

  // The bytes of page content that is not decoded, with everything that says how to decode them.
  encoded(stream, filter, alone) {
    const [filters, params] = ['Filter', 'DecodeParms'].map((key) => asList(this.resolve(stream.dict.get(key))))
    const { digest, trouble } = this.inspect([filters, params])
    const names = filters.map((entry) => this.resolve(entry)).map((entry) => (entry instanceof Name ? entry.value : null))
    const plain = params.every((entry) => this.resolve(entry) === null)
    this.trouble |= trouble
    // Keys once named only the first filter. The two usual forms keep that key, so that stored manifests still fit:
    // one filter, and ASCII85 around Flate. ASCII85 alone is rare, and gets the longer key like all others.
    if (alone && plain && KNOWN_FILTERS.includes(filter) && (names.length === 1 ? names[0] !== 'ASCII85Decode' : names.join(' ') === 'ASCII85Decode FlateDecode')) return `${filter} ${stream.raw.toString('latin1')}`
    return ` ${digest} ${sha256(stream.raw)}`
  }

  // A page without a box or a rotation is allowed. One whose box or rotation can't be read is unread.
  readLayout(dict, inherited) {
    const outer = this.trouble
    this.trouble = 0
    const [crop, media] = [inherited.CropBox, inherited.MediaBox].map((entry) => this.resolve(entry))
    const box = crop ?? media
    // Any two opposite corners may be given. Lower left and upper right say the same.
    const [given, sheet] = [box, media].map((entry) => {
      const corners = Array.isArray(entry) ? entry.map((value) => this.resolve(value)) : []
      if (corners.length !== 4 || !corners.every(Number.isFinite)) return null
      return [0, 1].map((side) => Math.min(corners[side], corners[side + 2])).concat([2, 3].map((side) => Math.max(corners[side], corners[side - 2])))
    })
    const unit = this.resolve(dict.get('UserUnit')) ?? 1
    const rotation = this.resolve(inherited.Rotate) ?? 0
    const cut = given && sheet ? cutTo(sheet, given) : { shown: given, apart: false }
    const { shown } = cut
    // Numbers that can be read can still give a size that is too large for a number.
    const isSize = (value) => Number.isFinite(value) && value > 0
    const [width, height] = [0, 1].map((side) => (shown && isSize(unit) ? (shown[side + 2] - shown[side]) * unit : null))
    const turned = Number.isSafeInteger(rotation) && rotation % 90 === 0
    if (this.trouble === 0 && (!turned || !isSize(unit) || (media !== null && !sheet) || (box !== null && !(isSize(width) && isSize(height))))) this.trouble = MALFORMED
    this.trouble |= outer
    return {
      place: this.trouble === 0 ? placeOf(cut, sheet, unit) : [],
      rotation: turned ? ((rotation % 360) + 360) % 360 : 0,
      width: isSize(width) ? width : null,
      height: isSize(height) ? height : null,
    }
  }

  reportUnsupported(unsupported) {
    const actionKinds = {
      JavaScript: 'javascript',
      Launch: 'launchAction',
      URI: 'externalLink',
      GoToR: 'externalLink',
      SubmitForm: 'externalLink',
      ImportData: 'externalLink',
    }
    const typeKinds = { EmbeddedFile: 'embeddedFile', Filespec: 'embeddedFile', Sig: 'signature' }
    const mediaTypes = new Set(['RichMedia', '3D', 'Movie', 'Sound', 'Screen'])
    const nameOf = (value) => (value instanceof Name ? value.value : null)
    const visit = (value) => {
      if (value instanceof Stream) {
        if (value.dict.has('FFilter') || isExternal(value.dict)) unsupported.add('externalLink', 'document')
        visit(value.dict)
      } else if (Array.isArray(value)) {
        value.forEach(visit)
      } else if (value instanceof Map) {
        const kinds = new Set([
          Object.hasOwn(actionKinds, nameOf(value.get('S')) ?? '') ? actionKinds[nameOf(value.get('S'))] : null,
          Object.hasOwn(typeKinds, nameOf(value.get('Type')) ?? '') ? typeKinds[nameOf(value.get('Type'))] : null,
          value.has('JS') ? 'javascript' : null,
          value.has('XFA') ? 'xfa' : null,
          value.has('EF') ? 'embeddedFile' : null,
          mediaTypes.has(nameOf(value.get('Subtype'))) ? 'richMedia' : null,
        ])
        kinds.delete(null)
        for (const kind of kinds) unsupported.add(kind, 'document')
        for (const entry of value.values()) visit(entry)
      }
    }
    this.definitions.forEach(visit)
  }
}

function addText(pdf, pages, extractor) {
  const builtin = extractor === 'builtin'
  const name = builtin ? 'open-document-bundle-diff/pdf-text' : extractor.extractorName ?? 'custom'
  const supplied = builtin || pdf.trailer.has('Encrypt') ? null : extractor(Buffer.from(pdf.bytes))
  if (!builtin && !pdf.trailer.has('Encrypt') && (!Array.isArray(supplied) || supplied.length !== pages.length)) {
    throw new Error('invalid pdf text')
  }
  const statuses = pages.map((page, i) => {
    let { status, text } = pdf.pageText[i]
    if (supplied) {
      const value = supplied[i]
      if (value !== null && typeof value !== 'string') throw new Error('invalid pdf text')
      if (value?.trim() && page.content !== null) {
        status = 'text'
        text = value
      } else if (status === 'text') {
        status = 'undecoded'
        text = null
      }
    }
    page.text = text
    page.extractor = text === null ? null : name
    return status
  })
  return { extractor: name, pages: statuses }
}

export function readPdf(bytes, opts) {
  if (!bytes.subarray(0, 1024).includes('%PDF-')) throw invalid()
  const pdf = new PdfDocument(bytes, opts)
  const unsupported = new UnsupportedContent()
  const items = [{ id: 'pdf:file', label: 'Whole file', content: `sha256:${sha256(bytes)}` }]
  let result = { pages: [], pageEntries: [], complete: false }

  if (pdf.trailer.has('Encrypt')) {
    unsupported.add('encrypted', 'document')
  } else {
    pdf.reportUnsupported(unsupported)
    result = pdf.readPages(unsupported)
    if (!result.complete) unsupported.add('damagedStructure', 'document')
  }
  const textStatus = opts.pdfText && addText(pdf, result.pages, opts.pdfText)
  const pageLinks = opts.pageLinks ? (pdf.trailer.has('Encrypt') ? [] : pdf.readPageLinks(result.pageEntries)) : null
  const extractedAnnots = opts.annotations
    ? (pdf.trailer.has('Encrypt') ? { annotations: [], formFields: [] } : pdf.readAnnotationsAndForms(result.pageEntries))
    : null
  unsupported.add('textNotExtracted', 'document', result.pages.filter((page) => page.text === null).length)
  if (unsupported.complete) {
    const layout = result.pages.map(({ content, rotation, width, height }) => [content, rotation, width, height])
    items.push({ id: 'pdf:pages', label: 'Pages', content: `${pdf.glyphs ? 'glyphs:' : ''}sha256:${sha256(JSON.stringify(layout))}` })
  }
  return buildManifest({
    bytes, format: 'pdf', opts, items, unsupported,
    ...(pdf.glyphs && { fontKeys: pdf.glyphs.summary() }),
    ...(textStatus && { textStatus }),
    ...(pageLinks !== null && { pageLinks }),
    ...(extractedAnnots !== null && extractedAnnots),
    ...(pdf.pageParts && { pageParts: pdf.pageParts }),
    anythingRead: result.pages.some((page) => page.content !== null),
    pageSet: {
      document: JSON.stringify([opts.identity.scope, opts.identity.bundle]),
      version: opts.identity.version,
      complete: result.complete,
      pages: result.pages,
    },
  })
}
