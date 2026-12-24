// Deliberately quadratic test-only negative controls (BD-14).
// Kept in a separate file from test/perf-harness.js so V8 precise block coverage counts every
// loop inside these controls identically to core src/ modules, with zero harness-wrapper noise.
// Never imported by core library code or shipped in the tarball.
import { createHash } from 'node:crypto'
import {
  compareIndexedPartitions,
  indexPartitionedManifest,
  isHomePartitionCompleteIn,
  isPartitionSealedAcross,
} from '../src/partitions.js'
import {
  compareCodeUnits,
  hasPartitionedShape,
  isNonEmptyString,
  isRecordObject,
  parseComparePartitionsOptions,
} from '../src/validation.js'
import {
  ByteBudget,
  UnsupportedContent,
  buildManifest,
  parseOptions,
  readInput,
  sha256,
} from '../src/adapters/common.js'
import { detectOfficeFormat } from '../src/adapters/ooxml.js'
import { decodeXml, localName, skipElements, xmlEvents } from '../src/adapters/xml.js'
import { openZip } from '../src/adapters/zip.js'

// ---------------------------------------------------------------------------
// BD-05 negative controls: comparePartitions variants with quadratic work.
// Each produces functionally identical output to comparePartitions.
// ---------------------------------------------------------------------------

function comparePartitionsWithAbsenceCheck(before, after, options, makeOtherIncompleteCheck) {
  const opts = parseComparePartitionsOptions(options)
  const beforeIndexed = indexPartitionedManifest(before)
  const afterIndexed = indexPartitionedManifest(after)

  const partitionIds = [
    ...new Set([...beforeIndexed.partitions.keys(), ...afterIndexed.partitions.keys()]),
  ].sort(compareCodeUnits)

  const partitions = []
  let complete = beforeIndexed.listingComplete && afterIndexed.listingComplete
  for (const pid of partitionIds) {
    const beforeComplete = isHomePartitionCompleteIn(pid, beforeIndexed)
    const afterComplete = isHomePartitionCompleteIn(pid, afterIndexed)
    const bothComplete = beforeComplete && afterComplete
    if (!bothComplete) complete = false
    partitions.push({ id: pid, beforeComplete, afterComplete, complete: bothComplete })
  }

  const hasOtherIncomplete = makeOtherIncompleteCheck(before, after, beforeIndexed, afterIndexed)

  const itemIds = [
    ...new Set([...beforeIndexed.items.keys(), ...afterIndexed.items.keys()]),
  ].sort(compareCodeUnits)
  const changes = []
  for (const id of itemIds) {
    const left = beforeIndexed.items.get(id)
    const right = afterIndexed.items.get(id)
    if (!left) {
      const { partition } = right
      const reason = !isHomePartitionCompleteIn(partition, beforeIndexed)
        ? 'partitionIncomplete'
        : opts.allowCrossPartitionMoves &&
            !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
            hasOtherIncomplete('before', partition)
          ? 'possibleCrossPartitionMove'
          : null
      changes.push(reason ? { id, kind: 'unknownBefore', partition, reason } : { id, kind: 'added', partition })
    } else if (!right) {
      const { partition } = left
      const reason = !isHomePartitionCompleteIn(partition, afterIndexed)
        ? 'partitionIncomplete'
        : opts.allowCrossPartitionMoves &&
            !isPartitionSealedAcross(partition, beforeIndexed, afterIndexed) &&
            hasOtherIncomplete('after', partition)
          ? 'possibleCrossPartitionMove'
          : null
      changes.push(reason ? { id, kind: 'unknownAfter', partition, reason } : { id, kind: 'removed', partition })
    } else {
      const moved = left.partition !== right.partition
      if (left.content !== right.content) changes.push({ id, kind: 'replaced', partition: right.partition })
      if (left.label !== right.label) changes.push({ id, kind: 'renamed', partition: right.partition })
      if (moved) changes.push({ id, kind: 'moved', fromPartition: left.partition, toPartition: right.partition })
    }
  }
  return { complete, partitions, changes }
}

/** Rescans caller's `partitions` array per absent item (caught by Proxy inputReads, arrayOps, blockExecs). */
export function comparePartitionsQuadraticInputScan(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (bRaw, aRaw, bIdx, aIdx) => (side, excludePid) => {
    const targetRaw = side === 'before' ? bRaw : aRaw
    const targetIndexed = side === 'before' ? bIdx : aIdx
    const otherIndexed = side === 'before' ? aIdx : bIdx
    if (!targetIndexed.listingComplete) return true
    for (const part of targetRaw.partitions) {
      if (part.id !== excludePid && !part.complete && !isPartitionSealedAcross(part.id, otherIndexed, targetIndexed)) {
        return true
      }
    }
    return false
  })
}

/** Rescans internal Map per absent item (caught by mapOps and blockExecs). */
export function comparePartitionsQuadraticMapScan(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => (side, excludePid) => {
    const targetIndexed = side === 'before' ? bIdx : aIdx
    const otherIndexed = side === 'before' ? aIdx : bIdx
    if (!targetIndexed.listingComplete) return true
    for (const [partId, part] of targetIndexed.partitions) {
      if (partId !== excludePid && !part.complete && !isPartitionSealedAcross(partId, otherIndexed, targetIndexed)) {
        return true
      }
    }
    return false
  })
}

/** Rescans plain internal array with `for...of` per absent item (mirrors BD14-R1-01 mutant P1). */
export function comparePartitionsQuadraticForOf(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const lists = {
      before: [...bIdx.partitions.values()],
      after: [...aIdx.partitions.values()],
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      const otherIndexed = side === 'before' ? aIdx : bIdx
      if (!targetIndexed.listingComplete) return true
      for (const part of lists[side]) {
        if (part.id !== excludePid && !part.complete && !isPartitionSealedAcross(part.id, otherIndexed, targetIndexed)) {
          return true
        }
      }
      return false
    }
  })
}

/** Rescans plain internal array with an indexed `for` loop (mirrors BD14-R1-01 mutant P2; touches no Proxy/Map/Array methods). */
export function comparePartitionsQuadraticIndexedLoop(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const lists = {
      before: [...bIdx.partitions.values()],
      after: [...aIdx.partitions.values()],
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      const otherIndexed = side === 'before' ? aIdx : bIdx
      if (!targetIndexed.listingComplete) return true
      const list = lists[side]
      for (let i = 0; i < list.length; i += 1) {
        const part = list[i]
        if (part.id !== excludePid && !part.complete && !isPartitionSealedAcross(part.id, otherIndexed, targetIndexed)) {
          return true
        }
      }
      return false
    }
  })
}

/** Rescans plain internal array with `reduce` (mirrors BD14-R1-01 mutant P3). */
export function comparePartitionsQuadraticReduce(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const lists = {
      before: [...bIdx.partitions.values()],
      after: [...aIdx.partitions.values()],
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      const otherIndexed = side === 'before' ? aIdx : bIdx
      if (!targetIndexed.listingComplete) return true
      return lists[side].reduce(
        (hit, part) =>
          hit ||
          (part.id !== excludePid && !part.complete && !isPartitionSealedAcross(part.id, otherIndexed, targetIndexed)),
        false,
      )
    }
  })
}

/** Rescans plain internal array with `map(...).includes(true)` (mirrors BD14-R1-01 mutant P4). */
export function comparePartitionsQuadraticMapIncludes(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const lists = {
      before: [...bIdx.partitions.values()],
      after: [...aIdx.partitions.values()],
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      const otherIndexed = side === 'before' ? aIdx : bIdx
      if (!targetIndexed.listingComplete) return true
      return lists[side]
        .map(
          (part) =>
            part.id !== excludePid && !part.complete && !isPartitionSealedAcross(part.id, otherIndexed, targetIndexed),
        )
        .includes(true)
    }
  })
}

/** Keeps O(1) partition lookups, but copies `changes` via array spread per item (mirrors BD14-R1-01/02 mutant P6). */
export function comparePartitionsQuadraticSpreadAccumulator(before, after, options) {
  const opts = parseComparePartitionsOptions(options)
  const real = compareIndexedPartitions(indexPartitionedManifest(before), indexPartitionedManifest(after), opts)
  let changes = []
  for (let i = 0; i < real.changes.length; i += 1) {
    changes = [...changes, real.changes[i]]
  }
  return { complete: real.complete, partitions: real.partitions, changes }
}

/** Keeps O(1) partition lookups, but rebuilds a `seen` object via `{ ...seen, [id]: true }` per item (mirrors BD14-R2-01 mutant S1). */
export function comparePartitionsQuadraticObjectSpread(before, after, options) {
  const opts = parseComparePartitionsOptions(options)
  const real = compareIndexedPartitions(indexPartitionedManifest(before), indexPartitionedManifest(after), opts)
  let seen = {}
  for (let i = 0; i < real.changes.length; i += 1) {
    seen = { ...seen, [real.changes[i].id]: true }
  }
  if (seen === null) throw new Error('unreachable')
  return real
}

/** Keeps O(1) partition lookups, but rebuilds a `seen` object via `Object.assign` per item (mirrors BD14-R2-01 mutant S2). */
export function comparePartitionsQuadraticObjectAssign(before, after, options) {
  const opts = parseComparePartitionsOptions(options)
  const real = compareIndexedPartitions(indexPartitionedManifest(before), indexPartitionedManifest(after), opts)
  let seen = {}
  for (let i = 0; i < real.changes.length; i += 1) {
    seen = Object.assign({}, seen, { [real.changes[i].id]: true })
  }
  if (seen === null) throw new Error('unreachable')
  return real
}

/** Calls `Object.keys` on a partition lookup object per absent item (mirrors BD14-R2-01 mutant S3). */
export function comparePartitionsQuadraticObjectKeys(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const byId = {
      before: Object.fromEntries(bIdx.partitions),
      after: Object.fromEntries(aIdx.partitions),
    }
    const realUnsealed = {
      before: [...bIdx.partitions.values()].filter(
        (p) => !p.complete && !isPartitionSealedAcross(p.id, aIdx, bIdx),
      ),
      after: [...aIdx.partitions.values()].filter(
        (p) => !p.complete && !isPartitionSealedAcross(p.id, bIdx, aIdx),
      ),
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      if (!targetIndexed.listingComplete) return true
      if (Object.keys(byId[side]).length < 0) return true
      const list = realUnsealed[side]
      return list.length > 1 || (list.length === 1 && list[0].id !== excludePid)
    }
  })
}

/** Calls `Object.values` on a partition lookup object per absent item (mirrors BD14-R2-01 mutant S4). */
export function comparePartitionsQuadraticObjectValues(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const byId = {
      before: Object.fromEntries(bIdx.partitions),
      after: Object.fromEntries(aIdx.partitions),
    }
    const realUnsealed = {
      before: [...bIdx.partitions.values()].filter(
        (p) => !p.complete && !isPartitionSealedAcross(p.id, aIdx, bIdx),
      ),
      after: [...aIdx.partitions.values()].filter(
        (p) => !p.complete && !isPartitionSealedAcross(p.id, bIdx, aIdx),
      ),
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      if (!targetIndexed.listingComplete) return true
      if (Object.values(byId[side]).length < 0) return true
      const list = realUnsealed[side]
      return list.length > 1 || (list.length === 1 && list[0].id !== excludePid)
    }
  })
}

/** Spreads `list.values()` per absent item (mirrors BD14-R2-01 mutant S6). */
export function comparePartitionsQuadraticValuesSpread(before, after, options) {
  return comparePartitionsWithAbsenceCheck(before, after, options, (_bRaw, _aRaw, bIdx, aIdx) => {
    const lists = {
      before: [...bIdx.partitions.values()],
      after: [...aIdx.partitions.values()],
    }
    const realUnsealed = {
      before: lists.before.filter((p) => !p.complete && !isPartitionSealedAcross(p.id, aIdx, bIdx)),
      after: lists.after.filter((p) => !p.complete && !isPartitionSealedAcross(p.id, bIdx, aIdx)),
    }
    return (side, excludePid) => {
      const targetIndexed = side === 'before' ? bIdx : aIdx
      if (!targetIndexed.listingComplete) return true
      if ([...lists[side].values()].length < 0) return true
      const list = realUnsealed[side]
      return list.length > 1 || (list.length === 1 && list[0].id !== excludePid)
    }
  })
}

// ---------------------------------------------------------------------------
// BD-07 negative controls: summarizeVersionChain variants with quadratic work
// inside the version-chain reachability / timeline assembly itself (steps use
// the real O(n log n) compareIndexedPartitions).
// ---------------------------------------------------------------------------

/**
 * Genuine quadratic reachability variant for partitioned chains: uses the real O(n log n)
 * `compareIndexedPartitions` for adjacent `steps`, then omits `hiddenAt` precomputation and
 * rescans every partition in the target snapshot with a `for...of` loop per absent item
 * (mirrors BD14-R1-01 mutant V1 and fixes BD14-R1-06).
 */
export function summarizeVersionChainQuadraticReachability(snapshots, options) {
  if (!Array.isArray(snapshots) || snapshots.length < 2) {
    throw new Error('invalid version chain')
  }
  const opts = parseComparePartitionsOptions(options)
  if (!isRecordObject(snapshots[0]) || !hasPartitionedShape(snapshots[0])) {
    throw new Error('expected partitioned version chain')
  }

  const indexed = snapshots.map((snap) => indexPartitionedManifest(snap))
  let chainComplete = true
  for (const idx of indexed) {
    if (!idx.listingComplete) chainComplete = false
    for (const part of idx.partitions.values()) {
      if (!part.complete) chainComplete = false
    }
  }

  const steps = []
  for (let i = 0; i < indexed.length - 1; i += 1) {
    const diff = compareIndexedPartitions(indexed[i], indexed[i + 1], opts)
    if (!diff.complete) chainComplete = false
    steps.push({
      fromVersion: indexed[i].version,
      toVersion: indexed[i + 1].version,
      complete: diff.complete,
      changes: diff.changes,
    })
  }

  const allPartitionSet = new Set()
  for (const idx of indexed) {
    for (const pid of idx.partitions.keys()) allPartitionSet.add(pid)
  }
  const allPartitions = [...allPartitionSet]
  const isHiddenIn = (pid, snapIdx) => {
    const snap = indexed[snapIdx]
    const part = snap.partitions.get(pid)
    if (part) return !part.complete
    return !snap.listingComplete
  }
  const hasHiddenByLinearScan = (targetIdx) => {
    if (!indexed[targetIdx].listingComplete) return true
    for (const pid of allPartitions) {
      if (isHiddenIn(pid, targetIdx)) return true
    }
    return false
  }

  const allItemIds = new Set()
  for (const snap of indexed) {
    for (const id of snap.items.keys()) allItemIds.add(id)
  }
  const sortedIds = [...allItemIds].sort(compareCodeUnits)

  const k = indexed.length
  const itemTimelines = []
  for (const id of sortedIds) {
    const seenIndices = []
    for (let i = 0; i < k; i += 1) {
      if (indexed[i].items.has(id)) seenIndices.push(i)
    }
    const firstSeenIndex = seenIndices[0]
    const lastSeenIndex = seenIndices[seenIndices.length - 1]
    const isUnknown = new Uint8Array(k)

    for (let j = firstSeenIndex - 1; j >= 0; j -= 1) {
      if (hasHiddenByLinearScan(j)) isUnknown[j] = 1
    }
    for (let j = lastSeenIndex + 1; j < k; j += 1) {
      if (hasHiddenByLinearScan(j)) isUnknown[j] = 1
    }

    const observations = new Array(k)
    for (let i = 0; i < k; i += 1) {
      const snap = indexed[i]
      const entry = snap.items.get(id)
      observations[i] = entry
        ? { version: snap.version, state: 'present', partition: entry.partition }
        : { version: snap.version, state: isUnknown[i] ? 'unknown' : 'absent' }
    }

    const events = []
    const unknownVersions = []
    let observedRemovalCount = 0
    let reappearanceCount = 0
    let accessRecoveryCount = 0
    let continuousPresence = true
    let state
    let lastSeen = null
    let lastAbsentVersion = null

    for (let i = 0; i < k; i += 1) {
      const obs = observations[i]
      const snap = indexed[i]
      const prevVersion = i > 0 ? indexed[i - 1].version : null
      if (obs.state === 'unknown') unknownVersions.push(snap.version)
      if (i === 0) {
        if (obs.state === 'present') {
          const entry = snap.items.get(id)
          lastSeen = { version: snap.version, label: entry.label, content: entry.content, partition: entry.partition }
          state = 'present'
        } else if (obs.state === 'absent') {
          state = 'initialAbsent'
          lastAbsentVersion = snap.version
        } else {
          state = 'initialUnknown'
        }
        continue
      }
      if (obs.state === 'present') {
        const entry = snap.items.get(id)
        if (state === 'initialAbsent') {
          const addedEvent = { kind: 'added', version: snap.version, fromVersion: prevVersion }
          if (lastAbsentVersion !== null && lastAbsentVersion !== prevVersion) {
            addedEvent.lastAbsentVersion = lastAbsentVersion
          }
          events.push(addedEvent)
        } else if (state === 'initialUnknown') {
          events.push({ kind: 'unknownBefore', version: snap.version, fromVersion: prevVersion })
        } else if (state === 'unknownAfterPresence') {
          accessRecoveryCount += 1
          events.push({ kind: 'accessRecovered', version: snap.version, fromVersion: prevVersion, lastSeenVersion: lastSeen.version })
        } else if (state === 'removed' || state === 'unknownAfterRemoval') {
          reappearanceCount += 1
          events.push({ kind: 'reappeared', version: snap.version, fromVersion: prevVersion, lastSeenVersion: lastSeen.version })
        }
        if (lastSeen && (state === 'present' || state === 'unknownAfterPresence' || state === 'removed' || state === 'unknownAfterRemoval')) {
          if (lastSeen.content !== entry.content) events.push({ kind: 'replaced', version: snap.version, fromVersion: lastSeen.version })
          if (lastSeen.label !== entry.label) events.push({ kind: 'renamed', version: snap.version, fromVersion: lastSeen.version })
          if (lastSeen.partition !== entry.partition) {
            events.push({ kind: 'moved', version: snap.version, fromVersion: lastSeen.version, fromPartition: lastSeen.partition, toPartition: entry.partition })
          }
        }
        lastSeen = { version: snap.version, label: entry.label, content: entry.content, partition: entry.partition }
        state = 'present'
      } else if (obs.state === 'absent') {
        if (state === 'present') {
          observedRemovalCount += 1
          continuousPresence = false
          events.push({ kind: 'removed', version: snap.version, fromVersion: prevVersion })
          state = 'removed'
        } else if (state === 'unknownAfterPresence') {
          observedRemovalCount += 1
          continuousPresence = false
          events.push({ kind: 'removed', version: snap.version, fromVersion: prevVersion, lastSeenVersion: lastSeen.version })
          state = 'removed'
        } else if (state === 'unknownAfterRemoval') {
          state = 'removed'
        } else if (state === 'initialUnknown' || state === 'initialAbsent') {
          state = 'initialAbsent'
          lastAbsentVersion = snap.version
        }
      } else if (state === 'present' || state === 'unknownAfterPresence') {
        events.push({ kind: 'unknownAfter', version: snap.version, fromVersion: prevVersion })
        state = 'unknownAfterPresence'
      } else if (state === 'removed' || state === 'unknownAfterRemoval') {
        state = 'unknownAfterRemoval'
      }
    }

    const finalObs = observations[k - 1]
    const finalStatus =
      finalObs.state === 'present' ? 'present' : finalObs.state === 'absent' ? 'removed' : 'unknown'

    itemTimelines.push({
      id,
      firstSeenVersion: indexed[firstSeenIndex].version,
      lastSeenVersion: indexed[lastSeenIndex].version,
      finalStatus,
      continuousPresence,
      observedRemovalCount,
      reappearanceCount,
      accessRecoveryCount,
      unknownVersions,
      observations,
      events,
    })
  }

  return {
    scope: indexed[0].scope,
    bundle: indexed[0].bundle,
    versions: indexed.map((snap) => snap.version),
    complete: chainComplete,
    steps,
    items: itemTimelines,
  }
}

/** Keeps O(1) reachability, but copies `itemTimelines` via `Array.prototype.concat` per item (mirrors mutant V2). */
export function summarizeVersionChainQuadraticConcatAccumulator(snapshots, options, summarizeReal) {
  const real = summarizeReal(snapshots, options)
  let items = []
  for (let i = 0; i < real.items.length; i += 1) {
    items = items.concat(real.items[i])
  }
  return { ...real, items }
}

// ---------------------------------------------------------------------------
// BD-11 negative control: real XLSX extractor variant that omits shared-string
// pre-hashing, hashing the raw string payload for every referencing cell
// (mirrors mutant X1 and fixes BD14-R1-06).
// ---------------------------------------------------------------------------

const VOLATILE_ELEMENTS = new Set(['proofErr', 'lastRenderedPageBreak', 'rsids', 'selection'])
const VOLATILE_ATTRIBUTE = /^(?:rsid\w*|paraId|textId|uid|tabSelected|topLeftCell)$/

function attributeOf(attributes, wanted) {
  for (const [name, value] of attributes) if (localName(name) === wanted) return value
  return undefined
}

function resolveTarget(source, target) {
  const segments = target.startsWith('/') ? [] : source.split('/').slice(0, -1)
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return segments.join('/')
}

function* stableEvents(events) {
  for (const event of skipElements(events, VOLATILE_ELEMENTS)) {
    if (event.type !== 'open') {
      yield event.type === 'text' ? event.text : 0
      continue
    }
    const kept = [...event.attributes].filter(([name]) => !VOLATILE_ATTRIBUTE.test(localName(name)))
    yield [event.name, ...kept.sort((a, b) => (a[0] < b[0] ? -1 : 1))]
  }
}

function hashEvents(events) {
  const hash = createHash('sha256')
  let text = ''
  for (const event of events) {
    text += `${JSON.stringify(event)}\n`
    if (text.length > 65536) {
      hash.update(text)
      text = ''
    }
  }
  return hash.update(text).digest('hex')
}

export function extractXlsxQuadraticSharedStrings(input, options) {
  const opts = parseOptions(options)
  const bytes = readInput(input, opts.limits)
  if (detectOfficeFormat(bytes, opts.limits) !== 'xlsx') throw new Error('unexpected document format')
  const entries = openZip(bytes, opts.limits, new ByteBudget(opts.limits))
  const contents = new Map()
  const read = (name) => {
    if (!contents.has(name)) contents.set(name, entries.get(name).read())
    return contents.get(name)
  }
  const eventsOf = (name) => xmlEvents(decodeXml(read(name)))
  const relationshipsOf = (source) => {
    const slash = source.lastIndexOf('/') + 1
    const name = `${source.slice(0, slash)}_rels/${source.slice(slash)}.rels`
    const list = new Map()
    if (!entries.has(name)) return list
    for (const event of eventsOf(name)) {
      if (event.type !== 'open' || localName(event.name) !== 'Relationship') continue
      const id = event.attributes.get('Id')
      const type = event.attributes.get('Type')
      const target = event.attributes.get('Target')
      const external = event.attributes.get('TargetMode') === 'External'
      list.set(id, { type, external, target: external ? null : resolveTarget(source, target.split('#')[0]) })
    }
    return list
  }

  const workbook = [...relationshipsOf('').values()].find((rel) => /\/officeDocument$/.test(rel.type)).target
  const relationships = relationshipsOf(workbook)
  const partOfType = (suffix) =>
    [...relationships.values()].find((rel) => !rel.external && rel.type.endsWith(suffix))?.target
  const stringsPart = partOfType('/sharedStrings')

  // Deliberately naive: stores raw JSON string instead of pre-hashing with sha256().
  const rawStrings = []
  if (stringsPart) {
    let current = null
    let depth = 0
    for (const event of eventsOf(stringsPart)) {
      if (event.type === 'open') {
        if (!current && localName(event.name) === 'si') current = []
        if (current) depth += 1
      }
      if (current && event.type === 'open') current.push([event.name, ...event.attributes])
      if (current && event.type === 'text') current.push(event.text)
      if (current && event.type === 'close') {
        depth -= 1
        if (depth === 0) {
          rawStrings.push(JSON.stringify(current))
          current = null
        }
      }
    }
  }

  const sheets = []
  const items = []
  const covered = new Set([stringsPart, partOfType('/calcChain')])
  const unsupported = new UnsupportedContent()
  for (const event of eventsOf(workbook)) {
    if (event.type !== 'open' || localName(event.name) !== 'sheet') continue
    const name = event.attributes.get('name')
    const sheetId = event.attributes.get('sheetId')
    const state = event.attributes.get('state') ?? 'visible'
    const part = relationships.get(attributeOf(event.attributes, 'id')).target
    covered.add(part)

    let cellCount = 0
    let formulaCount = 0
    let sharedCell = false
    let inValue = false
    function* resolved() {
      for (const ev of eventsOf(part)) {
        const tag = ev.type === 'text' ? null : localName(ev.name)
        if (ev.type === 'open') {
          if (tag === 'c') {
            cellCount += 1
            sharedCell = ev.attributes.get('t') === 's'
          } else if (tag === 'f') {
            formulaCount += 1
          }
          inValue = tag === 'v'
        } else if (ev.type === 'close') {
          inValue = false
        } else if (sharedCell && inValue) {
          yield { type: 'text', text: rawStrings[Number(ev.text)] }
          continue
        }
        yield ev
      }
    }
    const content = hashEvents(stableEvents(resolved()))
    unsupported.add('formula', part, formulaCount)
    sheets.push({ sheetId, name, state, part, cellCount, formulaCount })
    items.push({ id: `sheet:${sheetId}`, label: name, content: `sha256:${content}` })
  }
  for (const name of entries.keys()) {
    if (!covered.has(name)) {
      items.push({ id: `part:${name}`, label: name, content: `sha256:${sha256(read(name))}` })
    }
  }
  return buildManifest({ bytes, format: 'xlsx', opts, complete: true, items, unsupported, sheets })
}

// Keep validation import referenced for strict parity checks
export { isNonEmptyString }
