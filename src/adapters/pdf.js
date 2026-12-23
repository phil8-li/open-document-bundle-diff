import { inflateSync } from 'node:zlib'
import { ByteBudget, UnsupportedContent, buildManifest, sha256 } from './common.js'

// Reads PDF structure only: objects, streams and the page tree. It does not decode text, run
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

class Name {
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
  }
}
class Text {
  constructor(value) {
    this.value = value
  }
}

const invalid = () => new Error('invalid pdf structure')
// `decode` names these when a stream should be readable but is not.
const DAMAGE = new Set(['damaged', 'invalid', 'predictor'])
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
    return Number(token)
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

function undoPredictor(data, params) {
  const number = (key, fallback) => (Number.isSafeInteger(params.get(key)) ? params.get(key) : fallback)
  const predictor = number('Predictor', 1)
  if (predictor === 1) return data
  if (predictor < 10) return null
  const pixelBytes = Math.max(1, (number('Colors', 1) * number('BitsPerComponent', 8)) >> 3)
  const rowBytes = Math.ceil((number('Columns', 1) * number('Colors', 1) * number('BitsPerComponent', 8)) / 8)
  if (!(rowBytes > 0) || data.length % (rowBytes + 1) !== 0) return null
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

class PdfDocument {
  constructor(bytes, limits) {
    this.bytes = bytes
    this.limits = limits
    this.budget = new ByteBudget(limits)
    this.objects = new Map()
    // Every definition, including replaced ones, so hidden active content is still reported.
    this.definitions = []
    this.trailer = new Map()
    this.damaged = false
    this.digests = new Map()
    this.troubles = new Map()
    this.trouble = 0
    this.parseAllowance = MAX_REREAD * bytes.length + 1024
    this.readObjects(bytes.toString('latin1'))
  }

  spendParsing(characters) {
    this.parseAllowance -= characters
    if (this.parseAllowance < 0) throw new Error('document exceeds parsing limit')
  }

  define(number, value) {
    if (this.definitions.length >= this.limits.maxObjects) throw new Error('document exceeds maxObjects')
    this.definitions.push(value)
    this.objects.set(number, value)
  }

  readObjects(source) {
    // Lengths stored as separate objects, so a stream can be cut exactly.
    const integers = new Map()
    for (const match of source.matchAll(/(\d{1,10})[\s\0]{1,20}\d{1,5}[\s\0]{1,20}obj[\s\0]{0,20}(\d{1,10})[\s\0]{0,20}endobj/g)) {
      integers.set(Number(match[1]), Number(match[2]))
    }
    const definedIn = new Map()
    let revision = 0
    const marker = /(?<!\d)(\d{1,10})[\s\0]{1,20}\d{1,5}[\s\0]{1,20}obj(?![a-zA-Z])|(?<![a-zA-Z])trailer(?![a-zA-Z])/g
    for (let match; (match = marker.exec(source)); ) {
      const parser = new Parser(source, marker.lastIndex)
      let value
      try {
        value = parser.value()
        if (match[1] !== undefined && value instanceof Map) value = this.readStream(parser, value, integers)
      } catch (error) {
        if (error.message !== 'invalid pdf structure') throw error
        this.damaged = true
        this.spendParsing(parser.at - marker.lastIndex)
        continue
      }
      this.spendParsing(parser.at - marker.lastIndex)
      marker.lastIndex = parser.at
      if (match[1] === undefined) {
        if (value instanceof Map) this.mergeTrailer(value)
        revision += 1
        continue
      }
      // Damage to a header can give an object the number of another one and hide that one. Three signs:
      // digits cut off, no `endobj` after the object before it, or a second definition before the
      // next trailer. Only a later update may define an object again.
      if (!/(?:^|[\s\0]|endobj|endstream)$/.test(source.slice(Math.max(0, match.index - 9), match.index))) this.damaged = true
      const number = Number(match[1])
      const ending = /[\s\0]{0,20}endobj/y
      ending.lastIndex = parser.at
      if (definedIn.get(number) === revision || !ending.test(source)) this.damaged = true
      definedIn.set(number, revision)
      this.define(number, value)
      if (value instanceof Stream) {
        const type = value.dict.get('Type')
        if (type instanceof Name && type.value === 'XRef') {
          this.mergeTrailer(value.dict)
          revision += 1
        }
        if (type instanceof Name && type.value === 'ObjStm') this.readObjectStream(value)
      }
    }
  }

  mergeTrailer(dict) {
    for (const key of ['Root', 'Encrypt']) if (dict.has(key)) this.trailer.set(key, dict.get(key))
  }

  readStream(parser, dict, integers) {
    const { source } = parser
    const opening = /[\s\0]{0,20}stream(\r\n|\n|\r)/y
    opening.lastIndex = parser.at
    if (!opening.test(source)) return dict
    const start = opening.lastIndex
    let length = dict.get('Length')
    if (length instanceof Ref) length = integers.get(length.number)
    let end = start + length
    const closing = /[\s\0]{0,4}endstream/y
    closing.lastIndex = Number.isSafeInteger(end) ? end : source.length
    if (!Number.isSafeInteger(end) || end > source.length || !closing.test(source)) {
      end = source.indexOf('endstream', start)
      if (end === -1) {
        parser.at = source.length
        throw invalid()
      }
      closing.lastIndex = end
      closing.test(source)
      if (source[end - 1] === '\n') end -= 1
      if (source[end - 1] === '\r') end -= 1
      end = Math.max(start, end)
    }
    parser.at = closing.lastIndex
    return new Stream(dict, this.bytes.subarray(start, end))
  }

  readObjectStream(stream) {
    const { data } = this.decode(stream)
    const count = this.resolve(stream.dict.get('N'))
    const first = this.resolve(stream.dict.get('First'))
    if (!data || !Number.isSafeInteger(count) || !Number.isSafeInteger(first)) {
      this.damaged = true
      return
    }
    this.parseAllowance += MAX_REREAD * data.length
    const source = data.toString('latin1')
    const header = source.slice(0, first).trim().split(/[\s\0]+/).map(Number)
    if (header.length < count * 2) {
      this.damaged = true
      return
    }
    for (let i = 0; i < count; i += 1) {
      const [number, offset] = [header[2 * i], header[2 * i + 1]]
      if (!Number.isSafeInteger(number) || !Number.isSafeInteger(offset)) throw invalid()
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
    for (let hops = 0; value instanceof Ref; hops += 1) {
      if (hops > 10) throw invalid()
      value = this.objects.get(value.number) ?? null
    }
    return value ?? null
  }

  // `data` is the decoded bytes, or null with `filter` naming what could not be decoded.
  decode(stream) {
    const list = (value) => (Array.isArray(value) ? value : value === null ? [] : [value])
    const filters = list(this.resolve(stream.dict.get('Filter') ?? stream.dict.get('F')))
    const params = list(this.resolve(stream.dict.get('DecodeParms')))
    let data = stream.raw
    for (const [i, rawFilter] of filters.entries()) {
      const filter = this.resolve(rawFilter)
      if (!(filter instanceof Name)) return { data: null, filter: 'invalid' }
      if (filter.value !== 'FlateDecode' && filter.value !== 'Fl') return { data: null, filter: filter.value }
      const allowed = Math.max(1024 * 1024, data.length * this.limits.maxCompressionRatio)
      const cap = Math.min(allowed, Math.max(1, this.budget.remaining))
      try {
        data = inflateSync(data, { maxOutputLength: cap })
      } catch (error) {
        if (error.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new Error(`document exceeds ${cap === allowed ? 'maxCompressionRatio' : 'maxUncompressedBytes'}`)
        }
        return { data: null, filter: 'damaged' }
      }
      this.budget.spend(data.length)
      const param = this.resolve(params[i])
      if (param instanceof Map) data = undoPredictor(data, param)
      if (!data) return { data: null, filter: 'predictor' }
    }
    return { data, filter: null }
  }

  /** Hash a value and report what below it could not be read. */
  inspect(value) {
    this.trouble = 0
    return { digest: this.digest(value), trouble: this.trouble }
  }

  // Runs `hash` once per key and remembers its result together with the trouble it met.
  remember(key, hash) {
    if (!this.digests.has(key)) {
      const outer = this.trouble
      this.trouble = 0
      const digest = hash()
      this.digests.set(key, digest)
      this.troubles.set(key, this.trouble)
      this.trouble = outer
    }
    this.trouble |= this.troubles.get(key) ?? 0
    return this.digests.get(key)
  }

  /**
   * Hash a value by meaning. Object numbers change when a file is saved again, so references
   * are replaced by the hash of what they point to.
   */
  digest(value, depth = 0) {
    if (depth > MAX_DEPTH) throw new Error('document exceeds nesting limit')
    if (value instanceof Ref) {
      const { number } = value
      if (!this.objects.has(number)) this.trouble |= MISSING
      return this.remember(number, () => {
        this.digests.set(number, 'cycle')
        return this.digest(this.objects.get(number) ?? null, depth + 1)
      })
    }
    if (value instanceof Stream) {
      const { data, filter } = this.decode(value)
      if (!data) this.trouble |= DAMAGE.has(filter) ? DAMAGED : UNDECODED
      const encoding = data ? ['Length', 'Filter', 'DecodeParms'] : ['Length']
      const dict = new Map([...value.dict].filter(([key]) => !encoding.includes(key)))
      return sha256(`stream ${this.digest(dict, depth + 1)} ${filter} ${sha256(data ?? value.raw)}`)
    }
    if (value instanceof Map) {
      const type = value.get('Type')
      if (type instanceof Name && (type.value === 'Page' || type.value === 'Pages')) return 'page'
      // Pages often inherit one resources dictionary.
      return this.remember(value, () => {
        const keys = [...value.keys()].filter((key) => !['Parent', 'P', 'StructParent', 'StructParents'].includes(key))
        const parts = keys.sort().map((key) => [key, this.digest(value.get(key), depth + 1)])
        return sha256(`dict ${JSON.stringify(parts)}`)
      })
    }
    if (Array.isArray(value)) {
      return sha256(`array ${JSON.stringify(value.map((entry) => this.digest(entry, depth + 1)))}`)
    }
    if (value instanceof Name) return `/${value.value}`
    if (value instanceof Text) return sha256(`text ${value.value}`)
    return String(value)
  }

  readPages(unsupported) {
    const pages = []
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
        pages.push(this.readPage(dict, own, pages.length, unsupported))
        return
      }
      const start = pages.length
      for (const kid of kids) visit(kid, own, depth + 1)
      const count = this.resolve(dict.get('Count'))
      if (count !== pages.length - start) complete = false
    }

    const root = this.resolve(this.trailer.get('Root'))
    if (!(root instanceof Map) || !root.has('Pages')) return { pages, complete: false }
    visit(root.get('Pages'), {}, 0)
    return { pages, complete }
  }

  readPage(dict, inherited, index, unsupported) {
    const location = `page ${index + 1}`
    const contents = dict.get('Contents') ?? null
    const resolved = this.resolve(contents)
    // A page without content is blank. A page whose content is not in the file is unread.
    const streams = Array.isArray(resolved) ? resolved.map((s) => this.resolve(s)) : contents === null ? [] : [resolved]
    let trouble = 0
    const parts = streams.map((stream) => {
      if (!(stream instanceof Stream)) {
        trouble |= stream === null ? MISSING : DAMAGED
        return ''
      }
      const { data, filter } = this.decode(stream)
      if (data) return data.toString('latin1')
      if (DAMAGE.has(filter)) trouble |= DAMAGED
      else unsupported.add('streamFilter', location)
      return `${filter} ${stream.raw.toString('latin1')}`
    })

    const box = this.resolve(inherited.CropBox) ?? this.resolve(inherited.MediaBox)
    const corners = Array.isArray(box) ? box.map((value) => this.resolve(value)) : []
    const measured = corners.length === 4 && corners.every(Number.isFinite)
    const unit = Number.isFinite(this.resolve(dict.get('UserUnit'))) ? this.resolve(dict.get('UserUnit')) : 1
    const width = measured ? Math.abs(corners[2] - corners[0]) * unit : null
    const height = measured ? Math.abs(corners[3] - corners[1]) * unit : null
    const rotation = this.resolve(inherited.Rotate) ?? 0
    const resources = this.inspect(inherited.Resources ?? null)
    const annotations = this.inspect(dict.get('Annots') ?? null)
    const below = resources.trouble | annotations.trouble
    trouble |= below & ~UNDECODED
    if (below & UNDECODED) unsupported.add('streamFilter', `${location} resources`)
    if (trouble & DAMAGED) unsupported.add('damagedStream', location)
    if (trouble & MISSING) unsupported.add('missingPart', location)
    const facts = [sha256(Buffer.from(parts.join('\n'), 'latin1')), resources.digest, annotations.digest]
    return {
      index,
      content: trouble === 0 ? `sha256:${sha256(facts.join(' '))}` : null,
      rotation: Number.isSafeInteger(rotation) && rotation % 90 === 0 ? ((rotation % 360) + 360) % 360 : 0,
      width: width > 0 ? width : null,
      height: height > 0 ? height : null,
      text: null,
      extractor: null,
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
        if (value.dict.has('FFilter') || value.dict.get('F') instanceof Text) unsupported.add('externalLink', 'document')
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

export function readPdf(bytes, opts) {
  if (!bytes.subarray(0, 1024).includes('%PDF-')) throw invalid()
  const pdf = new PdfDocument(bytes, opts.limits)
  const unsupported = new UnsupportedContent()
  const items = [{ id: 'pdf:file', label: 'Whole file', content: `sha256:${sha256(bytes)}` }]
  let result = { pages: [], complete: false }

  if (pdf.trailer.has('Encrypt')) {
    unsupported.add('encrypted', 'document')
  } else {
    pdf.reportUnsupported(unsupported)
    // Fonts and forms are not decoded, so page text must come from a separate extractor.
    result = pdf.readPages(unsupported)
    unsupported.add('textNotExtracted', 'document', result.pages.length)
    if (!result.complete) unsupported.add('damagedStructure', 'document')
  }
  if (unsupported.complete) {
    const layout = result.pages.map(({ content, rotation, width, height }) => [content, rotation, width, height])
    items.push({ id: 'pdf:pages', label: 'Pages', content: `sha256:${sha256(JSON.stringify(layout))}` })
  }
  return buildManifest({
    bytes, format: 'pdf', opts, items, unsupported,
    anythingRead: result.pages.some((page) => page.content !== null),
    pageSet: {
      document: JSON.stringify([opts.identity.scope, opts.identity.bundle]),
      version: opts.identity.version,
      complete: result.complete,
      pages: result.pages,
    },
  })
}
