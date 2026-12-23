// Byte helpers that work in Node and in browsers.

const typedArrayTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
).get

// Reads the internal typed-array slot, so it accepts arrays from other realms and cannot be spoofed.
export function isUint8Array(value) {
  return typedArrayTag.call(value) === 'Uint8Array'
}

export function utf8ByteLength(text) {
  if (typeof Buffer === 'function') return Buffer.byteLength(text, 'utf8')
  let bytes = text.length
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i)
    if (unit < 0x80) continue
    if (unit < 0x800) {
      bytes += 1
      continue
    }
    bytes += 2
    // A valid surrogate pair is 2 UTF-16 units and 4 bytes; a lone surrogate encodes as 3 bytes.
    if (unit >= 0xd800 && unit < 0xdc00) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next < 0xe000) i += 1
    }
  }
  return bytes
}
