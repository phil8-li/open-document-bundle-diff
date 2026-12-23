import { readSnapshot } from './transitions.js'
import { compareCodeUnits, isNonEmptyString, isPlainObject, isRecordObject } from './validation.js'

const DEFAULT_MAX_PAIRS_PER_GROUP = 100

function normalizeLabel(label) {
  return label.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function bigrams(text) {
  const counts = new Map()
  const units = [...` ${text} `]
  for (let i = 1; i < units.length; i += 1) {
    const pair = units[i - 1] + units[i]
    counts.set(pair, (counts.get(pair) ?? 0) + 1)
  }
  return counts
}

// Dice coefficient over character pairs, rounded to 3 decimals. 1 means equal after normalizing.
export function labelSimilarity(a, b) {
  const left = normalizeLabel(a)
  const right = normalizeLabel(b)
  if (left === right) return 1
  const leftPairs = bigrams(left)
  const rightPairs = bigrams(right)
  let shared = 0
  let total = 0
  for (const [pair, count] of leftPairs) {
    shared += Math.min(count, rightPairs.get(pair) ?? 0)
    total += count
  }
  for (const count of rightPairs.values()) total += count
  // Labels that differ never score a full 1.
  return Math.min(0.999, Math.round((2000 * shared) / total) / 1000)
}

function parseOptions(options = {}) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  const { ids = 'stable', maxPairsPerGroup = DEFAULT_MAX_PAIRS_PER_GROUP, ...rest } = options
  if (
    Object.keys(rest).length > 0 ||
    (ids !== 'stable' && ids !== 'local') ||
    !Number.isSafeInteger(maxPairsPerGroup) ||
    maxPairsPerGroup <= 0
  ) {
    throw new Error('invalid options')
  }
  return { ids, maxPairsPerGroup }
}

function itemList(snapshot) {
  const items = snapshot.partitioned ? snapshot.indexed.items : snapshot.items
  return [...items]
    .map(([id, { label, content, partition = null }]) => ({ id, label, content, partition }))
    .sort((a, b) => compareCodeUnits(a.id, b.id))
}

function groupBy(items, keyOf) {
  const map = new Map()
  for (const item of items) {
    const key = keyOf(item)
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  return map
}

const isListingComplete = (snapshot) =>
  snapshot.complete &&
  (!snapshot.partitioned || [...snapshot.indexed.partitions.values()].every((part) => part.complete))

// The ID covers everything a person sees when deciding. If a later proposal shows different
// versions or evidence for the same pair, an old decision no longer matches it.
function candidateIdOf(proposal, { beforeId, afterId, before, after }, copies, complete) {
  return JSON.stringify([
    proposal.scope, proposal.bundle, proposal.fromVersion, proposal.toVersion,
    beforeId, before.content, before.label, before.partition,
    afterId, after.content, after.label, after.partition,
    copies.before, copies.after, complete,
  ])
}

const isAmbiguous = (copies) => copies.before > 1 || copies.after > 1

function describe(proposal, left, right, sameContent, copies, complete) {
  const similarity = labelSimilarity(left.label, right.label)
  const samePartition = left.partition === right.partition
  const kinds = []
  if (!sameContent) kinds.push('replaced')
  if (left.label !== right.label) kinds.push('renamed')
  if (!samePartition) kinds.push('moved')
  const ambiguous = isAmbiguous(copies)
  const pair = {
    beforeId: left.id,
    afterId: right.id,
    before: { content: left.content, label: left.label, partition: left.partition },
    after: { content: right.content, label: right.label, partition: right.partition },
  }
  return {
    candidateId: candidateIdOf(proposal, pair, copies, complete),
    ...pair,
    // What accepting this pair would mean. Empty when only the ID differs.
    impliedReasons: kinds,
    ambiguous,
    signals: [
      { signal: 'content', match: sameContent },
      { signal: 'label', similarity },
      { signal: 'partition', match: samePartition },
      { signal: 'copies', of: sameContent ? 'content' : 'label', ...copies },
      { signal: 'coverage', complete },
    ],
    strength: sameContent && !ambiguous && complete ? 'strong' : 'weak',
    status: 'proposed',
  }
}

/**
 * Suggest which removed and added items may be the same item under a new ID. Nothing is
 * merged: every suggestion needs a person's decision through `adjudicateCandidates`.
 */
export function proposeIdentityCandidates(before, after, options) {
  const { ids, maxPairsPerGroup } = parseOptions(options)
  const left = readSnapshot(before)
  const right = readSnapshot(after)
  if (
    left.partitioned !== right.partitioned ||
    left.scope !== right.scope ||
    left.bundle !== right.bundle ||
    left.version === right.version
  ) {
    throw new Error('incompatible manifests')
  }

  const subject = {
    scope: left.scope,
    bundle: left.bundle,
    fromVersion: left.version,
    toVersion: right.version,
  }
  const beforeItems = itemList(left)
  const afterItems = itemList(right)
  const complete = isListingComplete(left) && isListingComplete(right)
  const beforeIds = new Set(beforeItems.map((item) => item.id))
  const afterIds = new Set(afterItems.map((item) => item.id))
  const isOpen = (item, otherIds) => ids === 'local' || !otherIds.has(item.id)

  const candidates = []
  const duplicateGroups = []
  const proposedBefore = new Set()
  const proposedAfter = new Set()

  function proposeGroups(keyOf, sameContent) {
    const beforeGroups = groupBy(beforeItems, keyOf)
    const afterGroups = groupBy(afterItems, keyOf)
    for (const [key, group] of [...beforeGroups].sort((a, b) => compareCodeUnits(a[0], b[0]))) {
      // Copies count every item, including ones already matched by ID.
      const others = afterGroups.get(key) ?? []
      const copies = { before: group.length, after: others.length }
      const open = group.filter((item) => isOpen(item, afterIds) && (sameContent || !proposedBefore.has(item.id)))
      const openOthers = others.filter((item) => isOpen(item, beforeIds) && (sameContent || !proposedAfter.has(item.id)))
      if (open.length === 0 || openOthers.length === 0) continue

      const pairs = []
      const total = open.length * openOthers.length
      for (const l of open) {
        for (const r of openOthers) {
          if (pairs.length === maxPairsPerGroup) break
          pairs.push(describe(subject, l, r, sameContent, copies, complete))
        }
      }
      candidates.push(...pairs)
      if (sameContent) {
        open.forEach((item) => proposedBefore.add(item.id))
        openOthers.forEach((item) => proposedAfter.add(item.id))
      }
      if (copies.before > 1 || copies.after > 1) {
        duplicateGroups.push({
          of: sameContent ? 'content' : 'label',
          key,
          beforeIds: group.map((item) => item.id),
          afterIds: others.map((item) => item.id),
          candidatesOmitted: total - pairs.length,
        })
      }
    }
  }

  proposeGroups((item) => item.content, true)
  // An edited file with a new ID keeps only its label, which is weak evidence.
  proposeGroups((item) => item.label, false)

  const labelScore = (candidate) => candidate.signals[1].similarity
  candidates.sort(
    (a, b) =>
      compareCodeUnits(a.strength, b.strength) ||
      labelScore(b) - labelScore(a) ||
      compareCodeUnits(a.beforeId, b.beforeId) ||
      compareCodeUnits(a.afterId, b.afterId),
  )

  const inCandidates = (field) => new Set(candidates.map((candidate) => candidate[field]))
  const beforeProposed = inCandidates('beforeId')
  const afterProposed = inCandidates('afterId')
  return {
    ...subject,
    complete,
    candidates,
    duplicateGroups,
    unmatched: {
      beforeIds: beforeItems.filter((i) => isOpen(i, afterIds) && !beforeProposed.has(i.id)).map((i) => i.id),
      afterIds: afterItems.filter((i) => isOpen(i, beforeIds) && !afterProposed.has(i.id)).map((i) => i.id),
    },
  }
}

// Recompute the ID, so a candidate whose facts were edited or mixed in from another proposal fails.
function isIntactCandidate(proposal, candidate) {
  if (!isRecordObject(candidate) || !Array.isArray(candidate.signals)) return false
  const { beforeId, afterId, before, after, ambiguous, signals } = candidate
  if (!isNonEmptyString(beforeId) || !isNonEmptyString(afterId)) return false
  if (!isRecordObject(before) || !isRecordObject(after)) return false
  const copies = signals.find((entry) => entry?.signal === 'copies')
  const coverage = signals.find((entry) => entry?.signal === 'coverage')
  return (
    copies !== undefined &&
    coverage !== undefined &&
    ambiguous === isAmbiguous(copies) &&
    candidate.candidateId === candidateIdOf(proposal, candidate, copies, coverage.complete)
  )
}

/**
 * Apply a person's decisions to a proposal. Undecided candidates stay unresolved. One item
 * can be accepted into at most one pair, so accepting can never merge two items.
 */
export function adjudicateCandidates(proposal, decisions) {
  if (!isRecordObject(proposal) || !Array.isArray(proposal.candidates) || !Array.isArray(decisions)) {
    throw new Error('invalid adjudication')
  }
  const byId = new Map()
  for (const candidate of proposal.candidates) {
    if (!isIntactCandidate(proposal, candidate) || byId.has(candidate.candidateId)) {
      throw new Error('invalid adjudication')
    }
    byId.set(candidate.candidateId, candidate)
  }

  const decided = new Map()
  const usedBefore = new Set()
  const usedAfter = new Set()
  for (const entry of decisions) {
    if (!isRecordObject(entry)) throw new Error('invalid decision')
    const { candidateId, decision, decidedBy, acknowledgeAmbiguity } = entry
    if ((decision !== 'accept' && decision !== 'reject') || !isNonEmptyString(decidedBy)) {
      throw new Error('invalid decision')
    }
    const candidate = byId.get(candidateId)
    if (!candidate) throw new Error('unknown candidate')
    if (decided.has(candidateId)) throw new Error('conflicting decisions')
    if (decision === 'accept') {
      if (candidate.ambiguous && acknowledgeAmbiguity !== true) {
        throw new Error('ambiguous candidate needs acknowledgement')
      }
      if (usedBefore.has(candidate.beforeId) || usedAfter.has(candidate.afterId)) {
        throw new Error('conflicting decisions')
      }
      usedBefore.add(candidate.beforeId)
      usedAfter.add(candidate.afterId)
    }
    decided.set(candidateId, { decision, decidedBy })
  }

  const accepted = []
  const rejected = []
  const unresolved = []
  for (const candidate of proposal.candidates) {
    const { candidateId, beforeId, afterId, ambiguous } = candidate
    const outcome = decided.get(candidateId)
    if (outcome) {
      const list = outcome.decision === 'accept' ? accepted : rejected
      list.push({ candidateId, beforeId, afterId, ambiguous, decidedBy: outcome.decidedBy })
    } else {
      // An accepted pair rules out the other suggestions for the same items.
      const ruledOut = usedBefore.has(beforeId) || usedAfter.has(afterId)
      unresolved.push({ candidateId, beforeId, afterId, ambiguous, ruledOut })
    }
  }
  return { accepted, rejected, unresolved }
}
