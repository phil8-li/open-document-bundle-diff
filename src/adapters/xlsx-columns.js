// Fixed-size column sketches and in-order column alignment for XLSX sheets (opt-in `alignColumns`).
import { MAX_COL } from './xlsx-formula.js'
import { lisPairs } from './xlsx-align.js'

// Each column keeps the SAMPLE smallest hashes of three features, with exact counts. Wide sheets keep fewer.
const SAMPLE = 64
const SAMPLE_WIDE = 16
const WIDE_COLUMNS = 512
const FEATURES = 3

// A title is the first text of a column, if it is one of its first cells.
const TITLE_CELLS = 3

const MAX_COLUMN_PAIRS = 250_000
const MAX_HEADER = 1000

// Costs are counted in cells. Listing a whole column costs less than listing its cells one by one.
const GAP_SHARE = 0.6
const GAP_FIXED = 0.3
const SWAP_SHARE = 0.55
const MIN_SIMILARITY = 0.25
const SAME_COLUMN = 0.8
const MIN_MATCHED_SHARE = 0.5
const MIN_SHIFTED_CELLS = 2
const MARGIN_SHARE = 0.15
const MARGIN_FIXED = 0.5
const DRIFT = 1e-7

/** The start of a column title. Never cuts between the two halves of one character. */
export function cutHeader(text) {
  if (text.length <= MAX_HEADER) return text
  const last = text.charCodeAt(MAX_HEADER - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_HEADER - 1 : MAX_HEADER)
}

const mix = (a, b) => {
  let h = Math.imul(a ^ (b >>> 15) ^ (b << 7), 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 16) ^ b, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** Collects one sketch per filled column. Memory depends on the number of columns, never on the number of rows. */
export function createColumnSketch() {
  let sample = SAMPLE
  let stride = SAMPLE * 2 * FEATURES
  let cap = 16
  let size = 0
  let rows = 0
  let cells = 0
  let firstRow = 0
  const slots = new Uint16Array(MAX_COL + 1) // column -> slot + 1
  let info = new Uint32Array(cap * 9) // column, cells, top row, last row, 64-bit content, order, 64-bit first text
  let sizes = new Uint8Array(cap * FEATURES)
  let store = new Uint32Array(cap * stride) // per feature: hashes in order, then their counts
  const headers = []

  const resize = (nextCap, nextSample) => {
    const nextStride = nextSample * 2 * FEATURES
    const nextStore = new Uint32Array(nextCap * nextStride)
    const nextSizes = new Uint8Array(nextCap * FEATURES)
    for (let slot = 0; slot < size; slot += 1) {
      for (let f = 0; f < FEATURES; f += 1) {
        const from = slot * stride + f * 2 * sample
        const to = slot * nextStride + f * 2 * nextSample
        const n = Math.min(nextSample, sizes[slot * FEATURES + f])
        nextStore.set(store.subarray(from, from + n), to)
        nextStore.set(store.subarray(from + sample, from + sample + n), to + nextSample)
        nextSizes[slot * FEATURES + f] = n
      }
    }
    const nextInfo = new Uint32Array(nextCap * 9)
    nextInfo.set(info.subarray(0, size * 9))
    info = nextInfo
    sizes = nextSizes
    store = nextStore
    cap = nextCap
    sample = nextSample
    stride = nextStride
  }

  const count = (slot, feature, h) => {
    const base = slot * stride + feature * 2 * sample
    const at = slot * FEATURES + feature
    const n = sizes[at]
    if (n === sample && h > store[base + n - 1]) return
    let lo = 0
    let hi = n
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (store[base + mid] < h) lo = mid + 1
      else hi = mid
    }
    if (lo < n && store[base + lo] === h) {
      store[base + sample + lo] += 1
      return
    }
    const last = n === sample ? n - 1 : n
    for (let i = last; i > lo; i -= 1) {
      store[base + i] = store[base + i - 1]
      store[base + sample + i] = store[base + sample + i - 1]
    }
    store[base + lo] = h
    store[base + sample + lo] = 1
    if (n < sample) sizes[at] = n + 1
  }

  const isVaried = (slot) => {
    if (slot === -1) return true
    const kinds = sizes[slot * FEATURES]
    return kinds === sample || kinds * 4 > info[slot * 9 + 1] || info[slot * 9 + 1] < 8
  }

  return {
    /** Adds one row of `n` cells: columns, 64-bit content hashes, formula hashes (0 = none), values, shared-string indices, text marks. */
    addRow(rowNum, n, cols, hashA, hashB, formulas, values, strings, isText) {
      if (rows === 0) firstRow = rowNum
      rows += 1
      cells += n
      // The two smallest-hash cells of a row identify it, whichever columns come or go. Columns that keep repeating
      // a few values, such as yes/no, say little about the row and count only when nothing else is there.
      let row1 = 0xffffffff
      let row2 = 0xffffffff
      let distinct = false
      for (let i = 0; i < n; i += 1) {
        const varied = isVaried(slots[cols[i]] - 1)
        if (distinct && !varied) continue
        if (varied && !distinct) {
          distinct = true
          row1 = 0xffffffff
          row2 = 0xffffffff
        }
        const h1 = mix(hashA[i], hashB[i])
        const h2 = mix(h1, 0x5bd1e995)
        if (h1 < row1) row1 = h1
        if (h2 < row2) row2 = h2
      }
      for (let i = 0; i < n; i += 1) {
        const col = cols[i]
        let slot = slots[col] - 1
        if (slot === -1) {
          if (size === cap) resize(cap * 2, size >= WIDE_COLUMNS ? SAMPLE_WIDE : sample)
          slot = size
          size += 1
          slots[col] = slot + 1
          info[slot * 9] = col
          info[slot * 9 + 2] = rowNum
          const value = values[i]
          headers.push({ string: strings[i], text: value === null ? null : Buffer.from(cutHeader(String(value)), 'utf8').toString('utf8') })
        }
        const at = slot * 9
        if (info[at + 3] === rowNum) return false
        info[at + 1] += 1
        info[at + 3] = rowNum
        const h = mix(hashA[i], hashB[i])
        info[at + 4] = mix(mix(info[at + 4], rowNum), hashA[i])
        info[at + 5] = mix(mix(info[at + 5], hashB[i]), mix(rowNum, formulas[i]))
        info[at + 6] = mix(info[at + 6], h)
        if (isText[i] && info[at + 8] === 0 && info[at + 1] <= TITLE_CELLS) {
          info[at + 7] = hashA[i]
          info[at + 8] = hashB[i] | 1
        }
        count(slot, 0, h)
        count(slot, 1, mix(h, row1))
        count(slot, 2, mix(h, row2))
      }
      return true
    },
    finish() {
      const order = Array.from({ length: size }, (_, slot) => slot).sort((a, b) => info[a * 9] - info[b * 9])
      const titles = new Map()
      const field = (slot, i) => info[slot * 9 + i]
      const title = (slot) => (field(slot, 8) === 0 ? null : field(slot, 7) * 0x200000 + (field(slot, 8) >>> 11))
      for (const slot of order) titles.set(title(slot), (titles.get(title(slot)) ?? 0) + 1)
      return {
        rows, cells, firstRow, order, sizes, store, sample, stride,
        slotAt: (col) => (col > MAX_COL ? -1 : slots[col] - 1),
        column: (slot) => field(slot, 0),
        count: (slot) => field(slot, 1),
        topRow: (slot) => field(slot, 2),
        header: (slot) => headers[slot],
        title,
        uniqueTitle: (key) => titles.get(key) === 1,
        /** Equal numbers mean equal cells in the same order. */
        sequence: (slot) => field(slot, 6) * 0x200000 + (field(slot, 1) & 0x1fffff),
        /** Equal when both columns hold the same cells in the same rows. */
        equal: (a, b) => (a === -1 || b === -1 ? a === b : field(a, 1) === field(b, 1) && field(a, 4) === field(b, 4) && field(a, 5) === field(b, 5)),
        same: (slot, other, s) => field(slot, 1) === other.count(s) && field(slot, 4) === other.raw(s, 4) && field(slot, 5) === other.raw(s, 5),
        raw: field,
      }
    },
  }
}

/** Shared share (Dice) of one feature, over the hash range that both samples cover in full. */
function shared(before, b, after, a, feature) {
  const bBase = b * before.stride + feature * 2 * before.sample
  const aBase = a * after.stride + feature * 2 * after.sample
  const bn = before.sizes[b * FEATURES + feature]
  const an = after.sizes[a * FEATURES + feature]
  const bs = before.store
  const as = after.store
  let limit = 0xffffffff
  if (bn === before.sample) limit = bs[bBase + bn - 1]
  if (an === after.sample && as[aBase + an - 1] < limit) limit = as[aBase + an - 1]
  let i = 0
  let j = 0
  let common = 0
  let total = 0
  while (true) {
    const bh = i < bn ? bs[bBase + i] : Infinity
    const ah = j < an ? as[aBase + j] : Infinity
    if (bh > limit && ah > limit) break
    if (bh === ah) {
      const bc = bs[bBase + before.sample + i]
      const ac = as[aBase + after.sample + j]
      common += bc < ac ? bc : ac
      total += bc + ac
      i += 1
      j += 1
    } else if (bh < ah) {
      total += bs[bBase + before.sample + i]
      i += 1
    } else {
      total += as[aBase + after.sample + j]
      j += 1
    }
  }
  return total === 0 ? 0 : (2 * common) / total
}

/** Estimated share of equal cells of two columns, allowing for rows that only one side has. */
function similarity(before, b, after, a) {
  const least = before.rows < after.rows ? before.rows : after.rows
  const scale = (before.rows + after.rows) / (2 * least)
  const values = Math.min(1, shared(before, b, after, a, 0) * scale)
  let score = 0
  if (values > 0) {
    const inRow = Math.max(shared(before, b, after, a, 1), shared(before, b, after, a, 2))
    score = 0.3 * values + 0.7 * Math.min(1, inRow * scale)
  }
  const bt = before.title(b)
  const at = after.title(a)
  if (bt === null || at === null) return score
  if (bt === at) return 0.9 * score + 0.1
  // Look-alike columns: when either title now stands over another column, this is hardly the same one.
  const elsewhere = (before.uniqueTitle(bt) && after.uniqueTitle(bt)) || (before.uniqueTitle(at) && after.uniqueTitle(at))
  return elsewhere ? 0.45 * score : 0.9 * score
}

const sameTitle = (before, b, after, a) => {
  const title = before.title(b)
  return title !== null && title === after.title(a) && before.uniqueTitle(title) && after.uniqueTitle(title)
}

const gapCost = (cells) => GAP_SHARE * cells + GAP_FIXED

/** Cheapest in-order pairing of the filled columns `[b0, b1)` and `[a0, a1)`. Appends `[beforeCol, afterCol]`. */
function pairInOrder(before, after, b0, b1, a0, a1, out) {
  const p = b1 - b0
  const q = a1 - a0
  if (p === 0 || q === 0) return
  const width = q + 1
  const like = new Float32Array(p * q)
  const choice = new Uint8Array((p + 1) * width) // 0 = skip before, 1 = skip after, 2 = pair, 3 = two traded places
  let older = new Float64Array(width)
  let prev = new Float64Array(width)
  let cur = new Float64Array(width)
  const col = (side, i) => side.column(side.order[i])
  for (let j = 1; j <= q; j += 1) {
    prev[j] = prev[j - 1] + gapCost(after.count(after.order[a0 + j - 1]))
    choice[j] = 1
  }
  for (let i = 1; i <= p; i += 1) {
    const b = before.order[b0 + i - 1]
    const bCells = before.count(b)
    const bCol = before.column(b)
    cur[0] = prev[0] + gapCost(bCells)
    for (let j = 1; j <= q; j += 1) {
      const a = after.order[a0 + j - 1]
      const aCells = after.count(a)
      let best = prev[j] + gapCost(bCells)
      let pick = 0
      const skip = cur[j - 1] + gapCost(aCells)
      if (skip < best) {
        best = skip
        pick = 1
      }
      const s = similarity(before, b, after, a)
      like[(i - 1) * q + j - 1] = s
      if (s >= MIN_SIMILARITY || sameTitle(before, b, after, a)) {
        const pair = prev[j - 1] + (bCells > aCells ? bCells : aCells) * (1 - s) + Math.abs(bCol - after.column(a)) * DRIFT
        if (pair <= best) {
          best = pair
          pick = 2
        }
      }
      if (
        i > 1 && j > 1 &&
        like[(i - 1) * q + j - 2] >= SAME_COLUMN && like[(i - 2) * q + j - 1] >= SAME_COLUMN &&
        bCol - col(before, b0 + i - 2) === after.column(a) - col(after, a0 + j - 2)
      ) {
        const all = bCells + aCells + before.count(before.order[b0 + i - 2]) + after.count(after.order[a0 + j - 2])
        const swap = older[j - 2] + (all / 2) * SWAP_SHARE
        if (swap < best) {
          best = swap
          pick = 3
        }
      }
      cur[j] = best
      choice[i * width + j] = pick
    }
    const spare = older
    older = prev
    prev = cur
    cur = spare
  }
  const found = []
  let i = p
  let j = q
  while (i > 0 && j > 0) {
    const pick = choice[i * width + j]
    if (pick >= 2) {
      for (let k = 1; k < pick; k += 1) found.push([col(before, b0 + i - k), col(after, a0 + j - k)])
      i -= pick - 1
      j -= pick - 1
    } else if (pick === 0) i -= 1
    else j -= 1
  }
  for (let k = found.length - 1; k >= 0; k -= 1) out.push(found[k])
}

/** Splits very wide ranges at columns that are unique on both sides, by content and then by title. */
function pairColumns(before, after, b0, b1, a0, a1, step, out) {
  if ((b1 - b0) * (a1 - a0) <= MAX_COLUMN_PAIRS) {
    pairInOrder(before, after, b0, b1, a0, a1, out)
    return
  }
  if (step === 2) return
  const keyOf = (side, i) => (step === 0 ? side.sequence(side.order[i]) : side.title(side.order[i]))
  const unique = (side, from, to) => {
    const seen = new Map()
    for (let i = from; i < to; i += 1) {
      const key = keyOf(side, i)
      if (key !== null) seen.set(key, seen.has(key) ? -1 : i)
    }
    return seen
  }
  const bSeen = unique(before, b0, b1)
  const aSeen = unique(after, a0, a1)
  const bList = []
  const aList = []
  for (const [key, i] of bSeen) {
    const j = aSeen.get(key) ?? -1
    if (i !== -1 && j !== -1) bList.push([i, j])
  }
  bList.sort((x, y) => x[0] - y[0])
  for (const pair of bList) aList.push(pair[1])
  const anchors = lisPairs(bList.map((pair) => pair[0]), aList, bList.length)
  let b = b0
  let a = a0
  for (let k = 0; k < anchors.length; k += 2) {
    pairColumns(before, after, b, anchors[k], a, anchors[k + 1], step + 1, out)
    out.push([before.column(before.order[anchors[k]]), after.column(after.order[anchors[k + 1]])])
    b = anchors[k] + 1
    a = anchors[k + 1] + 1
  }
  pairColumns(before, after, b, b1, a, a1, step + 1, out)
}

const lastColumn = (side) => (side.order.length === 0 ? 0 : side.column(side.order[side.order.length - 1]))

/** A column beside the table counts as one when it has a title or fills a good part of the rows. */
const isTable = (side, slot) => side.count(slot) >= 2 && (side.topRow(slot) === side.firstRow || side.count(slot) * 4 >= side.rows)

/**
 * Turns column pairs into a full layout: runs of `pair`, `removed` and `inserted` columns from column 1 on.
 * Between two pairs, equally many columns keep their order, so only a difference in number shifts anything.
 */
function layout(before, after, pairs) {
  const runs = []
  let shifted = false
  let b = 1
  let a = 1
  const push = (kind, n, unsure) => {
    if (n === 0) return
    const last = runs[runs.length - 1]
    if (last && last.kind === kind && last.unsure === unsure) last.n += n
    else runs.push({ kind, b, a, n, unsure })
    if (kind !== 'inserted') b += n
    if (kind !== 'removed') a += n
  }
  const gap = (bEnd, aEnd) => {
    const p = bEnd - b
    const q = aEnd - a
    if (p === q) {
      push('pair', p, false)
      return
    }
    shifted = true
    const [side, from, n, need, kind] = q > p ? [after, a, q, q - p, 'inserted'] : [before, b, p, p - q, 'removed']
    // Filled columns first, from the right, then blank ones.
    const single = new Uint8Array(n)
    let left = need
    let filled = 0
    for (let k = n - 1; k >= 0; k -= 1) {
      if (side.slotAt(from + k) === -1) continue
      filled += 1
      if (left > 0) {
        single[k] = 1
        left -= 1
      }
    }
    for (let k = n - 1; k >= 0 && left > 0; k -= 1) {
      if (single[k] === 0) {
        single[k] = 1
        left -= 1
      }
    }
    for (let k = 0; k < n; k += 1) push(single[k] ? kind : 'pair', 1, single[k] === 1 && filled > need)
  }
  for (const [bCol, aCol] of pairs) {
    gap(bCol, aCol)
    push('pair', 1, false)
  }
  const bLast = lastColumn(before)
  const aLast = lastColumn(after)
  push('pair', Math.max(0, Math.min(bLast - b, aLast - a) + 1), false)
  while (a <= aLast) {
    const slot = after.slotAt(a)
    push(slot !== -1 && isTable(after, slot) ? 'inserted' : 'pair', 1, false)
  }
  while (b <= bLast) {
    const slot = before.slotAt(b)
    push(slot !== -1 && isTable(before, slot) ? 'removed' : 'pair', 1, false)
  }
  push('pair', Infinity, false)
  return { runs, shifted }
}

/** Estimates the cells a layout would list, and how much of what it pairs really fits. */
function weigh(before, after, runs) {
  let cost = 0
  let matched = 0
  let paired = 0
  let moved = 0
  let movedColumns = 0
  let movedSize = 0
  const end = Math.max(lastColumn(before), lastColumn(after))
  for (const run of runs) {
    for (let k = 0; k < run.n && (run.b + k <= end || run.a + k <= end); k += 1) {
      const b = run.kind === 'inserted' ? -1 : before.slotAt(run.b + k)
      const a = run.kind === 'removed' ? -1 : after.slotAt(run.a + k)
      const bCells = b === -1 ? 0 : before.count(b)
      const aCells = a === -1 ? 0 : after.count(a)
      if (run.kind !== 'pair') cost += gapCost(bCells + aCells)
      else if (b === -1 || a === -1) cost += bCells + aCells
      else {
        const s = similarity(before, b, after, a)
        const size = bCells > aCells ? bCells : aCells
        const fits = (sameTitle(before, b, after, a) ? Math.max(s, 0.6) : s) * size
        cost += size * (1 - s)
        matched += fits
        paired += size
        if (run.b !== run.a) {
          moved += s * (bCells < aCells ? bCells : aCells)
          movedColumns += 1
          movedSize += size
        }
      }
    }
  }
  return { cost, fits: paired > 0 && matched >= MIN_MATCHED_SHARE * paired, moved, movedCells: movedColumns === 0 ? 0 : movedSize / movedColumns }
}

/** One side of the column map: runs with their place on the shared axis and on the other side (0 = no partner). */
function makeAxis(runs, side) {
  const skip = side === 'before' ? 'inserted' : 'removed'
  const starts = []
  const shared = []
  const others = []
  let at = 1
  for (const run of runs) {
    if (run.kind !== skip) {
      starts.push(side === 'before' ? run.b : run.a)
      shared.push(at)
      others.push(run.kind === 'pair' ? (side === 'before' ? run.a : run.b) : 0)
    }
    at += run.n
  }
  return { starts, shared, others, spans: [] }
}

export function runOf(axis, col) {
  const { starts } = axis
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (starts[mid] <= col) lo = mid
    else hi = mid - 1
  }
  return lo
}
export const sharedColumn = (axis, run, col) => axis.shared[run] + col - axis.starts[run]
export const otherColumn = (axis, run, col) => (axis.others[run] === 0 ? 0 : axis.others[run] + col - axis.starts[run])

/** The first column from `col` on that has a partner. The last run always has one. */
function nextPaired(axis, col) {
  let run = runOf(axis, col)
  if (axis.others[run] !== 0) return col
  while (axis.others[run] === 0) run += 1
  return axis.starts[run]
}

/** The last column up to `col` that has a partner, or 0. */
function previousPaired(axis, col) {
  let run = runOf(axis, col)
  if (axis.others[run] !== 0) return col
  while (run >= 0 && axis.others[run] === 0) run -= 1
  return run < 0 ? 0 : axis.starts[run + 1] - 1
}

const partnerOf = (axis, col) => (col === 0 ? 0 : otherColumn(axis, runOf(axis, col), col))

const spanOf = (axis, col) => {
  const { spans } = axis
  let lo = 0
  let hi = spans.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (col < spans[mid].from) hi = mid - 1
    else if (col > spans[mid].to) lo = mid + 1
    else return spans[mid]
  }
  return null
}

/** The column a reference names on the shared axis. */
export function referenceColumn(axis, col) {
  return spanOf(axis, col)?.shared ?? sharedColumn(axis, runOf(axis, col), col)
}

/**
 * The ends of a range `from <= to` on the shared axis. An end without a partner moves inwards, like Excel. When no column
 * of the range has one, the ends stay where they are.
 */
export function referenceRange(axis, from, to) {
  const first = nextPaired(axis, from)
  const last = previousPaired(axis, to)
  return first <= last ? [referenceColumn(axis, first), referenceColumn(axis, last)] : [referenceColumn(axis, from), referenceColumn(axis, to)]
}

/** How many copies the later side has more than the earlier one. */
const spareOf = (span) => span.otherTo - span.otherFrom - (span.to - span.from)

/** True when copy `x` of equal columns can have become copy `y`: any copy that keeps the order fits. */
function matchesCopy(span, x, y) {
  const least = span.otherFrom + x - span.from
  const spare = spareOf(span)
  return y >= Math.max(span.otherFrom, least + Math.min(spare, 0)) && y <= Math.min(span.otherTo, least + Math.max(spare, 0))
}

/** True when a reference to column `x` before and `y` after can mean the same column. */
export function matchesColumn(map, x, y) {
  const span = spanOf(map.before, x)
  return (span !== null && matchesCopy(span, x, y)) || partnerOf(map.before, x) === y
}

/**
 * True when the range `x1 <= x2` before can have become `y1 <= y2` after. The ends are read together: columns that were
 * removed at either end leave the range, and a range that lost every column matches nothing.
 */
export function matchesRange(map, x1, x2, y1, y2) {
  const axis = map.before
  const first = nextPaired(axis, x1)
  const last = previousPaired(axis, x2)
  const start = partnerOf(axis, first)
  const end = Math.min(partnerOf(axis, last), MAX_COL) // a range up to the last column of a sheet stops there
  if (first <= last && start === y1 && end === y2) return true

  const left = spanOf(axis, x1)
  const right = spanOf(axis, x2)
  if (left !== null && left === right) {
    // All within equal columns: copies come and go in front of the range, inside it and behind it.
    const moved = y1 - left.otherFrom - (x1 - left.from)
    const grown = y2 - y1 - (x2 - x1)
    const spare = spareOf(left)
    if (y1 < left.otherFrom || y2 > left.otherTo) return false
    return spare >= 0 ? moved >= 0 && grown >= 0 && moved + grown <= spare && (x1 < x2 || grown === 0) : moved <= 0 && grown <= 0 && moved + grown >= spare
  }
  // Otherwise each end stands for itself. When every copy from there on may be a removed one, the range ends behind them.
  const startFits = (first <= last && start === y1) || (left !== null && (matchesCopy(left, x1, y1) ||
    (left.to - x1 < -spareOf(left) && partnerOf(axis, nextPaired(axis, left.to + 1)) === y1)))
  const endFits = (first <= last && end === y2) || (right !== null && (matchesCopy(right, x2, y2) ||
    (x2 - right.from < -spareOf(right) && right.from > 1 && partnerOf(axis, previousPaired(axis, right.from - 1)) === y2)))
  return startFits && endFits
}

/** Marks added or removed columns that equal a neighbour which stayed, so which copy it was is not known. */
function markEqualColumns(side, axis, last, entries, field) {
  let done = 0
  let stayed = false
  for (const entry of entries) {
    const col = entry[field]
    if (col === 0) continue
    if (col > done) {
      const slot = side.slotAt(col)
      let from = col
      while (from > 1 && side.equal(slot, side.slotAt(from - 1))) from -= 1
      done = col
      while (done < last && side.equal(slot, side.slotAt(done + 1))) done += 1
      stayed = nextPaired(axis, from) <= done
    }
    if (stayed) entry.ambiguous = true
  }
}

/**
 * Finds the stretches of the shared axis where every column on either side is a copy of one and the same column, with
 * at least one pair and one added or removed copy. Another column ends a stretch, also when it was removed or rewritten.
 * Stretches follow each other on the shared axis, so the spans of each side are in order and never overlap.
 */
function findSpans(before, after, runs, map) {
  const last = Math.max(lastColumn(before), lastColumn(after))
  const alike = (b, a) => (b === -1 || a === -1 ? b === a : similarity(before, b, after, a) >= SAME_COLUMN)
  let at = 1 // place on the shared axis
  let shared = 0
  let b0 = 0
  let bn = 0
  let a0 = 0
  let an = 0
  let pairs = 0
  let bSlot = -1
  let aSlot = -1
  const close = () => {
    if (pairs > 0 && bn + an > 2 * pairs) {
      map.before.spans.push({ from: b0, to: b0 + bn - 1, otherFrom: a0, otherTo: a0 + an - 1, shared })
      map.after.spans.push({ from: a0, to: a0 + an - 1, otherFrom: b0, otherTo: b0 + bn - 1, shared })
    }
    bn = an = pairs = 0
  }
  for (const run of runs) {
    for (let k = 0; k < run.n; k += 1, at += 1) {
      const b = run.kind === 'inserted' ? 0 : run.b + k
      const a = run.kind === 'removed' ? 0 : run.a + k
      if ((b === 0 || b > last) && (a === 0 || a > last)) break
      const bNew = before.slotAt(b)
      const aNew = after.slotAt(a)
      let fits = bn + an > 0 && (b === 0 || bn === 0 || before.equal(bSlot, bNew)) && (a === 0 || an === 0 || after.equal(aSlot, aNew))
      // The first column of the other side has to be a copy as well.
      if (fits && ((b !== 0 && bn === 0) || (a !== 0 && an === 0))) fits = alike(bn === 0 ? bNew : bSlot, an === 0 ? aNew : aSlot)
      if (!fits) {
        close()
        shared = at
        if (b !== 0 && a !== 0 && !alike(bNew, aNew)) continue
      }
      if (b !== 0) {
        if (bn === 0) {
          b0 = b
          bSlot = bNew
        }
        bn += 1
      }
      if (a !== 0) {
        if (an === 0) {
          a0 = a
          aSlot = aNew
        }
        an += 1
      }
      if (b !== 0 && a !== 0) pairs += 1
    }
  }
  close()
}

/** Aligns the columns of a sheet pair. Returns `null` when no column was added or removed. */
export function alignColumns(before, after) {
  const p = before.order.length
  const q = after.order.length
  if (p === 0 || q === 0) return null
  if (p === q && before.order.every((slot, i) => before.column(slot) === after.column(after.order[i]) && before.same(slot, after, after.order[i]))) return null

  const pairs = []
  pairColumns(before, after, 0, p, 0, q, 0, pairs)
  const still = layout(before, after, [])
  const stillWeight = weigh(before, after, still.runs)
  let chosen = still
  let fits = stillWeight.fits
  const moved = layout(before, after, pairs)
  if (moved.shifted) {
    const weight = weigh(before, after, moved.runs)
    const margin = Math.max(MARGIN_FIXED, MARGIN_SHARE * weight.movedCells)
    if (weight.fits && weight.moved >= MIN_SHIFTED_CELLS && weight.cost + margin <= stillWeight.cost) {
      chosen = moved
      fits = true
    }
  }
  if (!fits) return null

  const entries = []
  for (const run of chosen.runs) {
    if (run.kind === 'pair') continue
    const side = run.kind === 'inserted' ? after : before
    const start = run.kind === 'inserted' ? run.a : run.b
    for (let k = 0; k < run.n; k += 1) {
      const slot = side.slotAt(start + k)
      entries.push({
        kind: run.kind,
        before: run.kind === 'removed' ? start + k : 0,
        after: run.kind === 'inserted' ? start + k : 0,
        slot,
        header: slot === -1 ? { string: -1, text: null } : side.header(slot),
        cells: slot === -1 ? 0 : side.count(slot),
        ambiguous: run.unsure,
      })
    }
  }
  if (entries.length === 0) return null

  const map = { before: makeAxis(chosen.runs, 'before'), after: makeAxis(chosen.runs, 'after'), entries }
  markEqualColumns(after, map.after, lastColumn(after), entries, 'after')
  markEqualColumns(before, map.before, lastColumn(before), entries, 'before')
  findSpans(before, after, chosen.runs, map)

  // The same column removed in one place and added in another has moved. Neither entry stands for new content.
  const gone = entries.filter((e) => e.before !== 0 && e.cells > 0)
  const come = entries.filter((e) => e.after !== 0 && e.cells > 0)
  if (gone.length * come.length <= MAX_COLUMN_PAIRS) {
    for (const x of gone) {
      for (const y of come) {
        if (similarity(before, x.slot, after, y.slot) >= SAME_COLUMN) {
          x.ambiguous = true
          y.ambiguous = true
        }
      }
    }
  }
  return map
}
