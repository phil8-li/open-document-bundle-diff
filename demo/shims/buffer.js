// Only the byte operations used by the local document readers. Never installed on window.
const encoder = new TextEncoder()
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true })
const hex = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

const normalizeEncoding = (encoding) => {
  const name = String(encoding).toLowerCase()
  if (name === 'utf8' || name === 'utf-8') return 'utf8'
  if (name === 'latin1' || name === 'binary') return 'latin1'
  if (name === 'utf16le' || name === 'utf-16le' || name === 'ucs2' || name === 'ucs-2') return 'utf16le'
  if (name === 'hex') return 'hex'
  throw new Error('unsupported encoding')
}

export class Buffer extends Uint8Array {
  static isBuffer(value) { return value instanceof Buffer }
  static alloc(size) { return new Buffer(size) }
  static allocUnsafe(size) { return new Buffer(size) }

  static byteLength(value, encoding = 'utf8') {
    if (typeof value !== 'string') return value.byteLength
    const kind = normalizeEncoding(encoding)
    if (kind === 'utf8') return encoder.encode(value).byteLength
    if (kind === 'latin1') return value.length
    if (kind === 'utf16le') return value.length * 2
    return value.length >> 1
  }

  static from(value, encoding = 'utf8', length) {
    if (typeof value !== 'string') return new Buffer(value, typeof encoding === 'number' ? encoding : 0, length)
    const kind = normalizeEncoding(encoding)
    if (kind === 'utf8') {
      const bytes = encoder.encode(value)
      return new Buffer(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    }
    if (kind === 'hex') {
      const out = new Buffer(value.length >> 1)
      for (let i = 0; i < out.length; i++) {
        const pair = value.slice(i * 2, i * 2 + 2)
        if (!/^[\da-f]{2}$/i.test(pair)) return out.subarray(0, i)
        out[i] = parseInt(pair, 16)
      }
      return out
    }
    const width = kind === 'utf16le' ? 2 : 1
    const out = new Buffer(width * value.length)
    for (let i = 0; i < value.length; i++) {
      out[width * i] = value.charCodeAt(i)
      if (width === 2) out[2 * i + 1] = value.charCodeAt(i) >>> 8
    }
    return out
  }

  static concat(parts) {
    const out = new Buffer(parts.reduce((n, part) => n + part.length, 0))
    let start = 0
    for (const part of parts) {
      out.set(part, start)
      start += part.length
    }
    return out
  }

  toString(encoding = 'utf8', start = 0, end = this.length) {
    const kind = normalizeEncoding(encoding)
    const bytes = this.subarray(Math.max(0, start), Math.max(0, end))
    if (kind === 'utf8') return utf8.decode(bytes)
    if (kind === 'hex') {
      let text = ''
      for (let i = 0; i < bytes.length; i += 8192) {
        text += Array.from(bytes.subarray(i, i + 8192), (byte) => hex[byte]).join('')
      }
      return text
    }
    // TextDecoder('latin1') actually decodes Windows-1252. Preserve every byte instead.
    let units = bytes
    if (kind === 'utf16le') {
      units = new Uint16Array(bytes.length >> 1)
      for (let i = 0; i < units.length; i++) units[i] = bytes[2 * i] | (bytes[2 * i + 1] << 8)
    }
    let text = ''
    for (let i = 0; i < units.length; i += 8192) text += String.fromCharCode(...units.subarray(i, i + 8192))
    return text
  }

  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    const start = Math.max(0, sourceStart)
    const end = Math.min(this.length, Math.max(start, sourceEnd))
    const count = Math.max(0, Math.min(end - start, target.length - targetStart))
    if (count > 0) target.set(this.subarray(start, start + count), targetStart)
    return count
  }

  equals(other) { return this.length === other.length && this.every((byte, i) => byte === other[i]) }

  indexOf(value, byteOffset = 0, encoding = 'utf8') {
    if (typeof byteOffset === 'string') { encoding = byteOffset; byteOffset = 0 }
    if (typeof value === 'number') return super.indexOf(value & 255, byteOffset)
    const data = typeof value === 'string' ? Buffer.from(value, encoding) : value
    let from = byteOffset < 0 ? Math.max(0, this.length + byteOffset) : byteOffset
    if (!data.length) return Math.min(from, this.length)
    for (let i = super.indexOf(data[0], from); i !== -1 && i + data.length <= this.length; i = super.indexOf(data[0], i + 1)) {
      if (data.every((byte, j) => byte === this[i + j])) return i
    }
    return -1
  }

  includes(value, byteOffset = 0, encoding = 'utf8') {
    return this.indexOf(value, byteOffset, encoding) !== -1
  }

  get view() { return new DataView(this.buffer, this.byteOffset, this.byteLength) }
  readInt8(at) { return this.view.getInt8(at) }
  readUInt8(at) { return this.view.getUint8(at) }
  readInt16BE(at) { return this.view.getInt16(at) }
  readInt16LE(at) { return this.view.getInt16(at, true) }
  readInt32BE(at) { return this.view.getInt32(at) }
  readInt32LE(at) { return this.view.getInt32(at, true) }
  readUInt16BE(at) { return this.view.getUint16(at) }
  readUInt16LE(at) { return this.view.getUint16(at, true) }
  readUInt32BE(at) { return this.view.getUint32(at) }
  readUInt32LE(at) { return this.view.getUint32(at, true) }
  writeUInt16BE(value, at) { this.view.setUint16(at, value); return at + 2 }
  writeUInt16LE(value, at) { this.view.setUint16(at, value, true); return at + 2 }
  writeUInt32BE(value, at) { this.view.setUint32(at, value); return at + 4 }
  writeUInt32LE(value, at) { this.view.setUint32(at, value, true); return at + 4 }

  readUIntBE(at, width) {
    if (width < 1 || width > 6) throw new RangeError('invalid byte count')
    const view = this.view
    let value = 0
    for (let i = 0; i < width; i++) value = value * 256 + view.getUint8(at + i)
    return value
  }
}
