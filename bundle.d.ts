import type { AdapterLimits, PdfTextExtractor, XlsxCellChange, XlsxRowChange, XlsxSheetChange } from './adapters.js'
import type { ReorgAmbiguity, ReorgCandidate } from './index.js'

type SourceEntry = {
  path: string                 // relative, '/', NFC
  size: number                 // declared or stat size
  problem: UnreadReason | null // set when the listing already shows it can't be read
  read(): Promise<Uint8Array>  // rejects with an Error carrying a machine-readable `code`
}
export type BundleSource = {
  kind: 'folder' | 'zip' | 'files'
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

export type BundleInput = string | URL | BundleSource      // a path to a folder or a .zip, or an opened source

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
  kind: 'inserted' | 'removed' | 'moved' | 'rotated' | 'resized' | 'edited' | 'renumbered' | 'otherContent' | 'unknown'
  beforePage: number | null    // from 1
  afterPage: number | null
  moved: boolean
  ambiguous: boolean
}

export type FileDetails = {
  textChanges: TextChange[]
  textChangesOmitted: number
  /** False when the texts were too different to line up. */
  aligned: boolean
  pages?: PageChange[]                                   // PDF
  cells?: XlsxCellChange[]; rows?: XlsxRowChange[]; sheets?: XlsxSheetChange[]; cellChangesOmitted?: number // Excel
  /** Office parts that differ and have no text or cells of their own, such as styles or pictures. */
  otherParts?: string[]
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
  before: { name: string; kind: 'folder' | 'zip' | 'files'; files: number; complete: boolean; root: string | null; skipped: string[] }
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

export function compareBundles(before: BundleInput, after: BundleInput, options?: CompareBundlesOptions): Promise<BundleReport>
export function formatBundleReport(report: BundleReport, options?: { format?: 'text' | 'markdown' | 'json'; maxChangesPerFile?: number }): string
export function openFolderBundle(path: string | URL, options?: { limits?: BundleLimits }): Promise<BundleSource>
export function openZipBundle(bytes: Uint8Array, options?: { name?: string; limits?: BundleLimits }): BundleSource
