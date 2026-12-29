import { isRival } from './edited-pages.js'
import { labelSimilarity } from './identity.js'
import { readWords } from './text.js'
import { compareCodeUnits, isNonEmptyString, isPlainObject, isRecordObject } from './validation.js'

// Proposes renames, moves, splits and merges between two versions of a bundle.
// Every candidate is inferred and requires explicit human confirmation through `adjudicateReorganization`.

const DEFAULT_MAX_PARTS = 8
const SHINGLE_SIZE = 4
const SHORT_WORD_LIMIT = 12
const MIN_RENAME_SIMILARITY = 0.5
const MIN_RIVAL_SEARCH = 0.4
const MIN_PART_FROM_SOURCE = 0.6
const MIN_PART_SHINGLES = 8
const MIN_PART_OF_SOURCE = 0.1
const MIN_SPLIT_COVERAGE = 0.6
const MIN_SPLIT_GAIN = 0.15
const MIN_SHORT_WORD_SHARE = 0.8
const MIN_SHORT_NAME_SIMILARITY = 0.5
const MIN_ENTITIES_FOR_FORM = 5
const MIN_ENTITY_OVERLAP = 0.2
const MAX_CHARS = 50_000_000
const MAX_STEPS = 20_000_000
const MAX_STORED_PAIRS = 250_000
const MAX_EXACT_COPY_PAIRS = 10_000
const MAX_ALTERNATIVES = 200
const CANDIDATE_ID_TAG = 'reorg@1'

const HAS_WORD = /[\p{L}\p{N}]/u
const HAS_DIGIT = /\p{Nd}/u
const IS_TITLE_WORD = /^\p{Lu}\p{L}/u
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
const SENTENCE_END = new Set(['.', '!', '?', '。', '！', '？'])
const LIST_MARK = new Set(['-', '*', '+', '•', '–', '—'])
const SMALL_TITLE_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])

const EXPLANATIONS = {
  identicalCopies: 'More than one file shares these exact contents, so this pairing cannot be chosen automatically.',
  similarAlternative: 'Another file fits about as well, so this pairing cannot be chosen automatically.',
  incompleteListing: 'At least one side of the bundle listing is incomplete, so another matching file may be missing.',
}

const VALID_KINDS = new Set(['renamed', 'moved', 'movedAndRenamed', 'split', 'merged'])

const clampScore = (value) => Math.min(1, Math.max(0, Math.round(value * 1e9) / 1e9)) + 0

function splitPath(filePath) {
  const slash = filePath.lastIndexOf('/')
  return slash === -1 ? { dir: '', name: filePath } : { dir: filePath.slice(0, slash), name: filePath.slice(slash + 1) }
}

function stemOf(name) {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return name
  const stem = name.slice(0, dot)
  return HAS_WORD.test(stem) ? stem : name
}

function nameSimilarity(a, b) {
  return labelSimilarity(stemOf(splitPath(a).name), stemOf(splitPath(b).name))
}

function oneToOneKind(beforePath, afterPath) {
  const a = splitPath(beforePath)
  const b = splitPath(afterPath)
  if (a.dir === b.dir) return 'renamed'
  if (a.name === b.name) return 'moved'
  return 'movedAndRenamed'
}

function parseSide(side) {
  if (!isRecordObject(side) || typeof side.complete !== 'boolean' || !Array.isArray(side.documents)) {
    throw new Error('invalid reorganization input')
  }
  const seen = new Set()
  const documents = []
  for (const raw of side.documents) {
    if (!isRecordObject(raw)) throw new Error('invalid reorganization input')
    const { path, content, text } = raw
    if (
      !isNonEmptyString(path) ||
      !isNonEmptyString(content) ||
      (text !== null && typeof text !== 'string') ||
      seen.has(path)
    ) {
      throw new Error('invalid reorganization input')
    }
    seen.add(path)
    documents.push({ path, content, text })
  }
  documents.sort((a, b) => compareCodeUnits(a.path, b.path))
  return { complete: side.complete, documents }
}

function parseOptions(options = {}) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  const { maxParts = DEFAULT_MAX_PARTS, ...rest } = options
  if (Object.keys(rest).length > 0 || !Number.isSafeInteger(maxParts) || maxParts < 2) {
    throw new Error('invalid options')
  }
  return { maxParts }
}

function makeCandidateId(complete, candidate, beforeKeys, afterKeys) {
  return JSON.stringify([
    CANDIDATE_ID_TAG,
    complete,
    candidate.kind,
    candidate.before,
    beforeKeys,
    candidate.after,
    afterKeys,
    candidate.contentChanged,
    candidate.similarity,
    candidate.parts.map(({ path, share }) => [path, share]),
    candidate.ambiguous,
    candidate.ambiguity === null
      ? null
      : [
          candidate.ambiguity.reason,
          candidate.ambiguity.explanation,
          candidate.ambiguity.alternatives.before,
          candidate.ambiguity.alternatives.after,
        ],
    candidate.inferred,
    candidate.requiresConfirmation,
    candidate.status,
  ])
}

function buildAmbiguity(reason, beforeAlts, afterAlts) {
  const sortCap = (list) => [...new Set(list)].sort(compareCodeUnits).slice(0, MAX_ALTERNATIVES)
  return {
    reason,
    explanation: EXPLANATIONS[reason],
    alternatives: { before: sortCap(beforeAlts), after: sortCap(afterAlts) },
  }
}

function finalizeCandidate(complete, { kind, beforeDocs, afterDocs, contentChanged, similarity, parts, ambiguity }) {
  const sortedBefore = [...beforeDocs].sort((a, b) => compareCodeUnits(a.path, b.path))
  const sortedAfter = [...afterDocs].sort((a, b) => compareCodeUnits(a.path, b.path))
  const sortedParts = parts
    .map(({ path, share }) => ({ path, share: clampScore(share) }))
    .sort((a, b) => compareCodeUnits(a.path, b.path))
  const ambiguous = ambiguity !== null
  const candidate = {
    candidateId: '',
    kind,
    before: sortedBefore.map((d) => d.path),
    after: sortedAfter.map((d) => d.path),
    contentChanged,
    similarity: clampScore(similarity),
    parts: sortedParts,
    ambiguous,
    ambiguity,
    inferred: true,
    requiresConfirmation: true,
    status: 'proposed',
  }
  candidate.candidateId = makeCandidateId(
    complete,
    candidate,
    sortedBefore.map((d) => d.content),
    sortedAfter.map((d) => d.content),
  )
  return candidate
}

function groupByContent(documents) {
  const map = new Map()
  for (const doc of documents) {
    const list = map.get(doc.content)
    if (list) list.push(doc)
    else map.set(doc.content, [doc])
  }
  return map
}

function matchEqualContent(beforeDocs, afterDocs, beforeByPath, afterByPath, complete) {
  const beforeGroups = groupByContent(beforeDocs)
  const afterGroups = groupByContent(afterDocs)
  const candidates = []
  const usedBefore = new Set()
  const usedAfter = new Set()

  const record = (b, a, beforeAltPool, afterAltPool, hasCopies) => {
    usedBefore.add(b.path)
    usedAfter.add(a.path)
    const ambiguity = hasCopies
      ? buildAmbiguity(
          'identicalCopies',
          beforeAltPool.filter((p) => p !== b.path),
          afterAltPool.filter((p) => p !== a.path),
        )
      : !complete
        ? buildAmbiguity('incompleteListing', [], [])
        : null
    candidates.push(
      finalizeCandidate(complete, {
        kind: oneToOneKind(b.path, a.path),
        beforeDocs: [b],
        afterDocs: [a],
        contentChanged: false,
        similarity: 1,
        parts: [],
        ambiguity,
      }),
    )
  }

  for (const key of [...beforeGroups.keys()].sort(compareCodeUnits)) {
    const allBefore = beforeGroups.get(key)
    const allAfter = afterGroups.get(key)
    if (!allAfter) continue
    const freeB = allBefore.filter((d) => !afterByPath.has(d.path))
    const freeA = allAfter.filter((d) => !beforeByPath.has(d.path))
    if (freeB.length === 0 || freeA.length === 0) continue
    const hasCopies = allBefore.length > 1 || allAfter.length > 1
    if (!hasCopies) {
      record(freeB[0], freeA[0], [], [], false)
      continue
    }
    // `allBefore` and `allAfter` are already sorted and unique; slicing to MAX_ALTERNATIVES + 1 keeps each candidate O(1).
    const beforeAltPool = allBefore.slice(0, MAX_ALTERNATIVES + 1).map((d) => d.path)
    const afterAltPool = allAfter.slice(0, MAX_ALTERNATIVES + 1).map((d) => d.path)
    if (freeB.length * freeA.length <= MAX_EXACT_COPY_PAIRS) {
      const pairs = []
      for (const b of freeB) {
        for (const a of freeA) {
          pairs.push({ b, a, name: nameSimilarity(b.path, a.path), full: labelSimilarity(b.path, a.path) })
        }
      }
      pairs.sort(
        (x, y) =>
          y.name - x.name ||
          y.full - x.full ||
          compareCodeUnits(x.b.path, y.b.path) ||
          compareCodeUnits(x.a.path, y.a.path),
      )
      for (const { b, a } of pairs) {
        if (usedBefore.has(b.path) || usedAfter.has(a.path)) continue
        record(b, a, beforeAltPool, afterAltPool, true)
      }
    } else {
      // Bound huge duplicate groups by matching equal normalized basenames first, then sorted paths.
      const byStem = new Map()
      for (const a of freeA) {
        const stem = stemOf(splitPath(a.path).name).normalize('NFKC').toLowerCase()
        const queue = byStem.get(stem)
        if (queue) queue.push(a)
        else byStem.set(stem, [a])
      }
      for (const b of freeB) {
        const stem = stemOf(splitPath(b.path).name).normalize('NFKC').toLowerCase()
        const queue = byStem.get(stem)
        if (queue && queue.length > 0) record(b, queue.shift(), beforeAltPool, afterAltPool, true)
      }
      let nextA = 0
      for (const b of freeB) {
        if (usedBefore.has(b.path)) continue
        while (nextA < freeA.length && usedAfter.has(freeA[nextA].path)) nextA += 1
        if (nextA === freeA.length) break
        record(b, freeA[nextA], beforeAltPool, afterAltPool, true)
      }
    }
  }

  return { candidates, usedBefore, usedAfter, beforeGroups, afterGroups }
}

/** Extract distinct numbers and proper-noun-like capitalized tokens to tell apart instances of one form. */
function extractEntities(normalizedNfkc) {
  const entities = new Set()
  for (const rawLine of normalizedNfkc.split(LINE_BREAK)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    const tokens = readWords(trimmed).values
    if (tokens.length === 0) continue
    const isHeading = trimmed.startsWith('#')
    const colonIdx = !isHeading ? tokens.indexOf(':') : -1
    const isKeyValue = colonIdx > 0 && colonIdx <= 6
    const lastToken = tokens[tokens.length - 1]
    const endsSentence = SENTENCE_END.has(lastToken)
    let isTitleLine = false
    if (!isHeading && !isKeyValue && !endsSentence) {
      let wordCount = 0
      let significantCount = 0
      let allCap = true
      let hasDigit = false
      for (const token of tokens) {
        if (HAS_DIGIT.test(token)) {
          hasDigit = true
          break
        }
        if (!HAS_WORD.test(token)) continue
        wordCount += 1
        if (SMALL_TITLE_WORDS.has(token.toLowerCase())) continue
        significantCount += 1
        if (!IS_TITLE_WORD.test(token)) {
          allCap = false
          break
        }
      }
      isTitleLine = !hasDigit && allCap && wordCount >= 3 && significantCount >= 2
    }
    let atStart = true
    for (let k = 0; k < tokens.length; k += 1) {
      const token = tokens[k]
      if (HAS_DIGIT.test(token)) {
        entities.add(token.toLowerCase())
        atStart = false
        continue
      }
      if (!HAS_WORD.test(token)) {
        if (SENTENCE_END.has(token) || (atStart && LIST_MARK.has(token))) atStart = true
        else if (token === ':') atStart = false
        continue
      }
      if (
        !isHeading &&
        !isTitleLine &&
        !atStart &&
        !(isKeyValue && k < colonIdx) &&
        IS_TITLE_WORD.test(token) &&
        token !== token.toUpperCase()
      ) {
        const lower = token.toLowerCase()
        if (!SMALL_TITLE_WORDS.has(lower)) entities.add(lower)
      }
      atStart = false
    }
  }
  return entities
}

function isDifferentForm(a, b) {
  if (a.entities.size < MIN_ENTITIES_FOR_FORM || b.entities.size < MIN_ENTITIES_FOR_FORM) return false
  const [small, large] = a.entities.size <= b.entities.size ? [a.entities, b.entities] : [b.entities, a.entities]
  let common = 0
  for (const item of small) if (large.has(item)) common += 1
  const union = small.size + large.size - common
  return common / union < MIN_ENTITY_OVERLAP
}

function partConflictsWithSourceForm(part, source) {
  if (part.entities.size < MIN_ENTITIES_FOR_FORM || source.entities.size < MIN_ENTITIES_FOR_FORM) return false
  let common = 0
  for (const item of part.entities) if (source.entities.has(item)) common += 1
  return common / part.entities.size < MIN_ENTITY_OVERLAP
}

function hashWordIds(wordIds) {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < wordIds.length; i += 1) {
    const v = wordIds[i]
    h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (v + i + 1), 0x85ebca6b) >>> 0
  }
  return `${wordIds.length}:${h1.toString(16)}:${h2.toString(16)}`
}

function sameWordIds(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
  return true
}

function packCounts(map) {
  const ids = Int32Array.from(map.keys()).sort((x, y) => x - y)
  const counts = new Int32Array(ids.length)
  for (let i = 0; i < ids.length; i += 1) counts[i] = map.get(ids[i])
  return { ids, counts }
}

function indexDocuments(beforeDocs, afterDocs) {
  const wordMap = new Map()
  const shingleMap = new Map()
  const dfBefore = []
  const dfAfter = []
  const wordBucketsBefore = new Map()
  const wordBucketsAfter = new Map()

  const wordIdOf = (word) => {
    let id = wordMap.get(word)
    if (id === undefined) {
      id = wordMap.size
      wordMap.set(word, id)
    }
    return id
  }
  const shingleIdOf = (key) => {
    let id = shingleMap.get(key)
    if (id === undefined) {
      id = shingleMap.size
      shingleMap.set(key, id)
      dfBefore.push(0)
      dfAfter.push(0)
    }
    return id
  }

  const processSide = (docs, df, buckets) =>
    docs.map((doc, idx) => {
      if (doc.text === null) {
        return {
          idx,
          doc,
          wordIds: new Int32Array(0),
          wordHash: null,
          wordBag: null,
          shingleIds: new Int32Array(0),
          shingleCounts: new Int32Array(0),
          totalRaw: 0,
          totalWeight: 0,
          entities: new Set(),
        }
      }
      const nfkc = doc.text.normalize('NFKC')
      const lower = nfkc.toLowerCase()
      const rawWords = readWords(lower).values.filter((w) => HAS_WORD.test(w))
      const wordIds = new Int32Array(rawWords.length)
      for (let i = 0; i < rawWords.length; i += 1) wordIds[i] = wordIdOf(rawWords[i])
      const wordHash = wordIds.length > 0 ? hashWordIds(wordIds) : null
      let wordBag = null
      if (wordIds.length > 0 && wordIds.length <= SHORT_WORD_LIMIT + 6) {
        const bag = new Map()
        for (let i = 0; i < wordIds.length; i += 1) bag.set(wordIds[i], (bag.get(wordIds[i]) ?? 0) + 1)
        wordBag = packCounts(bag)
      }
      let shingleIds = new Int32Array(0)
      let shingleCounts = new Int32Array(0)
      let totalRaw = 0
      if (wordIds.length >= SHINGLE_SIZE) {
        const counts = new Map()
        const limit = wordIds.length - SHINGLE_SIZE + 1
        for (let i = 0; i < limit; i += 1) {
          const id = shingleIdOf(`${wordIds[i]},${wordIds[i + 1]},${wordIds[i + 2]},${wordIds[i + 3]}`)
          counts.set(id, (counts.get(id) ?? 0) + 1)
        }
        const packed = packCounts(counts)
        shingleIds = packed.ids
        shingleCounts = packed.counts
        totalRaw = limit
        for (let i = 0; i < shingleIds.length; i += 1) df[shingleIds[i]] += 1
      }
      const entry = {
        idx,
        doc,
        wordIds,
        wordHash,
        wordBag,
        shingleIds,
        shingleCounts,
        totalRaw,
        totalWeight: 0,
        entities: extractEntities(nfkc),
      }
      if (wordHash !== null) {
        const list = buckets.get(wordHash)
        if (list) list.push(entry)
        else buckets.set(wordHash, [entry])
      }
      return entry
    })

  const before = processSide(beforeDocs, dfBefore, wordBucketsBefore)
  const after = processSide(afterDocs, dfAfter, wordBucketsAfter)

  // Symmetric shingle weight: 1 / max(dfBefore, dfAfter), so template text occurring in many files weighs little.
  const weights = new Float64Array(dfBefore.length)
  for (let id = 0; id < weights.length; id += 1) {
    weights[id] = 1 / Math.max(dfBefore[id], dfAfter[id])
  }
  for (const list of [before, after]) {
    for (const entry of list) {
      let sum = 0
      for (let i = 0; i < entry.shingleIds.length; i += 1) {
        sum += entry.shingleCounts[i] * weights[entry.shingleIds[i]]
      }
      entry.totalWeight = sum
    }
  }

  return { before, after, weights, wordBucketsBefore, wordBucketsAfter }
}

function commonWeighted(a, b, weights) {
  let raw = 0
  let weight = 0
  const aIds = a.shingleIds
  const bIds = b.shingleIds
  const aCounts = a.shingleCounts
  const bCounts = b.shingleCounts
  for (let i = 0, j = 0; i < aIds.length && j < bIds.length;) {
    const diff = aIds[i] - bIds[j]
    if (diff === 0) {
      const c = aCounts[i] < bCounts[j] ? aCounts[i] : bCounts[j]
      raw += c
      weight += c * weights[aIds[i]]
      i += 1
      j += 1
    } else if (diff < 0) {
      i += 1
    } else {
      j += 1
    }
  }
  return { raw, weight }
}

function commonWordCount(aBag, bBag) {
  let common = 0
  for (let i = 0, j = 0; i < aBag.ids.length && j < bBag.ids.length;) {
    const diff = aBag.ids[i] - bBag.ids[j]
    if (diff === 0) {
      common += aBag.counts[i] < bBag.counts[j] ? aBag.counts[i] : bBag.counts[j]
      i += 1
      j += 1
    } else if (diff < 0) {
      i += 1
    } else {
      j += 1
    }
  }
  return common
}

function buildShingleIndex(targets) {
  const index = new Map()
  for (const entry of targets) {
    for (let i = 0; i < entry.shingleIds.length; i += 1) {
      const id = entry.shingleIds[i]
      let posting = index.get(id)
      if (!posting) {
        posting = []
        index.set(id, posting)
      }
      posting.push(entry)
    }
  }
  return index
}

/** Rarest-first weighted prefix filter returning every target with commonWeight(query, target) >= minCommon. */
function prefixCandidates(query, index, weights, minCommon, budget) {
  const ids = query.shingleIds
  const counts = query.shingleCounts
  const order = Array.from({ length: ids.length }, (_, i) => i)
  const spread = new Int32Array(ids.length)
  for (let i = 0; i < ids.length; i += 1) {
    const posting = index.get(ids[i])
    spread[i] = posting ? posting.length : 0
  }
  order.sort((x, y) => spread[x] - spread[y])

  let left = query.totalWeight - minCommon + 1e-9
  const seen = new Set()
  for (let k = 0; k < order.length; k += 1) {
    if (left <= 0) break
    const i = order[k]
    left -= counts[i] * weights[ids[i]]
    const len = spread[i]
    budget.steps -= 1 + len
    if (budget.steps < 0) return null
    if (len === 0) continue
    const posting = index.get(ids[i])
    for (let p = 0; p < len; p += 1) seen.add(posting[p])
  }
  return seen
}

function exactTextDuplicates(entry, buckets) {
  if (entry.wordHash === null) return []
  const list = buckets.get(entry.wordHash)
  if (!list || list.length <= 1) return []
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    const other = list[i]
    if (other.idx !== entry.idx && sameWordIds(other.wordIds, entry.wordIds)) {
      out.push(other)
      if (out.length > MAX_ALTERNATIVES) break
    }
  }
  return out
}

function otherContentCopies(entry, contentGroups) {
  const list = contentGroups.get(entry.doc.content)
  if (!list || list.length <= 1) return []
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].path !== entry.doc.path) {
      out.push(list[i])
      if (out.length > MAX_ALTERNATIVES) break
    }
  }
  return out
}

function pushRival(map, idx, other, score, budget) {
  budget.pairs -= 1
  if (budget.pairs < 0) return false
  let list = map.get(idx)
  if (!list) map.set(idx, (list = []))
  list.push([other, score])
  return true
}

/** Find splits (before source -> 2..maxParts after parts) or merges (swapped). */
function findGrouped({ sources, freeParts, partnerOfSource, partnerOfPart, weights, maxParts, kind, budget }) {
  if (sources.length === 0) return { candidates: [], bySource: new Map() }
  const sourceIndex = buildShingleIndex(sources)
  // For each source, gather all candidate parts with >= 60% of the part's weighted shingles coming from it.
  const optionsBySource = new Map()
  const addOption = (source, part, overlap) => {
    const partShare = overlap.weight / part.totalWeight
    if (partShare < MIN_PART_FROM_SOURCE - 1e-9) return true
    if (overlap.raw < MIN_PART_SHINGLES) return true
    if (overlap.weight / source.totalWeight < MIN_PART_OF_SOURCE - 1e-9) return true
    if (partConflictsWithSourceForm(part, source)) return true
    budget.pairs -= 1
    if (budget.pairs < 0) return false
    let list = optionsBySource.get(source.idx)
    if (!list) {
      list = []
      optionsBySource.set(source.idx, list)
    }
    list.push({ part, overlap, partShare, sourceShare: overlap.weight / source.totalWeight })
    return true
  }

  // Same-path partner of each eligible source can also be a part (e.g. guide.md -> guide.md + guide-2.md).
  for (const source of sources) {
    const ownPart = partnerOfSource(source)
    if (!ownPart || ownPart.totalRaw < MIN_PART_SHINGLES || ownPart.totalWeight <= 0) continue
    budget.steps -= source.shingleIds.length + ownPart.shingleIds.length
    if (budget.steps < 0) return null
    if (!addOption(source, ownPart, commonWeighted(ownPart, source, weights))) return null
  }

  for (const part of freeParts) {
    if (part.totalRaw < MIN_PART_SHINGLES || part.totalWeight <= 0) continue
    if (partnerOfPart(part) !== null) continue
    const minCommon = MIN_PART_FROM_SOURCE * part.totalWeight
    const hits = prefixCandidates(part, sourceIndex, weights, minCommon, budget)
    if (hits === null) return null
    for (const source of hits) {
      if (source.totalWeight < minCommon - 1e-9) continue
      if (MIN_PART_OF_SOURCE * source.totalWeight > part.totalWeight + 1e-9) continue
      budget.steps -= part.shingleIds.length + source.shingleIds.length
      if (budget.steps < 0) return null
      if (!addOption(source, part, commonWeighted(part, source, weights))) return null
    }
  }

  const candidates = []
  const bySource = new Map()
  for (const source of sources) {
    const options = optionsBySource.get(source.idx)
    if (!options || options.length < 2) continue
    options.sort(
      (x, y) =>
        (Math.abs(y.sourceShare - x.sourceShare) > 1e-12 ? y.sourceShare - x.sourceShare : 0) ||
        (Math.abs(y.partShare - x.partShare) > 1e-12 ? y.partShare - x.partShare : 0) ||
        compareCodeUnits(x.part.doc.path, y.part.doc.path),
    )
    const remaining = new Map()
    for (let i = 0; i < source.shingleIds.length; i += 1) {
      remaining.set(source.shingleIds[i], source.shingleCounts[i])
    }
    const chosen = []
    let coveredWeight = 0
    for (const option of options) {
      if (chosen.length >= maxParts) break
      const { part } = option
      let gainRaw = 0
      let gainWeight = 0
      const consumed = []
      for (let i = 0; i < part.shingleIds.length; i += 1) {
        const id = part.shingleIds[i]
        const left = remaining.get(id)
        if (!left) continue
        const take = part.shingleCounts[i] < left ? part.shingleCounts[i] : left
        gainRaw += take
        gainWeight += take * weights[id]
        consumed.push([id, take])
      }
      if (gainRaw < MIN_PART_SHINGLES) continue
      if (gainWeight / source.totalWeight < MIN_PART_OF_SOURCE - 1e-9) continue
      for (const [id, take] of consumed) remaining.set(id, remaining.get(id) - take)
      coveredWeight += gainWeight
      chosen.push({ ...option, gainRaw, gainWeight })
    }
    if (chosen.length < 2) continue
    const coverage = coveredWeight / source.totalWeight
    if (coverage < MIN_SPLIT_COVERAGE - 1e-9) continue
    const bestAlone = options[0].sourceShare
    if (coverage - bestAlone < MIN_SPLIT_GAIN - 1e-9) continue
    let partsWeight = 0
    for (const item of chosen) partsWeight += item.part.totalWeight
    const similarity = clampScore((2 * coveredWeight) / (source.totalWeight + partsWeight))
    const chosenIds = new Set(chosen.map((c) => c.part.idx))
    // Unused candidate parts that nearly duplicate a chosen part (or were dropped only at maxParts) make the group ambiguous.
    const rivalParts = []
    for (const option of options) {
      if (chosenIds.has(option.part.idx)) continue
      let competes = false
      for (const c of chosen) {
        budget.steps -= option.part.shingleIds.length + c.part.shingleIds.length
        if (budget.steps < 0) return null
        const overlap = commonWeighted(option.part, c.part, weights)
        const dice = (2 * overlap.weight) / (option.part.totalWeight + c.part.totalWeight)
        if (dice >= MIN_PART_FROM_SOURCE - 1e-9) {
          competes = true
          break
        }
      }
      if (!competes && chosen.length >= maxParts) {
        const minChosen = chosen.reduce((low, c) => Math.min(low, c.sourceShare), 1)
        if (option.sourceShare >= minChosen - 0.1) competes = true
      }
      if (competes) {
        rivalParts.push(option.part)
        if (rivalParts.length > MAX_ALTERNATIVES) break
      }
    }
    const entry = {
      kind,
      source,
      chosen,
      similarity,
      rivalParts,
      before: kind === 'split' ? [source] : chosen.map((c) => c.part).sort((a, b) => compareCodeUnits(a.doc.path, b.doc.path)),
      after: kind === 'split' ? chosen.map((c) => c.part).sort((a, b) => compareCodeUnits(a.doc.path, b.doc.path)) : [source],
    }
    candidates.push(entry)
    bySource.set(source.idx, entry)
  }

  return { candidates, bySource }
}

/** Find 1-to-1 shingle candidates and rival maps among free files with >= 12 words. */
function findShingleRenames(allFreeBefore, allFreeAfter, openBefore, openAfter, weights, budget) {
  const isLong = (e) => e.wordIds.length >= SHORT_WORD_LIMIT && e.totalWeight > 0
  const openLongBefore = openBefore.filter(isLong)
  const openLongAfter = openAfter.filter(isLong)
  const rivalsBefore = new Map()
  const rivalsAfter = new Map()
  const candidates = []
  if (openLongBefore.length === 0 || openLongAfter.length === 0) {
    return { candidates, rivalsBefore, rivalsAfter }
  }
  const openBeforeSet = new Set(openLongBefore.map((e) => e.idx))
  const openAfterSet = new Set(openLongAfter.map((e) => e.idx))
  const allLongAfter = allFreeAfter.filter(isLong)
  const closedLongBefore = allFreeBefore.filter((e) => isLong(e) && !openBeforeSet.has(e.idx))
  const ratio = MIN_RIVAL_SEARCH / (2 - MIN_RIVAL_SEARCH)

  const scorePair = (a, b) => {
    const denom = a.totalWeight + b.totalWeight
    if (2 * Math.min(a.totalWeight, b.totalWeight) < MIN_RIVAL_SEARCH * denom - 1e-9) return 0
    budget.steps -= a.shingleIds.length + b.shingleIds.length + Math.min(a.entities.size, b.entities.size) + 1
    if (budget.steps < 0) return -1
    const overlap = commonWeighted(a, b, weights)
    const score = clampScore((2 * overlap.weight) / denom)
    if (score < MIN_RIVAL_SEARCH - 1e-9 || isDifferentForm(a, b)) return 0
    return score
  }

  // Pass 1: query open before files against all free after files (including step-1 rivals).
  const afterIndex = buildShingleIndex(allLongAfter)
  for (const a of openLongBefore) {
    const minCommon = ratio * a.totalWeight
    const hits = prefixCandidates(a, afterIndex, weights, minCommon, budget)
    if (hits === null) return null
    for (const b of hits) {
      if (b.totalWeight < minCommon - 1e-9) continue
      const score = scorePair(a, b)
      if (score < 0) return null
      if (score === 0) continue
      if (!pushRival(rivalsBefore, a.idx, b, score, budget)) return null
      if (openAfterSet.has(b.idx)) {
        if (!pushRival(rivalsAfter, b.idx, a, score, budget)) return null
        if (score >= MIN_RENAME_SIMILARITY - 1e-9) {
          budget.pairs -= 1
          if (budget.pairs < 0) return null
          candidates.push({
            kind: oneToOneKind(a.doc.path, b.doc.path),
            before: [a],
            after: [b],
            similarity: score,
            short: false,
          })
        }
      }
    }
  }

  // Pass 2: query open after files against step-1-paired before files for rival detection only.
  if (closedLongBefore.length > 0) {
    const closedIndex = buildShingleIndex(closedLongBefore)
    for (const b of openLongAfter) {
      const minCommon = ratio * b.totalWeight
      const hits = prefixCandidates(b, closedIndex, weights, minCommon, budget)
      if (hits === null) return null
      for (const a of hits) {
        if (a.totalWeight < minCommon - 1e-9) continue
        const score = scorePair(a, b)
        if (score < 0) return null
        if (score === 0) continue
        if (!pushRival(rivalsAfter, b.idx, a, score, budget)) return null
      }
    }
  }

  return { candidates, rivalsBefore, rivalsAfter }
}

function buildWordIndex(targets) {
  const index = new Map()
  for (const entry of targets) {
    for (let i = 0; i < entry.wordBag.ids.length; i += 1) {
      const id = entry.wordBag.ids[i]
      let posting = index.get(id)
      if (!posting) index.set(id, (posting = []))
      posting.push(entry)
    }
  }
  return index
}

function wordPrefixCandidates(query, index, minCommon, budget) {
  const ids = query.wordBag.ids
  const counts = query.wordBag.counts
  const order = Array.from({ length: ids.length }, (_, i) => i).sort(
    (x, y) => (index.get(ids[x])?.length ?? 0) - (index.get(ids[y])?.length ?? 0),
  )
  let left = query.wordIds.length - minCommon + 1
  const hits = new Set()
  for (let k = 0; k < order.length; k += 1) {
    if (left <= 0) break
    const i = order[k]
    left -= counts[i]
    const posting = index.get(ids[i])
    const len = posting ? posting.length : 0
    budget.steps -= 1 + len
    if (budget.steps < 0) return null
    if (!posting) continue
    for (let p = 0; p < len; p += 1) hits.add(posting[p])
  }
  return hits
}

/** Find 1-to-1 candidates for short files (< 12 words, >= 1 word). */
function findShortRenames(allFreeBefore, allFreeAfter, openBefore, openAfter, budget) {
  const openShortBefore = openBefore.filter((e) => e.wordBag !== null)
  const openShortAfter = openAfter.filter((e) => e.wordBag !== null)
  const rivalsBefore = new Map()
  const rivalsAfter = new Map()
  const candidates = []
  if (
    openShortBefore.length === 0 ||
    openShortAfter.length === 0 ||
    (openShortBefore.every((e) => e.wordIds.length >= SHORT_WORD_LIMIT) &&
      openShortAfter.every((e) => e.wordIds.length >= SHORT_WORD_LIMIT))
  ) {
    return { candidates, rivalsBefore, rivalsAfter }
  }
  const openBeforeSet = new Set(openShortBefore.map((e) => e.idx))
  const openAfterSet = new Set(openShortAfter.map((e) => e.idx))
  const allShortAfter = allFreeAfter.filter((e) => e.wordBag !== null)
  const closedShortBefore = allFreeBefore.filter((e) => e.wordBag !== null && !openBeforeSet.has(e.idx))
  const minRival = MIN_SHORT_WORD_SHARE - 0.1
  const ratio = minRival / (2 - minRival)
  const stemsBefore = new Map()
  const stemsAfter = new Map()
  const stemInfoFor = (cache, entry) => {
    let info = cache.get(entry.idx)
    if (info === undefined) {
      const normalized = stemOf(splitPath(entry.doc.path).name)
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
      const bigrams = new Map()
      const units = [...` ${normalized} `]
      for (let i = 1; i < units.length; i += 1) {
        const pair = units[i - 1] + units[i]
        bigrams.set(pair, (bigrams.get(pair) ?? 0) + 1)
      }
      info = { normalized, bigrams, total: units.length - 1 }
      cache.set(entry.idx, info)
    }
    return info
  }
  const stemSimilarEnough = (aInfo, bInfo) => {
    if (aInfo.normalized === bInfo.normalized) return true
    const total = aInfo.total + bInfo.total
    if (2 * Math.min(aInfo.total, bInfo.total) < MIN_SHORT_NAME_SIMILARITY * total - 1e-9) return false
    const [small, large] = aInfo.bigrams.size <= bInfo.bigrams.size ? [aInfo.bigrams, bInfo.bigrams] : [bInfo.bigrams, aInfo.bigrams]
    let shared = 0
    for (const [pair, count] of small) {
      const other = large.get(pair)
      if (other !== undefined) shared += count < other ? count : other
    }
    return Math.min(0.999, Math.round((2000 * shared) / total) / 1000) >= MIN_SHORT_NAME_SIMILARITY
  }

  const scorePair = (a, b) => {
    const aLen = a.wordIds.length
    const bLen = b.wordIds.length
    if (aLen >= SHORT_WORD_LIMIT && bLen >= SHORT_WORD_LIMIT) return 0
    if (2 * Math.min(aLen, bLen) < minRival * (aLen + bLen) - 1e-9) return 0
    budget.steps -= a.wordBag.ids.length + b.wordBag.ids.length + 4
    if (budget.steps < 0) return -1
    const score = clampScore((2 * commonWordCount(a.wordBag, b.wordBag)) / (aLen + bLen))
    if (score < minRival - 1e-9) return 0
    budget.steps -= 1 + Math.min(a.entities.size, b.entities.size)
    if (budget.steps < 0) return -1
    if (isDifferentForm(a, b)) return 0
    const stemA = stemInfoFor(stemsBefore, a)
    const stemB = stemInfoFor(stemsAfter, b)
    budget.steps -= 4 + stemA.total + stemB.total
    if (budget.steps < 0) return -1
    if (!stemSimilarEnough(stemA, stemB)) return 0
    return score
  }

  // Pass 1: query open before short files against all free after short files.
  const afterIndex = buildWordIndex(allShortAfter)
  for (const a of openShortBefore) {
    const minCommon = Math.ceil(ratio * a.wordIds.length - 1e-9)
    const hits = wordPrefixCandidates(a, afterIndex, minCommon, budget)
    if (hits === null) return null
    for (const b of hits) {
      const score = scorePair(a, b)
      if (score < 0) return null
      if (score === 0) continue
      if (!pushRival(rivalsBefore, a.idx, b, score, budget)) return null
      if (openAfterSet.has(b.idx)) {
        if (!pushRival(rivalsAfter, b.idx, a, score, budget)) return null
        if (score >= MIN_SHORT_WORD_SHARE - 1e-9) {
          budget.pairs -= 1
          if (budget.pairs < 0) return null
          candidates.push({
            kind: oneToOneKind(a.doc.path, b.doc.path),
            before: [a],
            after: [b],
            similarity: score,
            short: true,
          })
        }
      }
    }
  }

  // Pass 2: query open after short files against step-1-paired before short files for rival detection only.
  if (closedShortBefore.length > 0) {
    const closedIndex = buildWordIndex(closedShortBefore)
    for (const b of openShortAfter) {
      const minCommon = Math.ceil(ratio * b.wordIds.length - 1e-9)
      const hits = wordPrefixCandidates(b, closedIndex, minCommon, budget)
      if (hits === null) return null
      for (const a of hits) {
        const score = scorePair(a, b)
        if (score < 0) return null
        if (score === 0) continue
        if (!pushRival(rivalsAfter, b.idx, a, score, budget)) return null
      }
    }
  }

  return { candidates, rivalsBefore, rivalsAfter }
}

/**
 * Propose renames, moves, splits and merges between two snapshots of a bundle.
 * Pass all documents of both sides: equal paths are treated as the same file and are never
 * proposed as renames, though they may be the source of a split or the target of a merge.
 */
export function proposeBundleReorganization(before, after, options) {
  const left = parseSide(before)
  const right = parseSide(after)
  const { maxParts } = parseOptions(options)
  const complete = left.complete && right.complete

  const beforeByPath = new Map(left.documents.map((d) => [d.path, d]))
  const afterByPath = new Map(right.documents.map((d) => [d.path, d]))

  const step1 = matchEqualContent(left.documents, right.documents, beforeByPath, afterByPath, complete)
  const candidates = [...step1.candidates]
  const usedBefore = new Set(step1.usedBefore)
  const usedAfter = new Set(step1.usedAfter)

  const finish = () => {
    candidates.sort(
      (a, b) => compareCodeUnits(a.before[0], b.before[0]) || compareCodeUnits(a.after[0], b.after[0]),
    )
    const unmatchedBefore = left.documents
      .filter((d) => !afterByPath.has(d.path) && !usedBefore.has(d.path))
      .map((d) => d.path)
    const unmatchedAfter = right.documents
      .filter((d) => !beforeByPath.has(d.path) && !usedAfter.has(d.path))
      .map((d) => d.path)
    return { complete, candidates, unmatched: { before: unmatchedBefore, after: unmatchedAfter } }
  }

  let totalChars = 0
  for (const doc of left.documents) if (doc.text !== null) totalChars += doc.text.length
  for (const doc of right.documents) if (doc.text !== null) totalChars += doc.text.length
  if (totalChars > MAX_CHARS) return finish()

  const indexed = indexDocuments(left.documents, right.documents)
  const indexedBeforeByPath = new Map(indexed.before.map((e) => [e.doc.path, e]))
  const indexedAfterByPath = new Map(indexed.after.map((e) => [e.doc.path, e]))

  const allFreeBefore = indexed.before.filter((e) => !afterByPath.has(e.doc.path))
  const allFreeAfter = indexed.after.filter((e) => !beforeByPath.has(e.doc.path))
  const openBefore = allFreeBefore.filter((e) => !usedBefore.has(e.doc.path))
  const openAfter = allFreeAfter.filter((e) => !usedAfter.has(e.doc.path))

  const splitSources = indexed.before.filter((e) => {
    if (usedBefore.has(e.doc.path) || e.totalRaw < MIN_PART_SHINGLES * 2 || e.totalWeight <= 0) return false
    const partner = indexedAfterByPath.get(e.doc.path)
    if (!partner) return true
    return partner.doc.text !== null && partner.doc.text !== e.doc.text
  })
  const mergeTargets = indexed.after.filter((e) => {
    if (usedAfter.has(e.doc.path) || e.totalRaw < MIN_PART_SHINGLES * 2 || e.totalWeight <= 0) return false
    const partner = indexedBeforeByPath.get(e.doc.path)
    if (!partner) return true
    return partner.doc.text !== null && partner.doc.text !== e.doc.text
  })

  const budget = { steps: MAX_STEPS, pairs: MAX_STORED_PAIRS }
  const splits = findGrouped({
    sources: splitSources,
    freeParts: openAfter,
    partnerOfSource: (s) => indexedAfterByPath.get(s.doc.path) ?? null,
    partnerOfPart: (p) => indexedBeforeByPath.get(p.doc.path) ?? null,
    weights: indexed.weights,
    maxParts,
    kind: 'split',
    budget,
  })
  if (splits === null) return finish()

  const merges = findGrouped({
    sources: mergeTargets,
    freeParts: openBefore,
    partnerOfSource: (t) => indexedBeforeByPath.get(t.doc.path) ?? null,
    partnerOfPart: (p) => indexedAfterByPath.get(p.doc.path) ?? null,
    weights: indexed.weights,
    maxParts,
    kind: 'merged',
    budget,
  })
  if (merges === null) return finish()

  const renames = findShingleRenames(allFreeBefore, allFreeAfter, openBefore, openAfter, indexed.weights, budget)
  if (renames === null) return finish()

  const shorts = findShortRenames(allFreeBefore, allFreeAfter, openBefore, openAfter, budget)
  if (shorts === null) return finish()

  // Index splits and merges by part to detect competing sources/targets for ambiguity.
  const splitsByPart = new Map()
  for (const s of splits.candidates) {
    for (const c of s.chosen) {
      let list = splitsByPart.get(c.part.idx)
      if (!list) splitsByPart.set(c.part.idx, (list = []))
      list.push(s)
    }
  }
  const mergesByPart = new Map()
  for (const m of merges.candidates) {
    for (const c of m.chosen) {
      let list = mergesByPart.get(c.part.idx)
      if (!list) mergesByPart.set(c.part.idx, (list = []))
      list.push(m)
    }
  }

  const pool = [...splits.candidates, ...merges.candidates, ...renames.candidates, ...shorts.candidates]
  pool.sort(
    (a, b) =>
      (Math.abs(b.similarity - a.similarity) > 1e-12 ? b.similarity - a.similarity : 0) ||
      a.before.length + a.after.length - (b.before.length + b.after.length) ||
      compareCodeUnits(a.before[0].doc.path, b.before[0].doc.path) ||
      compareCodeUnits(a.after[0].doc.path, b.after[0].doc.path) ||
      compareCodeUnits(a.kind, b.kind),
  )

  for (const item of pool) {
    if (item.before.some((e) => usedBefore.has(e.doc.path)) || item.after.some((e) => usedAfter.has(e.doc.path))) {
      continue
    }
    const altBefore = []
    const altAfter = []
    if (item.kind === 'split' || item.kind === 'merged') {
      const isSplit = item.kind === 'split'
      const src = item.source
      const srcBuckets = isSplit ? indexed.wordBucketsBefore : indexed.wordBucketsAfter
      const srcGroups = isSplit ? step1.beforeGroups : step1.afterGroups
      const partBuckets = isSplit ? indexed.wordBucketsAfter : indexed.wordBucketsBefore
      const partGroups = isSplit ? step1.afterGroups : step1.beforeGroups
      const srcAlts = isSplit ? altBefore : altAfter
      const partAlts = isSplit ? altAfter : altBefore
      const groupedByPart = isSplit ? splitsByPart : mergesByPart
      const renameRivalsForPart = isSplit ? renames.rivalsAfter : renames.rivalsBefore
      const chosenPartPaths = new Set(item.chosen.map((c) => c.part.doc.path))

      for (const dup of exactTextDuplicates(src, srcBuckets)) srcAlts.push(dup.doc.path)
      for (const dup of otherContentCopies(src, srcGroups)) srcAlts.push(dup.path)
      for (const c of item.chosen) {
        for (const other of groupedByPart.get(c.part.idx) ?? []) {
          if (other.source.idx !== src.idx && isRival(other.similarity, item.similarity)) {
            srcAlts.push(other.source.doc.path)
          }
        }
        for (const [other, score] of renameRivalsForPart.get(c.part.idx) ?? []) {
          if (other.idx !== src.idx && score >= MIN_RENAME_SIMILARITY - 1e-9 && isRival(score, item.similarity)) {
            srcAlts.push(other.doc.path)
          }
        }
        for (const dup of exactTextDuplicates(c.part, partBuckets)) {
          if (!chosenPartPaths.has(dup.doc.path)) partAlts.push(dup.doc.path)
        }
        for (const dup of otherContentCopies(c.part, partGroups)) {
          if (!chosenPartPaths.has(dup.path)) partAlts.push(dup.path)
        }
      }
      for (const rival of item.rivalParts) partAlts.push(rival.doc.path)
    } else {
      const [a] = item.before
      const [b] = item.after
      const rBefore = item.short ? shorts.rivalsBefore : renames.rivalsBefore
      const rAfter = item.short ? shorts.rivalsAfter : renames.rivalsAfter
      const floor = item.short ? MIN_SHORT_WORD_SHARE : MIN_RENAME_SIMILARITY
      const fitsAsRival = (score) =>
        score >= floor - 1e-9 ? isRival(score, item.similarity) : score > item.similarity - 0.1
      for (const [other, score] of rBefore.get(a.idx) ?? []) {
        if (other.idx !== b.idx && fitsAsRival(score)) altAfter.push(other.doc.path)
      }
      for (const [other, score] of rAfter.get(b.idx) ?? []) {
        if (other.idx !== a.idx && fitsAsRival(score)) altBefore.push(other.doc.path)
      }
      // On the 11/12-word boundary, a short candidate can also compete with a shingle-indexed file.
      if (item.short && a.wordIds.length >= SHORT_WORD_LIMIT) {
        for (const [other, score] of renames.rivalsBefore.get(a.idx) ?? []) {
          if (other.idx !== b.idx && score >= MIN_RENAME_SIMILARITY - 1e-9 && isRival(score, item.similarity)) {
            altAfter.push(other.doc.path)
          }
        }
      }
      if (item.short && b.wordIds.length >= SHORT_WORD_LIMIT) {
        for (const [other, score] of renames.rivalsAfter.get(b.idx) ?? []) {
          if (other.idx !== a.idx && score >= MIN_RENAME_SIMILARITY - 1e-9 && isRival(score, item.similarity)) {
            altBefore.push(other.doc.path)
          }
        }
      }
      for (const dup of exactTextDuplicates(a, indexed.wordBucketsBefore)) altBefore.push(dup.doc.path)
      for (const dup of otherContentCopies(a, step1.beforeGroups)) altBefore.push(dup.path)
      for (const dup of exactTextDuplicates(b, indexed.wordBucketsAfter)) altAfter.push(dup.doc.path)
      for (const dup of otherContentCopies(b, step1.afterGroups)) altAfter.push(dup.path)
    }

    const ambiguity =
      altBefore.length > 0 || altAfter.length > 0
        ? buildAmbiguity('similarAlternative', altBefore, altAfter)
        : !complete
          ? buildAmbiguity('incompleteListing', [], [])
          : null

    for (const e of item.before) usedBefore.add(e.doc.path)
    for (const e of item.after) usedAfter.add(e.doc.path)

    const isGrouped = item.kind === 'split' || item.kind === 'merged'
    candidates.push(
      finalizeCandidate(complete, {
        kind: item.kind,
        beforeDocs: item.before.map((e) => e.doc),
        afterDocs: item.after.map((e) => e.doc),
        contentChanged: isGrouped ? true : !sameWordIds(item.before[0].wordIds, item.after[0].wordIds),
        similarity: item.similarity,
        parts: isGrouped ? item.chosen.map((c) => ({ path: c.part.doc.path, share: c.partShare })) : [],
        ambiguity,
      }),
    )
  }

  return finish()
}

function isSortedUniquePaths(list) {
  if (!Array.isArray(list) || list.length === 0) return false
  for (let i = 0; i < list.length; i += 1) {
    if (!isNonEmptyString(list[i])) return false
    if (i > 0 && compareCodeUnits(list[i - 1], list[i]) >= 0) return false
  }
  return true
}

function isIntactCandidate(proposal, candidate) {
  if (!isRecordObject(candidate)) return false
  const {
    candidateId, kind, before, after, contentChanged, similarity, parts,
    ambiguous, ambiguity, inferred, requiresConfirmation, status,
  } = candidate
  if (typeof candidateId !== 'string' || !VALID_KINDS.has(kind)) return false
  if (!isSortedUniquePaths(before) || !isSortedUniquePaths(after)) return false
  if (kind === 'split') {
    if (before.length !== 1 || after.length < 2) return false
  } else if (kind === 'merged') {
    if (before.length < 2 || after.length !== 1) return false
  } else if (before.length !== 1 || after.length !== 1 || before[0] === after[0] || oneToOneKind(before[0], after[0]) !== kind) {
    return false
  }
  if (typeof contentChanged !== 'boolean') return false
  if (typeof similarity !== 'number' || !Number.isFinite(similarity) || similarity < 0 || similarity > 1) return false
  if (!Array.isArray(parts)) return false
  const expectedPartPaths = kind === 'split' ? after : kind === 'merged' ? before : []
  if (parts.length !== expectedPartPaths.length) return false
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    if (!isRecordObject(part) || part.path !== expectedPartPaths[i]) return false
    if (typeof part.share !== 'number' || !Number.isFinite(part.share) || part.share < 0 || part.share > 1) return false
  }
  if (typeof ambiguous !== 'boolean') return false
  if (!proposal.complete && !ambiguous) return false
  if (ambiguous) {
    if (!isRecordObject(ambiguity) || !Object.hasOwn(EXPLANATIONS, ambiguity.reason)) return false
    if (ambiguity.explanation !== EXPLANATIONS[ambiguity.reason]) return false
    if (!isRecordObject(ambiguity.alternatives)) return false
    for (const side of ['before', 'after']) {
      const list = ambiguity.alternatives[side]
      if (!Array.isArray(list) || !list.every(isNonEmptyString)) return false
    }
  } else if (ambiguity !== null) {
    return false
  }
  if (inferred !== true || requiresConfirmation !== true || status !== 'proposed') return false

  let parsed
  try {
    parsed = JSON.parse(candidateId)
  } catch {
    return false
  }
  if (!Array.isArray(parsed) || parsed.length !== 15 || parsed[0] !== CANDIDATE_ID_TAG) return false
  const beforeKeys = parsed[4]
  const afterKeys = parsed[6]
  if (
    !Array.isArray(beforeKeys) ||
    beforeKeys.length !== before.length ||
    !beforeKeys.every(isNonEmptyString) ||
    !Array.isArray(afterKeys) ||
    afterKeys.length !== after.length ||
    !afterKeys.every(isNonEmptyString)
  ) {
    return false
  }
  return candidateId === makeCandidateId(proposal.complete, candidate, beforeKeys, afterKeys)
}

/**
 * Apply a person's decisions to a reorganization proposal. Undecided candidates stay unresolved.
 * Each path on each side can be accepted into at most one candidate.
 */
export function adjudicateReorganization(proposal, decisions) {
  if (
    !isRecordObject(proposal) ||
    typeof proposal.complete !== 'boolean' ||
    !Array.isArray(proposal.candidates) ||
    !Array.isArray(decisions)
  ) {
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
      if (candidate.before.some((p) => usedBefore.has(p)) || candidate.after.some((p) => usedAfter.has(p))) {
        throw new Error('conflicting decisions')
      }
      for (const p of candidate.before) usedBefore.add(p)
      for (const p of candidate.after) usedAfter.add(p)
    }
    decided.set(candidateId, { decision, decidedBy })
  }

  const accepted = []
  const rejected = []
  const unresolved = []
  for (const candidate of proposal.candidates) {
    const { candidateId, before, after, ambiguous } = candidate
    const outcome = decided.get(candidateId)
    if (outcome) {
      const list = outcome.decision === 'accept' ? accepted : rejected
      list.push({ candidateId, before: [...before], after: [...after], ambiguous, decidedBy: outcome.decidedBy })
    } else {
      const ruledOut = before.some((p) => usedBefore.has(p)) || after.some((p) => usedAfter.has(p))
      unresolved.push({ candidateId, before: [...before], after: [...after], ambiguous, ruledOut })
    }
  }
  return { accepted, rejected, unresolved }
}
