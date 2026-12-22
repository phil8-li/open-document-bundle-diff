import {
  compareCodeUnits,
  hasPartitionedShape,
  indexFlatManifest,
  isNonEmptyString,
  isRecordObject,
  parseComparePartitionsOptions,
} from './validation.js'
import {
  compareIndexedPartitions,
  indexPartitionedManifest,
  isPartitionSealedAcross,
} from './partitions.js'

const UNKNOWN_PARTITION = Symbol('unknown-partition')

function compareIndexedFlat(beforeSnapshot, beforeMap, afterSnapshot, afterMap) {
  const changes = []
  const ids = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(compareCodeUnits)
  for (const id of ids) {
    const left = beforeMap.get(id)
    const right = afterMap.get(id)
    if (!left || !right) {
      const kind = !left
        ? beforeSnapshot.complete
          ? 'added'
          : 'unknownBefore'
        : afterSnapshot.complete
          ? 'removed'
          : 'unknownAfter'
      changes.push({ id, kind })
      continue
    }
    if (left.content !== right.content) changes.push({ id, kind: 'replaced' })
    if (left.label !== right.label) changes.push({ id, kind: 'renamed' })
  }
  return {
    complete: beforeSnapshot.complete && afterSnapshot.complete,
    changes,
  }
}

function validateChainLineage(snapshots) {
  const seenRevisions = new Set()
  let lineageStarted = false

  for (let i = 0; i < snapshots.length; i += 1) {
    const snap = snapshots[i]
    const hasRevision = snap.revision !== undefined
    const hasParent = snap.parentRevision !== undefined

    if (lineageStarted && (!hasRevision || !hasParent)) {
      throw new Error('broken revision lineage')
    }

    if (hasRevision) {
      if (!isNonEmptyString(snap.revision)) throw new Error('invalid revision lineage')
      if (seenRevisions.has(snap.revision)) throw new Error('duplicate revision in chain')
      seenRevisions.add(snap.revision)
    }

    if (hasParent) {
      if (snap.parentRevision !== null && !isNonEmptyString(snap.parentRevision)) {
        throw new Error('invalid revision lineage')
      }
      if (hasRevision && snap.parentRevision === snap.revision) {
        throw new Error('invalid revision lineage')
      }
      if (i > 0 && snapshots[i - 1].revision !== undefined) {
        if (snap.parentRevision !== snapshots[i - 1].revision) {
          throw new Error('broken revision lineage')
        }
      }
    }

    if (hasRevision) {
      lineageStarted = true
    }
  }
}

function buildPartitionReachability(indexed, allowCrossPartitionMoves) {
  const k = indexed.length
  const allPartitionSet = new Set()
  let anyListingIncomplete = false

  for (let j = 0; j < k; j += 1) {
    if (!indexed[j].listingComplete) anyListingIncomplete = true
    for (const pid of indexed[j].partitions.keys()) {
      allPartitionSet.add(pid)
    }
  }

  const allPartitions = [...allPartitionSet]
  const universe = anyListingIncomplete ? [...allPartitions, UNKNOWN_PARTITION] : allPartitions

  function isHiddenIn(pid, snapIdx) {
    const snap = indexed[snapIdx]
    if (pid === UNKNOWN_PARTITION) return !snap.listingComplete
    const part = snap.partitions.get(pid)
    if (part) return !part.complete
    return !snap.listingComplete
  }

  function isSealedAcross(pid, idxA, idxB) {
    if (pid === UNKNOWN_PARTITION) return false
    return isPartitionSealedAcross(pid, indexed[idxA], indexed[idxB])
  }

  // Hidden partitions per snapshot (empty array for complete snapshots)
  const hiddenAt = new Array(k)
  for (let j = 0; j < k; j += 1) {
    const snap = indexed[j]
    const list = []
    if (snap.listingComplete) {
      for (const [pid, part] of snap.partitions) {
        if (!part.complete) list.push(pid)
      }
    } else {
      for (const pid of allPartitions) {
        if (isHiddenIn(pid, j)) list.push(pid)
      }
      list.push(UNKNOWN_PARTITION)
    }
    hiddenAt[j] = list
  }

  // Sealed partitions per adjacent transition t (between t and t + 1)
  const sealedAtTransition = new Array(Math.max(0, k - 1))
  for (let t = 0; t < k - 1; t += 1) {
    const sealed = []
    const seen = new Set()
    for (const pid of indexed[t].partitions.keys()) {
      seen.add(pid)
      if (isSealedAcross(pid, t, t + 1)) sealed.push(pid)
    }
    for (const pid of indexed[t + 1].partitions.keys()) {
      if (!seen.has(pid) && isSealedAcross(pid, t, t + 1)) sealed.push(pid)
    }
    sealedAtTransition[t] = sealed
  }

  // Memoized symbolic unconstrained reachability tables (keyed by transition index t)
  // At snapshot m > t (forward): x is in state[m] iff (state[m].allUnsealed && !isSealedAcross(x, m - 1, m)) || state[m].explicit.has(x)
  const freeUnconstrainedForwardCache = new Array(Math.max(0, k - 1)).fill(null)
  const freeUnconstrainedBackwardCache = new Array(Math.max(0, k - 1)).fill(null)
  const freeUnconstrainedForwardHiddenCache = new Array(Math.max(0, k - 1)).fill(null)
  const freeUnconstrainedBackwardHiddenCache = new Array(Math.max(0, k - 1)).fill(null)

  function isInForwardState(state, x, m) {
    return (state.allUnsealed && !isSealedAcross(x, m - 1, m)) || state.explicit.has(x)
  }

  function isInBackwardState(state, x, m) {
    return (state.allUnsealed && !isSealedAcross(x, m, m + 1)) || state.explicit.has(x)
  }

  function getFreeUnconstrainedForward(t) {
    if (freeUnconstrainedForwardCache[t] !== null) return freeUnconstrainedForwardCache[t]
    const states = new Array(k)
    states[t + 1] = { allUnsealed: true, explicit: new Set() }

    for (let m = t + 1; m < k - 1; m += 1) {
      const prevState = states[m]
      let nextAllUnsealed = false
      if (prevState.allUnsealed && anyListingIncomplete) {
        // UNKNOWN_PARTITION is unsealed across every transition
        nextAllUnsealed = true
      } else {
        for (const u of universe) {
          if (isInForwardState(prevState, u, m) && !isSealedAcross(u, m, m + 1)) {
            nextAllUnsealed = true
            break
          }
        }
      }
      const nextExplicit = new Set()
      for (const x of sealedAtTransition[m]) {
        if (isInForwardState(prevState, x, m)) nextExplicit.add(x)
      }
      states[m + 1] = { allUnsealed: nextAllUnsealed, explicit: nextExplicit }
    }

    freeUnconstrainedForwardCache[t] = states
    return states
  }

  function getFreeUnconstrainedBackward(t) {
    if (freeUnconstrainedBackwardCache[t] !== null) return freeUnconstrainedBackwardCache[t]
    const states = new Array(k)
    states[t] = { allUnsealed: true, explicit: new Set() }

    for (let m = t; m > 0; m -= 1) {
      const prevState = states[m]
      let nextAllUnsealed = false
      if (prevState.allUnsealed && anyListingIncomplete) {
        nextAllUnsealed = true
      } else {
        for (const u of universe) {
          if (isInBackwardState(prevState, u, m) && !isSealedAcross(u, m - 1, m)) {
            nextAllUnsealed = true
            break
          }
        }
      }
      const nextExplicit = new Set()
      for (const x of sealedAtTransition[m - 1]) {
        if (isInBackwardState(prevState, x, m)) nextExplicit.add(x)
      }
      states[m - 1] = { allUnsealed: nextAllUnsealed, explicit: nextExplicit }
    }

    freeUnconstrainedBackwardCache[t] = states
    return states
  }

  function getFreeUnconstrainedForwardHidden(t) {
    if (freeUnconstrainedForwardHiddenCache[t] !== null) {
      return freeUnconstrainedForwardHiddenCache[t]
    }
    const states = getFreeUnconstrainedForward(t)
    const flags = new Uint8Array(k)
    for (let m = t + 1; m < k; m += 1) {
      const hidden = hiddenAt[m]
      if (hidden.length === 0) continue
      const st = states[m]
      for (const h of hidden) {
        if (isInForwardState(st, h, m)) {
          flags[m] = 1
          break
        }
      }
    }
    freeUnconstrainedForwardHiddenCache[t] = flags
    return flags
  }

  function getFreeUnconstrainedBackwardHidden(t) {
    if (freeUnconstrainedBackwardHiddenCache[t] !== null) {
      return freeUnconstrainedBackwardHiddenCache[t]
    }
    const states = getFreeUnconstrainedBackward(t)
    const flags = new Uint8Array(k)
    for (let m = t; m >= 0; m -= 1) {
      const hidden = hiddenAt[m]
      if (hidden.length === 0) continue
      const st = states[m]
      for (const h of hidden) {
        if (isInBackwardState(st, h, m)) {
          flags[m] = 1
          break
        }
      }
    }
    freeUnconstrainedBackwardHiddenCache[t] = flags
    return flags
  }

  function findFirstForwardEscape(startIdx, startPart, endIdx) {
    if (!allowCrossPartitionMoves) return -1
    for (let j = startIdx; j < endIdx; j += 1) {
      if (!isSealedAcross(startPart, j, j + 1)) return j
    }
    return -1
  }

  function findFirstBackwardEscape(endIdx, endPart, startIdx) {
    if (!allowCrossPartitionMoves) return -1
    for (let j = endIdx - 1; j >= startIdx; j -= 1) {
      if (!isSealedAcross(endPart, j, j + 1)) return j
    }
    return -1
  }

  function canReachUnconstrained(idxA, partA, idxB, partB) {
    if (partA === partB) return true
    if (!allowCrossPartitionMoves) return false
    const escapeT = findFirstForwardEscape(idxA, partA, idxB)
    if (escapeT === -1) return false
    const st = getFreeUnconstrainedForward(escapeT)[idxB]
    return isInForwardState(st, partB, idxB)
  }

  function hasUnconstrainedForwardHidden(startIdx, startPart, targetIdx) {
    if (hiddenAt[targetIdx].length === 0) return false
    if (isHiddenIn(startPart, targetIdx)) return true
    const escapeT = findFirstForwardEscape(startIdx, startPart, targetIdx)
    if (escapeT === -1) return false
    return getFreeUnconstrainedForwardHidden(escapeT)[targetIdx] === 1
  }

  function hasUnconstrainedBackwardHidden(endIdx, endPart, targetIdx) {
    if (hiddenAt[targetIdx].length === 0) return false
    if (isHiddenIn(endPart, targetIdx)) return true
    const escapeT = findFirstBackwardEscape(endIdx, endPart, targetIdx)
    if (escapeT === -1) return false
    return getFreeUnconstrainedBackwardHidden(escapeT)[targetIdx] === 1
  }

  function hasUnconstrainedBetweenHidden(idxA, partA, idxB, partB, targetIdx) {
    const hidden = hiddenAt[targetIdx]
    if (hidden.length === 0) return false
    const fwdEscape = findFirstForwardEscape(idxA, partA, targetIdx)
    const bwdEscape = findFirstBackwardEscape(idxB, partB, targetIdx)
    const fwdState = fwdEscape !== -1 ? getFreeUnconstrainedForward(fwdEscape)[targetIdx] : null
    const bwdState = bwdEscape !== -1 ? getFreeUnconstrainedBackward(bwdEscape)[targetIdx] : null

    for (const h of hidden) {
      const reachFwd = h === partA || (fwdState !== null && isInForwardState(fwdState, h, targetIdx))
      if (!reachFwd) continue
      const reachBwd = h === partB || (bwdState !== null && isInBackwardState(bwdState, h, targetIdx))
      if (reachBwd) return true
    }
    return false
  }

  return {
    canReachUnconstrained,
    hasUnconstrainedForwardHidden,
    hasUnconstrainedBackwardHidden,
    hasUnconstrainedBetweenHidden,
  }
}

function emitObservedDiffEvents(events, prevSeen, currEntry, currVersion, partitioned) {
  if (prevSeen.content !== currEntry.content) {
    events.push({
      kind: 'replaced',
      version: currVersion,
      fromVersion: prevSeen.version,
    })
  }
  if (prevSeen.label !== currEntry.label) {
    events.push({
      kind: 'renamed',
      version: currVersion,
      fromVersion: prevSeen.version,
    })
  }
  if (partitioned && prevSeen.partition !== currEntry.partition) {
    events.push({
      kind: 'moved',
      version: currVersion,
      fromVersion: prevSeen.version,
      fromPartition: prevSeen.partition,
      toPartition: currEntry.partition,
    })
  }
}

export function summarizeVersionChain(snapshots, options) {
  if (!Array.isArray(snapshots) || snapshots.length < 2) {
    throw new Error('invalid version chain')
  }

  const opts = parseComparePartitionsOptions(options)

  const first = snapshots[0]
  if (!isRecordObject(first)) throw new Error('invalid manifest')
  const partitioned = hasPartitionedShape(first)

  const seenVersions = new Set()
  const indexed = []
  let chainScope = null
  let chainBundle = null
  let chainComplete = true

  for (const snap of snapshots) {
    if (!isRecordObject(snap)) throw new Error('invalid manifest')
    const snapPartitioned = hasPartitionedShape(snap)
    if (snapPartitioned !== partitioned) {
      throw new Error('incompatible manifests')
    }

    if (partitioned) {
      const idx = indexPartitionedManifest(snap)
      if (chainScope === null) {
        chainScope = idx.scope
        chainBundle = idx.bundle
      } else if (idx.scope !== chainScope || idx.bundle !== chainBundle) {
        throw new Error('incompatible manifests')
      }
      if (seenVersions.has(idx.version)) {
        throw new Error('duplicate version in chain')
      }
      seenVersions.add(idx.version)

      if (!idx.listingComplete) chainComplete = false
      for (const part of idx.partitions.values()) {
        if (!part.complete) chainComplete = false
      }
      indexed.push(idx)
    } else {
      const map = indexFlatManifest(snap)
      if (chainScope === null) {
        chainScope = snap.scope
        chainBundle = snap.bundle
      } else if (snap.scope !== chainScope || snap.bundle !== chainBundle) {
        throw new Error('incompatible manifests')
      }
      if (seenVersions.has(snap.version)) {
        throw new Error('duplicate version in chain')
      }
      seenVersions.add(snap.version)
      if (!snap.complete) chainComplete = false
      indexed.push({
        scope: snap.scope,
        bundle: snap.bundle,
        version: snap.version,
        complete: snap.complete,
        items: map,
      })
    }
  }

  validateChainLineage(snapshots)

  const steps = []
  for (let i = 0; i < indexed.length - 1; i += 1) {
    const left = indexed[i]
    const right = indexed[i + 1]
    const diff = partitioned
      ? compareIndexedPartitions(left, right, opts)
      : compareIndexedFlat(left, left.items, right, right.items)
    if (!diff.complete) chainComplete = false
    steps.push({
      fromVersion: left.version,
      toVersion: right.version,
      complete: diff.complete,
      changes: diff.changes,
    })
  }

  const reach = partitioned
    ? buildPartitionReachability(indexed, opts.allowCrossPartitionMoves)
    : null

  const allItemIds = new Set()
  for (const snap of indexed) {
    for (const id of snap.items.keys()) {
      allItemIds.add(id)
    }
  }
  const sortedIds = [...allItemIds].sort(compareCodeUnits)

  const itemTimelines = []
  const k = indexed.length

  for (const id of sortedIds) {
    // Locate all snapshot indices where this item was observed
    const seenIndices = []
    for (let i = 0; i < k; i += 1) {
      if (indexed[i].items.has(id)) seenIndices.push(i)
    }

    const firstSeenIndex = seenIndices[0]
    const lastSeenIndex = seenIndices[seenIndices.length - 1]

    // Determine observation state at every snapshot
    let observations
    if (!partitioned) {
      observations = new Array(k)
      for (let i = 0; i < k; i += 1) {
        const snap = indexed[i]
        if (snap.items.has(id)) {
          observations[i] = { version: snap.version, state: 'present' }
        } else {
          observations[i] = {
            version: snap.version,
            state: snap.complete ? 'absent' : 'unknown',
          }
        }
      }
    } else {
      // Validate cross-chain partition boundary invariants across every adjacent transition path
      if (seenIndices.length > 1) {
        for (let s = 0; s < seenIndices.length - 1; s += 1) {
          const idxA = seenIndices[s]
          const idxB = seenIndices[s + 1]
          const partA = indexed[idxA].items.get(id).partition
          const partB = indexed[idxB].items.get(id).partition
          if (!reach.canReachUnconstrained(idxA, partA, idxB, partB)) {
            throw new Error('partition boundary violation')
          }
        }
      }

      const isUnknown = new Uint8Array(k)

      // 1. Before first sighting (backward adjacent-transition reachability)
      if (firstSeenIndex > 0) {
        const firstPart = indexed[firstSeenIndex].items.get(id).partition
        for (let j = firstSeenIndex - 1; j >= 0; j -= 1) {
          if (reach.hasUnconstrainedBackwardHidden(firstSeenIndex, firstPart, j)) {
            isUnknown[j] = 1
          }
        }
      }

      // 2. After last sighting (forward adjacent-transition reachability)
      if (lastSeenIndex < k - 1) {
        const lastPart = indexed[lastSeenIndex].items.get(id).partition
        for (let j = lastSeenIndex + 1; j < k; j += 1) {
          if (reach.hasUnconstrainedForwardHidden(lastSeenIndex, lastPart, j)) {
            isUnknown[j] = 1
          }
        }
      }

      // 3. Between consecutive sightings (must be reachable forward from idxA and backward from idxB)
      for (let s = 0; s < seenIndices.length - 1; s += 1) {
        const idxA = seenIndices[s]
        const idxB = seenIndices[s + 1]
        if (idxB <= idxA + 1) continue
        const partA = indexed[idxA].items.get(id).partition
        const partB = indexed[idxB].items.get(id).partition
        for (let j = idxA + 1; j < idxB; j += 1) {
          if (reach.hasUnconstrainedBetweenHidden(idxA, partA, idxB, partB, j)) {
            isUnknown[j] = 1
          }
        }
      }

      observations = new Array(k)
      for (let i = 0; i < k; i += 1) {
        const snap = indexed[i]
        const entry = snap.items.get(id)
        if (entry) {
          observations[i] = {
            version: snap.version,
            state: 'present',
            partition: entry.partition,
          }
        } else {
          observations[i] = {
            version: snap.version,
            state: isUnknown[i] ? 'unknown' : 'absent',
          }
        }
      }
    }

    // Walk observations to emit timeline events without inventing deletions
    const events = []
    const unknownVersions = []
    let observedRemovalCount = 0
    let reappearanceCount = 0
    let accessRecoveryCount = 0
    let continuousPresence = true

    // State machine:
    // 'initialAbsent' | 'initialUnknown' | 'present' | 'unknownAfterPresence' | 'removed' | 'unknownAfterRemoval'
    let state
    let lastSeen = null
    let lastAbsentVersion = null

    for (let i = 0; i < k; i += 1) {
      const obs = observations[i]
      const snap = indexed[i]
      const prevVersion = i > 0 ? indexed[i - 1].version : null

      if (obs.state === 'unknown') {
        unknownVersions.push(snap.version)
      }

      if (i === 0) {
        if (obs.state === 'present') {
          const entry = snap.items.get(id)
          lastSeen = {
            version: snap.version,
            label: entry.label,
            content: entry.content,
            partition: entry.partition,
          }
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
          const addedEvent = {
            kind: 'added',
            version: snap.version,
            fromVersion: prevVersion,
          }
          if (lastAbsentVersion !== null && lastAbsentVersion !== prevVersion) {
            addedEvent.lastAbsentVersion = lastAbsentVersion
          }
          events.push(addedEvent)
        } else if (state === 'initialUnknown') {
          events.push({
            kind: 'unknownBefore',
            version: snap.version,
            fromVersion: prevVersion,
          })
        } else if (state === 'present') {
          emitObservedDiffEvents(events, lastSeen, entry, snap.version, partitioned)
        } else if (state === 'unknownAfterPresence') {
          accessRecoveryCount += 1
          events.push({
            kind: 'accessRecovered',
            version: snap.version,
            fromVersion: prevVersion,
            lastSeenVersion: lastSeen.version,
          })
          emitObservedDiffEvents(events, lastSeen, entry, snap.version, partitioned)
        } else if (state === 'removed' || state === 'unknownAfterRemoval') {
          reappearanceCount += 1
          events.push({
            kind: 'reappeared',
            version: snap.version,
            fromVersion: prevVersion,
            lastSeenVersion: lastSeen.version,
          })
          emitObservedDiffEvents(events, lastSeen, entry, snap.version, partitioned)
        }

        lastSeen = {
          version: snap.version,
          label: entry.label,
          content: entry.content,
          partition: entry.partition,
        }
        state = 'present'
        continue
      }

      if (obs.state === 'absent') {
        if (state === 'present') {
          observedRemovalCount += 1
          continuousPresence = false
          events.push({
            kind: 'removed',
            version: snap.version,
            fromVersion: prevVersion,
          })
          state = 'removed'
        } else if (state === 'unknownAfterPresence') {
          observedRemovalCount += 1
          continuousPresence = false
          events.push({
            kind: 'removed',
            version: snap.version,
            fromVersion: prevVersion,
            lastSeenVersion: lastSeen.version,
          })
          state = 'removed'
        } else if (state === 'unknownAfterRemoval') {
          state = 'removed'
        } else if (state === 'initialUnknown' || state === 'initialAbsent') {
          // Confirmed absent before ever being seen: later appearance is a known addition
          state = 'initialAbsent'
          lastAbsentVersion = snap.version
        }
        continue
      }

      // obs.state === 'unknown'
      if (state === 'present' || state === 'unknownAfterPresence') {
        events.push({
          kind: 'unknownAfter',
          version: snap.version,
          fromVersion: prevVersion,
        })
        state = 'unknownAfterPresence'
      } else if (state === 'removed' || state === 'unknownAfterRemoval') {
        state = 'unknownAfterRemoval'
      } else if (state === 'initialAbsent') {
        // Was proven absent at an earlier snapshot, now unseen at an incomplete snapshot.
        // If it appears later, it was still added after the proven absence (tracked via lastAbsentVersion).
      }
      // 'initialUnknown' stays 'initialUnknown'
    }

    const finalObs = observations[k - 1]
    const finalStatus =
      finalObs.state === 'present'
        ? 'present'
        : finalObs.state === 'absent'
          ? 'removed'
          : 'unknown'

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
    scope: chainScope,
    bundle: chainBundle,
    versions: indexed.map((snap) => snap.version),
    complete: chainComplete,
    steps,
    items: itemTimelines,
  }
}
