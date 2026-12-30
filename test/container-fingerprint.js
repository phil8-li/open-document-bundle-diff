// Fingerprints of generated ZIP, OOXML and PDF bytes that do not depend on the zlib build.
// Two correct zlib builds may compress the same bytes differently. A fingerprint replaces each
// DEFLATE stream with its decoded bytes, and each length, offset and checksum that follows from it
// with a note that the value is right. Every other byte counts, and a wrong value stays as written.
// This is for the trusted synthetic fixtures only, not a general ZIP or PDF reader.
import { createHash } from 'node:crypto'
import { crc32, inflateRawSync, inflateSync } from 'node:zlib'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const BOMB_BYTES = 1024 * 1024
const BOMB_RATIO = 500

const isZip = (bytes) => bytes.length >= 4 && bytes.readUInt32LE(0) === LOCAL
const isPdf = (bytes) => bytes.toString('latin1', 0, 5) === '%PDF-'
const okOr = (actual, right) => (actual === right ? 'ok' : actual)

/** Hex of a header with the given 4-byte fields blanked. Those fields are reported separately. */
function blank(bytes, fields) {
  const copy = Buffer.from(bytes)
  for (const at of fields) copy.writeUInt32LE(0, at)
  return copy.toString('hex')
}

function inflate(read, packed) {
  try {
    const { buffer, engine } = read(packed, { info: true })
    return { data: buffer, used: engine.bytesWritten }
  } catch {
    return null
  }
}

const raw = (bytes) => ({ length: bytes.length, sha256: sha256(bytes) })

function describe(bytes, state) {
  if (isZip(bytes)) return { zip: describeZip(bytes, state) }
  if (isPdf(bytes)) return { pdf: describePdf(bytes, state) }
  return raw(bytes)
}

function describeEntry(packed, method, state) {
  // The size-limit fixture repeats the same 16 MiB payload 70 times. Inflate it only once.
  const key = `${method}:${sha256(packed)}`
  if (state.entries.has(key)) return state.entries.get(key)
  const read = method === 8 ? inflate(inflateRawSync, packed) : null
  const data = read?.data ?? packed
  if (read) state.deflated += 1
  const entry = {
    crc: crc32(data),
    size: data.length,
    row: {
      content: read || method === 0 ? describe(data, state) : raw(data),
      ...(method === 8 ? { inflates: Boolean(read) } : {}),
      ...(read && read.used !== packed.length ? { unused: packed.toString('hex', read.used) } : {}),
    },
  }
  state.entries.set(key, entry)
  return entry
}

/** Read every record from front to back, so order, gaps, aliases and appended bytes all count. */
function describeZip(bytes, state) {
  const rows = []
  const locals = new Map()
  let directory = null
  let at = 0
  while (at < bytes.length) {
    const left = bytes.length - at
    const signature = left >= 4 ? bytes.readUInt32LE(at) : 0
    if (signature === LOCAL && left >= 30) {
      const packedSize = bytes.readUInt32LE(at + 18)
      const body = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28)
      const end = body + packedSize
      if (end > bytes.length) break
      const entry = describeEntry(bytes.subarray(body, end), bytes.readUInt16LE(at + 8), state)
      const size = bytes.readUInt32LE(at + 22)
      rows.push({
        local: blank(bytes.subarray(at, body), [14, 18, 22]),
        crc: okOr(bytes.readUInt32LE(at + 14), entry.crc),
        size: okOr(size, entry.size),
        bomb: size > BOMB_BYTES && size / Math.max(1, packedSize) > BOMB_RATIO,
        ...entry.row,
      })
      locals.set(at, { index: locals.size, packedSize, entry })
      at = end
    } else if (signature === CENTRAL && left >= 46) {
      const end = at + 46 + bytes.readUInt16LE(at + 28) + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
      if (end > bytes.length) break
      directory ??= at
      const offset = bytes.readUInt32LE(at + 42)
      const local = locals.get(offset)
      rows.push({
        central: blank(bytes.subarray(at, end), [16, 20, 24, 42]),
        crc: okOr(bytes.readUInt32LE(at + 16), local?.entry.crc),
        packedSize: okOr(bytes.readUInt32LE(at + 20), local?.packedSize),
        size: okOr(bytes.readUInt32LE(at + 24), local?.entry.size),
        entry: local ? local.index : { offset },
      })
      at = end
    } else if (signature === END && left >= 22) {
      const end = at + 22 + bytes.readUInt16LE(at + 20)
      if (end > bytes.length) break
      directory ??= at
      rows.push({
        end: blank(bytes.subarray(at, end), [12, 16]),
        size: okOr(bytes.readUInt32LE(at + 12), at - directory),
        offset: okOr(bytes.readUInt32LE(at + 16), directory),
      })
      at = end
    } else break
  }
  if (at < bytes.length) rows.push({ rest: bytes.length - at, sha256: sha256(bytes.subarray(at)) })
  return rows
}

/** Keep the file as text, with each Flate stream decoded and each right offset named after its object. */
function describePdf(bytes, state) {
  const source = bytes.toString('latin1')
  const parts = []
  const objects = new Map()
  const start = /(\d+ \d+) obj\b/g
  let from = 0
  for (let match = start.exec(source); match; match = start.exec(source)) {
    objects.set(match.index, match[1])
    const stream = /\bstream\r?\n/g
    stream.lastIndex = start.lastIndex
    const begin = stream.exec(source)
    const end = source.indexOf('endobj', start.lastIndex)
    if (!begin || (end !== -1 && begin.index > end)) continue
    const dict = source.slice(match.index, begin.index)
    const length = /\/Length (\d+)\b(?! \d+ R)/.exec(dict)
    if (!length) continue
    const stop = stream.lastIndex + Number(length[1])
    if (!/^\r?\nendstream/.test(source.slice(stop, stop + 12))) continue
    const packed = bytes.subarray(stream.lastIndex, stop)
    const read = /\/Filter ?\/FlateDecode/.test(dict) ? inflate(inflateSync, packed) : null
    parts.push(source.slice(from, match.index))
    if (read && read.used === packed.length && length[1] === String(packed.length)) {
      state.deflated += 1
      // Typed markers cannot collide with literal text in a malformed file.
      parts.push(dict.slice(0, length.index), { validLength: true }, dict.slice(length.index + length[0].length),
        begin[0], { flate: raw(read.data) })
    } else parts.push(dict, begin[0], { raw: raw(packed) })
    from = stop
    start.lastIndex = stop
  }
  const xref = source.lastIndexOf('\nxref\n') + 1
  if (xref > 0 && xref >= from) {
    const offsets = /^(\d{10})(?= \d{5} n)|^startxref\r?\n(\d+)$/gm
    offsets.lastIndex = xref
    for (const match of source.matchAll(offsets)) {
      const [, objectOffset, tableOffset] = match
      // Leave wrong offsets and noncanonical decimal spellings as written.
      if (objectOffset && !objects.has(Number(objectOffset))) continue
      if (tableOffset && tableOffset !== String(xref)) continue
      const ref = objectOffset ? { object: objects.get(Number(objectOffset)) } : { startxref: true }
      const end = match.index + match[0].length
      parts.push(source.slice(from, end - (objectOffset ?? tableOffset).length), ref)
      from = end
    }
  }
  parts.push(source.slice(from))
  return parts
}

/** Only a container with a successfully decoded stream may have a different raw digest. */
export function fingerprint(bytes) {
  const state = { deflated: 0, entries: new Map() }
  const shape = describe(bytes, state)
  return { digest: sha256(JSON.stringify(shape)), deflated: state.deflated > 0 }
}

/**
 * Fingerprint two sides and how their bytes relate. A file cut in half ends at a different decoded
 * byte under each zlib build, so its fingerprint is the other side plus the exact cut.
 */
export function fingerprintPair(before, after) {
  const b = fingerprint(before)
  const half = Math.floor(before.length / 2)
  if (b.deflated && after.length === half && after.equals(before.subarray(0, half))) {
    const directory = isZip(before) ? before.indexOf('PK\x01\x02', 0, 'latin1') : before.lastIndexOf('\nxref\n', undefined, 'latin1')
    const cut = `first half, ${half <= directory ? 'without' : 'with part of'} the ${isZip(before) ? 'directory' : 'xref table'}`
    return { relation: cut, before: b, after: { digest: sha256(`${b.digest} ${cut}`), deflated: b.deflated } }
  }
  if (before.equals(after)) return { relation: 'same bytes', before: b, after: b }
  return { relation: 'different bytes', before: b, after: fingerprint(after) }
}
