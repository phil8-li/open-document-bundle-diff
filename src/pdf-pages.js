import { pairEditedPages } from './edited-pages.js'
import { isNonEmptyString, isPlainObject, isRecordObject } from './validation.js'

// Above this many candidate matches, pages that occur once are placed first, and repeated pages only between them.
const MAX_MATCH_PAIRS = 2_000_000

function parsePage(page, seen) {
  if (!isRecordObject(page)) throw new Error('invalid page')
  const { index, content, rotation = 0, width = null, height = null, text = null, extractor = null } = page
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('invalid page')
  if (content !== null && !isNonEmptyString(content)) throw new Error('invalid page')
  if (!Number.isSafeInteger(rotation) || rotation % 90 !== 0) throw new Error('invalid page')
  for (const size of [width, height]) {
    if (size !== null && !(Number.isFinite(size) && size > 0)) throw new Error('invalid page')
  }
  if (text !== null && typeof text !== 'string') throw new Error('invalid page')
  if (extractor !== null && !isNonEmptyString(extractor)) throw new Error('invalid page')
  if (seen.has(index)) throw new Error('duplicate page index')
  seen.add(index)
  return { index, content, rotation: ((rotation % 360) + 360) % 360, width, height, text, extractor }
}

function parsePageSet(set) {
  if (!isRecordObject(set)) throw new Error('invalid page set')
  const { document, version, complete, pages } = set
  if (
    !isNonEmptyString(document) ||
    !isNonEmptyString(version) ||
    typeof complete !== 'boolean' ||
    !Array.isArray(pages)
  ) {
    throw new Error('invalid page set')
  }
  const seen = new Set()
  const parsed = pages.map((page) => parsePage(page, seen)).sort((a, b) => a.index - b.index)
  // A complete set has every page from 0 to N-1.
  if (complete && parsed.some((page, i) => page.index !== i)) throw new Error('invalid page set')
  const readable = parsed.filter((page) => page.content !== null)
  return {
    document,
    version,
    readable,
    unreadable: parsed.filter((page) => page.content === null).map((page) => page.index),
    // Only a listing with every page readable can prove that a page is absent.
    complete: complete && readable.length === parsed.length,
    pageCount: complete ? parsed.length : null,
  }
}

function positionsByKey(keys) {
  const map = new Map()
  keys.forEach((key, position) => {
    const list = map.get(key)
    if (list) list.push(position)
    else map.set(key, [position])
  })
  return map
}

// Longest common subsequence (Hunt-Szymanski). `options[i]` lists the after positions that before position i may take.
function longestInOrder(options) {
  const tails = []
  options.forEach((candidates, i) => {
    // Descending order keeps one before page from extending its own match.
    for (let c = candidates.length - 1; c >= 0; c -= 1) {
      const j = candidates[c]
      let low = 0
      let high = tails.length
      while (low < high) {
        const middle = (low + high) >> 1
        if (tails[middle].j < j) low = middle + 1
        else high = middle
      }
      if (tails[low]?.j !== j) tails[low] = { i, j, previous: tails[low - 1] ?? null }
    }
  })
  const pairs = []
  for (let node = tails.at(-1) ?? null; node; node = node.previous) pairs.push([node.i, node.j])
  return pairs.reverse()
}

const oneAt = (list, at) => (at < list.length ? [list[at]] : [])

// Equal keys that keep their order on both sides, as [before, after] positions.
function keysInOrder(before, after) {
  const places = positionsByKey(after)
  const options = before.map((key) => places.get(key) ?? [])
  const count = (lists) => lists.reduce((sum, list) => sum + list.length, 0)
  if (count(options) <= MAX_MATCH_PAIRS) return longestInOrder(options)

  // Too many copies for a full search. Pages that occur once on each side fix the order first.
  const copies = positionsByKey(before)
  const anchors = longestInOrder(options.map((list, i) => (list.length === 1 && copies.get(before[i]).length === 1 ? list : [])))
  const pairs = [...anchors]
  const gaps = []
  let [i, j] = [0, 0]
  for (const [nextI, nextJ] of [...anchors, [before.length, after.length]]) {
    let [endI, endJ] = [nextI, nextJ]
    for (; i < endI && j < endJ && before[i] === after[j]; i += 1, j += 1) pairs.push([i, j])
    for (; i < endI && j < endJ && before[endI - 1] === after[endJ - 1]; endI -= 1, endJ -= 1) pairs.push([endI - 1, endJ - 1])
    const [startI, startJ] = [i, j]
    const inside = positionsByKey(after.slice(startJ, endJ))
    const lists = before.slice(startI, endI).map((key) => inside.get(key) ?? [])
    if (count(lists) > 0) gaps.push({ startI, startJ, lists, size: count(lists), keys: before.slice(startI, endI) })
    i = nextI + 1
    j = nextJ + 1
  }
  // Small gaps are searched in full. In one that is too large, the first copy goes to the first copy, and so on.
  let allowance = MAX_MATCH_PAIRS
  for (const { startI, startJ, lists, size, keys } of gaps.sort((x, y) => x.size - y.size)) {
    allowance -= size
    const seen = new Map()
    const nth = (key) => seen.set(key, (seen.get(key) ?? -1) + 1).get(key)
    const found = longestInOrder(allowance >= 0 ? lists : lists.map((list, at) => oneAt(list, nth(keys[at]))))
    for (const [x, y] of found) pairs.push([startI + x, startJ + y])
  }
  return pairs.sort((x, y) => x[0] - y[0])
}

function comparePair(left, right, ambiguous, out) {
  const at = { beforeIndex: left.index, afterIndex: right.index }
  if (left.rotation !== right.rotation) {
    out.layoutChanges.push({
      kind: 'rotated', ...at, ambiguous, beforeRotation: left.rotation, afterRotation: right.rotation,
    })
  }
  const measured = [left.width, left.height, right.width, right.height].every((size) => size !== null)
  if (measured && (left.width !== right.width || left.height !== right.height)) {
    out.layoutChanges.push({
      kind: 'resized', ...at, ambiguous,
      beforeSize: { width: left.width, height: left.height },
      afterSize: { width: right.width, height: right.height },
    })
  }
  if (left.text !== right.text) {
    const kind = left.text === null ? 'textRecovered' : right.text === null ? 'textLost' : 'textChanged'
    out.extractionChanges.push({
      kind, ...at, ambiguous, beforeExtractor: left.extractor, afterExtractor: right.extractor,
    })
  } else if (left.extractor !== right.extractor) {
    out.extractionChanges.push({
      kind: 'extractorChanged', ...at, ambiguous,
      beforeExtractor: left.extractor, afterExtractor: right.extractor,
    })
  }
}

function parseOptions(options = {}) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  const { matchEdited, matchMovedEdited = false, ...rest } = options
  if (
    Object.keys(rest).length > 0 ||
    typeof matchMovedEdited !== 'boolean' ||
    (matchEdited !== undefined && typeof matchEdited !== 'boolean') ||
    (matchMovedEdited && matchEdited === false)
  ) {
    throw new Error('invalid options')
  }
  return { matchEdited: matchMovedEdited || matchEdited === true, matchMovedEdited }
}

/**
 * Compare two versions of one PDF page by page. A page is matched by its content key, so
 * inserting a page does not make every later page look changed, and new OCR text for an
 * unchanged page is reported as an extraction change only. With `matchEdited`, pages that no key
 * matches are also paired by their words.
 */
export function comparePdfPages(before, after, options) {
  const { matchEdited, matchMovedEdited } = parseOptions(options)
  const left = parsePageSet(before)
  const right = parsePageSet(after)
  if (left.document !== right.document || left.version === right.version) {
    throw new Error('incompatible manifests')
  }

  const a = left.readable
  const b = right.readable
  const aByContent = positionsByKey(a.map((page) => page.content))
  const bByContent = positionsByKey(b.map((page) => page.content))
  const complete = left.complete && right.complete
  const repeated = (content) =>
    (aByContent.get(content)?.length ?? 0) > 1 || (bByContent.get(content)?.length ?? 0) > 1
  // Unread pages may hold more copies, so an identity is certain only when both sides are complete.
  const isAmbiguous = (content) => !complete || repeated(content)

  const inOrder = keysInOrder(a.map((page) => page.content), b.map((page) => page.content))
  const matched = new Map(inOrder)
  const usedAfter = new Set(inOrder.map(([, j]) => j))
  const movedFrom = new Set()
  for (const [content, positions] of aByContent) {
    const free = (bByContent.get(content) ?? []).filter((j) => !usedAfter.has(j))
    let next = 0
    for (const i of positions) {
      if (matched.has(i) || next === free.length) continue
      const j = free[next]
      next += 1
      matched.set(i, j)
      usedAfter.add(j)
      movedFrom.add(i)
    }
  }

  const out = { layoutChanges: [], contentChanges: [], extractionChanges: [] }
  const alignment = []
  for (const [i, j] of [...matched].sort((x, y) => x[0] - y[0])) {
    const ambiguous = isAmbiguous(a[i].content)
    alignment.push({ beforeIndex: a[i].index, afterIndex: b[j].index, ambiguous })
    if (movedFrom.has(i)) {
      out.layoutChanges.push({ kind: 'moved', beforeIndex: a[i].index, afterIndex: b[j].index, ambiguous })
    }
    comparePair(a[i], b[j], ambiguous, out)
  }

  const edited = matchEdited
    ? pairEditedPages({ before: a, after: b, beforeCount: left.pageCount, afterCount: right.pageCount, matched, inOrder, complete, keysInOrder, matchMovedEdited })
    : { pairs: [], hasWords: () => false, hasCopy: () => false, fitsElsewhere: () => false }
  const anchors = [...inOrder.map(([i, j]) => ({ i, j })), ...edited.pairs.filter((pair) => !pair.moved)].sort((x, y) => x.i - y.i)
  // Pages that were paired by their words out of page order. They are in no gap.
  const movedPairs = new Map(edited.pairs.filter((pair) => pair.moved).map((pair) => [pair.i, pair]))
  const movedTo = new Set([...movedPairs.values()].map(({ j }) => j))
  const addTextPair = ({ i, j, ambiguous, similarity, numberingOnly, moved }) => out.contentChanges.push({
    kind: 'replaced', beforeIndex: a[i].index, afterIndex: b[j].index, ambiguous, basis: 'similarText', similarity, numberingOnly,
    ...(matchMovedEdited ? { moved } : {}),
  })

  // Walk the gaps between pages that kept their order. Equal-sized gaps pair up as replacements.
  let i = 0
  let j = 0
  let unsureStart = false
  for (const anchor of [...anchors, { i: a.length, j: b.length }]) {
    const removed = []
    const inserted = []
    const moved = []
    for (; i < anchor.i; i += 1) {
      if (movedPairs.has(i)) moved.push(movedPairs.get(i))
      else if (!matched.has(i)) removed.push(i)
    }
    for (; j < anchor.j; j += 1) if (!usedAfter.has(j) && !movedTo.has(j)) inserted.push(j)
    i = anchor.i + 1
    j = anchor.j + 1
    const unsure = unsureStart || Boolean(anchor.ambiguous)
    unsureStart = Boolean(anchor.ambiguous)
    const strays = removed.some((at) => edited.fitsElsewhere('before', at)) || inserted.some((at) => edited.fitsElsewhere('after', at))

    const replaceable =
      complete &&
      removed.length === inserted.length &&
      !strays &&
      [...removed.map((at) => a[at]), ...inserted.map((at) => b[at])].every((page) => !(aByContent.has(page.content) && bByContent.has(page.content)))
    if (replaceable) {
      removed.forEach((at, n) => {
        out.contentChanges.push({
          kind: 'replaced', beforeIndex: a[at].index, afterIndex: b[inserted[n]].index,
          // Both pages have words, and too few in common to be paired by them.
          ambiguous: unsure || (edited.hasWords('before', at) && edited.hasWords('after', inserted[n])),
          basis: 'samePosition',
        })
      })
    } else {
      for (const at of removed) {
        out.contentChanges.push({
          kind: right.complete ? 'removed' : 'unknownAfter',
          beforeIndex: a[at].index, afterIndex: null,
          // An identical copy survived, so which copy was removed cannot be known. Or a page with its words stands elsewhere.
          ambiguous: bByContent.has(a[at].content) || edited.hasCopy('before', at) || edited.fitsElsewhere('before', at),
        })
      }
      for (const at of inserted) {
        out.contentChanges.push({
          kind: left.complete ? 'inserted' : 'unknownBefore',
          beforeIndex: null, afterIndex: b[at].index,
          ambiguous: aByContent.has(b[at].content) || edited.hasCopy('after', at) || edited.fitsElsewhere('after', at),
        })
      }
    }
    moved.forEach(addTextPair)
    if (anchor.similarity !== undefined) addTextPair(anchor)
  }

  return {
    document: left.document,
    fromVersion: left.version,
    toVersion: right.version,
    complete,
    beforePageCount: left.pageCount,
    afterPageCount: right.pageCount,
    unreadablePages: { before: left.unreadable, after: right.unreadable },
    ...out,
    alignment,
  }
}
