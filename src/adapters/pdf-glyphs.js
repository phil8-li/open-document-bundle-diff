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

// Exact bounded dyadic rational arithmetic for cancelling axis-aligned `cm` translations
// (e.g. Chrome/Skia page-offset `cm` paired with cancelling `Tm` or path coordinates).
// Every accepted value is exact in IEEE-754 float32 and float64 (`den` power of 2 <= 1024, |num| <= 2^24, |val| <= 1e5).
const MAX_RAT_DIGITS = 16
const MAX_RAT_VAL = 100_000n
const MAX_RAT_DEN = 1024n
const MAX_F32_INT = 1n << 24n
const RAT_ZERO = { num: 0n, den: 1n }
const RAT_ONE = { num: 1n, den: 1n }
const NUMBER_TOKEN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/
const POINT_OPS = new Map([['m', 2], ['l', 2], ['v', 4], ['y', 4], ['c', 6]])
const CTM_ARITY = new Map([['cm', 6], ['Tm', 6], ['re', 4], ...POINT_OPS])
const UNCANCELLABLE = Symbol('uncancellable')

function gcdBig(a, b) {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b !== 0n) {
    const t = a % b
    a = b
    b = t
  }
  return a
}

function makeRat(num, den) {
  if (den === 0n) return null
  if (num === 0n) return RAT_ZERO
  if (den < 0n) { num = -num; den = -den }
  const g = gcdBig(num, den)
  num /= g
  den /= g
  const absNum = num < 0n ? -num : num
  if (den > MAX_RAT_DEN || (den & (den - 1n)) !== 0n) return null
  if (absNum > MAX_F32_INT || absNum > MAX_RAT_VAL * den) return null
  return { num, den }
}

function parseRat(token) {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_RAT_DIGITS) return null
  let s = token
  let neg = false
  if (s[0] === '-') { neg = true; s = s.slice(1) }
  else if (s[0] === '+') s = s.slice(1)
  const dot = s.indexOf('.')
  if (dot === -1) {
    if (!/^\d+$/.test(s)) return null
    const n = BigInt(s)
    return n === 0n ? RAT_ZERO : makeRat(neg ? -n : n, 1n)
  }
  const intPart = s.slice(0, dot)
  const fracPart = s.slice(dot + 1)
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart) || (intPart.length === 0 && fracPart.length === 0)) return null
  const n = BigInt(intPart + fracPart)
  if (n === 0n) return RAT_ZERO
  return makeRat(neg ? -n : n, 10n ** BigInt(fracPart.length))
}

function addRat(a, b) {
  if (a.num === 0n) return b
  if (b.num === 0n) return a
  return makeRat(a.num * b.den + b.num * a.den, a.den * b.den)
}

function mulRat(a, b) {
  if (a.num === 0n || b.num === 0n) return RAT_ZERO
  return makeRat(a.num * b.num, a.den * b.den)
}

function divRat(a, b) {
  if (b.num === 0n) return null
  if (a.num === 0n) return RAT_ZERO
  return makeRat(a.num * b.den, a.den * b.num)
}

function formatDec(r) {
  if (r.den === 1n) return r.num.toString()
  let k = 0
  let d = r.den
  while (d > 1n) { d >>= 1n; k += 1 }
  const neg = r.num < 0n
  const abs = neg ? -r.num : r.num
  const scaled = (abs * (5n ** BigInt(k))).toString().padStart(k + 1, '0')
  const intPart = scaled.slice(0, -k)
  const fracPart = scaled.slice(-k).replace(/0+$/, '')
  return `${neg ? '-' : ''}${intPart}${fracPart ? `.${fracPart}` : ''}`
}

function isNumberToken(token) {
  return typeof token === 'string' && NUMBER_TOKEN.test(token)
}

function shiftCoord(token, offset, scale) {
  if (offset.num === 0n) return token
  const r = parseRat(token)
  if (!r) return null
  const shifted = addRat(r, offset)
  if (!shifted) return null
  if (!mulRat(scale, r) || !mulRat(scale, shifted)) return null
  return formatDec(shifted)
}

export class GlyphKeys {
  /** `types` are the classes of `pdf.js` that stand for PDF values, and its parser. */
  constructor(pdf, types, normalizeOffsets = false) {
    this.pdf = pdf
    this.normalizeOffsets = normalizeOffsets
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
    return { kind: 'glyphs', fonts: this.fonts.size, fontsByBytes: [...this.fonts.values()].filter((byBytes) => byBytes).length, pagesByBytes: this.pagesByBytes, ...(this.normalizeOffsets && { normalizeOffsets: true }) }
  }

  /**
   * The key of a page that was read. `parts` is its decoded content, or null, and `bytes` what the page is compared by
   * if any of it is not understood. `drawn` covers the same without the annotations, which `drawnBytes` leaves out too.
   */
  page({ parts, resources, annotations, group, place, bytes, drawnBytes }) {
    let facts
    let drawn = ['bytes', ...drawnBytes]
    try {
      need(parts !== null)
      const look = this.draw(parts, this.resolve(resources)).digest
      drawn = ['glyphs', look]
      facts = ['glyphs', look, this.annotations(annotations)]
    } catch {
      // A damaged font can fail in any reader, and each failure has the same answer.
      this.pagesByBytes += 1
      facts = ['bytes', ...bytes]
    }
    const rest = [this.hash(group), place]
    return { content: `glyphs:sha256:${digest(1, ...facts, ...rest)}`, drawn: digest('drawn', ...drawn, ...rest) }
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
    // Without the option, every key stays as it was before offsets were looked at, so stored keys still fit.
    if (!this.normalizeOffsets) return this.drawPass(parts, resources, isGlyph, false)
    try {
      return this.drawPass(parts, resources, isGlyph, true)
    } catch (error) {
      if (error === UNCANCELLABLE) return this.drawPass(parts, resources, isGlyph, false)
      throw error
    }
  }

  drawPass(parts, resources, isGlyph, cancelOffsets) {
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
    let ox = RAT_ZERO
    let oy = RAT_ZERO
    let sx = RAT_ONE
    let sy = RAT_ONE
    let offsetUsed = false
    let needInitTm = false
    const saved = []
    const hasOffset = () => ox.num !== 0n || oy.num !== 0n
    const flushOffset = () => {
      if (!hasOffset()) return
      out.push('1', '0', '0', '1', formatDec(ox), formatDec(oy), 'cm')
      ox = RAT_ZERO
      oy = RAT_ZERO
      sx = RAT_ONE
      sy = RAT_ONE
    }
    const flushInitTm = () => {
      if (!needInitTm) return
      out.push('1', '0', '0', '1', formatDec(ox), formatDec(oy), 'Tm')
      needInitTm = false
    }
    const rawOp = (part) => (part.text === undefined ? part : `(${Buffer.from(part.text, 'latin1').toString('hex')})`)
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
        out.push(`{${font.frame}}`, operands[1], operator)
      } else if (['Tj', 'TJ', "'", '"'].includes(operator)) {
        // Without a font of its own, this text has the font of whatever draws it.
        need(font !== null)
        if (hasOffset() || offsetUsed) need(inText)
        checkText(operator, operands)
        flushInitTm()
        for (const part of operands) out.push(part.text === undefined ? part : font.show(part.plain ? part.text : fail()))
        out.push(operator)
      } else if (cancelOffsets && operator === 'cm' && !inText && operands.length === 6) {
        const parsed = operands.map(parseRat)
        const pending = hasOffset()
        if (pending && !operands.every(isNumberToken)) fail()
        const e1 = parsed[4] && addRat(parsed[4], ox)
        const f1 = parsed[5] && addRat(parsed[5], oy)
        const scaleExact = !pending || Boolean(
          parsed[4] && parsed[5] && e1 && f1
          && mulRat(sx, parsed[4]) && mulRat(sx, e1)
          && mulRat(sy, parsed[5]) && mulRat(sy, f1),
        )
        if (parsed.every(Boolean) && e1 && f1 && scaleExact) {
          const [a, b, c, d] = parsed
          if (b.num === 0n && c.num === 0n && a.num !== 0n && d.num !== 0n && (pending || e1.num !== 0n || f1.num !== 0n)) {
            const newOx = divRat(e1, a)
            const newOy = divRat(f1, d)
            const newSx = pending ? mulRat(sx, a) : a
            const newSy = pending ? mulRat(sy, d) : d
            if (newOx && newOy && newSx && newSy) {
              ox = newOx
              oy = newOy
              sx = newSx
              sy = newSy
              offsetUsed = true
              if (a.num !== a.den || d.num !== d.den) {
                out.push(formatDec(a), '0', '0', formatDec(d), '0', '0', 'cm')
              }
              operands = []
              continue
            }
          }
          if (pending) {
            out.push(formatDec(a), formatDec(b), formatDec(c), formatDec(d), formatDec(e1), formatDec(f1), 'cm')
            ox = RAT_ZERO
            oy = RAT_ZERO
            sx = RAT_ONE
            sy = RAT_ONE
            operands = []
            continue
          }
        }
        flushOffset()
        out.push(...operands.map(rawOp), operator)
      } else if (cancelOffsets && hasOffset() && operator === 'Tm' && operands.length === 6) {
        need(inText)
        need(operands.every(isNumberToken))
        needInitTm = false
        const e1 = shiftCoord(operands[4], ox, sx)
        const f1 = shiftCoord(operands[5], oy, sy)
        if (e1 === null || f1 === null) throw UNCANCELLABLE
        out.push(operands[0], operands[1], operands[2], operands[3], e1, f1, 'Tm')
      } else if (cancelOffsets && hasOffset() && operator === 're' && operands.length === 4) {
        need(operands.every(isNumberToken))
        const x1 = shiftCoord(operands[0], ox, sx)
        const y1 = shiftCoord(operands[1], oy, sy)
        if (x1 === null || y1 === null) throw UNCANCELLABLE
        out.push(x1, y1, operands[2], operands[3], 're')
      } else if (cancelOffsets && hasOffset() && POINT_OPS.has(operator) && operands.length === POINT_OPS.get(operator)) {
        need(operands.every(isNumberToken))
        const shifted = []
        for (let i = 0; i < operands.length; i += 2) {
          const sx1 = shiftCoord(operands[i], ox, sx)
          const sy1 = shiftCoord(operands[i + 1], oy, sy)
          if (sx1 === null || sy1 === null) throw UNCANCELLABLE
          shifted.push(sx1, sy1)
        }
        out.push(...shifted, operator)
      } else {
        if (operator === 'q') {
          if (hasOffset() || offsetUsed) need(operands.length === 0)
          saved.push({ font, ox, oy, sx, sy })
        } else if (operator === 'Q') {
          if (hasOffset() || offsetUsed) need(operands.length === 0)
          ;({ font, ox, oy, sx, sy } = saved.length > 0 ? saved.pop() : fail())
        } else if (operator === 'BT' || operator === 'ET') {
          if (hasOffset() || offsetUsed) need(operands.length === 0)
          inText = inText === (operator === 'ET') ? !inText : fail()
          needInitTm = operator === 'BT' && hasOffset()
        } else if (!NAMED.has(operator)) need(PLAIN.has(operator))
        need(!inText || (operator !== 'q' && operator !== 'Q'))
        if (hasOffset() || offsetUsed) {
          if (CTM_ARITY.has(operator)) {
            need(!hasOffset())
            need(operands.length === CTM_ARITY.get(operator))
            if (operator === 'cm') need(!inText)
            if (operator === 'Tm') need(inText)
          } else if (operator === 'Td' || operator === 'TD') {
            need(inText && operands.length === 2)
          } else if (operator === 'T*') {
            need(inText && operands.length === 0)
          }
        }
        if (operator === 'Td' || operator === 'TD' || operator === 'T*') flushInitTm()
        const target = NAMED.has(operator) ? this.target(operator, operands, resources) : null
        if ((hasOffset() || offsetUsed) && (operator === 'scn' || operator === 'SCN') && target === null) {
          need(!operands.some((part) => typeof part === 'string' && part[0] === '/'))
        }
        if (hasOffset()) {
          if (operator === 'Do' || operator === 'sh' || ((operator === 'scn' || operator === 'SCN') && target !== null)) {
            need(!inText)
            flushOffset()
          } else if (operator === 'gs' && target?.needsCtm) {
            need(!inText)
            flushOffset()
          }
        }
        out.push(...operands.map((part, i) => (target?.at === i ? target.digest : rawOp(part))), operator)
      }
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
    const needsCtm = list === 'ExtGState' && found instanceof Map && (found.has('SMask') || found.has('HT'))
    return { at, digest: `{${usual} ${found === null ? '' : this.resource(list, found)}}`, needsCtm }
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
