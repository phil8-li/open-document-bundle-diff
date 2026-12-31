import { UnsupportedContent, buildManifest, parseOptions, readInput } from './common.js'
import { detectOfficeFormat, readDocx, readXlsx } from './ooxml.js'
import { readPdf } from './pdf.js'

const CFB_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex')
const ENCRYPTED_STREAM = Buffer.from('EncryptedPackage', 'utf16le')

const isZip = (bytes) => bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50
export const isPasswordProtected = (bytes) =>
  bytes.subarray(0, 8).equals(CFB_SIGNATURE) && bytes.includes(ENCRYPTED_STREAM)

function readOffice(input, options, format, read) {
  const opts = parseOptions(options)
  const bytes = readInput(input, opts.limits)
  if (isPasswordProtected(bytes)) return encryptedManifest(bytes, opts, format)
  return read(bytes, opts)
}

// Nothing inside can be listed, so the manifest is incomplete rather than empty.
function encryptedManifest(bytes, opts, format) {
  const unsupported = new UnsupportedContent()
  unsupported.add('encrypted', 'document')
  return buildManifest({ bytes, format, opts, items: [], unsupported, anythingRead: false })
}

const PDF_OPTIONS = ['fontKeys', 'pdfText', 'decodeFilters', 'pageLinks', 'annotations', 'normalizeOffsets']

export function extractPdf(input, options) {
  const opts = parseOptions(options, PDF_OPTIONS)
  return readPdf(readInput(input, opts.limits), opts)
}

/** For bundle reports only. `pageParts` says for each page what it draws without its annotations, what those are, and which pictures and web links it has. */
export function extractPdfParts(input, options) {
  const opts = parseOptions(options, PDF_OPTIONS)
  return readPdf(readInput(input, opts.limits), { ...opts, pageParts: true })
}

export function extractDocx(input, options) {
  return readOffice(input, options, 'docx', (bytes, opts) => {
    if (detectOfficeFormat(bytes, opts.limits) !== 'docx') throw new Error('unexpected document format')
    return readDocx(bytes, opts)
  })
}

export function extractXlsx(input, options) {
  return readOffice(input, options, 'xlsx', (bytes, opts) => {
    if (detectOfficeFormat(bytes, opts.limits) !== 'xlsx') throw new Error('unexpected document format')
    return readXlsx(bytes, opts)
  })
}

/** Pick the adapter from the file's own bytes. File names and extensions are not consulted. */
export function extractDocument(input, options) {
  const opts = parseOptions(options, ['pdfText'])
  const bytes = readInput(input, opts.limits)
  if (isPasswordProtected(bytes)) return encryptedManifest(bytes, opts, 'office-encrypted')
  // Other bytes may stand before the header of a PDF, so an Office file that only mentions one would pass for it.
  if (!isZip(bytes)) {
    if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('unsupported document format')
    return readPdf(bytes, opts)
  }
  return detectOfficeFormat(bytes, opts.limits) === 'docx' ? readDocx(bytes, opts) : readXlsx(bytes, opts)
}
