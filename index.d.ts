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

export type CompareResult = {
  complete: boolean
  changes: Change[]
}

export function compare(before: Manifest, after: Manifest): CompareResult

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

export type PartitionDiffResult = {
  complete: boolean
  partitions: PartitionCoverage[]
  changes: PartitionChange[]
}

export function comparePartitions(
  before: PartitionedManifest,
  after: PartitionedManifest,
  options?: ComparePartitionsOptions,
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
