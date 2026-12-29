import type { Manifest, PdfPageSet } from './index.js'

export type AdapterLimits = {
  /** Input size. Default 64 MiB. */
  maxBytes?: number
  /** Total decompressed size. Default 256 MiB. */
  maxUncompressedBytes?: number
  /** Decompressed size over compressed size, for streams above 1 MiB. Default 200. */
  maxCompressionRatio?: number
  /** ZIP entries. Default 10,000. */
  maxEntries?: number
  /** PDF pages. Default 10,000. */
  maxPages?: number
  /** Worksheets. Default 1,000. */
  maxSheets?: number
  /** Cells across all worksheets. Default 1,000,000. */
  maxCells?: number
  /** PDF objects, including replaced ones. Default 500,000. */
  maxObjects?: number
}

export type AdapterOptions = {
  scope: string
  bundle: string
  version: string
  revision?: string
  parentRevision?: string | null
  /** Copied to provenance. The adapters never read the clock, so output depends only on the input. */
  extractedAt?: string
  limits?: AdapterLimits
}

/** One entry per page in reading order. Use null for a page the extractor could not read. */
export type PdfTextExtractor = ((bytes: Uint8Array) => readonly (string | null)[]) & { extractorName?: string }
export type PdfTextStatus = 'text' | 'blank' | 'image' | 'drawing' | 'undecoded' | 'unread'
export type PdfTextOption = 'builtin' | PdfTextExtractor
export type DocumentOptions = AdapterOptions & { pdfText?: PdfTextOption }
export type PdfOptions = DocumentOptions & {
  /**
   * What a font adds to the key of a page. `bytes` (default): the whole font program. `glyphs`: only the characters
   * that the page draws, each with its outline, its width and the text it stands for, so a subset with more characters
   * gives the same key. A font that cannot be read completely is compared by its bytes. Compare page sets of one kind
   * only: keys of different kinds are never equal.
   */
  fontKeys?: 'bytes' | 'glyphs'
}

export type FontKeys = {
  kind: 'glyphs'
  /** Fonts that a page draws text with. */
  fonts: number
  /** Fonts among them that are not in the file or could not be read completely, so a new subset changes every page that uses one. */
  fontsByBytes: number
  /** Pages with something that could not be read completely. Everything they use is compared by its bytes. */
  pagesByBytes: number
}

export type Provenance = {
  format: 'pdf' | 'docx' | 'xlsx' | 'office-encrypted'
  parser: string
  parserVersion: string
  byteLength: number
  sha256: string
  extractedAt: string | null
}

export type UnsupportedKind =
  | 'activeX'
  | 'chart'
  | 'damagedStream'
  | 'damagedStructure'
  | 'embeddedFile'
  | 'embeddedObject'
  | 'encrypted'
  | 'externalLink'
  | 'externalStream'
  | 'formula'
  | 'image'
  | 'javascript'
  | 'launchAction'
  | 'macro'
  | 'missingPart'
  | 'richMedia'
  | 'signature'
  | 'streamFilter'
  | 'textNotExtracted'
  | 'trackedChange'
  | 'xfa'

/**
 * What the manifest still covers of that content. `content`: its data was read and compared, but not
 * evaluated. `address`: only where it points was compared; the target was never opened. `bytes`: only
 * its stored bytes were compared, so a change shows but its meaning does not. `none`: it was not read,
 * so the manifest is `complete: false` and nothing missing from it counts as removed.
 */
export type UnsupportedCoverage = 'content' | 'address' | 'bytes' | 'none'

/** Content that was found but not interpreted. It was never run, opened, fetched or recalculated. */
export type UnsupportedContent = {
  kind: UnsupportedKind
  /**
   * A part name, a page, `page N resources`, or `document`. When a part refers to an ID that nothing describes, the
   * part name is the relationship part that should describe it.
   */
  location: string
  count: number
  coverage: UnsupportedCoverage
}

export type DocumentManifest = Manifest & {
  provenance: Provenance
  /**
   * `full`: everything was read and compared. `partial`: at least one entry in `unsupportedContent` has
   * coverage other than `content`, or the file is a PDF. A PDF is never `full`, even without pages or
   * entries, because text extraction is best effort.
   * `unsupported`: nothing inside was read. No value says that a document was reviewed.
   */
  outcome: 'full' | 'partial' | 'unsupported'
  unsupportedContent: UnsupportedContent[]
}

export type PdfManifest = DocumentManifest & {
  /**
   * Input for `comparePdfPages`. Text is `null` unless requested with `pdfText`. `content` covers what the page draws,
   * its fonts, pictures and annotations, which part of it is shown, and whether its layers are shown. It leaves out
   * which page a link to another page of the same file leads to.
   */
  pageSet: PdfPageSet
  /** Present only with pdfText. Built-in extraction excludes annotations and form fields. */
  textStatus?: { extractor: string; pages: PdfTextStatus[] }
  /** How the page keys were made. Absent for `bytes`. */
  fontKeys?: FontKeys
}

export type DocxParagraph = {
  part: string
  index: number
  /** Word's own paragraph ID, when the file has one. */
  paragraphId: string | null
  style: string | null
  /**
   * Text as it reads with tracked insertions accepted and deletions removed. A tab is `\t`, a line, column or page
   * break is `\n`, and a no-break hyphen is `-`. Left out without an entry in `unsupportedContent`: optional hyphens,
   * the numbers of lists, and the marks of notes, which Word counts itself.
   */
  text: string
}

export type DocxManifest = DocumentManifest & {
  /** Absent when the file is password protected. */
  paragraphs?: DocxParagraph[]
}

export type XlsxSheet = {
  sheetId: string
  name: string
  state: string
  part: string
  cellCount: number
  formulaCount: number
}

export type XlsxManifest = DocumentManifest & {
  /** Absent when the file is password protected. */
  sheets?: XlsxSheet[]
}

/** Call a local pdftotext program on demand. No shell, temporary files or installation. */
export function createPdftotextExtractor(options?: {
  command?: string
  timeoutMs?: number
  maxOutputBytes?: number
  /** Pass `-raw` (content-stream order). Default `true`. Set `false` for Poppler's default spatial order. */
  raw?: boolean
}): PdfTextExtractor

export function extractPdf(input: Uint8Array, options: PdfOptions): PdfManifest
export function extractDocx(input: Uint8Array, options: AdapterOptions): DocxManifest
export function extractXlsx(input: Uint8Array, options: AdapterOptions): XlsxManifest
/** Detect the format from the bytes and call the matching adapter. */
export function extractDocument(
  input: Uint8Array,
  options: DocumentOptions,
): PdfManifest | DocxManifest | XlsxManifest

export type CellValue = string | number | boolean | null
export type CellType = 'number' | 'text' | 'boolean' | 'error' | 'date' | 'empty'

export type CompareXlsxOptions = {
  limits?: AdapterLimits
  /** Cell changes listed. Default 100_000. The rest are counted. */
  maxChanges?: number
  signal?: AbortSignal
}

export type XlsxCellChange = {
  kind: 'value' | 'formula' | 'valueAndFormula' | 'added' | 'removed'
  sheetId: string
  sheetName: string
  beforeSheetName: string
  beforeRef: string | null
  afterRef: string | null
  row: number
  col: number
  beforeValue: CellValue
  afterValue: CellValue
  beforeType: CellType
  afterType: CellType
  beforeFormula: string | null
  afterFormula: string | null
  /** `sameRow`: the rest of the row or its first cell fits. `samePosition`: paired by place only. */
  basis: 'sameRow' | 'samePosition'
}

export type XlsxRowChange = {
  kind: 'inserted' | 'removed' | 'moved'
  sheetId: string
  sheetName: string
  beforeRow: number | null
  afterRow: number | null
  cellCount: number
  /** The first 50 cells, for display. */
  cells: { col: number; value: CellValue; formula: string | null }[]
  /** Equal rows stand next to it, so which one was added or removed is not known. */
  ambiguous: boolean
}

export type XlsxSheetChange = {
  kind: 'added' | 'removed' | 'renamed' | 'notAligned'
  beforeName: string | null
  afterName: string | null
  sheetId: string
  cellCount: number
}

export type XlsxCellDiff = {
  sheets: XlsxSheetChange[]
  rows: XlsxRowChange[]
  cells: XlsxCellChange[]
  changesOmitted: number
  stats: { beforeCells: number; afterCells: number; unchangedCells: number }
}

export function compareXlsxCells(before: Uint8Array, after: Uint8Array, options?: CompareXlsxOptions): Promise<XlsxCellDiff>
