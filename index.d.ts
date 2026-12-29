export type Item = {
  id: string
  label: string
  content: string
}

export type RevisionLineage = {
  revision: string
  parentRevision: string | null
}

export type Manifest = {
  scope: string
  bundle: string
  version: string
  complete: boolean
  items: readonly Item[]
  revision?: string
  parentRevision?: string | null
}

export type ChangeKind =
  | 'added'
  | 'removed'
  | 'renamed'
  | 'replaced'
  | 'unknownBefore'
  | 'unknownAfter'

export type Change = {
  id: string
  kind: ChangeKind
}

export type CompareOptions = { includeUnchanged?: boolean }
export type UnchangedItem = { id: string }

export type CompareResult = {
  complete: boolean
  changes: Change[]
  unchanged?: UnchangedItem[]
}

export function compare(before: Manifest, after: Manifest, options?: CompareOptions): CompareResult

export type Partition = {
  id: string
  complete: boolean
  sealed?: boolean
  items: readonly Item[]
}

export type PartitionedManifest = {
  scope: string
  bundle: string
  version: string
  complete: boolean
  partitions: readonly Partition[]
  revision?: string
  parentRevision?: string | null
}

export type ComparePartitionsOptions = {
  allowCrossPartitionMoves?: boolean
}

export type PartitionCoverage = {
  id: string
  beforeComplete: boolean
  afterComplete: boolean
  complete: boolean
}

export type UnknownReason = 'partitionIncomplete' | 'possibleCrossPartitionMove'

export type PartitionChange =
  | { id: string; kind: 'added' | 'removed'; partition: string }
  | { id: string; kind: 'unknownBefore' | 'unknownAfter'; partition: string; reason: UnknownReason }
  | { id: string; kind: 'replaced' | 'renamed'; partition: string }
  | { id: string; kind: 'moved'; fromPartition: string; toPartition: string }

export type ComparePartitionsDiffOptions = ComparePartitionsOptions & CompareOptions
export type UnchangedPartitionItem = { id: string; partition: string }

export type PartitionDiffResult = {
  complete: boolean
  partitions: PartitionCoverage[]
  changes: PartitionChange[]
  unchanged?: UnchangedPartitionItem[]
}

export function comparePartitions(
  before: PartitionedManifest,
  after: PartitionedManifest,
  options?: ComparePartitionsDiffOptions,
): PartitionDiffResult

/** Raw change kinds, in the fixed order they appear in `reasons`. */
export type TransitionReason = ChangeKind | 'moved'

export type TransitionStatus = 'added' | 'removed' | 'changed' | 'unknown'

/** One entry per ID, holding only what the raw changes prove. */
export type ChangeGroup = {
  id: string
  status: TransitionStatus
  /** `replaced`, `renamed`, `moved` may combine. Every other reason stands alone. */
  reasons: TransitionReason[]
  /**
   * `true`: both contents were observed and differ. `false`: both were observed and match.
   * `null`: one side is absent or unobserved, so there is nothing to compare. Never read `null` as unchanged.
   */
  contentChanged: boolean | null
  /** Both contents match and only the label or partition changed. */
  metadataOnly: boolean
  /** Why the missing side is unresolved. `null` unless `status` is `unknown`. */
  unknownCause: UnknownReason | 'listingIncomplete' | null
}

export type ObservedIdentity = {
  content: string
  label: string
  /** `null` for flat manifests. */
  partition: string | null
}

export type VersionTransition<Relation extends 'adjacent' | 'endpoint' = 'adjacent' | 'endpoint'> =
  ChangeGroup & {
    /** `endpoint` transitions compare two snapshots and claim nothing about revisions between them. */
    relation: Relation
    scope: string
    bundle: string
    fromVersion: string
    toVersion: string
    fromRevision: Relation extends 'adjacent' ? string : string | null
    toRevision: Relation extends 'adjacent' ? string : string | null
    /** `null` when the item was not observed on this side. Check `status` for removed versus unknown. */
    before: ObservedIdentity | null
    after: ObservedIdentity | null
  }

export type AdjacentResult<Diff extends CompareResult | PartitionDiffResult = CompareResult> = Diff & {
  relation: 'adjacent'
  scope: string
  bundle: string
  fromVersion: string
  toVersion: string
  fromRevision: string
  toRevision: string
  /** Exactly one entry per changed ID. `changes` keeps the raw per-reason rows. */
  transitions: VersionTransition<'adjacent'>[]
}

export type AdjacentPartitionResult = AdjacentResult<PartitionDiffResult>

/**
 * Compare a snapshot with its direct child. Requires `after.parentRevision === before.revision`
 * and throws on any other lineage. Use `compare` for unrelated endpoints.
 */
export function compareAdjacent(before: Manifest, after: Manifest): AdjacentResult
export function compareAdjacent(
  before: PartitionedManifest,
  after: PartitionedManifest,
  options?: ComparePartitionsOptions,
): AdjacentPartitionResult

export function compareAdjacentPartitions(
  before: PartitionedManifest,
  after: PartitionedManifest,
  options?: ComparePartitionsOptions,
): AdjacentPartitionResult

/** Group raw changes by ID. Without manifests, no scope, version or identity is reported. */
export function groupTransitions(diff: CompareResult | PartitionDiffResult): ChangeGroup[]
/** Group an endpoint diff and attach the identities from the manifests that produced it. */
export function groupTransitions(
  diff: CompareResult,
  context: { before: Manifest; after: Manifest },
): VersionTransition<'endpoint'>[]
export function groupTransitions(
  diff: PartitionDiffResult,
  context: ComparePartitionsOptions & { before: PartitionedManifest; after: PartitionedManifest },
): VersionTransition<'endpoint'>[]

export type ImportManifestJsonlOptions = {
  /** UTF-8 bytes per row, excluding the line ending (default 65536).
   * A surrogate pair counts as 4 bytes even across chunks, a lone surrogate as 3. */
  maxRowBytes?: number
  maxItems?: number
  maxPages?: number
  maxPartitions?: number
  partitioned?: boolean
}

export type ImportedFlatManifest = Manifest &
  RevisionLineage & {
    readonly partitions?: never
  }

export type ImportedPartitionedManifest = PartitionedManifest &
  RevisionLineage & {
    readonly items?: never
  }

export type ImportedManifest = ImportedFlatManifest | ImportedPartitionedManifest

export type JsonlInputChunk = string | Uint8Array

export type JsonlStreamInput =
  | AsyncIterable<JsonlInputChunk>
  | (Iterable<JsonlInputChunk> & object)

export function importManifestJsonl(
  input: JsonlInputChunk | Iterable<JsonlInputChunk>,
  options: ImportManifestJsonlOptions & { partitioned: false },
): ImportedFlatManifest
export function importManifestJsonl(
  input: JsonlInputChunk | Iterable<JsonlInputChunk>,
  options: ImportManifestJsonlOptions & { partitioned: true },
): ImportedPartitionedManifest
export function importManifestJsonl(
  input: JsonlInputChunk | Iterable<JsonlInputChunk>,
  options?: ImportManifestJsonlOptions,
): ImportedManifest

export function importManifestJsonlStream(
  input: JsonlStreamInput,
  options: ImportManifestJsonlOptions & { partitioned: false },
): Promise<ImportedFlatManifest>
export function importManifestJsonlStream(
  input: JsonlStreamInput,
  options: ImportManifestJsonlOptions & { partitioned: true },
): Promise<ImportedPartitionedManifest>
export function importManifestJsonlStream(
  input: JsonlStreamInput,
  options?: ImportManifestJsonlOptions,
): Promise<ImportedManifest>

export function isPartitionedManifest(
  manifest: unknown,
): manifest is PartitionedManifest

export type TimelineObservationState = 'present' | 'absent' | 'unknown'

export type TimelineObservation = {
  version: string
  state: TimelineObservationState
  partition?: string
}

export type TimelineEventKind =
  | 'added'
  | 'removed'
  | 'reappeared'
  | 'accessRecovered'
  | 'replaced'
  | 'renamed'
  | 'moved'
  | 'unknownBefore'
  | 'unknownAfter'

export type TimelineEvent = {
  kind: TimelineEventKind
  version: string
  fromVersion: string
  lastSeenVersion?: string
  lastAbsentVersion?: string
  fromPartition?: string
  toPartition?: string
}

export type ItemFinalStatus = 'present' | 'removed' | 'unknown'

export type ItemTimeline = {
  id: string
  firstSeenVersion: string
  lastSeenVersion: string
  finalStatus: ItemFinalStatus
  continuousPresence: boolean
  observedRemovalCount: number
  reappearanceCount: number
  accessRecoveryCount: number
  unknownVersions: string[]
  observations: TimelineObservation[]
  events: TimelineEvent[]
}

export type VersionChainStep = {
  fromVersion: string
  toVersion: string
  complete: boolean
  changes: (Change | PartitionChange)[]
}

export type VersionChainSummary = {
  scope: string
  bundle: string
  versions: string[]
  complete: boolean
  steps: VersionChainStep[]
  items: ItemTimeline[]
}

export function summarizeVersionChain(
  snapshots: readonly (Manifest | PartitionedManifest)[],
  options?: ComparePartitionsOptions,
): VersionChainSummary

/** One comparison's private storage. `close` runs once, on success and on failure. */
export type SpillSession = {
  write(name: string, chunks: AsyncIterable<Uint8Array>): Promise<void>
  read(name: string): AsyncIterable<Uint8Array>
  remove(name: string): Promise<void>
  close(): Promise<void>
}

/** Where sorted runs go. See `open-document-bundle-diff/spill` for temporary files on disk. */
export type SpillStorage = {
  open(): Promise<SpillSession>
}

export type JsonlDiffRow = Change | PartitionChange

export type CompareJsonlOptions = Omit<ImportManifestJsonlOptions, 'partitioned'> &
  ComparePartitionsOptions & {
    /** Require `after.parentRevision === before.revision`. Default `false`. */
    adjacent?: boolean
    /** Approximate bytes of items held in memory before writing a sorted run. Default 16 MiB. */
    runBytes?: number
    /** Default: keep runs in memory. Pass temporary-file storage for inputs larger than memory. */
    spill?: SpillStorage
    /** Checked between chunks and batches. */
    signal?: AbortSignal
  }

export type JsonlDiffSummary = {
  relation: 'adjacent' | 'endpoint'
  scope: string
  bundle: string
  fromVersion: string
  toVersion: string
  fromRevision: string
  toRevision: string
  complete: boolean
  /** Present for partitioned manifests. */
  partitions?: PartitionCoverage[]
  /** Raw change rows by kind. Kinds with no rows are omitted. */
  counts: Partial<Record<TransitionReason, number>>
  stats: {
    beforeItems: number
    afterItems: number
    rows: number
    sortedRuns: number
    spilledBytes: number
  }
  /** `false` when the spill storage could not be cleaned up. The result is still correct. */
  storageReleased: boolean
}

/**
 * Compare two JSONL manifest streams without holding either in memory. Results equal
 * `compare` / `comparePartitions` over the imported manifests. Raise `maxItems` (default
 * 100,000) for larger inputs.
 *
 * With `onRow`, rows are delivered one at a time after the whole comparison has succeeded.
 * Delivery itself can still stop early if `onRow` throws or storage fails while being read, and
 * then the promise rejects. Act on rows only after it resolves, for example by committing a
 * database transaction then.
 * Both inputs are consumed, or destroyed on failure if they are Node streams.
 */
export function compareJsonlStreams(
  before: JsonlStreamInput,
  after: JsonlStreamInput,
  options: CompareJsonlOptions & {
    output: 'transitions'
    onRow: (row: VersionTransition) => void | Promise<void>
  },
): Promise<JsonlDiffSummary>
export function compareJsonlStreams(
  before: JsonlStreamInput,
  after: JsonlStreamInput,
  options: CompareJsonlOptions & {
    output?: 'changes'
    onRow: (row: JsonlDiffRow) => void | Promise<void>
  },
): Promise<JsonlDiffSummary>
export function compareJsonlStreams(
  before: JsonlStreamInput,
  after: JsonlStreamInput,
  options: CompareJsonlOptions & { output: 'transitions' },
): Promise<JsonlDiffSummary & { transitions: VersionTransition[] }>
export function compareJsonlStreams(
  before: JsonlStreamInput,
  after: JsonlStreamInput,
  options?: CompareJsonlOptions & { output?: 'changes' },
): Promise<JsonlDiffSummary & { changes: JsonlDiffRow[] }>

export type PdfPage = {
  /** Zero-based position. */
  index: number
  /** Key of what the page shows. Leave extracted text out of it. `null` when the page could not be read. */
  content: string | null
  /** Clockwise degrees, a multiple of 90. Default 0. */
  rotation?: number
  /** Size of the part that is shown. A crop box shows no more than the media box holds. */
  width?: number | null
  height?: number | null
  /** Text from an extractor or OCR. `null` when not extracted. */
  text?: string | null
  /** Which tool and version produced `text`. */
  extractor?: string | null
}

export type PdfPageSet = {
  document: string
  version: string
  /** Every page from 0 to N-1 is listed. */
  complete: boolean
  pages: readonly PdfPage[]
}

type PagePair = {
  beforeIndex: number
  afterIndex: number
  /** An identical copy exists, or a side is incomplete, so this exact pairing is not proven. */
  ambiguous: boolean
}

export type PdfLayoutChange =
  | (PagePair & { kind: 'moved' })
  | (PagePair & { kind: 'rotated'; beforeRotation: number; afterRotation: number })
  | (PagePair & {
      kind: 'resized'
      beforeSize: { width: number; height: number }
      afterSize: { width: number; height: number }
    })

export type PdfContentChange =
  /** Paired because one page left and one arrived at the same place. This is inferred, not proven. */
  | (PagePair & { kind: 'replaced'; basis: 'samePosition' })
  /**
   * Only with `matchEdited`. Paired because the two pages have many words in common. This is a proposal: it never says
   * that the page is unchanged. `ambiguous` is also `true` when another page fits about as well, and when nothing but
   * lines that run through the document stand on the pages.
   */
  | (PagePair & {
      kind: 'replaced'
      basis: 'similarText'
      /** Share of words in common, above 0 and up to 1. It is 1 when only something other than the text changed, such as a picture. */
      similarity: number
      /**
       * Nothing in the text changed but printed page numbers. Every line that differs is a running line: with its whole
       * numbers left out, the same line stands on at least half of the pages with text of its version, and on 3 or more.
       * On that many pages its number follows the position of the page. And every number that differs in it changed by
       * exactly the shift of this page, or is the page count and changed with it. `false` whenever that is not proven,
       * so for roman numerals, for a document of one or two pages, when a page is missing or unread on either side, and
       * when the text did not change at all. It says nothing about pictures.
       */
      numberingOnly: boolean
      /** Only with `matchMovedEdited`. `true` when this pair crosses an anchor or an in-order key match. */
      moved?: boolean
    })
  | { kind: 'removed' | 'unknownAfter'; beforeIndex: number; afterIndex: null; ambiguous: boolean }
  | { kind: 'inserted' | 'unknownBefore'; beforeIndex: null; afterIndex: number; ambiguous: boolean }

/** The page itself is unchanged. Only what a tool read from it differs. */
export type PdfExtractionChange = PagePair & {
  kind: 'textChanged' | 'textRecovered' | 'textLost' | 'extractorChanged'
  beforeExtractor: string | null
  afterExtractor: string | null
}

export type PdfPageDiff = {
  document: string
  fromVersion: string
  toVersion: string
  /** Both sides list every page and every page was readable. */
  complete: boolean
  beforePageCount: number | null
  afterPageCount: number | null
  unreadablePages: { before: number[]; after: number[] }
  layoutChanges: PdfLayoutChange[]
  contentChanges: PdfContentChange[]
  extractionChanges: PdfExtractionChange[]
  /** Pages with the same content key on both sides. */
  alignment: PagePair[]
}

export type ComparePdfPagesOptions = {
  /**
   * Also pair pages that no content key matches, by the words on them. Needs `text` on the pages. A page is paired
   * wherever it went if it has the same words as before, apart from printed page numbers, and no other page of either
   * side has them. Pages that are only similar are paired in page order, so a page that moved and was edited stays
   * unpaired; its rows are then `ambiguous`. A `samePosition` pair is `ambiguous` when both pages have words and too few
   * in common. Default false.
   */
  matchEdited?: boolean
  /**
   * Also pair pages that both moved and were edited. Turns `matchEdited` on (`{ matchEdited: false, matchMovedEdited: true }`
   * throws `invalid options`). Adds `moved` (`true` or `false`) to every `similarText` row, without adding rows to
   * `alignment` or `layoutChanges`. Default false.
   */
  matchMovedEdited?: boolean
}

export function comparePdfPages(before: PdfPageSet, after: PdfPageSet, options?: ComparePdfPagesOptions): PdfPageDiff

export type ProposeIdentityOptions = {
  /**
   * `stable` (default): equal IDs are the same item, and only unmatched IDs are considered.
   * `local`: IDs mean nothing across versions, so every item is considered.
   */
  ids?: 'stable' | 'local'
  /** Pairs listed per group of duplicates. Default 100. */
  maxPairsPerGroup?: number
}

export type IdentitySignal =
  | { signal: 'content'; match: boolean }
  /** Character-pair similarity from 0 to 1. 1 means equal apart from case, spacing and punctuation. */
  | { signal: 'label'; similarity: number }
  | { signal: 'partition'; match: boolean }
  /** How many items on each side share this content or label. */
  | { signal: 'copies'; of: 'content' | 'label'; before: number; after: number }
  /** `false` when a side is incomplete, so another copy may exist. */
  | { signal: 'coverage'; complete: boolean }

export type IdentityCandidate = {
  /**
   * Opaque. Covers the bundle, both versions and all the evidence shown, so a decision made on
   * one proposal does not apply to a later one with different facts.
   */
  candidateId: string
  beforeId: string
  afterId: string
  before: ObservedIdentity
  after: ObservedIdentity
  impliedReasons: ('replaced' | 'renamed' | 'moved')[]
  /** More than one item on a side fits. Never pick one automatically. */
  ambiguous: boolean
  signals: IdentitySignal[]
  /** `strong`: identical content, one copy per side, complete listings. */
  strength: 'strong' | 'weak'
  status: 'proposed'
}

export type IdentityProposal = {
  scope: string
  bundle: string
  fromVersion: string
  toVersion: string
  complete: boolean
  candidates: IdentityCandidate[]
  duplicateGroups: {
    of: 'content' | 'label'
    key: string
    beforeIds: string[]
    afterIds: string[]
    candidatesOmitted: number
  }[]
  unmatched: { beforeIds: string[]; afterIds: string[] }
}

/** Suggest pairs that may be one item under a new ID. Suggestions change nothing on their own. */
export function proposeIdentityCandidates(
  before: Manifest,
  after: Manifest,
  options?: ProposeIdentityOptions,
): IdentityProposal
export function proposeIdentityCandidates(
  before: PartitionedManifest,
  after: PartitionedManifest,
  options?: ProposeIdentityOptions,
): IdentityProposal

export type IdentityDecision = {
  candidateId: string
  decision: 'accept' | 'reject'
  /** The person who decided. */
  decidedBy: string
  /** Required to accept an ambiguous candidate. */
  acknowledgeAmbiguity?: boolean
}

type DecidedPair = {
  candidateId: string
  beforeId: string
  afterId: string
  ambiguous: boolean
}

export type IdentityAdjudication = {
  accepted: (DecidedPair & { decidedBy: string })[]
  rejected: (DecidedPair & { decidedBy: string })[]
  /** `ruledOut` when an accepted pair already uses one of the items. */
  unresolved: (DecidedPair & { ruledOut: boolean })[]
}

/**
 * Record a person's decisions. Throws if two accepted pairs share an item, or if a decision was
 * made on a proposal with other versions or evidence (`unknown candidate`).
 */
export function adjudicateCandidates(
  proposal: IdentityProposal,
  decisions: readonly IdentityDecision[],
): IdentityAdjudication

export type TextHunk = {
  /** Unicode code point offsets, end-exclusive. An empty range is the place of an insertion or a removal: right after the word before it. */
  before: { start: number; end: number }
  after: { start: number; end: number }
}

export type TextDiff = {
  /** In reading order. Something other than white space stands between two hunks. */
  hunks: TextHunk[]
  /** `false` when the texts were too different or too long to align. One hunk then covers the whole difference. */
  aligned: boolean
}

export type CompareTextOptions = {
  /** The most words taken out and put in that are searched for. A changed word counts twice. Default 2,000. */
  maxEdits?: number
}

/**
 * Compare two texts word by word. A word is letters, marks and digits of any script together, one Chinese or Japanese
 * character, or any other character alone. A number with separators, such as `1,240.50` or `10:30`, is one word.
 * White space only separates words. Characters are compared as they are: normalize both texts first if one stores
 * accents as separate characters. Throws `invalid text` for a value that is not a well-formed string.
 */
export function compareText(before: string, after: string, options?: CompareTextOptions): TextDiff

export type ReorgDocument = {
  path: string
  /** Any key that is equal only for equal bytes. */
  content: string
  /** `null` when the file could not be read. */
  text: string | null
}

export type ReorgSide = {
  complete: boolean
  documents: readonly ReorgDocument[]
}

export type ReorgKind = 'renamed' | 'moved' | 'movedAndRenamed' | 'split' | 'merged'

export type ReorgAmbiguity = {
  reason: 'identicalCopies' | 'similarAlternative' | 'incompleteListing'
  /** Fixed English text for each reason. */
  explanation: string
  /** Other paths that fit. */
  alternatives: { before: string[]; after: string[] }
}

export type ReorgCandidate = {
  /** Opaque. Covers paths, keys, kind and all evidence shown. */
  candidateId: string
  kind: ReorgKind
  /** One path, or 2 and more for `merged`. */
  before: string[]
  /** One path, or 2 and more for `split`. */
  after: string[]
  /** The words differ. */
  contentChanged: boolean
  /** 0 to 1, over all files of the candidate. */
  similarity: number
  /** For each file on the "many" side: how much of it comes from the other side. */
  parts: { path: string; share: number }[]
  ambiguous: boolean
  /** `null` exactly when not ambiguous. */
  ambiguity: ReorgAmbiguity | null
  inferred: true
  requiresConfirmation: true
  status: 'proposed'
}

export type ReorgProposal = {
  complete: boolean
  /** Ordered by first before path, then first after path. */
  candidates: ReorgCandidate[]
  unmatched: { before: string[]; after: string[] }
}

export type ProposeReorgOptions = {
  /** Maximum number of parts in a proposed split or merge. Default 8. */
  maxParts?: number
}

export type DecidedReorg = {
  candidateId: string
  before: string[]
  after: string[]
  ambiguous: boolean
  decidedBy: string
}

export type ReorgAdjudication = {
  accepted: DecidedReorg[]
  rejected: DecidedReorg[]
  /** `ruledOut` when an accepted candidate already uses one of the paths. */
  unresolved: (Omit<DecidedReorg, 'decidedBy'> & { ruledOut: boolean })[]
}

/** Suggest renames, moves, splits and merges. Every suggestion requires human confirmation. */
export function proposeBundleReorganization(
  before: ReorgSide,
  after: ReorgSide,
  options?: ProposeReorgOptions,
): ReorgProposal

/**
 * Apply named human decisions to a reorganization proposal. Each path may be accepted into at most
 * one candidate, and ambiguous candidates require `acknowledgeAmbiguity: true`.
 */
export function adjudicateReorganization(
  proposal: ReorgProposal,
  decisions: readonly IdentityDecision[],
): ReorgAdjudication
