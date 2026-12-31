import { crc32, inflateRawSync } from 'node:zlib'
import { isUint8Array } from '../bytes.js'
import { baseName, bundleError, Listing, sourceLimits } from './source.js'

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const RATIO_FLOOR_BYTES = 1024 * 1024

const utf8Fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0'

function decodeCp437(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i]
    text += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]
  }
  return text
}

function decodeName(bytes, utf8Flag) {
  try {
    return utf8Fatal.decode(bytes)
  } catch {
    if (utf8Flag) throw bundleError('INVALID_ARCHIVE')
    return decodeCp437(bytes)
  }
}

function findEndRecord(view, length) {
  const lowest = Math.max(0, length - 22 - 0xffff)
  for (let at = length - 22; at >= lowest; at -= 1) {
    if (view.getUint32(at, true) === EOCD_SIGNATURE && at + 22 + view.getUint16(at + 20, true) === length) {
      return at
    }
  }
  throw bundleError('INVALID_ARCHIVE')
}

function bytesEqual(bytes, offsetA, offsetB, length) {
  for (let i = 0; i < length; i += 1) {
    if (bytes[offsetA + i] !== bytes[offsetB + i]) return false
  }
  return true
}

function parseEntryPath(rawName) {
  if (!rawName || rawName.startsWith('/') || rawName.includes('\\') ||
      /[\x00-\x1f\x7f-\x9f]/.test(rawName) || /^[a-zA-Z]:/.test(rawName)) {
    throw bundleError('UNSAFE_PATH')
  }
  const rawParts = rawName.split('/')
  if (rawParts.includes('..')) throw bundleError('UNSAFE_PATH')
  const parts = rawParts.filter((part) => part !== '' && part !== '.')
  if (parts.length === 0 || /^[a-zA-Z]:/.test(parts[0])) throw bundleError('UNSAFE_PATH')
  return parts.join('/').normalize('NFC')
}

/**
 * Whether a ZIP holds one document. Office, OpenDocument and EPUB files are ZIP containers too, and listing their parts
 * would hide the edit a reader looks for. Reads only names, so no limit applies. A damaged directory gives false.
 */
export function isDocumentPackage(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end
  try {
    end = findEndRecord(view, bytes.length)
  } catch {
    return false
  }
  let at = view.getUint32(end + 16, true)
  while (at + 46 <= end && view.getUint32(at, true) === CENTRAL_SIGNATURE) {
    const length = view.getUint16(at + 28, true)
    const name = length < 20 ? decodeCp437(bytes.subarray(at + 46, at + 46 + length)).toLowerCase() : ''
    if (name === '[content_types].xml' || name === 'mimetype') return true
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return false
}

/** Reads a ZIP central directory without unpacking entries until each entry's `read` is called. */
export function openZipBundle(bytes, options = {}) {
  const limits = sourceLimits(options, true)
  if (!isUint8Array(bytes)) throw bundleError('INVALID_ARCHIVE')
  if (bytes.length < 22) throw bundleError('INVALID_ARCHIVE')

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = findEndRecord(view, bytes.length)
  const diskNumber = view.getUint16(end + 4, true)
  const cdDisk = view.getUint16(end + 6, true)
  const diskEntries = view.getUint16(end + 8, true)
  const totalEntries = view.getUint16(end + 10, true)
  const cdSize = view.getUint32(end + 12, true)
  const cdOffset = view.getUint32(end + 16, true)

  if (diskNumber === 0xffff || cdDisk === 0xffff || diskEntries === 0xffff || totalEntries === 0xffff ||
      cdSize === 0xffffffff || cdOffset === 0xffffffff ||
      diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries ||
      (cdOffset + cdSize !== end && end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR_SIGNATURE)) {
    throw bundleError('UNSUPPORTED_ARCHIVE')
  }
  if (cdOffset + cdSize !== end) throw bundleError('INVALID_ARCHIVE')
  if (totalEntries > limits.maxEntries) throw bundleError('LIMIT_EXCEEDED')

  const listing = new Listing('zip', baseName(options.name ?? 'archive.zip', 'archive.zip'), limits)
  const seenEntries = new Set()
  const fileKeys = new Set()
  const ancestorDirs = new Set()
  const ranges = []
  let totalUncompressed = 0
  let totalCompressed = 0
  let remaining = limits.maxTotalBytes
  let at = cdOffset

  for (let i = 0; i < totalEntries; i += 1) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL_SIGNATURE) throw bundleError('INVALID_ARCHIVE')
    const flags = view.getUint16(at + 8, true)
    const method = view.getUint16(at + 10, true)
    const crc = view.getUint32(at + 16, true)
    const compressedSize = view.getUint32(at + 20, true)
    const size = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const diskStart = view.getUint16(at + 34, true)
    const externalAttrs = view.getUint32(at + 38, true)
    const localStart = view.getUint32(at + 42, true)

    if (diskStart !== 0 || compressedSize === 0xffffffff || size === 0xffffffff || localStart === 0xffffffff) {
      throw bundleError('UNSUPPORTED_ARCHIVE')
    }
    const nameStart = at + 46
    const nameEnd = nameStart + nameLength
    at = nameEnd + extraLength + commentLength
    if (at > end) throw bundleError('INVALID_ARCHIVE')

    if (localStart + 30 > cdOffset || view.getUint32(localStart, true) !== LOCAL_SIGNATURE) {
      throw bundleError('INVALID_ARCHIVE')
    }
    const localNameLength = view.getUint16(localStart + 26, true)
    const localExtraLength = view.getUint16(localStart + 28, true)
    const localNameStart = localStart + 30
    const dataStart = localNameStart + localNameLength + localExtraLength
    const dataEnd = dataStart + compressedSize
    if (dataEnd > cdOffset) throw bundleError('INVALID_ARCHIVE')
    if (localNameLength !== nameLength || !bytesEqual(bytes, localNameStart, nameStart, nameLength)) {
      throw bundleError('INVALID_ARCHIVE')
    }
    ranges.push([localStart, dataEnd])

    const rawName = decodeName(bytes.subarray(nameStart, nameEnd), (flags & 0x800) !== 0)
    const normalized = parseEntryPath(rawName)
    const isSymlink = ((externalAttrs >>> 16) & 0o170000) === 0o120000
    const isDir = rawName.endsWith('/') && !isSymlink

    const key = normalized.toLowerCase()
    const keyParts = key.split('/')
    const depth = isDir ? keyParts.length : keyParts.length - 1
    if (depth > limits.maxDepth) throw bundleError('LIMIT_EXCEEDED')
    if (seenEntries.has(key)) throw bundleError('DUPLICATE_PATH')
    if (!isDir) {
      if (ancestorDirs.has(key)) throw bundleError('DUPLICATE_PATH')
      fileKeys.add(key)
    }
    let ancestor = ''
    for (let p = 0; p < keyParts.length - 1; p += 1) {
      ancestor = p === 0 ? keyParts[0] : `${ancestor}/${keyParts[p]}`
      if (fileKeys.has(ancestor)) throw bundleError('DUPLICATE_PATH')
      ancestorDirs.add(ancestor)
    }
    seenEntries.add(key)

    if (size > RATIO_FLOOR_BYTES && size / Math.max(1, compressedSize) > limits.maxCompressionRatio) {
      throw bundleError('LIMIT_EXCEEDED')
    }
    totalUncompressed += size
    totalCompressed += compressedSize

    if (isDir) {
      listing.add(normalized, size, null, null)
      continue
    }

    let problem = null
    if (isSymlink) problem = 'symlink'
    else if (flags & 1) problem = 'encrypted'
    else if (method !== 0 && method !== 8) problem = 'unsupportedCompression'
    else if (method === 0 && size !== compressedSize) problem = 'damaged'

    let charged = false
    listing.add(normalized, size, problem, async () => {
      let out
      if (method === 0) {
        const cap = charged ? size : Math.min(size, remaining)
        if (compressedSize > cap) throw bundleError('damaged')
        out = bytes.slice(dataStart, dataEnd)
        if (!charged) {
          remaining -= out.length
          charged = true
        }
      } else {
        const cap = charged ? size : Math.min(size, remaining)
        if (size > 0 && cap < 1) throw bundleError('LIMIT_EXCEEDED')
        const maxOutputLength = size === 0 ? 1 : cap
        let inflated
        try {
          inflated = inflateRawSync(bytes.subarray(dataStart, dataEnd), { maxOutputLength })
        } catch {
          throw bundleError('damaged')
        }
        if (!charged) {
          remaining -= inflated.length
          charged = true
        }
        out = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
      }
      if (out.length !== size || crc32(out) !== crc) throw bundleError('damaged')
      return out
    })
  }

  if (at !== end) throw bundleError('INVALID_ARCHIVE')
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i][0] < ranges[i - 1][1]) throw bundleError('INVALID_ARCHIVE')
  }
  if (totalUncompressed > RATIO_FLOOR_BYTES &&
      totalUncompressed / Math.max(1, totalCompressed) > limits.maxCompressionRatio) {
    throw bundleError('LIMIT_EXCEEDED')
  }

  return listing.finish()
}
