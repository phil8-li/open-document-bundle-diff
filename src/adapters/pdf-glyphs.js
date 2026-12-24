import { digest, fail, glyphName, readCidCff, readCidWidths, readToUnicode, readTrueType } from './pdf-fonts.js'

// Keys for `fontKeys: 'glyphs'`. A page is read as a list of operators. Each string is replaced by what its characters
// draw and stand for, and each name of a font, picture or color by what it names, because exporters number both again.
// Everything else counts as it is written. A page with anything that is not understood is compared by its bytes.

// Characters, table entries and glyph data read for one file. Pages after that are compared by their bytes.
const MAX_WORK = 50_000_000
// Characters in the operators of one page, form or glyph. They are all held in memory at once.
const MAX_CONTENT = 8_000_000
const MAX_NESTING = 12
// Bytes of a map from codes to glyphs: two for each code of two bytes.
const MAX_GLYPH_MAP = 2 * 65536

const need = (condition) => condition || fail()
const TOKEN = /([\0\t\n\f\r ]+|%[^\r\n]*)|([+-]?(?:\d+\.?\d*|\.\d+))(?![^\0\t\n\f\r ()<>[\]/%])|(\/[^\0\t\n\f\r ()<>[\]{}/%]*)|(<<|>>|[[\]])|<([0-9A-Fa-f\0\t\n\f\r ]*)>|(\()|([A-Za-z'"][A-Za-z0-9*]*)(?![^\0\t\n\f\r ()<>[\]/%])/y
// Operators of ISO 32000-1, table 51, that stand for themselves. Pictures inside the content (`BI`) are not read.
const PLAIN = new Set('b B b* B* BMC BX c cm d d0 d1 EMC EX f F f* G g h i j J K k l M m MP n re RG rg ri s S SC sc T* Tc Td TD TL Tm Tr Ts Tw Tz v w W W* y'.split(' '))
const NAMED = new Map([['gs', 'ExtGState'], ['Do', 'XObject'], ['sh', 'Shading'], ['cs', 'ColorSpace'], ['CS', 'ColorSpace'], ['scn', 'Pattern'], ['SCN', 'Pattern'], ['BDC', 'Properties'], ['DP', 'Properties']])
const DEVICE_COLORS = ['/DeviceGray', '/DeviceRGB', '/DeviceCMYK', '/Pattern']
// Every other list of resources is hashed as a whole. `ProcSet` is obsolete and has no effect.
const READ_BY_NAME = ['Font', 'ProcSet', ...NAMED.values()]

// Codes that this reader and viewers could take for different characters.
const UNSURE = {
  WinAnsiEncoding: [0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d, 0xa0, 0xad],
  MacRomanEncoding: [0x7f, 0xad, 0xb0, 0xb2, 0xb3, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xbd, 0xc3, 0xc5, 0xc6, 0xca, 0xd7, 0xdb, 0xf0],
}
// Without an encoding, Quartz takes a code for the character of StandardEncoding. Only these are the same in Unicode.
const isStandard = (code) => code >= 32 && code < 127 && code !== 39 && code !== 96
const DECODERS = { WinAnsiEncoding: 'windows-1252', MacRomanEncoding: 'macintosh' }

export class GlyphKeys {
  /** `types` are the classes of `pdf.js` that stand for PDF values, and its parser. */
  constructor(pdf, types) {
    this.pdf = pdf
    this.types = types
    this.work = MAX_WORK
    this.spend = (amount) => {
      this.work -= amount
      need(this.work >= 0)
    }
    // Results by PDF object, with null for one that is not readable or not finished.
    this.results = new Map()
    this.depth = 0
    this.fonts = new Map()
    this.pagesByBytes = 0
  }

  summary() {
    return { kind: 'glyphs', fonts: this.fonts.size, fontsByBytes: [...this.fonts.values()].filter((byBytes) => byBytes).length, pagesByBytes: this.pagesByBytes }
  }

  /**
   * The key of a page that was read. `parts` is its decoded content, or null, and `bytes` what the page is compared by
   * if any of it is not understood.
   */
  page({ parts, resources, annotations, group, place, bytes }) {
    let facts
    try {
      need(parts !== null)
      facts = ['glyphs', this.draw(parts, this.resolve(resources)).digest, this.annotations(annotations)]
    } catch {
      // A damaged font can fail in any reader, and each failure has the same answer.
      this.pagesByBytes += 1
      facts = ['bytes', ...bytes]
    }
    return `glyphs:sha256:${digest(1, ...facts, this.hash(group), place)}`
  }

  resolve(value) {
    return this.pdf.resolve(value ?? null)
  }

  /** A number that must be whole, and be written like that. */
  whole(value) {
    const number = this.pdf.follow(value ?? null)
    return Number.isSafeInteger(number) ? number : fail()
  }

  hash(value) {
    return this.pdf.inspect(value ?? null).digest
  }

  isName(value, ...names) {
    return value instanceof this.types.Name && names.includes(value.value)
  }

  dict(value) {
    const found = this.resolve(value)
    return found instanceof Map ? found : fail()
  }

  without(dict, ...keys) {
    return this.hash(new Map([...dict].filter(([key]) => !keys.includes(key))))
  }

  numbers(value) {
    const list = this.resolve(value)
    return Array.isArray(list) ? list.map((entry) => this.resolve(entry)) : fail()
  }

  /** The decoded data of a stream that was decoded before, so it stays within the limits of the file. */
  data(stream) {
    need(stream instanceof this.types.Stream)
    return this.once(stream, 'data', () => {
      const { budget, limits } = this.pdf
      const { remaining } = budget
      budget.remaining = limits.maxUncompressedBytes
      try {
        const { data, odd } = this.pdf.decode(stream)
        need(!odd)
        return data ?? fail()
      } finally {
        budget.remaining = remaining
      }
    })
  }

  /** Read an object once. One that is needed to read itself, or that failed before, is not readable. */
  once(object, use, read) {
    const known = this.results.get(object) ?? new Map()
    this.results.set(object, known)
    if (!known.has(use)) {
      known.set(use, null)
      this.depth += 1
      try {
        need(this.depth <= MAX_NESTING)
        known.set(use, read())
      } finally {
        this.depth -= 1
      }
    }
    return known.get(use) ?? fail()
  }

  /** What a list of operators draws. `first` is its first operator, for the glyphs of a Type 3 font. */
  draw(parts, resources, isGlyph = false) {
    need(resources === null || resources instanceof Map)
    const source = parts.join('\n')
    need(source.length <= MAX_CONTENT)
    this.spend(source.length)
    // Viewers don't agree on whether a word ends where a part ends, so there must be a space, and nothing may go on after it.
    const ends = []
    for (const [i, part] of parts.slice(0, -1).entries()) {
      need(/[\0\t\n\f\r ]$/.test(part) || /^[\0\t\n\f\r ]/.test(parts[i + 1]) || part === '' || parts[i + 1] === '')
      ends.push((ends.at(-1) ?? -1) + 1 + part.length)
    }
    let passed = 0
    const out = [this.defaults(resources)]
    let operands = []
    let first = null
    let font = null
    let inText = false
    const saved = []
    for (let at = 0; at < source.length;) {
      TOKEN.lastIndex = at
      const match = TOKEN.exec(source) ?? fail()
      at = TOKEN.lastIndex
      const [, space, number, name, mark, hex, open, operator] = match
      while (ends[passed] < match.index) passed += 1
      if (space) {
        need(space[0] !== '%' || !(ends[passed] <= at))
        continue
      }
      if (number || name || mark) {
        operands.push(match[0])
        continue
      }
      if (hex !== undefined || open) {
        const parser = new this.types.Parser(source, match.index)
        operands.push({ text: parser.value().value, plain: Boolean(hex) || !source.slice(match.index, parser.at).includes('\r') })
        at = parser.at
        need(!(ends[passed] < at))
        continue
      }
      first ??= { operator, operands }
      need((operator === 'd0' || operator === 'd1') === (isGlyph && first.operands === operands))
      if (operator === 'Tf') {
        need(operands.length === 2 && operands[0][0] === '/' && Number.isFinite(Number(operands[1])))
        font = this.font(this.named(resources, 'Font', operands[0]) ?? fail())
        out.push(`{${font.frame}}`, operands[1])
      } else if (['Tj', 'TJ', "'", '"'].includes(operator)) {
        // Without a font of its own, this text has the font of whatever draws it.
        need(font !== null)
        checkText(operator, operands)
        for (const part of operands) out.push(part.text === undefined ? part : font.show(part.plain ? part.text : fail()))
      } else {
        if (operator === 'q') saved.push(font)
        else if (operator === 'Q') font = saved.length > 0 ? saved.pop() : fail()
        else if (operator === 'BT' || operator === 'ET') inText = inText === (operator === 'ET') ? !inText : fail()
        else if (!NAMED.has(operator)) need(PLAIN.has(operator))
        need(!inText || (operator !== 'q' && operator !== 'Q'))
        const target = NAMED.has(operator) ? this.target(operator, operands, resources) : null
        out.push(...operands.map((part, i) => (target?.at === i ? target.digest : part.text === undefined ? part : `(${Buffer.from(part.text, 'latin1').toString('hex')})`)))
      }
      out.push(operator)
      operands = []
    }
    need(operands.length === 0 && !inText)
    return { digest: digest(out.join(' ')), first }
  }

  /** Resources that count without being named: the color spaces that stand for device colors, and unknown lists. */
  defaults(resources) {
    if (resources === null) return ''
    const colors = this.resolve(resources.get('ColorSpace'))
    const usual = colors instanceof Map ? [...colors].filter(([key]) => key.startsWith('Default')) : []
    return `${this.hash(new Map(usual))} ${this.without(resources, ...READ_BY_NAME)}`
  }

  named(resources, list, name) {
    const entries = this.resolve(resources?.get(list))
    const key = name.slice(1).replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    return entries instanceof Map ? this.resolve(entries.get(key)) : null
  }

  /** What the operand of an operator names, and which operand that is. */
  target(operator, operands, resources) {
    const at = operands.length - 1
    const name = operands[at]
    if (typeof name !== 'string' || name[0] !== '/') return ['scn', 'SCN', 'BDC', 'DP'].includes(operator) ? null : fail()
    // Any other operand must not name something too, because its name is all that would count.
    if (operator === 'scn' || operator === 'SCN') need(operands.slice(0, -1).every((part) => Number.isFinite(Number(part))))
    else need(operator === 'BDC' || operator === 'DP' ? at === 1 && operands[0][0] === '/' : at === 0)
    const list = NAMED.get(operator)
    const found = this.named(resources, list, name)
    const usual = list === 'ColorSpace' && DEVICE_COLORS.includes(name) ? name : ''
    need(found !== null || usual)
    return { at, digest: `{${usual} ${found === null ? '' : this.resource(list, found)}}` }
  }

  resource(list, value) {
    const { Stream } = this.types
    if (list === 'XObject') {
      need(value instanceof Stream)
      const type = this.resolve(value.dict.get('Subtype'))
      return this.isName(type, 'Image') ? this.hash(value) : this.isName(type, 'Form') ? this.form(value) : fail()
    }
    if (list === 'Pattern' && value instanceof Stream) return this.form(value)
    if (list === 'ExtGState') return this.state(this.dict(value))
    return this.hash(value)
  }

  /** A form, a pattern that repeats, or the look of an annotation. */
  form(stream) {
    need(stream instanceof this.types.Stream)
    return this.once(stream, 'form', () => {
      const { digest: drawn } = this.draw([this.data(stream).toString('latin1')], this.resolve(stream.dict.get('Resources')))
      return digest('form', drawn, this.without(stream.dict, 'Length', 'Filter', 'DecodeParms', 'Resources'))
    })
  }

  state(dict) {
    need(!dict.has('Font'))
    const mask = this.resolve(dict.get('SMask'))
    if (!(mask instanceof Map)) return this.hash(dict)
    return digest('state', this.without(dict, 'SMask'), this.without(mask, 'G'), this.form(this.resolve(mask.get('G'))))
  }

  annotations(value) {
    const list = this.resolve(value)
    if (!Array.isArray(list)) return this.hash(list)
    return digest(list.map((entry) => {
      const annotation = this.dict(entry)
      const looks = this.resolve(annotation.get('AP'))
      if (!(looks instanceof Map)) return this.hash(annotation)
      const drawn = [...looks.keys()].sort().map((key) => {
        const look = this.resolve(looks.get(key))
        return [key, look instanceof Map ? [...look.keys()].sort().map((state) => [state, this.form(this.resolve(look.get(state)))]) : this.form(look)]
      })
      return [this.without(annotation, 'AP'), drawn]
    }))
  }

  /**
   * A font: `frame` is what counts for all of its characters, and `show` gives what a string draws. A font without a
   * program in the file, or one that is not understood, is compared as a whole, and its strings by their codes.
   */
  font(dict) {
    need(dict instanceof Map)
    const type = this.resolve(dict.get('Subtype'))
    try {
      const font = this.once(dict, 'font', () => {
        if (this.isName(type, 'Type0')) return this.compositeFont(dict)
        if (this.isName(type, 'TrueType')) return this.simpleFont(dict)
        return this.isName(type, 'Type3') ? this.drawnFont(dict) : fail()
      })
      this.fonts.set(dict, false)
      return font
    } catch {
      this.fonts.set(dict, true)
      // The glyphs of a Type 3 font can use what is around them, and then its own bytes don't say how it looks.
      need(!this.isName(type, 'Type3'))
      return { frame: `bytes ${this.hash(dict)}`, show: (text) => `(${Buffer.from(text, 'latin1').toString('hex')})` }
    }
  }

  /** A font whose strings are read in codes of `size` bytes. `glyph` gives everything that counts for one code. */
  reader(size, frame, dict, glyph) {
    const unicode = this.resolve(dict.get('ToUnicode'))
    const textOf = unicode === null ? () => null : this.once(unicode, `unicode ${size}`, () => readToUnicode(this.data(unicode).toString('latin1'), size, this.spend))
    const known = new Map()
    const show = (text) => {
      need(text.length % size === 0)
      this.spend(text.length)
      let out = ''
      for (let at = 0; at < text.length; at += size) {
        const code = size === 1 ? text.charCodeAt(at) : text.charCodeAt(at) * 256 + text.charCodeAt(at + 1)
        // Without a text, the code is all there is to copy or search for. Word spacing goes by the code, not by the character.
        if (!known.has(code)) known.set(code, digest(glyph(code), textOf(code) ?? code, size === 1 && code === 32))
        out += known.get(code)
      }
      return `{${out}}`
    }
    return { frame: digest(frame, unicode !== null), show }
  }

  /** The font program, and the facts of its descriptor that count for every glyph. */
  program(font, key) {
    const descriptor = this.dict(font.get('FontDescriptor'))
    const kinds = ['FontFile', 'FontFile2', 'FontFile3'].filter((entry) => descriptor.has(entry))
    need(kinds.length === 1 && kinds[0] === key)
    return { descriptor, stream: this.resolve(descriptor.get(key)), facts: this.descriptor(descriptor) }
  }

  // `CIDSet` and `CharSet` list the characters of a subset, and its name starts with six letters made up for it.
  descriptor(dict) {
    return [this.plainName(dict.get('FontName')), this.without(dict, 'FontFile', 'FontFile2', 'FontFile3', 'FontName', 'CIDSet', 'CharSet')]
  }

  plainName(value) {
    const name = this.resolve(value)
    return name instanceof this.types.Name ? name.value.replace(/^[A-Z]{6}\+/, '') : fail()
  }

  compositeFont(dict) {
    need(this.isName(this.resolve(dict.get('Encoding')), 'Identity-H'))
    const descendants = this.numbers(dict.get('DescendantFonts'))
    need(descendants.length === 1)
    const inner = this.dict(descendants[0])
    const type = this.resolve(inner.get('Subtype'))
    const isTrueType = this.isName(type, 'CIDFontType2')
    need(isTrueType || this.isName(type, 'CIDFontType0'))
    const { stream, facts } = this.program(inner, isTrueType ? 'FontFile2' : 'FontFile3')
    const list = (this.resolve(inner.get('W')) ?? []).map((entry) => this.pdf.follow(entry))
    const widthOf = readCidWidths(list, this.resolve(inner.get('DW')) ?? 1000, (width) => this.resolve(width), this.spend)
    let read
    let glyphOf = (cid) => cid
    if (isTrueType) {
      read = this.trueType(stream)
      const map = this.resolve(inner.get('CIDToGIDMap'))
      if (map instanceof this.types.Stream) {
        // Quartz draws other glyphs with a map that goes on after the last code.
        need(this.data(map).length <= MAX_GLYPH_MAP)
        glyphOf = (cid) => this.data(map).readUInt16BE(2 * cid)
      } else need(map === null || this.isName(map, 'Identity'))
    } else {
      need(stream instanceof this.types.Stream && this.isName(this.resolve(stream.dict.get('Subtype')), 'CIDFontType0C'))
      read = this.once(stream, 'cff', () => readCidCff(this.data(stream), this.spend))
    }
    const frame = [
      'composite', read.frame, facts, this.baseName(dict), this.plainName(inner.get('BaseFont')),
      this.without(dict, 'BaseFont', 'DescendantFonts', 'ToUnicode'), this.without(inner, 'BaseFont', 'FontDescriptor', 'W', 'DW', 'CIDToGIDMap'),
    ]
    return this.reader(2, frame, dict, (cid) => [read.glyph(glyphOf(cid)), widthOf(cid)])
  }

  baseName(dict) {
    return this.plainName(dict.get('BaseFont'))
  }

  trueType(stream) {
    need(stream instanceof this.types.Stream)
    return this.once(stream, 'truetype', () => readTrueType(this.data(stream), this.spend))
  }

  /**
   * A TrueType font with codes of one byte. Viewers choose a glyph in different ways, so the glyphs that every one of
   * these ways finds count together. A way that finds nothing makes the page fall back: what comes next differs too much.
   */
  simpleFont(dict) {
    const { descriptor, stream, facts } = this.program(dict, 'FontFile2')
    const read = this.trueType(stream)
    const maps = this.once(stream, 'cmap', () => read.cmap())
    need(maps.every(({ kind }) => ['1 0', '3 0', '3 1'].includes(kind)))
    const encoding = this.resolve(dict.get('Encoding'))
    const flags = this.resolve(descriptor.get('Flags'))
    need(Number.isSafeInteger(flags))
    const isSymbolic = (flags & 36) !== 32
    let characters = null
    if (encoding !== null) {
      need(this.isName(encoding, 'WinAnsiEncoding', 'MacRomanEncoding'))
      const all = Uint8Array.from({ length: 256 }, (_, code) => code)
      const [own, mac] = [DECODERS[encoding.value], 'macintosh'].map((label) => [...new TextDecoder(label).decode(all)])
      need(own.length === 256 && mac.length === 256)
      characters = own.map((char, code) => {
        if (code < 32 || UNSURE[encoding.value].includes(code)) return null
        const inMac = mac.indexOf(char)
        return { unicode: char.codePointAt(0), mac: inMac === -1 || UNSURE.MacRomanEncoding.includes(inMac) ? null : inMac, name: glyphName(char, inMac) }
      })
    } else need((flags & 36) === 4)
    const widthOf = this.widths(dict)
    const glyph = (code) => {
      const character = characters === null ? null : characters[code] ?? fail()
      const found = maps.map(({ kind, find }) => {
        const direct = [code, ...(kind === '3 0' ? [0xf000 + code] : [])].map(find)
        const byCharacter = character === null ? [] : [find(kind === '1 0' ? character.mac ?? fail() : character.unicode)]
        if (isSymbolic || kind === '3 0') need(direct.some((id) => id > 0))
        else need(byCharacter[0] > 0)
        if (character !== null && kind !== '3 0') need(byCharacter[0] > 0)
        if (character === null && kind === '3 1') need(isStandard(code))
        return [...direct, ...byCharacter].map((id) => (id === 0 ? null : read.glyph(id)))
      })
      // Viewers take the name of a character when they find it in no map, or only in one that they don't use.
      if (character !== null && read.named !== null) found.push(read.glyph(read.named(character.name) || fail()))
      return [found, widthOf(code), character?.unicode ?? null]
    }
    const frame = ['simple', read.frame, facts, this.baseName(dict), maps.map(({ kind, format }) => [kind, format]), this.without(dict, 'BaseFont', 'FontDescriptor', 'ToUnicode', 'FirstChar', 'LastChar', 'Widths')]
    return this.reader(1, frame, dict, glyph)
  }

  /**
   * The widths of a font with codes of one byte. Only those of the characters on a page count, so the whole table is
   * checked here: Quartz takes other widths for all of them when it refuses the first or the last code.
   */
  widths(dict) {
    const [first, last] = ['FirstChar', 'LastChar'].map((key) => this.whole(dict.get(key)))
    const widths = this.numbers(dict.get('Widths'))
    need(first >= 0 && first <= last && last <= 255 && widths.length === last - first + 1 && widths.every(Number.isFinite))
    return (code) => widths[code - first] ?? fail()
  }

  /** A Type 3 font, whose glyphs are drawn by operators. */
  drawnFont(dict) {
    const procedures = this.dict(dict.get('CharProcs'))
    const encoding = this.dict(dict.get('Encoding'))
    need(!encoding.has('BaseEncoding'))
    const names = new Map()
    let next = null
    for (const entry of (this.resolve(encoding.get('Differences')) ?? fail()).map((value) => this.pdf.follow(value))) {
      if (Number.isSafeInteger(entry)) next = entry
      else {
        need(next !== null && entry instanceof this.types.Name && !names.has(next))
        names.set(next, entry.value)
        next += 1
      }
    }
    this.spend(names.size)
    const widthOf = this.widths(dict)
    const matrix = this.numbers(dict.get('FontMatrix'))
    const corners = this.numbers(dict.get('FontBBox'))
    need(matrix.length === 6 && corners.length === 4 && [...matrix, ...corners].every(Number.isFinite))
    const box = straight(corners)
    need(box[0] < box[2] && box[1] < box[3])
    const resources = this.resolve(dict.get('Resources'))
    // The box of the font changes with its characters. It must hold every glyph that states a size, and then it has no effect.
    const drawn = new Map([...procedures].map(([name, value]) => {
      const { digest: look, first } = this.draw([this.data(this.resolve(value)).toString('latin1')], resources, true)
      const sizes = (first ?? fail()).operands.map(Number)
      need(sizes.length === (first.operator === 'd1' ? 6 : 2) && sizes.every(Number.isFinite))
      if (first.operator === 'd0') return [name, [look, box]]
      const own = straight(sizes.slice(2))
      need(own[0] === own[2] || own[1] === own[3] || (own[0] >= box[0] && own[1] >= box[1] && own[2] <= box[2] && own[3] <= box[3]))
      return [name, [look]]
    }))
    const about = dict.has('FontDescriptor') ? this.descriptor(this.dict(dict.get('FontDescriptor'))) : null
    const frame = ['drawn', matrix, about, this.without(dict, 'FontMatrix', 'FontBBox', 'FontDescriptor', 'ToUnicode', 'FirstChar', 'LastChar', 'Widths', 'Encoding', 'CharProcs', 'Resources')]
    return this.reader(1, frame, dict, (code) => {
      const name = names.get(code) ?? fail()
      return [name, drawn.get(name) ?? fail(), widthOf(code)]
    })
  }
}

const straight = ([a, b, c, d]) => [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]

/** The operands of the operators that show text (ISO 32000-1, table 109). */
function checkText(operator, operands) {
  const isText = (part) => part?.text !== undefined
  const isNumber = (part) => !isText(part) && Number.isFinite(Number(part))
  if (operator === 'TJ') need(operands[0] === '[' && operands.length >= 2 && operands.at(-1) === ']' && operands.slice(1, -1).every((part) => isText(part) || isNumber(part)))
  else if (operator === '"') need(operands.length === 3 && isNumber(operands[0]) && isNumber(operands[1]) && isText(operands[2]))
  else need(operands.length === 1 && isText(operands[0]))
}
