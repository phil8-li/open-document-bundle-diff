import { inflateSync } from 'node:zlib'

const FLATE_FILTERS = new Set(['FlateDecode', 'Fl'])
const EXTRA_FILTERS = new Set([
  'ASCIIHexDecode', 'AHx',
  'ASCII85Decode', 'A85',
  'LZWDecode', 'LZW',
  'RunLengthDecode', 'RL',
])

export function isFlateFilter(name) {
  return FLATE_FILTERS.has(name)
}

export function isSupportedFilter(name, mode = 'all') {
  return FLATE_FILTERS.has(name) || (mode === 'all' && EXTRA_FILTERS.has(name))
}

const isPdfSpace = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32

/**
 * Whether the data may end here, after its end marker. Page keys are strict: bytes that go on may be the rest of a
 * stream whose marker is damage. Text takes what stands before the marker, as viewers do.
 */
function endsAt(data, from, strictTail) {
  if (!strictTail) return true
  for (let i = from; i < data.length; i += 1) {
    if (!isPdfSpace(data[i])) return false
  }
  return true
}

// PDF's LZW codes are big-endian. Store prefixes rather than copies of expanding strings.
function lzw(data, put, early, strictTail) {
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
    if (code === 257) {
      const rem = bit & 7
      if (strictTail && rem !== 0 && (data[bit >> 3] & ((1 << (8 - rem)) - 1)) !== 0) return false
      return endsAt(data, (bit + 7) >> 3, strictTail)
    }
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

function runLength(data, put, strictTail) {
  for (let at = 0; at < data.length;) {
    const code = data[at++]
    if (code === 128) return endsAt(data, at, strictTail)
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

function ascii85(data, put, strictTail) {
  // A vertical tab is no white space in a PDF. Text has always passed over it.
  const isSpace = (c) => isPdfSpace(c) || (!strictTail && c === 11)
  let at = 0
  while (at < data.length && isSpace(data[at])) at += 1
  if (at + 1 < data.length && data[at] === 60 && data[at + 1] === 126) at += 2
  let value = 0
  let count = 0
  for (; at < data.length; at += 1) {
    const c = data[at]
    if (isSpace(c)) continue
    if (c === 122 && !count) {
      for (let i = 0; i < 4; i += 1) put(0)
    } else if (c === 126 && data[at + 1] === 62) {
      if (count === 1) return false
      for (let i = count; i < 5; i += 1) value = value * 85 + 84
      if (count && value > 0xffffffff) return false
      for (let i = 1; i < count; i += 1) put(value >>> (32 - 8 * i))
      return endsAt(data, at + 2, strictTail)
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

/**
 * Decode a single PDF stream filter within `cap` output bytes.
 * Throws an error with `code: 'ERR_BUFFER_TOO_LARGE'` when output exceeds `cap`.
 * Returns decoded bytes, or `null` when the stream data or parameter is damaged. With `strictTail`, anything but white
 * space after the end marker is damage too. Data without an end marker always is.
 */
export function decodePdfFilter(name, data, cap, { early = 1, strictTail = false } = {}) {
  if (FLATE_FILTERS.has(name)) {
    try {
      return inflateSync(data, { maxOutputLength: cap })
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') throw error
      return null
    }
  }
  if (name === 'ASCIIHexDecode' || name === 'AHx') {
    const cleaned = data.toString('latin1').replace(/[\0\t\n\f\r ]/g, '')
    const end = cleaned.indexOf('>')
    if (end === -1 || (strictTail && end !== cleaned.length - 1)) return null
    const hex = cleaned.slice(0, end)
    if (!/^[\da-f]*$/i.test(hex)) return null
    const byteLen = Math.ceil(hex.length / 2)
    if (byteLen > cap) throw Object.assign(new Error('stream exceeds output limit'), { code: 'ERR_BUFFER_TOO_LARGE' })
    return Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex')
  }
  let out = Buffer.alloc(Math.min(4096, cap))
  let size = 0
  function put(byte) {
    if (size >= cap) throw Object.assign(new Error('stream exceeds output limit'), { code: 'ERR_BUFFER_TOO_LARGE' })
    if (size >= out.length) {
      const larger = Buffer.alloc(Math.min(cap, out.length * 2))
      larger.set(out)
      out = larger
    }
    out[size++] = byte
  }
  const ok = name === 'ASCII85Decode' || name === 'A85' ? ascii85(data, put, strictTail)
    : name === 'RunLengthDecode' || name === 'RL' ? runLength(data, put, strictTail)
    : (name === 'LZWDecode' || name === 'LZW') && lzw(data, put, early, strictTail)
  return ok ? out.subarray(0, size) : null
}
