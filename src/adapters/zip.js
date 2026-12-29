import { crc32, inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
// Small entries compress very well in honest files, so the ratio check starts above this size.
const RATIO_FLOOR_BYTES = 1024 * 1024

const invalid = () => new Error('invalid zip archive')

function findEndRecord(bytes) {
  const lowest = Math.max(0, bytes.length - 22 - 0xffff)
  for (let at = bytes.length - 22; at >= lowest; at -= 1) {
    // The comment must reach exactly to the end of the file, so appended data is rejected.
    if (bytes.readUInt32LE(at) === EOCD_SIGNATURE && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) {
      return at
    }
  }
  throw invalid()
}

function assertSafeName(name) {
  const parts = name.split('/')
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0') || parts.includes('..')) {
    throw invalid()
  }
}

/** Reads the central directory. Entries are decompressed only when `read` is called. */
export function openZip(bytes, limits, budget) {
  if (bytes.length < 22) throw invalid()
  const end = findEndRecord(bytes)
  const total = bytes.readUInt16LE(end + 10)
  const directorySize = bytes.readUInt32LE(end + 12)
  const directoryStart = bytes.readUInt32LE(end + 16)
  if (total === 0xffff || directoryStart === 0xffffffff) throw new Error('unsupported zip64 archive')
  if (bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== total) throw invalid()
  if (directoryStart + directorySize !== end) throw invalid()
  if (total > limits.maxEntries) throw new Error('document exceeds maxEntries')

  const entries = new Map()
  const seenNames = new Set()
  const ranges = []
  let declaredBytes = 0
  let at = directoryStart
  for (let i = 0; i < total; i += 1) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw invalid()
    const flags = bytes.readUInt16LE(at + 8)
    const method = bytes.readUInt16LE(at + 10)
    const crc = bytes.readUInt32LE(at + 16)
    const compressedSize = bytes.readUInt32LE(at + 20)
    const size = bytes.readUInt32LE(at + 24)
    const nameLength = bytes.readUInt16LE(at + 28)
    const localStart = bytes.readUInt32LE(at + 42)
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength)
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
    if (at > end) throw invalid()

    const name = nameBytes.toString('utf8')
    assertSafeName(name)
    // Office part names are case-insensitive. Two spellings of one name would be read differently elsewhere.
    if (seenNames.has(name.toLowerCase())) throw invalid()
    seenNames.add(name.toLowerCase())
    if (flags & 1) throw new Error('unsupported encrypted archive entry')
    if (method !== 0 && method !== 8) throw new Error('unsupported compression method')
    if (method === 0 && size !== compressedSize) throw invalid()
    if (size > RATIO_FLOOR_BYTES && size / Math.max(1, compressedSize) > limits.maxCompressionRatio) {
      throw new Error('document exceeds maxCompressionRatio')
    }
    declaredBytes += size
    if (declaredBytes > limits.maxUncompressedBytes) throw new Error('document exceeds maxUncompressedBytes')

    if (localStart + 30 > directoryStart || bytes.readUInt32LE(localStart) !== LOCAL_SIGNATURE) throw invalid()
    const localNameLength = bytes.readUInt16LE(localStart + 26)
    const dataStart = localStart + 30 + localNameLength + bytes.readUInt16LE(localStart + 28)
    const dataEnd = dataStart + compressedSize
    if (dataEnd > directoryStart) throw invalid()
    if (!bytes.subarray(localStart + 30, localStart + 30 + localNameLength).equals(nameBytes)) throw invalid()
    ranges.push([localStart, dataEnd])

    if (name.endsWith('/')) continue
    const raw = bytes.subarray(dataStart, dataEnd)
    entries.set(name, {
      name,
      raw,
      method,
      size,
      crc,
      read() {
        budget.spend(size)
        let content = raw
        if (method === 8) {
          try {
            content = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) })
          } catch {
            throw invalid()
          }
        }
        if (content.length !== size || crc32(content) !== crc) throw invalid()
        return content
      },
    })
  }
  if (at !== end) throw invalid()

  // Overlapping entries let a small file expand to a huge one.
  ranges.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < ranges.length; i += 1) if (ranges[i][0] < ranges[i - 1][1]) throw invalid()
  return entries
}
