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
