import type { AdapterLimits, PdfTextExtractor, XlsxCellChange, XlsxColumnChange, XlsxRowChange, XlsxSheetChange } from './adapters.js'
import type { ReorgAmbiguity, ReorgCandidate } from './index.js'

type SourceEntry = {
  path: string                 // relative, '/', NFC
  size: number                 // declared or stat size
  problem: UnreadReason | null // set when the listing already shows it can't be read
  read(): Promise<Uint8Array>  // rejects with an Error carrying a machine-readable `code`
}
export type BundleSource = {
  kind: 'folder' | 'zip' | 'files' | 'file'  // 'file': one document or text file
  name: string                 // last path segment only
  entries: SourceEntry[]
  rootDirectories?: string[]   // explicitly listed top-level directories, including empty ones
  unlisted: string[]           // folders that could not be listed, '' for the root
  skipped: string[]            // ignored files
}

export type BundleLimits = {
  maxEntries?: number            // 10_000
  maxDepth?: number              // 64
  maxFileBytes?: number          // 64 MiB, per file
  maxTotalBytes?: number         // 1 GiB, unpacked, per side
  maxCompressionRatio?: number   // 200, over 1 MiB
  document?: AdapterLimits       // passed to the PDF, Word and Excel readers for each nested file
}

export type BundleInput = string | URL | BundleSource      // a path to a folder, a .zip or a single file, or an opened source

export type CompareBundlesOptions = {
  /** Your own stable IDs by path. Files with an ID are paired by it, and `inferred` is false. */
  ids?: { before: Record<string, string>; after: Record<string, string> }
  includeUnchanged?: boolean
  /** Default 'builtin'. A callback may return a promise. 'none' leaves every non-blank PDF unread. */
  pdfText?: 'builtin' | 'none' | PdfTextExtractor | ((bytes: Uint8Array) => Promise<readonly (string | null)[]>)
  /** Suggest renames, splits and merges. Default true. Byte-equal renames are found either way. */
  suggest?: boolean
  /** Text changes listed for each file. Default 1_000. */
  maxTextChanges?: number
  /**
   * Match Excel columns that moved beside an added or removed one, so that their cells do not read as changed. Default true.
   * With false, columns are compared by their letter, and `columns` is absent.
   */
  alignColumns?: boolean
  limits?: BundleLimits
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

export type FileFormat = 'pdf' | 'docx' | 'xlsx' | 'text' | 'other'

export type Identity = {
  basis: 'id' | 'path' | 'sameBytes' | 'similarText' | 'none'
  /** False only for `basis: 'id'`. Everything else was worked out here, not told by the caller. */
  inferred: boolean
}

export type UnreadReason =
  | 'encrypted' | 'damaged' | 'scanned' | 'textNotDecoded' | 'unknownEncoding' | 'tooLarge'
  | 'symlink' | 'unsupportedCompression' | 'notPermitted' | 'folderNotListed' | 'extractorFailed'
  /** OpenDocument (.odt, .ods, .odp): only the stored bytes were compared. */
  | 'unsupportedFormat'

type EntryBase = {
  beforePath: string | null
  afterPath: string | null
  format: FileFormat
  identity: Identity
}

export type TextLocation = { page?: number; part?: string; paragraph?: number; line?: number }  // all from 1
export type TextChange = {
  before: string | null        // the sentence, null when it was put in
  after: string | null         // null when it was taken out
  beforeAt: TextLocation | null
  afterAt: TextLocation | null
  /** Changed words as code point ranges in `before` and `after`. */
  marks: { before: { start: number; end: number }[]; after: { start: number; end: number }[] }
}

export type PageChange = {
  /**
   * `textNotRead`: the page changed and its text could not be read, so the change can be in the text.
   * `annotations`: only its notes or form fields changed, as listed in `annotations` and `formFields`.
   */
  kind: 'inserted' | 'removed' | 'moved' | 'rotated' | 'resized' | 'edited' | 'renumbered' | 'annotations' | 'otherContent' | 'textNotRead' | 'unknown'
  beforePage: number | null    // from 1
  afterPage: number | null
  moved: boolean
  ambiguous: boolean
  /**
   * For `edited` and `renumbered`: other pictures, or links to other web addresses, beside the text. Only present if there
   * are any. Other changes that are not text, such as lines, colors and links inside the file, are not looked for.
   */
  alsoChanged?: ('images' | 'links')[]
}

/** A note on a PDF page, or the text that goes with another mark, such as a highlight. */
export type PdfNoteChange = {
  kind: 'edited' | 'added' | 'removed'
  /** As the file names it, such as `Text` or `Highlight`. */
  subtype: string
  beforePage: number | null    // from 1
  afterPage: number | null
  beforeAuthor: string | null
  afterAuthor: string | null
  before: string | null        // the text, clipped to about 500 characters
  after: string | null
}

/** A form field of a PDF. A field with boxes on several pages has one entry for each page. */
export type PdfFieldChange = {
  kind: 'changed' | 'added' | 'removed'
  /** The full name, such as `ship.berth`. */
  name: string
  /** `Tx`, `Btn`, `Ch` or `Sig`. */
  fieldType: string | null
  beforePage: number | null    // from 1, null for a field that is on no page
  afterPage: number | null
  beforeValue: string | null   // clipped to about 500 characters
  afterValue: string | null
  /** What a checkbox or a group of buttons shows, `Off` if nothing is chosen. Null for other fields. */
  beforeState: string | null
  afterState: string | null
}

/** A note (comment) on an Excel cell. */
export type NoteChange = {
  kind: 'edited' | 'added' | 'removed' | 'moved'
  sheetName: string            // in the later file
  beforeCell: string | null
  afterCell: string | null
  beforeAuthor: string | null
  afterAuthor: string | null
  before: string | null        // the text, clipped to about 500 characters
  after: string | null
}

export type PartAspect =
  // Word
  | 'trackedChanges' | 'formatting' | 'objects' | 'structure'
  // Excel. `notCompared`: the rows could not be lined up, so formatting may have changed too.
  | 'cellFormatting' | 'rowLayout' | 'mergedCells' | 'conditionalFormatting' | 'dataValidation' | 'filter' | 'protection' | 'columnWidths'
  | 'view' | 'hyperlinks' | 'tables' | 'pageLayout' | 'other' | 'notCompared'

export type FileDetails = {
  textChanges: TextChange[]
  textChangesOmitted: number
  /** False when the texts were too different to line up. */
  aligned: boolean
  pages?: PageChange[]                                   // PDF
  /** PDF notes and form fields. Those past `maxTextChanges` count in `textChangesOmitted`. */
  annotations?: PdfNoteChange[]
  formFields?: PdfFieldChange[]
  cells?: XlsxCellChange[]; rows?: XlsxRowChange[]; sheets?: XlsxSheetChange[]; cellChangesOmitted?: number // Excel
  /** Excel columns that were added or removed. Present only if there are any. */
  columns?: XlsxColumnChange[]
  /** Excel notes. Those past `maxTextChanges` count in `textChangesOmitted`. */
  notes?: NoteChange[]
  /** Office parts with changes that are not listed as text, cells or notes, such as styles or pictures. */
  otherParts?: string[]
  /** Those of `otherParts` that also have listed text or cell changes, and what else changed in them. */
  mixedParts?: { part: string; sheetName: string | null; aspects: PartAspect[] }[]
  /** Text files whose line endings changed. */
  lineEndings?: { before: 'CRLF' | 'LF' | 'CR' | 'mixed' | null; after: 'CRLF' | 'LF' | 'CR' | 'mixed' | null }
  /** RTF files that changed in more than their text, also if only one of the two is RTF. */
  formattingChanged?: true
  /** `bytes`: only stored bytes were compared, for `format: 'other'`. */
  coverage: 'content' | 'bytes'
  /** Pages that could not be read as text, from 1. A page here may still have been compared by its key. */
  unreadPages?: { before: number[]; after: number[] }
}

export type ChangedEntry = EntryBase & { details: FileDetails }
export type AddedEntry = EntryBase & { beforePath: null; afterPath: string; ambiguous: boolean; suggestedBy: string | null }
export type RemovedEntry = EntryBase & { beforePath: string; afterPath: null; ambiguous: boolean; suggestedBy: string | null }
export type RenamedEntry = EntryBase & {
  beforePath: string; afterPath: string
  moved: boolean               // the folder changed
  /** Null when the content could not be compared and byte equality is unknown or false. */
  contentChanged: boolean | null
  similarity: number           // 1 for equal bytes
  ambiguous: boolean
  ambiguity: ReorgAmbiguity | null
  candidateId: string | null
  requiresConfirmation: boolean // equal to identity.inferred
  details: FileDetails | null
}
export type UnreadEntry = EntryBase & {
  unreadPages?: FileDetails['unreadPages']
  reason: UnreadReason
  side: 'before' | 'after' | 'both'
  /** True: the stored bytes are equal. Null: one side is absent or its bytes were not read. */
  sameBytes: boolean | null
}
export type UnchangedEntry = EntryBase & { sameBytes: boolean; unreadPages?: FileDetails['unreadPages'] }

export type BundleReport = {
  schema: 'open-document-bundle-diff/bundle-report@1'
  before: { name: string; kind: 'folder' | 'zip' | 'files' | 'file'; files: number; complete: boolean; root: string | null; skipped: string[] }
  after: BundleReport['before']
  complete: boolean            // both listings complete and `unread` empty
  changed: ChangedEntry[]
  added: AddedEntry[]
  removed: RemovedEntry[]
  renamed: RenamedEntry[]
  unread: UnreadEntry[]
  unchangedCount: number
  unchanged?: UnchangedEntry[] // only with includeUnchanged
  suggestions: ReorgCandidate[] // splits and merges only
}

/**
 * Two single files are compared with each other even when their names differ. A single file against a folder or a ZIP
 * (or files picked in a browser) rejects with `code: 'MIXED_INPUTS'`. Name an archive `.zip` to open it as one whatever it holds.
 */
export function compareBundles(before: BundleInput, after: BundleInput, options?: CompareBundlesOptions): Promise<BundleReport>
export function formatBundleReport(report: BundleReport, options?: { format?: 'text' | 'markdown' | 'json'; maxChangesPerFile?: number }): string
/** One document or text file, not the parts inside it. */
export function openFileBundle(path: string | URL, options?: { limits?: BundleLimits }): Promise<BundleSource>
export function openFolderBundle(path: string | URL, options?: { limits?: BundleLimits }): Promise<BundleSource>
export function openZipBundle(bytes: Uint8Array, options?: { name?: string; limits?: BundleLimits }): BundleSource
