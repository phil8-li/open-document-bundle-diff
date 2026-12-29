import { readToUnicode } from './pdf-fonts.js'
import { baseEncoding, cmapDecoder, glyphNameToUnicode, standardFontWidths } from './pdf-encodings.js'

// This reader is deliberately separate from page equality. It visits drawing commands in
// stream order, including invisible OCR layers, but not annotations, form fields, vertical
// writing mode (WMode 1 / Identity-V), or Identity-H fonts without ToUnicode.
const MAX_CONTENT = 8_000_000
const MAX_WORK = 50_000_000
const MAX_GLYPH_CHARS = 256
const MAX_FORM_DEPTH = 12
const MAX_GSTATE_DEPTH = 256
const unread = { status: 'unread', text: null }
const undecoded = { status: 'undecoded', text: null }
const PAINT_PATH = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*'])
const CMAP_TOKEN = /%[^\r\n]*|\((?:[^()\\]|\\.)*\)|<<|>>|<([0-9A-Fa-f\s]*)>|\[|\]|\/?[^\s<>[\](){}/%]+|\s+/gy
const INLINE_EI = /(?:^|[\0\t\n\f\r ])EI(?=[\0\t\n\f\r ()<>[\]{}/%]|$)/g
const UTF16BE = new TextDecoder('utf-16be', { fatal: true })

const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 0
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37

function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ]
}

// PDF's LZW codes are big-endian. Store prefixes rather than copies of expanding strings.
function lzw(data, put, early) {
  if (early !== 0 && early !== 1) return false
  const prefix = new Uint16Array(4096)
  const suffix = new Uint8Array(4096)
  const stack = new Uint8Array(4096)
  let next = 258
  let width = 9
  let previous = -1
  for (let bit = 0; bit + width <= data.length * 8;) {
    const at = bit >> 3
    const bits = (data[at] << 16) | ((data[at + 1] ?? 0) << 8) | (data[at + 2] ?? 0)
    const code = (bits >> (24 - width - (bit & 7))) & ((1 << width) - 1)
    bit += width
    if (code === 257) return true
    if (code === 256) {
      next = 258
      width = 9
      previous = -1
      continue
    }
    if (code > next || (code === next && previous < 0)) return false
    let first = code === next ? previous : code
    let count = 0
    while (first >= 258) {
      stack[count++] = suffix[first]
      first = prefix[first]
    }
    put(first)
    while (count > 0) put(stack[--count])
    if (code === next) put(first)
    if (previous >= 0 && next < 4096) {
      prefix[next] = previous
      suffix[next++] = first
      if (width < 12 && next + early === 1 << width) width += 1
    }
    previous = code
  }
  return false
}

function runLength(data, put) {
  for (let at = 0; at < data.length;) {
    const code = data[at++]
    if (code === 128) return true
    if (code < 128) {
      if (at + code >= data.length) return false
      for (let i = 0; i <= code; i += 1) put(data[at++])
    } else {
      if (at >= data.length) return false
      for (let i = code; i < 257; i += 1) put(data[at])
      at += 1
    }
  }
  return false
}

function ascii85(data, put) {
  let value = 0
  let count = 0
  for (let at = 0; at < data.length; at += 1) {
    const c = data[at]
    if (!c || c === 32 || (c >= 9 && c <= 13)) continue
    if (c === 122 && !count) {
      for (let i = 0; i < 4; i += 1) put(0)
    } else if (c === 126 && data[at + 1] === 62) {
      if (count === 1) return false
      for (let i = count; i < 5; i += 1) value = value * 85 + 84
      if (count && value > 0xffffffff) return false
      for (let i = 1; i < count; i += 1) put(value >>> (32 - 8 * i))
      return true
    } else {
      if (c < 33 || c > 117) return false
      value = value * 85 + c - 33
      if (++count === 5) {
        if (value > 0xffffffff) return false
        for (let shift = 24; shift >= 0; shift -= 8) put(value >>> shift)
        value = count = 0
      }
    }
  }
  return false
}

function decodeFilter(name, data, cap, early) {
  let out = Buffer.alloc(Math.min(4096, cap))
  let size = 0
  function put(byte) {
    if (size >= cap) throw Object.assign(new Error(), { code: 'ERR_BUFFER_TOO_LARGE' })
    if (size >= out.length) {
      const larger = Buffer.alloc(Math.min(cap, out.length * 2))
      larger.set(out)
      out = larger
    }
    out[size++] = byte
  }
  if (name === 'ASCIIHexDecode' || name === 'AHx') {
    const cleaned = data.toString('latin1').replace(/[\0\t\n\f\r ]/g, '')
    const end = cleaned.indexOf('>')
    const hex = end === -1 ? cleaned : cleaned.slice(0, end)
    if (end === -1 || !/^[\da-f]*$/i.test(hex)) return null
    const byteLen = Math.ceil(hex.length / 2)
    if (byteLen > cap) throw Object.assign(new Error(), { code: 'ERR_BUFFER_TOO_LARGE' })
    return Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex')
  }
  const ok = name === 'ASCII85Decode' || name === 'A85' ? ascii85(data, put)
    : name === 'RunLengthDecode' || name === 'RL' ? runLength(data, put)
    : (name === 'LZWDecode' || name === 'LZW') && lzw(data, put, early)
  return ok ? out.subarray(0, size) : null
}

function hexToUtf16(hex) {
  if (!hex || hex.length % 2 !== 0) return null
  if (hex.length > MAX_GLYPH_CHARS * 4) throw new Error('text limit')
  if (hex.length === 2) {
    const v = parseInt(hex, 16)
    return v === 0 ? '' : String.fromCharCode(v)
  }
  if (hex.length % 4 !== 0) return null
  try {
    return UTF16BE.decode(Buffer.from(hex, 'hex')).replace(/\0/g, '')
  } catch {
    return null
  }
}

function incrementHex(hex, delta) {
  if (delta === 0) return hex
  if (hex.length === 2) {
    const v = parseInt(hex, 16) + delta
    return v <= 0xff ? v.toString(16).padStart(2, '0') : null
  }
  const width = hex.length >= 4 ? 4 : 2
  const head = hex.slice(0, -width)
  const tail = parseInt(hex.slice(-width), 16) + delta
  if (tail > 0xffff) return null
  return head + tail.toString(16).padStart(width, '0')
}

function parseTolerantToUnicode(source, spend) {
  const tokens = []
  CMAP_TOKEN.lastIndex = 0
  for (let at = 0; at < source.length;) {
    CMAP_TOKEN.lastIndex = at
    const match = CMAP_TOKEN.exec(source)
    if (!match) {
      at += 1
      continue
    }
    at = CMAP_TOKEN.lastIndex
    if (/^[%\s]/.test(match[0])) continue
    tokens.push(match[1] === undefined ? match[0] : { hex: match[1].replace(/\s/g, '').toLowerCase() })
  }
  spend(tokens.length)
  const codespaces = []
  const exact = new Map()
  const ranges = new Map()
  let spaceCode = null
  const putExact = (len, code, text) => {
    if (text === null) return
    if (spaceCode === null && text === ' ') spaceCode = code
    let map = exact.get(len)
    if (!map) {
      map = new Map()
      exact.set(len, map)
    }
    map.set(code, text)
  }
  const hexBytes = (hex) => {
    const bytes = new Uint8Array(hex.length / 2)
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    return bytes
  }
  let at = 0
  while (at < tokens.length) {
    const token = tokens[at++]
    if (token === 'begincodespacerange') {
      while (at < tokens.length && tokens[at] !== 'endcodespacerange') {
        const low = tokens[at++]?.hex
        const high = tokens[at++]?.hex
        if (low && high && low.length === high.length && low.length >= 2 && low.length <= 8 && low.length % 2 === 0) {
          codespaces.push({ len: low.length / 2, low: hexBytes(low), high: hexBytes(high) })
        }
      }
      if (tokens[at] === 'endcodespacerange') at += 1
    } else if (token === 'beginbfchar') {
      while (at < tokens.length && tokens[at] !== 'endbfchar') {
        const src = tokens[at++]?.hex
        const dst = tokens[at++]?.hex
        if (src && dst && src.length >= 2 && src.length <= 8 && src.length % 2 === 0) {
          spend(dst.length)
          putExact(src.length / 2, parseInt(src, 16), hexToUtf16(dst))
        }
      }
      if (tokens[at] === 'endbfchar') at += 1
    } else if (token === 'beginbfrange') {
      while (at < tokens.length && tokens[at] !== 'endbfrange') {
        const firstHex = tokens[at++]?.hex
        const lastHex = tokens[at++]?.hex
        if (!firstHex || !lastHex || firstHex.length !== lastHex.length || firstHex.length % 2 !== 0) break
        const len = firstHex.length / 2
        const first = parseInt(firstHex, 16)
        const last = parseInt(lastHex, 16)
        if (tokens[at] === '[') {
          at += 1
          let cur = first
          while (at < tokens.length && tokens[at] !== ']') {
            const dst = tokens[at++]?.hex
            if (dst && cur <= last) putExact(len, cur, hexToUtf16(dst))
            cur += 1
          }
          if (tokens[at] === ']') at += 1
        } else {
          const dst = tokens[at++]?.hex
          if (dst && first <= last) {
            if (spaceCode === null && (dst === '0020' || dst === '20')) spaceCode = first
            let list = ranges.get(len)
            if (!list) {
              list = []
              ranges.set(len, list)
            }
            list.push([first, last, dst])
          }
        }
      }
      if (tokens[at] === 'endbfrange') at += 1
    }
  }
  codespaces.sort((a, b) => a.len - b.len)
  return {
    codespaces,
    spaceCode,
    lookup(code, len) {
      const hit = exact.get(len)?.get(code)
      if (hit !== undefined) return hit
      const list = ranges.get(len)
      if (!list) return null
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const [first, last, dst] = list[i]
        if (code >= first && code <= last) {
          const next = incrementHex(dst, code - first)
          return next ? hexToUtf16(next) : null
        }
      }
      return null
    },
  }
}

function parseToUnicode(source, defaultSize, spend) {
  let strict = null
  try {
    strict = readToUnicode(source, defaultSize, spend)
  } catch (error) {
    if (error.message !== 'font not readable') throw error
    return parseTolerantToUnicode(source, spend)
  }
  const low = new Uint8Array(defaultSize)
  const high = new Uint8Array(defaultSize).fill(0xff)
  let spaceCode = null
  for (let c = 0; c <= 255; c += 1) {
    if (strict(c) === '0020') { spaceCode = c; break }
  }
  return {
    codespaces: [{ len: defaultSize, low, high }],
    spaceCode,
    lookup(code, len) {
      if (len !== defaultSize) return null
      const hex = strict(code)
      if (hex === null) return null
      if (!hex.includes('+')) return hexToUtf16(hex)
      const [base, delta] = hex.split('+')
      const next = incrementHex(base, Number(delta))
      return next ? hexToUtf16(next) : null
    },
  }
}

function readTolerantCidWidths(pdf, list, defaultWidth, spend) {
  const ranges = []
  if (Array.isArray(list)) {
    spend(list.length)
    for (let at = 0; at < list.length;) {
      const first = pdf.resolve(list[at])
      const next = pdf.resolve(list[at + 1])
      if (!Number.isSafeInteger(first)) { at += 1; continue }
      if (Array.isArray(next)) {
        spend(next.length)
        const widths = next.map((w) => pdf.resolve(w))
        if (widths.length > 0) ranges.push([first, first + widths.length - 1, widths])
        at += 2
      } else {
        const width = pdf.resolve(list[at + 2])
        if (Number.isSafeInteger(next) && Number.isFinite(width) && first <= next) {
          ranges.push([first, next, width])
        }
        at += 3
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  return (cid) => {
    let low = 0
    for (let high = ranges.length; low < high;) {
      const mid = (low + high) >> 1
      if (ranges[mid][1] < cid) low = mid + 1
      else high = mid
    }
    if (low < ranges.length && ranges[low][0] <= cid && cid <= ranges[low][1]) {
      const entry = ranges[low][2]
      const w = Array.isArray(entry) ? entry[cid - ranges[low][0]] : entry
      if (Number.isFinite(w)) return w
    }
    return defaultWidth
  }
}

function buildFont(dict, ctx) {
  const { pdf, types, spend, data } = ctx
  const nameOf = (v) => (v instanceof types.Name ? v.value : null)
  const subtype = nameOf(pdf.resolve(dict.get('Subtype')))
  const baseFont = nameOf(pdf.resolve(dict.get('BaseFont')))
  const isType0 = subtype === 'Type0'
  const isType3 = subtype === 'Type3'

  let scale = 0.001
  if (isType3) {
    const fm = pdf.resolve(dict.get('FontMatrix'))
    if (Array.isArray(fm) && fm.length >= 1) {
      const a = pdf.resolve(fm[0])
      if (Number.isFinite(a) && Math.abs(a) > 0) scale = Math.abs(a)
    }
  }

  let toUnicode = null
  const toUniObj = pdf.resolve(dict.get('ToUnicode'))
  if (toUniObj instanceof types.Stream) {
    const bytes = data(toUniObj)
    if (bytes && bytes.length <= MAX_CONTENT) {
      toUnicode = parseToUnicode(bytes.toString('latin1'), isType0 ? 2 : 1, spend)
    }
  }

  let simpleTable = null
  let cmap = null
  const enc = pdf.resolve(dict.get('Encoding'))
  if (isType0) {
    cmap = cmapDecoder(nameOf(enc))
  } else {
    let baseName = null
    let diffs = null
    if (enc instanceof types.Name) {
      baseName = enc.value
    } else if (enc instanceof Map) {
      baseName = nameOf(pdf.resolve(enc.get('BaseEncoding')))
      diffs = pdf.resolve(enc.get('Differences'))
    }
    if (!baseName && !isType3) baseName = 'StandardEncoding'
    const base = baseName ? baseEncoding(baseName) : null
    simpleTable = base ? base.slice() : new Array(256).fill(null)
    if (Array.isArray(diffs)) {
      spend(diffs.length)
      let code = -1
      for (const raw of diffs) {
        const entry = pdf.resolve(raw)
        if (Number.isSafeInteger(entry) && entry >= 0 && entry <= 255) {
          code = entry
        } else if (entry instanceof types.Name && code >= 0 && code <= 255) {
          simpleTable[code] = glyphNameToUnicode(entry.value)
          code += 1
        }
      }
    }
  }

  let widthOf
  let dw = 500
  if (isType0) {
    const descendants = pdf.resolve(dict.get('DescendantFonts'))
    const inner = Array.isArray(descendants) ? pdf.resolve(descendants[0]) : null
    const dwRaw = inner instanceof Map ? pdf.resolve(inner.get('DW')) : null
    dw = Number.isFinite(dwRaw) ? dwRaw : 1000
    const wList = inner instanceof Map ? pdf.resolve(inner.get('W')) : null
    widthOf = readTolerantCidWidths(pdf, wList, dw, spend)
  } else {
    const descriptor = pdf.resolve(dict.get('FontDescriptor'))
    const missingRaw = descriptor instanceof Map ? pdf.resolve(descriptor.get('MissingWidth')) : null
    const stdWidths = standardFontWidths(baseFont)
    const fallback = (code) => {
      if (stdWidths) return stdWidths(code)
      if (Number.isFinite(missingRaw) && missingRaw > 0) return missingRaw
      return code === 32 ? 278 : 500
    }
    const first = pdf.resolve(dict.get('FirstChar'))
    const widthsRaw = pdf.resolve(dict.get('Widths'))
    if (Number.isSafeInteger(first) && Array.isArray(widthsRaw)) {
      spend(widthsRaw.length)
      const table = widthsRaw.map((w) => pdf.resolve(w))
      widthOf = (code) => {
        const idx = code - first
        if (idx >= 0 && idx < table.length && Number.isFinite(table[idx])) return table[idx]
        return fallback(code)
      }
    } else {
      widthOf = fallback
    }
  }

  let rawSpaceW = 0
  if (toUnicode?.spaceCode !== null && toUnicode?.spaceCode !== undefined) {
    rawSpaceW = widthOf(toUnicode.spaceCode) * scale
  } else if (!isType0) {
    const idx = simpleTable.indexOf(' ')
    rawSpaceW = widthOf(idx !== -1 ? idx : 32) * scale
  } else {
    const w32 = widthOf(32)
    if (w32 > 0 && w32 !== dw) rawSpaceW = w32 * scale
  }
  const spaceEm = rawSpaceW > 0 ? Math.min(0.5, Math.max(0.18, rawSpaceW)) : 0.28

  return {
    isType0,
    scale,
    spaceEm,
    widthOf,
    glyphs(raw) {
      spend(raw.length)
      if (toUnicode) {
        return glyphsWithCMap(raw, toUnicode, isType0 ? 2 : 1, simpleTable, cmap, widthOf, spend)
      }
      if (isType0) {
        if (cmap?.kind === 'utf16') return glyphsUtf16(raw, widthOf, spend)
        if (cmap?.kind === 'cjk') return glyphsCjk(raw, cmap, widthOf, spend)
        const out = []
        for (let i = 0; i < raw.length; i += 2) {
          const len = i + 1 < raw.length ? 2 : 1
          const code = len === 2 ? (raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1) : raw.charCodeAt(i)
          out.push({ code, len, text: '\uFFFD', width: widthOf(code), undecoded: 1, total: 1 })
        }
        return out
      }
      const out = []
      for (let i = 0; i < raw.length; i += 1) {
        const code = raw.charCodeAt(i)
        const ch = simpleTable[code]
        let text = '\uFFFD'
        if (ch !== null) {
          spend(ch.length)
          text = ch.normalize('NFKC')
          spend(text.length)
        }
        out.push({
          code,
          len: 1,
          text,
          width: widthOf(code),
          undecoded: ch === null ? 1 : 0,
          total: 1,
        })
      }
      return out
    },
  }
}

function matchCodespace(raw, at, codespaces) {
  for (const cs of codespaces) {
    if (at + cs.len > raw.length) continue
    let ok = true
    for (let k = 0; k < cs.len; k += 1) {
      const b = raw.charCodeAt(at + k)
      if (b < cs.low[k] || b > cs.high[k]) { ok = false; break }
    }
    if (ok) return cs.len
  }
  return 0
}

function glyphsWithCMap(raw, toUnicode, defaultSize, simpleTable, cmap, widthOf, spend) {
  const out = []
  for (let at = 0; at < raw.length;) {
    let len = toUnicode.codespaces.length > 0 ? matchCodespace(raw, at, toUnicode.codespaces) : 0
    if (len === 0) len = Math.min(defaultSize, raw.length - at)
    let code = 0
    for (let k = 0; k < len; k += 1) code = (code << 8) | raw.charCodeAt(at + k)
    let ch = toUnicode.lookup(code, len)
    if (ch === null && simpleTable && len === 1) ch = simpleTable[code]
    if (ch === null && cmap) {
      const decoded = cmap.decode(Buffer.from(raw.slice(at, at + len), 'latin1'))
      if (decoded && !decoded.includes('\uFFFD')) ch = decoded
    }
    let text = '\uFFFD'
    if (ch !== null) {
      if (ch.length > MAX_GLYPH_CHARS) throw new Error('text limit')
      spend(ch.length)
      text = ch ? ch.normalize('NFKC') : ''
      if (text.length > MAX_GLYPH_CHARS) throw new Error('text limit')
      spend(text.length)
    }
    out.push({
      code,
      len,
      text,
      width: widthOf(code),
      undecoded: ch === null ? 1 : 0,
      total: 1,
    })
    at += len
  }
  return out
}

function glyphsUtf16(raw, widthOf, spend) {
  const out = []
  for (let i = 0; i < raw.length;) {
    if (i + 1 >= raw.length) {
      const code = raw.charCodeAt(i)
      out.push({ code, len: 1, text: '\uFFFD', width: widthOf(code), undecoded: 1, total: 1 })
      break
    }
    const unit = (raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1)
    i += 2
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (i + 1 < raw.length) {
        const low = (raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1)
        if (low >= 0xdc00 && low <= 0xdfff) {
          i += 2
          const text = String.fromCharCode(unit, low).normalize('NFKC')
          spend(text.length)
          out.push({
            code: unit,
            len: 4,
            text,
            width: widthOf(unit) + widthOf(low),
            undecoded: 0,
            total: 1,
          })
          continue
        }
      }
      out.push({ code: unit, len: 2, text: '\uFFFD', width: widthOf(unit), undecoded: 1, total: 1 })
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      out.push({ code: unit, len: 2, text: '\uFFFD', width: widthOf(unit), undecoded: 1, total: 1 })
    } else {
      const ch = unit === 0 ? '' : String.fromCharCode(unit).normalize('NFKC')
      spend(ch.length)
      out.push({ code: unit, len: 2, text: ch, width: widthOf(unit), undecoded: 0, total: 1 })
    }
  }
  return out
}

function glyphsCjk(raw, cmap, widthOf, spend) {
  const bytes = Buffer.from(raw, 'latin1')
  const rawText = cmap.decode(bytes)
  spend(rawText.length)
  const text = rawText.normalize('NFKC')
  spend(text.length)
  let width = 0
  let count = 0
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]
    const single = b < 0x80 || (cmap.encoding === 'shift_jis' && b >= 0xa1 && b <= 0xdf)
    if (single || i + 1 >= bytes.length) {
      width += widthOf(b)
      i += 1
    } else {
      width += widthOf((b << 8) | bytes[i + 1])
      i += 2
    }
    count += 1
  }
  let undecodedCount = 0
  for (const ch of text) if (ch === '\uFFFD') undecodedCount += 1
  return [{ code: 0, len: 2, text, width, undecoded: undecodedCount, total: Math.max(count, 1), charCount: count }]
}

function readContentToken(source, at, types) {
  while (at < source.length) {
    const c = source.charCodeAt(at)
    if (isSpace(c)) { at += 1; continue }
    if (c === 37) {
      while (at < source.length && source.charCodeAt(at) !== 10 && source.charCodeAt(at) !== 13) at += 1
      continue
    }
    break
  }
  if (at >= source.length) return null
  const c = source.charCodeAt(at)
  if (c === 40) {
    const parser = new types.Parser(source, at)
    const text = parser.literalString()
    return { kind: 'str', value: text.value, next: parser.at }
  }
  if (c === 60) {
    if (source.charCodeAt(at + 1) === 60) return { kind: 'dictStart', value: '<<', next: at + 2 }
    const end = source.indexOf('>', at + 1)
    if (end === -1) return null
    const hex = source.slice(at + 1, end).replace(/[\0\t\n\f\r ]/g, '')
    if (/[^0-9a-fA-F]/.test(hex)) return null
    const padded = hex.length % 2 ? `${hex}0` : hex
    return { kind: 'str', value: Buffer.from(padded, 'hex').toString('latin1'), next: end + 1 }
  }
  if (c === 62 && source.charCodeAt(at + 1) === 62) return { kind: 'dictEnd', value: '>>', next: at + 2 }
  if (c === 91) return { kind: 'arrStart', value: '[', next: at + 1 }
  if (c === 93) return { kind: 'arrEnd', value: ']', next: at + 1 }
  if (c === 47) {
    let end = at + 1
    while (end < source.length && !isSpace(source.charCodeAt(end)) && !isDelim(source.charCodeAt(end))) end += 1
    const decoded = source.slice(at + 1, end).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    return { kind: 'name', value: decoded, next: end }
  }
  let end = at
  while (end < source.length && !isSpace(source.charCodeAt(end)) && !isDelim(source.charCodeAt(end))) end += 1
  if (end === at) return { kind: 'other', value: source[at], next: at + 1 }
  const word = source.slice(at, end)
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) return { kind: 'num', value: Number(word), next: end }
  return { kind: 'op', value: word, next: end }
}

function readOperandOrOp(source, at, types, depth = 0) {
  if (depth > 32) return null
  const tok = readContentToken(source, at, types)
  if (!tok) return null
  if (tok.kind === 'arrStart') {
    const items = []
    let pos = tok.next
    while (pos < source.length) {
      const item = readOperandOrOp(source, pos, types, depth + 1)
      if (!item) return null
      pos = item.next
      if (item.kind === 'arrEnd') return { kind: 'arr', value: items, next: pos }
      items.push(item)
    }
    return null
  }
  if (tok.kind === 'dictStart') {
    let pos = tok.next
    while (pos < source.length) {
      const item = readOperandOrOp(source, pos, types, depth + 1)
      if (!item) return null
      pos = item.next
      if (item.kind === 'dictEnd') return { kind: 'dict', value: null, next: pos }
    }
    return null
  }
  return tok
}

function skipInlineImage(source, at, types) {
  let pos = at
  while (pos < source.length) {
    const tok = readContentToken(source, pos, types)
    if (!tok) return source.length
    pos = tok.next
    if (tok.kind === 'op' && tok.value === 'ID') {
      if (source.charCodeAt(pos) === 13 && source.charCodeAt(pos + 1) === 10) pos += 2
      else if (pos < source.length) pos += 1
      INLINE_EI.lastIndex = pos
      const match = INLINE_EI.exec(source)
      return match ? INLINE_EI.lastIndex : source.length
    }
  }
  return source.length
}

function draw(source, rootResources, ctx) {
  const { pdf, types, spend, data, fonts } = ctx
  const state = {
    hasImage: false,
    hasDrawing: false,
    formUnread: false,
    formOverLimit: false,
    sawTextOp: false,
    totalCodes: 0,
    undecodedCodes: 0,
    out: '',
    prev: null,
    formStack: new Set(),
  }

  const makeGs = () => ({
    ctm: [1, 0, 0, 1, 0, 0],
    font: null,
    fontSize: 0,
    tc: 0,
    tw: 0,
    th: 1,
    tl: 0,
    rise: 0,
  })

  const resolveResource = (resources, listName, key) => {
    if (!(resources instanceof Map)) return null
    const table = pdf.resolve(resources.get(listName))
    return table instanceof Map ? pdf.resolve(table.get(key)) : null
  }

  const getFont = (dict) => {
    if (!(dict instanceof Map)) return null
    let font = fonts.get(dict)
    if (!font) {
      font = buildFont(dict, ctx)
      fonts.set(dict, font)
    }
    return font
  }

  function appendGlyph(glyph, gs, tm) {
    const trm = mul([gs.fontSize * gs.th, 0, 0, gs.fontSize, 0, gs.rise], mul(tm, gs.ctm))
    const sx = Math.hypot(trm[0], trm[1])
    const sy = Math.hypot(trm[2], trm[3])
    const em = Math.max(sx, sy)
    const chars = glyph.charCount ?? 1
    const spaceAdd = !gs.font.isType0 && glyph.len === 1 && glyph.code === 32 ? gs.tw : 0
    const tx = (glyph.width * gs.font.scale * gs.fontSize + chars * gs.tc + spaceAdd) * gs.th
    const nextTm = mul([1, 0, 0, 1, tx, 0], tm)

    if (glyph.text.length === 0) return nextTm

    if (sx > 0 && sy > 0 && state.prev) {
      const ux = trm[0] / sx
      const uy = trm[1] / sx
      const dx = trm[4] - state.prev.x
      const dy = trm[5] - state.prev.y
      const along = dx * state.prev.ux + dy * state.prev.uy
      const across = -dx * state.prev.uy + dy * state.prev.ux
      const refEm = Math.max(1e-3, Math.min(state.prev.em, em))
      const sameDir = ux * state.prev.ux + uy * state.prev.uy > 0.9
      if (!sameDir || Math.abs(across) > 0.5 * refEm || along < -0.5 * refEm) {
        state.out = state.out.replace(/[ \t]+$/, '')
        if (state.out.length > 0 && !state.out.endsWith('\n')) state.out += '\n'
      } else if (along > Math.max(0.18, 0.6 * state.prev.spaceEm) * refEm) {
        if (state.out.length > 0 && !/\s$/.test(state.out) && !/^\s/.test(glyph.text)) {
          state.out += ' '
        }
      }
    }

    const piece = glyph.text.replace(/[ \t]+/g, ' ')
    if (state.out.length + piece.length + 1 > MAX_CONTENT) throw new Error('text limit')
    if (/^\s+$/.test(piece)) {
      if (state.out.length > 0 && !/\s$/.test(state.out)) state.out += ' '
    } else if (piece.startsWith(' ') && (state.out.length === 0 || /\s$/.test(state.out))) {
      state.out += piece.slice(1)
    } else {
      state.out += piece
    }

    if (sx > 0 && sy > 0) {
      const endM = mul([gs.fontSize * gs.th, 0, 0, gs.fontSize, 0, gs.rise], mul(nextTm, gs.ctm))
      state.prev = {
        x: endM[4],
        y: endM[5],
        ux: trm[0] / sx,
        uy: trm[1] / sx,
        em,
        spaceEm: gs.font.spaceEm,
      }
    }
    return nextTm
  }

  function runStream(src, resources, gs, depth) {
    spend(Math.max(src.length, 1))
    const stack = []
    let tm = [1, 0, 0, 1, 0, 0]
    let tlm = [1, 0, 0, 1, 0, 0]
    let operands = []

    const showRaw = (raw) => {
      if (raw.length === 0) return
      state.sawTextOp = true
      if (!gs.font) {
        state.totalCodes += raw.length
        state.undecodedCodes += raw.length
        return
      }
      for (const glyph of gs.font.glyphs(raw)) {
        state.totalCodes += glyph.total
        state.undecodedCodes += glyph.undecoded
        tm = appendGlyph(glyph, gs, tm)
      }
    }

    for (let at = 0; at < src.length;) {
      const tok = readOperandOrOp(src, at, types)
      if (!tok) break
      at = tok.next
      if (tok.kind !== 'op') {
        operands.push(tok)
        continue
      }
      const op = tok.value
      if (op === 'q') {
        if (stack.length < MAX_GSTATE_DEPTH) stack.push({ ...gs, ctm: gs.ctm.slice() })
      } else if (op === 'Q') {
        if (stack.length > 0) gs = stack.pop()
      } else if (op === 'cm' && operands.length >= 6) {
        const nums = operands.slice(-6).map((o) => o.value)
        if (nums.every(Number.isFinite)) gs.ctm = mul(nums, gs.ctm)
      } else if (op === 'BT') {
        tm = [1, 0, 0, 1, 0, 0]
        tlm = [1, 0, 0, 1, 0, 0]
      } else if (op === 'Tf' && operands.length >= 2) {
        const name = operands[operands.length - 2]
        const size = operands[operands.length - 1]
        if (name.kind === 'name' && Number.isFinite(size.value)) {
          gs.font = getFont(resolveResource(resources, 'Font', name.value))
          gs.fontSize = size.value
        }
      } else if (op === 'Tc' && operands.length >= 1) {
        const v = operands.at(-1).value
        if (Number.isFinite(v)) gs.tc = v
      } else if (op === 'Tw' && operands.length >= 1) {
        const v = operands.at(-1).value
        if (Number.isFinite(v)) gs.tw = v
      } else if (op === 'Tz' && operands.length >= 1) {
        const v = operands.at(-1).value
        if (Number.isFinite(v)) gs.th = v / 100
      } else if (op === 'TL' && operands.length >= 1) {
        const v = operands.at(-1).value
        if (Number.isFinite(v)) gs.tl = v
      } else if (op === 'Ts' && operands.length >= 1) {
        const v = operands.at(-1).value
        if (Number.isFinite(v)) gs.rise = v
      } else if (op === 'Td' && operands.length >= 2) {
        const tx = operands[operands.length - 2].value
        const ty = operands[operands.length - 1].value
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          tlm = mul([1, 0, 0, 1, tx, ty], tlm)
          tm = tlm.slice()
        }
      } else if (op === 'TD' && operands.length >= 2) {
        const tx = operands[operands.length - 2].value
        const ty = operands[operands.length - 1].value
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          gs.tl = -ty
          tlm = mul([1, 0, 0, 1, tx, ty], tlm)
          tm = tlm.slice()
        }
      } else if (op === 'Tm' && operands.length >= 6) {
        const nums = operands.slice(-6).map((o) => o.value)
        if (nums.every(Number.isFinite)) {
          tm = nums
          tlm = nums.slice()
        }
      } else if (op === 'T*') {
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm)
        tm = tlm.slice()
      } else if (op === 'Tj' && operands.length >= 1) {
        const str = operands.at(-1)
        if (str.kind === 'str') showRaw(str.value)
      } else if (op === "'" && operands.length >= 1) {
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm)
        tm = tlm.slice()
        const str = operands.at(-1)
        if (str.kind === 'str') showRaw(str.value)
      } else if (op === '"' && operands.length >= 3) {
        const aw = operands[operands.length - 3].value
        const ac = operands[operands.length - 2].value
        const str = operands.at(-1)
        if (Number.isFinite(aw)) gs.tw = aw
        if (Number.isFinite(ac)) gs.tc = ac
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm)
        tm = tlm.slice()
        if (str.kind === 'str') showRaw(str.value)
      } else if (op === 'TJ' && operands.length >= 1) {
        const arr = operands.at(-1)
        if (arr.kind === 'arr') {
          for (const item of arr.value) {
            if (item.kind === 'str') {
              showRaw(item.value)
            } else if (item.kind === 'num' && Number.isFinite(item.value)) {
              const adj = (-item.value / 1000) * gs.fontSize * gs.th
              tm = mul([1, 0, 0, 1, adj, 0], tm)
            }
          }
        }
      } else if (op === 'Do' && operands.length >= 1) {
        const name = operands.at(-1)
        if (name.kind === 'name') {
          const xobj = resolveResource(resources, 'XObject', name.value)
          if (xobj instanceof types.Stream) {
            const sub = pdf.resolve(xobj.dict.get('Subtype'))
            if (sub instanceof types.Name && sub.value === 'Image') {
              state.hasImage = true
            } else if (sub instanceof types.Name && sub.value === 'Form') {
              if (depth >= MAX_FORM_DEPTH || state.formStack.has(xobj)) {
                state.formOverLimit = true
              } else {
                const bytes = data(xobj)
                if (!bytes) {
                  state.formUnread = true
                } else if (bytes.length > MAX_CONTENT) {
                  state.formOverLimit = true
                } else {
                  state.formStack.add(xobj)
                  const childGs = { ...gs, ctm: gs.ctm.slice() }
                  const matrix = pdf.resolve(xobj.dict.get('Matrix'))
                  if (Array.isArray(matrix) && matrix.length === 6) {
                    const nums = matrix.map((v) => pdf.resolve(v))
                    if (nums.every(Number.isFinite)) childGs.ctm = mul(nums, childGs.ctm)
                  }
                  const formRes = pdf.resolve(xobj.dict.get('Resources')) ?? resources
                  runStream(bytes.toString('latin1'), formRes, childGs, depth + 1)
                  state.formStack.delete(xobj)
                }
              }
            }
          }
        }
      } else if (op === 'BI') {
        state.hasImage = true
        at = skipInlineImage(src, at, types)
      } else if (op === 'sh' || PAINT_PATH.has(op)) {
        state.hasDrawing = true
      }
      operands = []
    }
  }

  runStream(source, rootResources, makeGs(), 0)
  const text = state.out.replace(/[ \t]+$/gm, '').trim()
  if (state.sawTextOp && state.totalCodes > 0) {
    if (state.undecodedCodes === state.totalCodes || state.undecodedCodes * 50 > state.totalCodes) {
      return undecoded
    }
    if (text.length > 0 && text.replace(/\uFFFD/g, '').trim().length > 0) {
      return { status: 'text', text }
    }
    if (state.undecodedCodes > 0) return undecoded
  }
  if (state.formUnread) return unread
  if (state.formOverLimit) return undecoded
  if (state.hasImage) return { status: 'image', text: null }
  if (state.hasDrawing) return { status: 'drawing', text: null }
  return { status: 'blank', text: '' }
}

export function readPageText(pdf, types, { streams, resources }) {
  const { trouble, budget } = pdf
  const { remaining } = budget
  const state = pdf.textState ??= { work: MAX_WORK, fonts: new Map(), textBudget: pdf.limits.maxUncompressedBytes }
  const spend = (units) => {
    state.work -= units
    if (state.work < 0) throw new Error('text limit')
  }
  function data(stream) {
    // Share one persistent decompression budget across the text pass so multiple
    // text-only streams cannot collectively bypass maxUncompressedBytes, without
    // double-charging streams already counted in pdf.budget during key hashing.
    spend(stream.raw.length)
    budget.remaining = state.textBudget
    try {
      const result = pdf.decode(stream, (name, bytes, cap, param) => {
        const early = param instanceof Map ? pdf.resolve(param.get('EarlyChange')) ?? 1 : 1
        return decodeFilter(name, bytes, cap, early)
      })
      state.textBudget = Math.max(0, budget.remaining)
      return result.data
    } catch (error) {
      state.textBudget = Math.max(0, budget.remaining)
      throw error
    }
  }
  try {
    const parts = []
    let size = 0
    for (const stream of streams) {
      const bytes = data(stream)
      if (!bytes) return unread
      size += bytes.length
      if (size > MAX_CONTENT) return undecoded
      parts.push(bytes.toString('latin1'))
    }
    return draw(parts.join('\n'), pdf.resolve(resources), { pdf, types, spend, data, fonts: state.fonts })
  } catch (error) {
    if (error.message.startsWith('document exceeds ')) throw error
    return undecoded
  } finally {
    pdf.trouble = trouble
    budget.remaining = remaining
  }
}
