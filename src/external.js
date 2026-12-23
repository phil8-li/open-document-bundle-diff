import { assertAdjacentLineage } from './adjacent.js'
import { diffFlatItem } from './flat.js'
import { JsonlManifestAccumulator, assertStreamInput, parseImportOptions } from './jsonl.js'
import { createPartitionDiffer } from './partitions.js'
import { buildTransition } from './transitions.js'
import {
  assertCompatiblePair,
  compareCodeUnits,
  isPlainObject,
  parseComparePartitionsOptions,
} from './validation.js'

const DEFAULT_RUN_BYTES = 16 * 1024 * 1024
const CHUNK_CHARS = 64 * 1024
const BATCH_ITEMS = 1024
// Runs merged at once. More runs than this are first merged into longer ones.
const MAX_FAN_IN = 64

const encoder = new TextEncoder()

/** Keeps sorted runs in memory. Used when the caller supplies no spill storage. */
export function createMemorySpill() {
  return {
    async open() {
      const files = new Map()
      return {
        async write(name, chunks) {
          const parts = []
          for await (const chunk of chunks) parts.push(chunk)
          files.set(name, parts)
        },
        async *read(name) {
          yield* files.get(name)
        },
        async remove(name) {
          files.delete(name)
        },
        async close() {
          files.clear()
        },
      }
    },
  }
}

function parseOptions(options = {}) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  const {
    allowCrossPartitionMoves,
    adjacent = false,
    output = 'changes',
    onRow,
    runBytes = DEFAULT_RUN_BYTES,
    spill = createMemorySpill(),
    signal,
    ...importOptions
  } = options
  if (
    typeof adjacent !== 'boolean' ||
    (output !== 'changes' && output !== 'transitions') ||
    (onRow !== undefined && typeof onRow !== 'function') ||
    !Number.isSafeInteger(runBytes) ||
    runBytes <= 0 ||
    spill === null ||
    typeof spill !== 'object' ||
    typeof spill.open !== 'function' ||
    (signal !== undefined && typeof signal?.aborted !== 'boolean')
  ) {
    throw new Error('invalid options')
  }
  return {
    partitionOptions: parseComparePartitionsOptions(
      allowCrossPartitionMoves === undefined ? undefined : { allowCrossPartitionMoves },
    ),
    partitionOptionGiven: allowCrossPartitionMoves !== undefined,
    adjacent,
    output,
    onRow,
    runBytes,
    spill,
    signal,
    importOptions: parseImportOptions(importOptions),
  }
}

// Storage errors carry local paths, so only the error code is passed on.
function storageError(cause) {
  if (cause?.spillSafe === true) return cause
  const error = new Error('spill storage failure')
  if (typeof cause?.code === 'string') error.code = cause.code
  return error
}

/** Wraps one spill session: names files, counts bytes and hides storage error details. */
class RunStore {
  constructor(session) {
    this.session = session
    this.nextId = 0
    this.runCount = 0
    this.spilledBytes = 0
  }

  // `batches` yields arrays of JSON-serializable rows. Errors thrown by it pass through unchanged.
  async write(batches) {
    const name = `run-${this.nextId}`
    this.nextId += 1
    const store = this
    let rows = 0
    let sourceError = null
    async function* chunks() {
      let text = ''
      try {
        for await (const batch of batches) {
          for (const row of batch) {
            text += `${JSON.stringify(row)}\n`
            rows += 1
            if (text.length >= CHUNK_CHARS) {
              const bytes = encoder.encode(text)
              store.spilledBytes += bytes.length
              text = ''
              yield bytes
            }
          }
        }
      } catch (error) {
        sourceError = error
        throw error
      }
      if (text.length > 0) {
        const bytes = encoder.encode(text)
        store.spilledBytes += bytes.length
        yield bytes
      }
    }
    try {
      await this.session.write(name, chunks())
    } catch (error) {
      throw sourceError ?? storageError(error)
    }
    return { name, rows }
  }

  // Yields batches and fails if the stored run is short, long or unreadable.
  async *read({ name, rows }) {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = ''
    let count = 0
    const chunks = this.session.read(name)[Symbol.asyncIterator]()
    try {
      for (;;) {
        let batch
        try {
          const { done, value } = await chunks.next()
          if (done) break
          const lines = (pending + decoder.decode(value, { stream: true })).split('\n')
          pending = lines.pop()
          batch = lines.map((line) => JSON.parse(line))
        } catch (error) {
          throw storageError(error)
        }
        count += batch.length
        if (batch.length > 0) yield batch
      }
    } finally {
      await chunks.return?.()
    }
    if (pending !== '' || count !== rows) throw new Error('spill storage failure')
  }

  async remove(run) {
    try {
      await this.session.remove(run.name)
    } catch (error) {
      throw storageError(error)
    }
  }
}

/** Accumulator that hands items to sorted runs instead of keeping one map of every item. */
class SpillingAccumulator extends JsonlManifestAccumulator {
  constructor(importOptions) {
    super(importOptions)
    this.buffer = []
    this.bufferBytes = 0
    this.itemPartitions = new Set()
  }

  storeItem(id, { label, content, partition }) {
    if (partition === undefined) {
      this.buffer.push([id, label, content])
    } else {
      this.itemPartitions.add(partition)
      // More distinct names than declarable partitions means at least one is undeclared.
      if (this.itemPartitions.size > this.maxPartitions) throw new Error('unknown item partition')
      this.buffer.push([id, label, content, partition])
    }
    this.bufferBytes += 64 + 2 * (id.length + label.length + content.length)
  }

  takeSortedRun() {
    const run = this.buffer.sort((a, b) => compareCodeUnits(a[0], b[0]))
    this.buffer = []
    this.bufferBytes = 0
    for (let i = 1; i < run.length; i += 1) {
      if (run[i][0] === run[i - 1][0]) throw new Error('duplicate item id')
    }
    return run
  }

  finish() {
    this.validateEnd()
    for (const partition of this.itemPartitions) {
      if (!this.partitions.has(partition)) throw new Error('unknown item partition')
    }
    const { scope, bundle, version, revision, parentRevision, partitioned } = this.header
    return {
      scope,
      bundle,
      version,
      revision,
      parentRevision,
      partitioned,
      complete: this.end.complete,
      listingComplete: this.end.complete,
      partitions: new Map([...this.partitions].map(([id, meta]) => [id, { id, ...meta }])),
      itemCount: this.itemCount,
    }
  }
}

function assertNotAborted(signal) {
  if (signal?.aborted) throw new Error('comparison aborted')
}

async function spoolSide(input, store, opts) {
  const accumulator = new SpillingAccumulator(opts.importOptions)
  const runs = []
  const flush = async () => {
    if (accumulator.buffer.length === 0) return
    runs.push(await store.write([accumulator.takeSortedRun()]))
    store.runCount += 1
  }
  for await (const chunk of input) {
    assertNotAborted(opts.signal)
    accumulator.pushChunk(chunk)
    if (accumulator.bufferBytes >= opts.runBytes) await flush()
  }
  const header = accumulator.finish()
  await flush()
  return { header, runs }
}

class RunCursor {
  constructor(batches) {
    this.batches = batches
    this.batch = []
    this.index = 0
  }

  // Moves to the next batch when this one is used up. Returns false at the end.
  async refill() {
    while (this.index >= this.batch.length) {
      const { done, value } = await this.batches.next()
      if (done) return false
      this.batch = value
      this.index = 0
    }
    return true
  }
}

function siftDown(heap, start) {
  let i = start
  for (;;) {
    let smallest = i
    for (const child of [2 * i + 1, 2 * i + 2]) {
      if (child < heap.length && keyOf(heap[child]) < keyOf(heap[smallest])) smallest = child
    }
    if (smallest === i) return
    ;[heap[i], heap[smallest]] = [heap[smallest], heap[i]]
    i = smallest
  }
}

const keyOf = (cursor) => cursor.batch[cursor.index][0]

// Merge sorted runs into batches in UTF-16 code-unit ID order. Rejects an ID seen twice.
async function* mergeRuns(store, runs, signal) {
  const sources = runs.map((run) => store.read(run))
  try {
    const heap = []
    for (const source of sources) {
      const cursor = new RunCursor(source)
      if (await cursor.refill()) heap.push(cursor)
    }
    for (let i = (heap.length >> 1) - 1; i >= 0; i -= 1) siftDown(heap, i)

    let previous
    let batch = []
    while (heap.length > 0) {
      const cursor = heap[0]
      const row = cursor.batch[cursor.index]
      if (row[0] === previous) throw new Error('duplicate item id')
      if (previous !== undefined && row[0] < previous) throw new Error('spill storage failure')
      previous = row[0]
      batch.push(row)
      cursor.index += 1
      if (cursor.index >= cursor.batch.length && !(await cursor.refill())) {
        const last = heap.pop()
        if (heap.length > 0 && last !== cursor) heap[0] = last
      }
      if (heap.length > 1) siftDown(heap, 0)
      if (batch.length === BATCH_ITEMS) {
        assertNotAborted(signal)
        yield batch
        batch = []
      }
    }
    if (batch.length > 0) yield batch
  } finally {
    for (const source of sources) await source.return()
  }
}

async function reduceRuns(store, runs, signal) {
  const queue = [...runs]
  while (queue.length > MAX_FAN_IN) {
    const group = queue.splice(0, MAX_FAN_IN)
    queue.push(await store.write(mergeRuns(store, group, signal)))
    for (const run of group) await store.remove(run)
  }
  return queue
}

const toItem = ([, label, content, partition]) => ({ label, content, partition })

// Walk both sorted sides together and yield batches of result rows.
async function* joinSides(left, right, toRows) {
  const a = new RunCursor(left)
  const b = new RunCursor(right)
  try {
    let hasA = await a.refill()
    let hasB = await b.refill()
    let out = []
    while (hasA || hasB) {
      const idA = hasA ? keyOf(a) : null
      const idB = hasB ? keyOf(b) : null
      const takeA = hasA && (!hasB || idA <= idB)
      const takeB = hasB && (!hasA || idB <= idA)
      toRows(
        takeA ? idA : idB,
        takeA ? toItem(a.batch[a.index]) : undefined,
        takeB ? toItem(b.batch[b.index]) : undefined,
        out,
      )
      if (takeA) {
        a.index += 1
        if (a.index >= a.batch.length) hasA = await a.refill()
      }
      if (takeB) {
        b.index += 1
        if (b.index >= b.batch.length) hasB = await b.refill()
      }
      if (out.length >= BATCH_ITEMS) {
        yield out
        out = []
      }
    }
    if (out.length > 0) yield out
  } finally {
    await left.return()
    await right.return()
  }
}

function createDiffer(before, after, opts) {
  if (before.partitioned !== after.partitioned) throw new Error('incompatible manifests')
  if (before.partitioned) return createPartitionDiffer(before, after, opts.partitionOptions)
  if (opts.partitionOptionGiven) throw new Error('invalid options')
  assertCompatiblePair(before, after)
  return {
    complete: before.complete && after.complete,
    diffItem: (id, left, right, changes) =>
      diffFlatItem(id, left, right, before.complete, after.complete, changes),
  }
}

async function compareInSession(beforeInput, afterInput, store, opts) {
  const left = await spoolSide(beforeInput, store, opts)
  const right = await spoolSide(afterInput, store, opts)
  const before = left.header
  const after = right.header

  const relation = opts.adjacent ? 'adjacent' : 'endpoint'
  const { complete, partitions, diffItem } = createDiffer(before, after, opts)
  if (opts.adjacent) assertAdjacentLineage(before, after)

  const counts = {}
  const toRows = (id, leftItem, rightItem, out) => {
    const changes = []
    diffItem(id, leftItem, rightItem, changes)
    if (changes.length === 0) return
    for (const { kind } of changes) counts[kind] = (counts[kind] ?? 0) + 1
    if (opts.output === 'changes') out.push(...changes)
    else out.push(buildTransition(changes, before, after, relation, leftItem, rightItem))
  }

  const beforeRuns = await reduceRuns(store, left.runs, opts.signal)
  const afterRuns = await reduceRuns(store, right.runs, opts.signal)
  const rows = joinSides(
    mergeRuns(store, beforeRuns, opts.signal),
    mergeRuns(store, afterRuns, opts.signal),
    toRows,
  )

  let collected
  let rowCount
  if (opts.onRow) {
    // Rows reach the caller only once the whole comparison has succeeded and the stored result
    // has been read back in full. The second read can still fail, so callers stage their work.
    const output = await store.write(rows)
    rowCount = output.rows
    for await (const _batch of store.read(output)) assertNotAborted(opts.signal)
    for await (const batch of store.read(output)) {
      for (const row of batch) await opts.onRow(row)
    }
  } else {
    collected = []
    for await (const batch of rows) for (const row of batch) collected.push(row)
    rowCount = collected.length
  }

  return {
    relation,
    scope: before.scope,
    bundle: before.bundle,
    fromVersion: before.version,
    toVersion: after.version,
    fromRevision: before.revision,
    toRevision: after.revision,
    complete,
    ...(partitions && { partitions }),
    ...(collected && { [opts.output]: collected }),
    counts,
    stats: {
      beforeItems: before.itemCount,
      afterItems: after.itemCount,
      rows: rowCount,
      sortedRuns: store.runCount,
      spilledBytes: store.spilledBytes,
    },
  }
}

/**
 * Compare two JSONL manifest streams without holding either one in memory. Items are written
 * as sorted runs to `options.spill`, then merged.
 */
export async function compareJsonlStreams(before, after, options) {
  const opts = parseOptions(options)
  assertStreamInput(before)
  assertStreamInput(after)
  assertNotAborted(opts.signal)

  let session
  try {
    session = await opts.spill.open()
  } catch (error) {
    throw storageError(error)
  }

  let result
  try {
    result = await compareInSession(before, after, new RunStore(session), opts)
  } catch (error) {
    // Release an input that was never read. Reading already closes a stream on failure.
    for (const input of [before, after]) if (typeof input.destroy === 'function') input.destroy()
    try {
      await session.close()
    } catch {
      // Report the original failure, not the cleanup that followed it.
    }
    throw error
  }
  // The result is final and may already have been delivered. Rejecting here would make callers
  // retry a comparison that succeeded, so a failed cleanup is reported instead.
  let storageReleased = true
  try {
    await session.close()
  } catch {
    storageReleased = false
  }
  return { ...result, storageReleased }
}
