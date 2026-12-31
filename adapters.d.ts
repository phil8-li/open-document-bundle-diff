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
export type PdfPageLink = {
  /** 0-based page index where the Link annotation appears. */
  page: number
  /** 0-based index among Link annotations on that page. */
  link: number
  kind: 'page' | 'named' | 'unresolved'
  /** 0-based target page index, or null when unresolved. */
  targetPage: number | null
}

export type PdfAnnotation = {
  /** 0-based page index where the annotation appears. */
  page: number
  subtype: string
  author: string | null
  contents: string
}

export type PdfFormField = {
  /** 0-based page index of the field widget, or null if not attached to a page. */
  page: number | null
  /** Full dotted AcroForm field name (`parent.child`). */
  name: string
  fieldType: string | null
  value: string | null
  /** Checkbox/radio appearance state (`/AS`), or null if absent. */
  state: string | null
}

export type PdfOptions = DocumentOptions & {
  /**
   * What a font adds to the key of a page. `bytes` (default): the whole font program. `glyphs`: only the characters
   * that the page draws, each with its outline, its width and the text it stands for, so a subset with more characters
   * gives the same key. A font that cannot be read completely is compared by its bytes. Compare page sets of one kind
   * only: keys of different kinds are never equal.
   */
  fontKeys?: 'bytes' | 'glyphs'
  /**
   * Which stream filters to decode for page content keys. `flate` (default): FlateDecode only.
   * `all`: also decode ASCII85Decode, ASCIIHexDecode, RunLengthDecode and LZWDecode (including filter chains).
   */
  decodeFilters?: 'flate' | 'all'
  /**
   * Report internal page links (`Dest` and `GoTo` Link annotations) with their resolved 0-based target page.
   * Default `false`. Never affects page content keys.
   */
  pageLinks?: boolean
  /**
   * Extract page annotation notes (`annotations`) and AcroForm field values (`formFields`).
   * Default `false`. Never affects page content keys.
   */
  annotations?: boolean
  /**
   * With `fontKeys: 'glyphs'`, cancel offsets that place the content without moving it on the page. Chrome writes the
   * distance from the start of the document into every page, so a page that only moved to another number gets a new key
   * without this. Default `false`, which keeps every key that was stored before. No effect on `fontKeys: 'bytes'`.
   * Compare page sets made with the same setting only.
   */
  normalizeOffsets?: boolean
}

export type FontKeys = {
  kind: 'glyphs'
  /** Fonts that a page draws text with. */
  fonts: number
  /** Fonts among them that are not in the file or could not be read completely, so a new subset changes every page that uses one. */
  fontsByBytes: number
  /** Pages with something that could not be read completely. Everything they use is compared by its bytes. */
  pagesByBytes: number
  /** Present only with `normalizeOffsets: true`. */
  normalizeOffsets?: true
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
  /** Internal page links (`Dest` and `GoTo`), present only when `pageLinks: true`. */
  pageLinks?: PdfPageLink[]
  /** Page annotation notes with non-empty `/Contents`, present only when `annotations: true`. */
  annotations?: PdfAnnotation[]
  /** AcroForm fields and page widget values, present only when `annotations: true`. */
  formFields?: PdfFormField[]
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
  /** Changes listed for each of `cells`, `rows` and `columns`. Default 100_000. The rest are counted. */
  maxChanges?: number
  signal?: AbortSignal
  /**
   * Find added and removed columns, so that the columns beside them do not read as changed cells. Default `false`.
   * The result then has a `columns` list. Without a clearly better fit, columns stay matched by their letter.
   */
  alignColumns?: boolean
}

export type XlsxCellChange = {
  kind: 'value' | 'formula' | 'valueAndFormula' | 'added' | 'removed'
  sheetId: string
  sheetName: string
  beforeSheetName: string
  beforeRef: string | null
  afterRef: string | null
  row: number
  /** Of the later workbook. A removed cell pushed past the last column has no place there and keeps its earlier column. */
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

/** Only with `alignColumns: true`. The cells of such a column are not listed in `cells`. */
export type XlsxColumnChange = {
  kind: 'inserted' | 'removed'
  /** Of the later workbook, as for rows and cells. */
  sheetId: string
  sheetName: string
  /** Column letters, such as `C` or `AA`. `null` for an inserted column. */
  beforeCol: string | null
  /** `null` for a removed column. */
  afterCol: string | null
  /** The first filled cell as text, up to 1,000 UTF-16 units and never half a character. `null` when it has no saved value or the column is blank. */
  header: string | null
  /** Filled cells, including those in added or removed rows. */
  cellCount: number
  /**
   * Which column was added or removed is not certain: an equal one stands next to it, more columns than needed could
   * be the one, or the same column was removed in one place and added in another, that is, moved.
   */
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
  /** Present only with `alignColumns: true`, by sheet and then by column. */
  columns?: XlsxColumnChange[]
  changesOmitted: number
  stats: { beforeCells: number; afterCells: number; unchangedCells: number }
}

export function compareXlsxCells(
  before: Uint8Array,
  after: Uint8Array,
  options: CompareXlsxOptions & { alignColumns: true },
): Promise<XlsxCellDiff & { columns: XlsxColumnChange[] }>
export function compareXlsxCells(before: Uint8Array, after: Uint8Array, options?: CompareXlsxOptions): Promise<XlsxCellDiff>
