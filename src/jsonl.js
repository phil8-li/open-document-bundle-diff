import { isUint8Array, utf8ByteLength } from './bytes.js'
import {
  compareCodeUnits,
  isNonEmptyString,
  isPlainObject,
} from './validation.js'

const DEFAULT_MAX_ROW_BYTES = 65536
const DEFAULT_MAX_ITEMS = 100000
const DEFAULT_MAX_PAGES = 10000
const DEFAULT_MAX_PARTITIONS = 10000

const HEADER_KEYS = new Set([
  'type',
  'scope',
  'bundle',
  'version',
  'revision',
  'parentRevision',
  'partitioned',
  'expectedPages',
])

const PAGE_KEYS = new Set([
  'type',
  'revision',
  'scope',
  'bundle',
  'version',
  'pageIndex',
  'itemCount',
  'complete',
])

const PARTITION_KEYS = new Set([
  'type',
  'revision',
  'scope',
  'bundle',
  'version',
  'id',
  'complete',
  'sealed',
])

const ITEM_KEYS = new Set([
  'type',
  'revision',
  'scope',
  'bundle',
  'version',
  'pageIndex',
  'partition',
  'id',
  'label',
  'content',
])

const END_KEYS = new Set([
  'type',
  'revision',
  'scope',
  'bundle',
  'version',
  'complete',
  'totalPages',
  'totalItems',
])

function isNonNegativeSafeInt(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function assertAllowedKeys(obj, allowedKeys, errorMessage) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) throw new Error(errorMessage)
  }
}

export function parseImportOptions(options) {
  if (options === undefined) {
    return {
      maxRowBytes: DEFAULT_MAX_ROW_BYTES,
      maxItems: DEFAULT_MAX_ITEMS,
      maxPages: DEFAULT_MAX_PAGES,
      maxPartitions: DEFAULT_MAX_PARTITIONS,
      partitioned: undefined,
    }
  }
  if (!isPlainObject(options)) throw new Error('invalid import options')
  const allowed = new Set(['maxRowBytes', 'maxItems', 'maxPages', 'maxPartitions', 'partitioned'])
  assertAllowedKeys(options, allowed, 'invalid import options')

  const maxRowBytes =
    options.maxRowBytes === undefined ? DEFAULT_MAX_ROW_BYTES : options.maxRowBytes
  const maxItems = options.maxItems === undefined ? DEFAULT_MAX_ITEMS : options.maxItems
  const maxPages = options.maxPages === undefined ? DEFAULT_MAX_PAGES : options.maxPages
  const maxPartitions =
    options.maxPartitions === undefined ? DEFAULT_MAX_PARTITIONS : options.maxPartitions
  const partitioned = options.partitioned

  if (!Number.isSafeInteger(maxRowBytes) || maxRowBytes <= 0) {
    throw new Error('invalid import options')
  }
  if (!isNonNegativeSafeInt(maxItems)) {
    throw new Error('invalid import options')
  }
  if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
    throw new Error('invalid import options')
  }
  if (!isNonNegativeSafeInt(maxPartitions)) {
    throw new Error('invalid import options')
  }
  if (partitioned !== undefined && typeof partitioned !== 'boolean') {
    throw new Error('invalid import options')
  }

  return { maxRowBytes, maxItems, maxPages, maxPartitions, partitioned }
}

// Parses and validates one manifest stream. Subclasses may replace `storeItem` to keep items elsewhere.
export class JsonlManifestAccumulator {
  constructor(opts) {
    this.maxRowBytes = opts.maxRowBytes
    this.maxItems = opts.maxItems
    this.maxPages = opts.maxPages
    this.maxPartitions = opts.maxPartitions
    this.expectedPartitioned = opts.partitioned

    // ignoreBOM: true keeps UTF-8 BOM handling identical between byte and string inputs (both reject BOM)
    this.decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    this.pending = ''
    this.pendingBytes = 0

    this.header = null
    this.end = null
    this.pages = new Map()
    this.itemCountsByPage = new Map()
    this.itemsWithoutPageIndex = 0
    this.partitions = new Map()
    this.items = new Map()
    this.itemCount = 0
  }

  pushChunk(chunk) {
    let text
    if (typeof chunk === 'string') {
      let flushed
      try {
        flushed = this.decoder.decode()
      } catch {
        throw new Error('invalid utf-8 sequence')
      }
      text = flushed.length > 0 ? flushed + chunk : chunk
    } else if (isUint8Array(chunk)) {
      try {
        text = this.decoder.decode(chunk, { stream: true })
      } catch {
        throw new Error('invalid utf-8 sequence')
      }
    } else {
      throw new Error('invalid jsonl chunk')
    }

    let start = 0
    while (start < text.length) {
      const nl = text.indexOf('\n', start)
      if (nl === -1) {
        const tail = text.slice(start)
        const tailBytes = utf8ByteLength(tail)
        // Allow up to maxRowBytes + 1 bytes while waiting for a possible trailing \r before \n
        if (this.pendingBytes + tailBytes > this.maxRowBytes + 1) {
          throw new Error('row exceeds maxRowBytes')
        }
        this.pending += tail
        this.pendingBytes += tailBytes
        return
      }

      const segment = text.slice(start, nl)
      const segmentBytes = utf8ByteLength(segment)
      if (this.pendingBytes + segmentBytes > this.maxRowBytes + 1) {
        throw new Error('row exceeds maxRowBytes')
      }

      let line = this.pending + segment
      this.pending = ''
      this.pendingBytes = 0

      if (line.endsWith('\r')) {
        line = line.slice(0, -1)
      }
      this.processLine(line)
      start = nl + 1
    }
  }

  // Flush the last row and check every cross-row invariant.
  validateEnd() {
    let tail
    try {
      tail = this.decoder.decode()
    } catch {
      throw new Error('invalid utf-8 sequence')
    }
    if (tail.length > 0) {
      const tailBytes = utf8ByteLength(tail)
      if (this.pendingBytes + tailBytes > this.maxRowBytes + 1) {
        throw new Error('row exceeds maxRowBytes')
      }
      this.pending += tail
      this.pendingBytes += tailBytes
    }

    if (this.pending.length > 0) {
      let line = this.pending
      this.pending = ''
      this.pendingBytes = 0
      if (line.endsWith('\r')) {
        line = line.slice(0, -1)
      }
      this.processLine(line)
    }

    if (!this.header) throw new Error('missing manifest header')
    if (!this.end) throw new Error('missing manifest end marker')

    if (this.end.complete && this.end.totalItems === undefined) {
      throw new Error('missing totalItems on complete manifest')
    }
    if (this.end.totalItems !== undefined && this.end.totalItems !== this.itemCount) {
      throw new Error('item count mismatch')
    }

    const paginationActive =
      this.header.expectedPages !== undefined ||
      this.end.totalPages !== undefined ||
      this.pages.size > 0 ||
      this.itemCountsByPage.size > 0

    if (paginationActive) {
      if (this.itemsWithoutPageIndex > 0) {
        throw new Error('missing item page index')
      }
      if (
        this.header.expectedPages !== undefined &&
        this.end.totalPages !== undefined &&
        this.header.expectedPages !== this.end.totalPages
      ) {
        throw new Error('page count mismatch')
      }
      const declaredTotalPages =
        this.end.totalPages !== undefined
          ? this.end.totalPages
          : this.header.expectedPages
      if (declaredTotalPages === undefined) {
        throw new Error('missing pagination termination count')
      }
      if (this.pages.size !== declaredTotalPages) {
        throw new Error('incomplete pagination sequence')
      }
      for (let i = 0; i < declaredTotalPages; i += 1) {
        const pageMeta = this.pages.get(i)
        if (!pageMeta) {
          throw new Error('incomplete pagination sequence')
        }
        if (this.end.complete && pageMeta.complete === false) {
          throw new Error('inconsistent manifest completeness')
        }
        const observedCount = this.itemCountsByPage.get(i) ?? 0
        if (observedCount !== pageMeta.itemCount) {
          throw new Error('page item count mismatch')
        }
      }
      for (const pageIdx of this.itemCountsByPage.keys()) {
        if (!this.pages.has(pageIdx)) {
          throw new Error('incomplete pagination sequence')
        }
      }
    }
  }

  finish() {
    this.validateEnd()

    if (this.header.partitioned) {
      const itemsByPartition = new Map()
      for (const pid of this.partitions.keys()) {
        itemsByPartition.set(pid, [])
      }
      for (const [id, entry] of this.items) {
        const bucket = itemsByPartition.get(entry.partition)
        if (!bucket) throw new Error('unknown item partition')
        bucket.push({ id, label: entry.label, content: entry.content })
      }
      const partitionIds = [...this.partitions.keys()].sort(compareCodeUnits)
      const partitions = partitionIds.map((pid) => {
        const meta = this.partitions.get(pid)
        const bucket = itemsByPartition.get(pid)
        bucket.sort((a, b) => compareCodeUnits(a.id, b.id))
        const partition = {
          id: pid,
          complete: meta.complete,
          items: bucket,
        }
        if (meta.sealed) partition.sealed = true
        return partition
      })
      return {
        scope: this.header.scope,
        bundle: this.header.bundle,
        version: this.header.version,
        revision: this.header.revision,
        parentRevision: this.header.parentRevision,
        complete: this.end.complete,
        partitions,
      }
    }

    const sortedIds = [...this.items.keys()].sort(compareCodeUnits)
    const items = sortedIds.map((id) => {
      const entry = this.items.get(id)
      return { id, label: entry.label, content: entry.content }
    })

    return {
      scope: this.header.scope,
      bundle: this.header.bundle,
      version: this.header.version,
      revision: this.header.revision,
      parentRevision: this.header.parentRevision,
      complete: this.end.complete,
      items,
    }
  }

  processLine(line) {
    const byteLength = utf8ByteLength(line)
    if (byteLength === 0) throw new Error('malformed jsonl row')
    if (byteLength > this.maxRowBytes) throw new Error('row exceeds maxRowBytes')

    let row
    try {
      row = JSON.parse(line)
    } catch {
      throw new Error('malformed jsonl row')
    }
    if (!isPlainObject(row) || typeof row.type !== 'string') {
      throw new Error('malformed jsonl row')
    }

    if (this.end) {
      throw new Error('trailing rows after manifest end')
    }

    if (!this.header) {
      if (row.type !== 'header') throw new Error('missing manifest header')
      this.handleHeader(row)
      return
    }

    switch (row.type) {
      case 'header':
        throw new Error('duplicate manifest header')
      case 'page':
        this.handlePage(row)
        return
      case 'partition':
        this.handlePartition(row)
        return
      case 'item':
        this.handleItem(row)
        return
      case 'end':
        this.handleEnd(row)
        return
      default:
        throw new Error('malformed jsonl row')
    }
  }

  assertMatchesHeader(row) {
    if (!isNonEmptyString(row.revision) || row.revision !== this.header.revision) {
      throw new Error('mixed manifest revision')
    }
    if (row.scope !== undefined && row.scope !== this.header.scope) {
      throw new Error('mixed manifest scope')
    }
    if (row.bundle !== undefined && row.bundle !== this.header.bundle) {
      throw new Error('mixed manifest bundle')
    }
    if (row.version !== undefined && row.version !== this.header.version) {
      throw new Error('mixed manifest version')
    }
  }

  handleHeader(row) {
    assertAllowedKeys(row, HEADER_KEYS, 'invalid manifest header')
    const {
      scope,
      bundle,
      version,
      revision,
      parentRevision,
      partitioned,
      expectedPages,
    } = row

    if (
      !isNonEmptyString(scope) ||
      !isNonEmptyString(bundle) ||
      !isNonEmptyString(version) ||
      !isNonEmptyString(revision)
    ) {
      throw new Error('invalid manifest header')
    }
    if (parentRevision !== null && !isNonEmptyString(parentRevision)) {
      throw new Error('invalid revision lineage')
    }
    if (parentRevision === revision) {
      throw new Error('invalid revision lineage')
    }
    if (partitioned !== undefined && typeof partitioned !== 'boolean') {
      throw new Error('invalid manifest header')
    }
    const isPartitioned = partitioned === true
    if (this.expectedPartitioned !== undefined && isPartitioned !== this.expectedPartitioned) {
      throw new Error('unexpected manifest format')
    }
    if (expectedPages !== undefined) {
      if (!isNonNegativeSafeInt(expectedPages) || expectedPages > this.maxPages) {
        throw new Error('invalid pagination bounds')
      }
    }

    this.header = {
      scope,
      bundle,
      version,
      revision,
      parentRevision,
      partitioned: isPartitioned,
      expectedPages,
    }
  }

  handlePage(row) {
    assertAllowedKeys(row, PAGE_KEYS, 'invalid page row')
    this.assertMatchesHeader(row)

    const { pageIndex, itemCount, complete } = row
    if (!isNonNegativeSafeInt(pageIndex) || pageIndex >= this.maxPages) {
      throw new Error('invalid page index')
    }
    if (!isNonNegativeSafeInt(itemCount)) {
      throw new Error('invalid page row')
    }
    if (complete !== undefined && typeof complete !== 'boolean') {
      throw new Error('invalid page row')
    }
    if (this.pages.has(pageIndex)) {
      throw new Error('duplicate page index')
    }

    this.pages.set(pageIndex, {
      itemCount,
      complete: complete !== false,
    })
  }

  handlePartition(row) {
    if (!this.header.partitioned) {
      throw new Error('unexpected partition row')
    }
    assertAllowedKeys(row, PARTITION_KEYS, 'invalid partition row')
    this.assertMatchesHeader(row)

    const { id, complete, sealed } = row
    if (
      !isNonEmptyString(id) ||
      typeof complete !== 'boolean' ||
      (sealed !== undefined && typeof sealed !== 'boolean')
    ) {
      throw new Error('invalid partition row')
    }
    if (this.partitions.has(id)) {
      throw new Error('duplicate partition id')
    }
    if (this.partitions.size >= this.maxPartitions) {
      throw new Error('manifest exceeds maxPartitions')
    }

    this.partitions.set(id, {
      complete,
      sealed: sealed === true,
    })
  }

  handleItem(row) {
    assertAllowedKeys(row, ITEM_KEYS, 'invalid item row')
    this.assertMatchesHeader(row)

    const { id, label, content, pageIndex, partition } = row
    if (
      !isNonEmptyString(id) ||
      !isNonEmptyString(label) ||
      !isNonEmptyString(content)
    ) {
      throw new Error('invalid item')
    }
    if (pageIndex !== undefined) {
      if (!isNonNegativeSafeInt(pageIndex) || pageIndex >= this.maxPages) {
        throw new Error('invalid page index')
      }
    }

    const isPartitioned = this.header.partitioned
    if (isPartitioned) {
      if (!isNonEmptyString(partition)) {
        throw new Error('missing item partition')
      }
    } else if (partition !== undefined) {
      throw new Error('unexpected item partition')
    }

    this.storeItem(id, { label, content, partition: isPartitioned ? partition : undefined })
    if (this.itemCount >= this.maxItems) {
      throw new Error('manifest exceeds maxItems')
    }
    this.itemCount += 1

    if (pageIndex !== undefined) {
      this.itemCountsByPage.set(pageIndex, (this.itemCountsByPage.get(pageIndex) ?? 0) + 1)
    } else {
      this.itemsWithoutPageIndex += 1
    }
  }

  storeItem(id, entry) {
    if (this.items.has(id)) {
      throw new Error('duplicate item id')
    }
    this.items.set(id, entry)
  }

  handleEnd(row) {
    assertAllowedKeys(row, END_KEYS, 'invalid end row')
    this.assertMatchesHeader(row)

    const { complete, totalPages, totalItems } = row
    if (typeof complete !== 'boolean') {
      throw new Error('invalid end row')
    }
    if (totalPages !== undefined) {
      if (!isNonNegativeSafeInt(totalPages) || totalPages > this.maxPages) {
        throw new Error('invalid pagination bounds')
      }
    }
    if (totalItems !== undefined && !isNonNegativeSafeInt(totalItems)) {
      throw new Error('invalid end row')
    }

    this.end = {
      complete,
      totalPages,
      totalItems,
    }
  }
}

export function importManifestJsonl(input, options) {
  const opts = parseImportOptions(options)
  const acc = new JsonlManifestAccumulator(opts)

  if (typeof input === 'string' || isUint8Array(input)) {
    acc.pushChunk(input)
  } else if (input !== null && typeof input === 'object' && Symbol.iterator in input) {
    for (const chunk of input) {
      acc.pushChunk(chunk)
    }
  } else {
    throw new Error('invalid jsonl input')
  }

  return acc.finish()
}

// Accepts an async or sync iterable of chunks, but not a bare string.
export function assertStreamInput(input) {
  if (
    input === null ||
    typeof input !== 'object' ||
    !(Symbol.asyncIterator in input || Symbol.iterator in input)
  ) {
    throw new Error('invalid jsonl input')
  }
}

export async function importManifestJsonlStream(input, options) {
  const opts = parseImportOptions(options)
  const acc = new JsonlManifestAccumulator(opts)
  assertStreamInput(input)
  for await (const chunk of input) {
    acc.pushChunk(chunk)
  }
  return acc.finish()
}
