import { Buffer } from './buffer.js'

// ZIP CRC-32, with the optional previous result for streamed worksheets.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

export function crc32(data, previous = 0) {
  let crc = ~previous
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255]
  return ~crc >>> 0
}

function fail(code = 'Z_DATA_ERROR') {
  throw Object.assign(new Error('invalid compressed data'), { code })
}

// RFC 1951 §3.2.2: codes at a given width are consecutive, in symbol order.
// Keep at most one entry per symbol rather than allocating 2^15 slots per block.
function tree(lengths, alphabet = false) {
  const count = new Uint16Array(16)
  for (const n of lengths) if (n) count[n]++
  const first = new Uint16Array(16)
  const index = new Uint16Array(16)
  const symbols = new Uint16Array(lengths.length)
  for (let n = 1; n <= 15; n++) {
    first[n] = (first[n - 1] + count[n - 1]) * 2
    if (first[n] + count[n] > (1 << n)) fail()
    index[n] = index[n - 1] + count[n - 1]
  }
  // Only a single one-bit code (or no distances) may leave unused leaves.
  if (first[15] + count[15] < 32768 && (alphabet || index[15] + count[15] > count[1])) fail()
  const cursor = index.slice()
  lengths.forEach((n, symbol) => { if (n) symbols[cursor[n]++] = symbol })
  return (read) => {
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code = code * 2 + read(1)
      const offset = code - first[n]
      if (offset >= 0 && offset < count[n]) return symbols[index[n] + offset]
    }
    fail()
  }
}

const fixed = [
  tree(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
  tree(Array(32).fill(5)),
]
const codeOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
const lengths = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const distances = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]

function dynamic(read) {
  const literals = 257 + read(5), offsets = 1 + read(5), codes = 4 + read(4)
  if (literals > 286 || offsets > 30) fail()
  const widths = new Uint8Array(19)
  for (let i = 0; i < codes; i++) widths[codeOrder[i]] = read(3)
  const next = tree(widths, true)
  const sizes = []
  while (sizes.length < literals + offsets) {
    const n = next(read)
    if (n < 16) sizes.push(n)
    else {
      if (n === 16 && !sizes.length) fail()
      const repeat = n === 16 ? 3 + read(2) : n === 17 ? 3 + read(3) : 11 + read(7)
      for (let i = 0; i < repeat; i++) sizes.push(n === 16 ? sizes.at(-1) : 0)
    }
  }
  if (sizes.length !== literals + offsets || !sizes[256]) fail()
  return [tree(sizes.slice(0, literals)), tree(sizes.slice(literals))]
}

// The PDF and ZIP readers are synchronous. Check the output cap before every
// literal, uncompressed block and back-reference, not after decompression.
function inflate(bytes, { maxOutputLength = Number.MAX_SAFE_INTEGER } = {}, wrapped) {
  if (!Number.isSafeInteger(maxOutputLength) || maxOutputLength < 1) fail('ERR_OUT_OF_RANGE')
  let out = Buffer.alloc(Math.min(8192, maxOutputLength))
  let used = 0, at = 0, bits = 0, available = 0
  function reserve(n) {
    if (used + n > maxOutputLength) fail('ERR_BUFFER_TOO_LARGE')
    if (used + n <= out.length) return
    const larger = Buffer.alloc(Math.min(maxOutputLength, Math.max(out.length * 2, used + n)))
    larger.set(out)
    out = larger
  }
  function read(n) {
    while (available < n) {
      if (at === bytes.length) fail('Z_BUF_ERROR')
      bits |= bytes[at++] << available
      available += 8
    }
    const value = bits & ((1 << n) - 1)
    bits >>>= n
    available -= n
    return value
  }
  if (wrapped) {
    const cmf = read(8), flags = read(8)
    if ((cmf & 15) !== 8 || cmf > 127 || (flags & 32) || (256 * cmf + flags) % 31) fail()
  }
  let last
  do {
    last = read(1)
    const kind = read(2)
    if (kind === 3) fail()
    if (kind === 0) {
      read(available)
      const size = read(16)
      if ((size ^ read(16)) !== 65535 || at + size > bytes.length) fail()
      reserve(size)
      out.set(bytes.subarray(at, at + size), used)
      at += size
      used += size
      continue
    }
    const [literal, distance] = kind === 1 ? fixed : dynamic(read)
    while (true) {
      const symbol = literal(read)
      if (symbol === 256) break
      if (symbol < 256) {
        reserve(1)
        out[used++] = symbol
        continue
      }
      const index = symbol - 257
      if (index > 28) fail()
      const length = lengths[index] + read(index === 28 ? 0 : Math.max(0, (index >> 2) - 1))
      const code = distance(read)
      if (code > 29) fail()
      const back = distances[code] + read(Math.max(0, (code >> 1) - 1))
      if (back > used) fail()
      reserve(length)
      // Copies can overlap: newly written bytes are themselves available.
      for (let i = 0; i < length; i++, used++) out[used] = out[used - back]
    }
  } while (!last)
  if (wrapped) {
    // RFC 1950: Adler-32, big-endian, immediately after the last block.
    let a = 1, b = 0
    for (let i = 0; i < used; i++) {
      a = (a + out[i]) % 65521
      b = (b + a) % 65521
    }
    read(available)
    if (b !== 256 * read(8) + read(8) || a !== 256 * read(8) + read(8)) fail()
  }
  return out.subarray(0, used)
}

export const inflateRawSync = (bytes, options) => inflate(bytes, options, false)
export const inflateSync = (bytes, options) => inflate(bytes, options, true)
