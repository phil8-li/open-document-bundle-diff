// Low-memory row alignment and in-gap dynamic-programming row pairing for XLSX sheets.

export const FLAG_FORMULA = 1
export const FLAG_SMALL = 2
export const FLAG_ONE_CELL = 4

export const MAX_GAP_PAIRS = 4_000_000
export const MAX_GAP_CELLS = 250_000

const MYERS_MAX_D = 1000
const MYERS_MAX_STEPS = 20_000_000
const ANCHOR_MAX_STEPS = 20_000_000
const MAX_SPARSE_SPAN_ROWS = 16_384
const MAX_TABLE_CAP = 1 << 22
const SCORE_EPS = 1e-12

const nextPow2 = (n) => {
  let cap = 16
  while (cap < n && cap < MAX_TABLE_CAP) cap <<= 1
  return cap
}

export const getBit = (bits, i) => ((bits[i >>> 5] >>> (i & 31)) & 1) !== 0
const setBit = (bits, i) => {
  bits[i >>> 5] |= 1 << (i & 31)
}

export const releaseArray = (view) => {
  if (view && view.buffer && view.buffer.resizable && view.buffer.byteLength > 0) view.buffer.resize(0)
}

/** Interns 128-bit whole-row hashes across `before` and `after` into 1-based integer IDs. */
function internWhole(bWhole, bCount, aWhole, aCount) {
  const total = bCount + aCount
  const maxIds = total + 1
  const maxSide = bCount > aCount ? bCount : aCount
  let cap = nextPow2(Math.max(16, maxSide * 2))
  let mask = cap - 1
  let table = new Int32Array(new ArrayBuffer(cap * 4, { maxByteLength: Math.max(cap, MAX_TABLE_CAP * 2) * 4 }))
  const bIds = new Int32Array(new ArrayBuffer(bCount * 4, { maxByteLength: Math.max(4, bCount * 4) }))
  const aIds = new Int32Array(new ArrayBuffer(aCount * 4, { maxByteLength: Math.max(4, aCount * 4) }))
  let repCap = Math.max(16, Math.min(maxIds, Math.max(bCount, aCount) + Math.ceil(total * 0.1) + 16))
  const repBuf = new ArrayBuffer(repCap * 4, { maxByteLength: Math.max(64, maxIds * 4) })
  const bFreqBuf = new ArrayBuffer(repCap, { maxByteLength: Math.max(16, maxIds) })
  const aFreqBuf = new ArrayBuffer(repCap, { maxByteLength: Math.max(16, maxIds) })
  const rep = new Int32Array(repBuf)
  const bFreq = new Uint8Array(bFreqBuf)
  const aFreq = new Uint8Array(aFreqBuf)
  let numIds = 0

  const hashOf = (arr, off) => (Math.imul(arr[off], 0x9e3779b1) ^ Math.imul(arr[off + 1], 0x85ebca77) ^ Math.imul(arr[off + 2], 0xc2b2ae3d) ^ arr[off + 3]) >>> 0
  const equals = (arr, off, id) => {
    const r = rep[id]
    const other = r >= 0 ? bWhole : aWhole
    const oOff = (r >= 0 ? r : ~r) * 4
    return arr[off] === other[oOff] && arr[off + 1] === other[oOff + 1] && arr[off + 2] === other[oOff + 2] && arr[off + 3] === other[oOff + 3]
  }
  const growRep = () => {
    repCap = Math.min(maxIds, Math.max(repCap + 16, Math.ceil(repCap * 1.5)))
    repBuf.resize(repCap * 4)
    bFreqBuf.resize(repCap)
    aFreqBuf.resize(repCap)
  }
  const growTable = () => {
    const next = cap * 2
    const nTable = new Int32Array(new ArrayBuffer(next * 4, { maxByteLength: next * 4 }))
    const nMask = next - 1
    for (let id = 1; id <= numIds; id += 1) {
      const r = rep[id]
      const arr = r >= 0 ? bWhole : aWhole
      let slot = hashOf(arr, (r >= 0 ? r : ~r) * 4) & nMask
      while (nTable[slot] !== 0) slot = (slot + 1) & nMask
      nTable[slot] = id
    }
    releaseArray(table)
    table = nTable
    cap = next
    mask = nMask
  }

  for (let i = 0; i < bCount; i += 1) {
    const off = i * 4
    let slot = hashOf(bWhole, off) & mask
    let id = 0
    while ((id = table[slot]) !== 0) {
      if (equals(bWhole, off, id)) break
      slot = (slot + 1) & mask
    }
    if (id === 0) {
      if (numIds * 4 >= cap * 3) {
        growTable()
        slot = hashOf(bWhole, off) & mask
        while (table[slot] !== 0) slot = (slot + 1) & mask
      }
      numIds += 1
      if (numIds >= repCap) growRep()
      id = numIds
      rep[id] = i
      table[slot] = id
    }
    bIds[i] = id
    if (bFreq[id] < 2) bFreq[id] += 1
  }

  for (let j = 0; j < aCount; j += 1) {
    const off = j * 4
    let slot = hashOf(aWhole, off) & mask
    let id = 0
    while ((id = table[slot]) !== 0) {
      if (equals(aWhole, off, id)) break
      slot = (slot + 1) & mask
    }
    if (id === 0) {
      if (numIds * 4 >= cap * 3) {
        growTable()
        slot = hashOf(aWhole, off) & mask
        while (table[slot] !== 0) slot = (slot + 1) & mask
      }
      numIds += 1
      if (numIds >= repCap) growRep()
      id = numIds
      rep[id] = ~j
      table[slot] = id
    }
    aIds[j] = id
    if (aFreq[id] < 2) aFreq[id] += 1
  }

  releaseArray(table)
  releaseArray(rep)
  return { bIds, aIds, bFreq, aFreq, numIds }
}

/** Longest strictly increasing subsequence of `aj` for `(bi, aj)` pairs already sorted by `bi`. */
export function lisPairs(bList, aList, count) {
  if (count <= 1) return count === 1 ? [bList[0], aList[0]] : []
  const tails = new Int32Array(count)
  const tailIdx = new Int32Array(count)
  const prev = new Int32Array(count)
  let length = 0
  for (let i = 0; i < count; i += 1) {
    const val = aList[i]
    let lo = 0
    let hi = length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (tails[mid] < val) lo = mid + 1
      else hi = mid
    }
    tails[lo] = val
    tailIdx[lo] = i
    prev[i] = lo > 0 ? tailIdx[lo - 1] : -1
    if (lo === length) length += 1
  }
  const out = new Int32Array(length * 2)
  let cur = tailIdx[length - 1]
  for (let k = length - 1; k >= 0; k -= 1) {
    out[k * 2] = bList[cur]
    out[k * 2 + 1] = aList[cur]
    cur = prev[cur]
  }
  return out
}

/** Finds LIS of rows whose stride-word hash (1 = Int32 ID, 2 = 64-bit Uint32 pair) is unique on both sides of the slice. */
function uniqueSliceAnchors(bArr, aArr, stride, b0, b1, a0, a1, bFlags, aFlags, skipFlag) {
  const n = b1 - b0
  const m = a1 - a0
  if (n === 0 || m === 0) return []
  const cap = nextPow2(Math.max(16, n * 2))
  const mask = cap - 1
  const keys = new Int32Array(cap)
  const state = new Int32Array(cap)

  const hash = (arr, idx) => {
    if (stride === 1) return Math.imul(arr[idx], 0x9e3779b1) >>> 0
    const off = idx * 2
    return (Math.imul(arr[off], 0x9e3779b1) ^ Math.imul(arr[off + 1], 0x85ebca77)) >>> 0
  }
  const eq = (arr, idx, bi) => {
    if (stride === 1) return arr[idx] === bArr[bi]
    const off = idx * 2
    const bOff = bi * 2
    return arr[off] === bArr[bOff] && arr[off + 1] === bArr[bOff + 1]
  }

  for (let bi = b0; bi < b1; bi += 1) {
    if (skipFlag && (bFlags[bi] & skipFlag)) continue
    let slot = hash(bArr, bi) & mask
    let cur = 0
    while ((cur = keys[slot]) !== 0) {
      if (eq(bArr, bi, cur - 1)) {
        state[slot] = -1
        break
      }
      slot = (slot + 1) & mask
    }
    if (cur === 0) keys[slot] = bi + 1
  }

  let hits = 0
  for (let aj = a0; aj < a1; aj += 1) {
    if (skipFlag && (aFlags[aj] & skipFlag)) continue
    let slot = hash(aArr, aj) & mask
    let cur = 0
    while ((cur = keys[slot]) !== 0) {
      if (eq(aArr, aj, cur - 1)) {
        if (state[slot] === 0) {
          state[slot] = aj + 1
          hits += 1
        } else if (state[slot] > 0) {
          state[slot] = -1
          hits -= 1
        }
        break
      }
      slot = (slot + 1) & mask
    }
  }
  if (hits === 0) return []

  const bList = new Int32Array(hits)
  const aList = new Int32Array(hits)
  let count = 0
  for (let bi = b0; bi < b1; bi += 1) {
    if (skipFlag && (bFlags[bi] & skipFlag)) continue
    let slot = hash(bArr, bi) & mask
    let cur = 0
    while ((cur = keys[slot]) !== 0) {
      if (cur === bi + 1) {
        if (state[slot] > 0) {
          bList[count] = bi
          aList[count] = state[slot] - 1
          count += 1
        }
        break
      }
      if (eq(bArr, bi, cur - 1)) break
      slot = (slot + 1) & mask
    }
  }
  return lisPairs(bList, aList, count)
}

/** Bounded Myers diff on interned row IDs. Returns flat `[bi, aj, ...]` pairs, or null if the budget ran out. */
function myersDiff(bIds, aIds, b0, b1, a0, a1, budget) {
  const n = b1 - b0
  const m = a1 - a0
  if (n === 0 || m === 0) return []
  const maxD = Math.min(MYERS_MAX_D, n + m)
  if (Math.abs(n - m) > maxD || budget.steps <= 0) return null

  const trace = []
  let prev = new Int32Array(1)
  {
    let x = 0
    let y = 0
    budget.steps -= 1
    while (x < n && y < m && bIds[b0 + x] === aIds[a0 + y]) {
      x += 1
      y += 1
      budget.steps -= 1
    }
    prev[0] = x
    trace.push(prev)
    if (x === n && y === m) {
      const out = new Int32Array(n * 2)
      for (let i = 0; i < n; i += 1) {
        out[i * 2] = b0 + i
        out[i * 2 + 1] = a0 + i
      }
      return out
    }
    if (budget.steps <= 0) return null
  }

  let foundD = -1
  for (let d = 1; d <= maxD; d += 1) {
    const cur = new Int32Array(d + 1)
    let any = false
    for (let si = 0; si <= d; si += 1) {
      const k = 2 * si - d
      const downX = si < d ? prev[si] : -1
      const downOk = downX >= 0 && downX <= n && downX - k <= m
      const rightPrev = si > 0 ? prev[si - 1] : -1
      const rightOk = rightPrev >= 0 && rightPrev + 1 <= n && rightPrev + 1 - k <= m
      let x = -1
      if (downOk && rightOk) x = downX > rightPrev ? downX : rightPrev + 1
      else if (downOk) x = downX
      else if (rightOk) x = rightPrev + 1
      if (x < 0) {
        cur[si] = -1
        continue
      }
      any = true
      let y = x - k
      budget.steps -= 1
      while (x < n && y < m && bIds[b0 + x] === aIds[a0 + y]) {
        x += 1
        y += 1
        budget.steps -= 1
      }
      cur[si] = x
      if (x === n && y === m) {
        trace.push(cur)
        foundD = d
        break
      }
      if (budget.steps <= 0) return null
    }
    if (foundD !== -1) break
    if (!any) return null
    trace.push(cur)
    prev = cur
  }
  if (foundD === -1) return null

  const rev = []
  let x = n
  let y = m
  for (let d = foundD; d >= 1; d -= 1) {
    const p = trace[d - 1]
    const k = x - y
    const si = (k + d) >> 1
    const downX = si < d ? p[si] : -1
    const downOk = downX >= 0 && downX <= n && downX - k <= m
    const rightPrev = si > 0 ? p[si - 1] : -1
    const rightOk = rightPrev >= 0 && rightPrev + 1 <= n && rightPrev + 1 - k <= m
    let prevX
    let prevY
    if (downOk && (!rightOk || downX > rightPrev)) {
      prevX = downX
      prevY = downX - (k + 1)
    } else {
      prevX = rightPrev
      prevY = rightPrev - (k - 1)
    }
    while (x > prevX && y > prevY) {
      x -= 1
      y -= 1
      rev.push(a0 + y, b0 + x)
    }
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) {
    x -= 1
    y -= 1
    rev.push(a0 + y, b0 + x)
  }
  const out = new Int32Array(rev.length)
  for (let i = 0; i < rev.length; i += 1) out[i] = rev[rev.length - 1 - i]
  return out
}

function collectGaps(matchA, bCount, aCount) {
  const gaps = []
  let bCur = 0
  let aCur = 0
  for (let bi = 0; bi < bCount; bi += 1) {
    const aj = matchA[bi]
    if (aj === -1) continue
    if (bi > bCur || aj > aCur) gaps.push([bCur, bi, aCur, aj])
    bCur = bi + 1
    aCur = aj + 1
  }
  if (bCount > bCur || aCount > aCur) gaps.push([bCur, bCount, aCur, aCount])
  return gaps
}

/** Finds contiguous runs of one whole-row ID where rows were inserted or removed, so formula references stay valid. */
function findAmbiguousSpans(bIds, aIds, bRowNum, aRowNum, matchA, bCount, aCount) {
  const spans = []
  let runId = 0
  let rB0 = 0
  let rB1 = 0
  let rA0 = 0
  let rA1 = 0

  const rowAt = (rn, i) => (rn ? rn[i] : i + 1)
  const flush = () => {
    const bLen = rB1 - rB0
    const aLen = rA1 - rA0
    if (runId > 0 && bLen > 0 && aLen > 0 && bLen !== aLen) {
      const bLo = rowAt(bRowNum, rB0)
      const bHi = rowAt(bRowNum, rB1 - 1)
      const aLo = rowAt(aRowNum, rA0)
      const aHi = rowAt(aRowNum, rA1 - 1)
      const dense = bHi - bLo === bLen - 1 && aHi - aLo === aLen - 1
      if (dense) {
        const s1 = aLo - bLo
        const s2 = aHi - bHi
        spans.push({ bLo, bHi, minShift: s1 < s2 ? s1 : s2, maxShift: s1 > s2 ? s1 : s2, bRows: null, aRows: null })
      } else if (bLen + aLen <= MAX_SPARSE_SPAN_ROWS) {
        const bRows = new Int32Array(bLen)
        const aRows = new Int32Array(aLen)
        for (let k = 0; k < bLen; k += 1) bRows[k] = rowAt(bRowNum, rB0 + k)
        for (let k = 0; k < aLen; k += 1) aRows[k] = rowAt(aRowNum, rA0 + k)
        spans.push({ bLo, bHi, minShift: 0, maxShift: 0, bRows, aRows })
      } else {
        const diff = aLen - bLen
        let minShift = Infinity
        let maxShift = -Infinity
        for (let k = 0; k < bLen; k += 1) {
          const br = rowAt(bRowNum, rB0 + k)
          const jLo = Math.max(0, k + (diff < 0 ? diff : 0))
          const jHi = Math.min(aLen - 1, k + (diff > 0 ? diff : 0))
          const sLo = rowAt(aRowNum, rA0 + jLo) - br
          const sHi = rowAt(aRowNum, rA0 + jHi) - br
          if (sLo < minShift) minShift = sLo
          if (sHi > maxShift) maxShift = sHi
        }
        spans.push({ bLo, bHi, minShift, maxShift, bRows: null, aRows: null })
      }
    }
    runId = 0
  }
  const stepBoth = (bi, aj) => {
    const id = bIds[bi]
    if (id === runId && rB1 === bi && rA1 === aj) {
      rB1 = bi + 1
      rA1 = aj + 1
    } else {
      flush()
      runId = id
      rB0 = bi
      rB1 = bi + 1
      rA0 = aj
      rA1 = aj + 1
    }
  }
  const stepGap = (b0, b1, a0, a1) => {
    let bi = b0
    let aj = a0
    while (runId > 0 && ((bi < b1 && bIds[bi] === runId && rB1 === bi) || (aj < a1 && aIds[aj] === runId && rA1 === aj))) {
      while (bi < b1 && bIds[bi] === runId && rB1 === bi) {
        bi += 1
        rB1 = bi
      }
      while (aj < a1 && aIds[aj] === runId && rA1 === aj) {
        aj += 1
        rA1 = aj
      }
    }
    let tb1 = b1
    let ta1 = a1
    const nextId = b1 < bCount && a1 < aCount && matchA[b1] === a1 ? bIds[b1] : 0
    if (nextId > 0 && nextId === runId && bi === tb1 && aj === ta1) return
    while (nextId > 0 && tb1 > bi && bIds[tb1 - 1] === nextId) tb1 -= 1
    while (nextId > 0 && ta1 > aj && aIds[ta1 - 1] === nextId) ta1 -= 1
    if (bi < tb1 || aj < ta1) flush()
    if (nextId > 0 && (tb1 < b1 || ta1 < a1)) {
      if (runId !== nextId) {
        flush()
        runId = nextId
        rB0 = tb1
        rB1 = b1
        rA0 = ta1
        rA1 = a1
      } else {
        rB1 = b1
        rA1 = a1
      }
    }
  }

  let bCur = 0
  let aCur = 0
  for (let bi = 0; bi < bCount; bi += 1) {
    const aj = matchA[bi]
    if (aj === -1) continue
    if (bi > bCur || aj > aCur) stepGap(bCur, bi, aCur, aj)
    stepBoth(bi, aj)
    bCur = bi + 1
    aCur = aj + 1
  }
  if (bCount > bCur || aCount > aCur) stepGap(bCur, bCount, aCur, aCount)
  flush()
  return spans
}

const KIND_NONE = 0
const KIND_EQUAL = 1
const KIND_REST = 2
const KIND_KEY_SMALL = 3
const KIND_KEY_VERIFY = 4
const KIND_NAME = ['', 'equal', 'rest', 'keySmall', 'keyVerify']

/** Runs steps 1-5 of row alignment on Pass 1 hash summaries, returning coalesced ops and compact gap metadata. */
export function alignRows(before, after, signal) {
  const bCount = before.count
  const aCount = after.count
  const { bIds, aIds, bFreq, aFreq, numIds } = internWhole(before.whole, bCount, after.whole, aCount)
  releaseArray(before.whole)
  releaseArray(after.whole)
  before.whole = null
  after.whole = null
  signal?.throwIfAborted()

  const bAmbigBits = new Uint32Array((bCount + 31) >>> 5)
  const aAmbigBits = new Uint32Array((aCount + 31) >>> 5)
  for (let i = 0; i < bCount; i += 1) if (aFreq[bIds[i]] > 0) setBit(bAmbigBits, i)
  for (let j = 0; j < aCount; j += 1) if (bFreq[aIds[j]] > 0) setBit(aAmbigBits, j)

  const matchA = new Int32Array(new ArrayBuffer(bCount * 4, { maxByteLength: Math.max(4, bCount * 4) })).fill(-1)
  const matchKind = new Uint8Array(new ArrayBuffer(bCount, { maxByteLength: Math.max(1, bCount) }))

  // Step 1: equal start and end.
  let bStart = 0
  let aStart = 0
  while (bStart < bCount && aStart < aCount && bIds[bStart] === aIds[aStart]) {
    matchA[bStart] = aStart
    matchKind[bStart] = KIND_EQUAL
    bStart += 1
    aStart += 1
  }
  let bEnd = bCount
  let aEnd = aCount
  while (bEnd > bStart && aEnd > aStart && bIds[bEnd - 1] === aIds[aEnd - 1]) {
    bEnd -= 1
    aEnd -= 1
    matchA[bEnd] = aEnd
    matchKind[bEnd] = KIND_EQUAL
  }

  // Step 2: globally unique whole-row hashes + LIS (fast path when already in order).
  const aPos = new Int32Array(new ArrayBuffer((numIds + 1) * 4, { maxByteLength: Math.max(4, (numIds + 1) * 4) })).fill(-1)
  for (let j = aStart; j < aEnd; j += 1) {
    const id = aIds[j]
    if (bFreq[id] === 1 && aFreq[id] === 1) aPos[id] = j
  }
  if (bStart < bEnd && aStart < aEnd) {
    let hitCount = 0
    let lastA = -1
    let monotonic = true
    for (let i = bStart; i < bEnd; i += 1) {
      const id = bIds[i]
      if (bFreq[id] === 1 && aFreq[id] === 1) {
        const aj = aPos[id]
        if (aj !== -1) {
          hitCount += 1
          if (aj <= lastA) monotonic = false
          lastA = aj
        }
      }
    }
    if (monotonic) {
      for (let i = bStart; i < bEnd; i += 1) {
        const id = bIds[i]
        if (bFreq[id] === 1 && aFreq[id] === 1) {
          const aj = aPos[id]
          if (aj !== -1) {
            matchA[i] = aj
            matchKind[i] = KIND_EQUAL
          }
        }
      }
    } else if (hitCount > 0) {
      const bList = new Int32Array(new ArrayBuffer(hitCount * 4, { maxByteLength: hitCount * 4 }))
      const aList = new Int32Array(new ArrayBuffer(hitCount * 4, { maxByteLength: hitCount * 4 }))
      let idx = 0
      for (let i = bStart; i < bEnd; i += 1) {
        const id = bIds[i]
        if (bFreq[id] === 1 && aFreq[id] === 1 && aPos[id] !== -1) {
          bList[idx] = i
          aList[idx] = aPos[id]
          idx += 1
        }
      }
      const lis = lisPairs(bList, aList, hitCount)
      releaseArray(bList)
      releaseArray(aList)
      for (let k = 0; k < lis.length; k += 2) {
        matchA[lis[k]] = lis[k + 1]
        matchKind[lis[k]] = KIND_EQUAL
      }
    }
  }
  signal?.throwIfAborted()

  // Step 3: per-gap equal ends, unique-in-gap whole-row anchors (budgeted), then bounded Myers.
  const myersBudget = { steps: MYERS_MAX_STEPS }
  let anchorSteps = ANCHOR_MAX_STEPS
  const stack = collectGaps(matchA, bCount, aCount)
  while (stack.length > 0) {
    signal?.throwIfAborted()
    let [b0, b1, a0, a1] = stack.pop()
    while (b0 < b1 && a0 < a1 && bIds[b0] === aIds[a0]) {
      matchA[b0] = a0
      matchKind[b0] = KIND_EQUAL
      b0 += 1
      a0 += 1
    }
    while (b1 > b0 && a1 > a0 && bIds[b1 - 1] === aIds[a1 - 1]) {
      b1 -= 1
      a1 -= 1
      matchA[b1] = a1
      matchKind[b1] = KIND_EQUAL
    }
    if (b0 >= b1 || a0 >= a1) continue

    const gapWork = b1 - b0 + (a1 - a0)
    const anchors = anchorSteps >= gapWork ? ((anchorSteps -= gapWork), uniqueSliceAnchors(bIds, aIds, 1, b0, b1, a0, a1, null, null, 0)) : []
    if (anchors.length > 0) {
      let cb = b0
      let ca = a0
      for (let k = 0; k < anchors.length; k += 2) {
        const bi = anchors[k]
        const aj = anchors[k + 1]
        matchA[bi] = aj
        matchKind[bi] = KIND_EQUAL
        if (bi > cb && aj > ca) stack.push([cb, bi, ca, aj])
        cb = bi + 1
        ca = aj + 1
      }
      if (b1 > cb && a1 > ca) stack.push([cb, b1, ca, a1])
      continue
    }

    const myers = myersDiff(bIds, aIds, b0, b1, a0, a1, myersBudget)
    if (myers) {
      for (let k = 0; k < myers.length; k += 2) {
        matchA[myers[k]] = myers[k + 1]
        matchKind[myers[k]] = KIND_EQUAL
      }
    }
  }

  const ambiguousSpans = findAmbiguousSpans(bIds, aIds, before.rowNum, after.rowNum, matchA, bCount, aCount)
  signal?.throwIfAborted()

  // Steps 4 & 5: unique rest-part anchors (skipping <= 2 cell rows where the rest is a single cell),
  // then unique key-part anchors. Skip sparse rest-part matches when dense unique keys cover the gap.
  const canRest = before.rest !== null && after.rest !== null
  const canKey = before.key !== null && after.key !== null
  if (canRest) {
    const gapsAfterWhole = collectGaps(matchA, bCount, aCount)
    for (let g = 0; g < gapsAfterWhole.length; g += 1) {
      const [b0, b1, a0, a1] = gapsAfterWhole[g]
      if (b0 >= b1 || a0 >= a1) continue
      const restAnchors = uniqueSliceAnchors(before.rest, after.rest, 2, b0, b1, a0, a1, before.flags, after.flags, FLAG_SMALL)
      if (restAnchors.length > 0) {
        const restCount = restAnchors.length >>> 1
        const minLen = b1 - b0 < a1 - a0 ? b1 - b0 : a1 - a0
        if (restCount * 4 >= minLen || !canKey) {
          for (let k = 0; k < restAnchors.length; k += 2) {
            matchA[restAnchors[k]] = restAnchors[k + 1]
            matchKind[restAnchors[k]] = KIND_REST
          }
          continue
        }
        const keyAnchors = uniqueSliceAnchors(before.key, after.key, 2, b0, b1, a0, a1, null, null, 0)
        const keyCount = keyAnchors.length >>> 1
        if (!(keyCount > restCount * 4 && keyCount * 2 >= minLen)) {
          for (let k = 0; k < restAnchors.length; k += 2) {
            matchA[restAnchors[k]] = restAnchors[k + 1]
            matchKind[restAnchors[k]] = KIND_REST
          }
        }
      }
    }
  }
  releaseArray(before.rest)
  releaseArray(after.rest)
  before.rest = null
  after.rest = null
  signal?.throwIfAborted()

  if (canKey) {
    const gapsAfterRest = collectGaps(matchA, bCount, aCount)
    for (let g = 0; g < gapsAfterRest.length; g += 1) {
      const [b0, b1, a0, a1] = gapsAfterRest[g]
      if (b0 >= b1 || a0 >= a1) continue
      const anchors = uniqueSliceAnchors(before.key, after.key, 2, b0, b1, a0, a1, null, null, 0)
      for (let k = 0; k < anchors.length; k += 2) {
        const bi = anchors[k]
        const aj = anchors[k + 1]
        matchA[bi] = aj
        matchKind[bi] = (before.flags[bi] & FLAG_SMALL) && (after.flags[aj] & FLAG_SMALL) ? KIND_KEY_SMALL : KIND_KEY_VERIFY
      }
    }
  }
  releaseArray(before.key)
  releaseArray(after.key)
  before.key = null
  after.key = null

  // Coalesce into forward-order ops and record 1:1 unique move candidates left outside confirmed matches.
  const ops = []
  const bUniqueMove = new Map()
  let hasUnresolved = false
  const pushOp = (kind, b0, b1, a0, a1) => {
    const last = ops.length > 0 ? ops[ops.length - 1] : null
    if (last && last.kind === kind && last.b1 === b0 && last.a1 === a0) {
      last.b1 = b1
      last.a1 = a1
    } else {
      ops.push({ kind, b0, b1, a0, a1 })
    }
  }
  const recordMove = (bi) => {
    const id = bIds[bi]
    if (bFreq[id] === 1 && aFreq[id] === 1 && aPos[id] !== -1) bUniqueMove.set(bi, aPos[id])
  }

  let bCur = 0
  let aCur = 0
  for (let bi = 0; bi < bCount; bi += 1) {
    const aj = matchA[bi]
    if (aj === -1) continue
    if (bi > bCur || aj > aCur) {
      for (let i = bCur; i < bi; i += 1) recordMove(i)
      pushOp('gap', bCur, bi, aCur, aj)
      if (bi > bCur && aj > aCur) hasUnresolved = true
    }
    const kind = matchKind[bi]
    if (kind === KIND_KEY_VERIFY) {
      recordMove(bi)
      hasUnresolved = true
    }
    pushOp(KIND_NAME[kind], bi, bi + 1, aj, aj + 1)
    bCur = bi + 1
    aCur = aj + 1
  }
  if (bCount > bCur || aCount > aCur) {
    for (let i = bCur; i < bCount; i += 1) recordMove(i)
    pushOp('gap', bCur, bCount, aCur, aCount)
    if (bCount > bCur && aCount > aCur) hasUnresolved = true
  }

  // Drop move candidates whose `after` row is already firmly matched.
  if (bUniqueMove.size > 0) {
    const aFirm = new Uint8Array(new ArrayBuffer(aCount, { maxByteLength: Math.max(1, aCount) }))
    for (let i = 0; i < bCount; i += 1) {
      const k = matchKind[i]
      if (k === KIND_EQUAL || k === KIND_REST || k === KIND_KEY_SMALL) aFirm[matchA[i]] = 1
    }
    for (const [bi, aj] of bUniqueMove) {
      if (aFirm[aj]) bUniqueMove.delete(bi)
    }
    releaseArray(aFirm)
  }

  releaseArray(bIds)
  releaseArray(aIds)
  releaseArray(bFreq)
  releaseArray(aFreq)
  releaseArray(aPos)
  releaseArray(matchA)
  releaseArray(matchKind)

  return { ops, bAmbigBits, aAmbigBits, bUniqueMove, ambiguousSpans, hasUnresolved }
}

/** Pairs gap rows in order maximizing weighted Dice cell similarity, then fills equal 1-2 cell runs by place. */
export function pairRows(beforeRows, afterRows, fixed = [], allowPosition = true) {
  const p = beforeRows.length
  const q = afterRows.length
  if (p === 0 || q === 0 || p * q > MAX_GAP_PAIRS) return []
  let totalCells = 0
  for (let i = 0; i < p; i += 1) {
    totalCells += beforeRows[i].cols.length
    if (totalCells > MAX_GAP_CELLS) return []
  }
  for (let j = 0; j < q; j += 1) {
    totalCells += afterRows[j].cols.length
    if (totalCells > MAX_GAP_CELLS) return []
  }
  if (fixed.length > 0) {
    const sorted = [...fixed].sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const out = []
    let bCur = 0
    let aCur = 0
    for (const [bi, aj] of sorted) {
      if (bi > bCur && aj > aCur) {
        for (const [i, j, basis] of pairRows(beforeRows.slice(bCur, bi), afterRows.slice(aCur, aj), [], allowPosition)) {
          out.push([bCur + i, aCur + j, basis])
        }
      }
      out.push([bi, aj, 'sameRow'])
      bCur = bi + 1
      aCur = aj + 1
    }
    if (p > bCur && q > aCur) {
      for (const [i, j, basis] of pairRows(beforeRows.slice(bCur), afterRows.slice(aCur), [], allowPosition)) {
        out.push([bCur + i, aCur + j, basis])
      }
    }
    return out
  }

  const freq = new Map()
  const afterIndex = new Map()
  const bFirst = new Map()
  const aFirst = new Map()

  for (let i = 0; i < p; i += 1) {
    const { cols, keys } = beforeRows[i]
    for (let k = 0; k < cols.length; k += 1) {
      const id = `${cols[k]}\0${keys[k]}`
      freq.set(id, (freq.get(id) ?? 0) + 1)
    }
    if (cols.length > 0) {
      const fid = `${cols[0]}\0${keys[0]}`
      bFirst.set(fid, bFirst.has(fid) ? -1 : i)
    }
  }
  for (let j = 0; j < q; j += 1) {
    const { cols, keys } = afterRows[j]
    for (let k = 0; k < cols.length; k += 1) {
      const id = `${cols[k]}\0${keys[k]}`
      freq.set(id, (freq.get(id) ?? 0) + 1)
      let list = afterIndex.get(id)
      if (!list) {
        list = []
        afterIndex.set(id, list)
      }
      list.push(j)
    }
    if (cols.length > 0) {
      const fid = `${cols[0]}\0${keys[0]}`
      aFirst.set(fid, aFirst.has(fid) ? -1 : j)
    }
  }

  const bWeight = new Float64Array(p)
  for (let i = 0; i < p; i += 1) {
    const { cols, keys } = beforeRows[i]
    let sum = 0
    for (let k = 0; k < cols.length; k += 1) sum += 1 / freq.get(`${cols[k]}\0${keys[k]}`)
    bWeight[i] = sum
  }
  const aWeight = new Float64Array(q)
  for (let j = 0; j < q; j += 1) {
    const { cols, keys } = afterRows[j]
    let sum = 0
    for (let k = 0; k < cols.length; k += 1) sum += 1 / freq.get(`${cols[k]}\0${keys[k]}`)
    aWeight[j] = sum
  }

  // Rolling DP rows + 1-byte choice table (0 = skip before i, 1 = skip after j, 2 = match (i, j)).
  const stride = q + 1
  const choice = new Uint8Array((p + 1) * stride)
  let prevScore = new Float64Array(stride)
  let currScore = new Float64Array(stride)
  let prevDist = new Int32Array(stride)
  let currDist = new Int32Array(stride)
  let prevPos = new Int32Array(stride)
  let currPos = new Int32Array(stride)

  const commonCount = new Int32Array(q)
  const commonWeight = new Float64Array(q)
  const seenStamp = new Int32Array(q)

  const better = (s1, d1, p1, s2, d2, p2) => {
    const diff = s1 - s2
    if (diff > SCORE_EPS) return true
    if (diff < -SCORE_EPS) return false
    if (d1 !== d2) return d1 < d2
    return p1 < p2
  }

  for (let i = 0; i < p; i += 1) {
    const { cols, keys } = beforeRows[i]
    const bLen = cols.length
    const stamp = i + 1
    for (let k = 0; k < bLen; k += 1) {
      const id = `${cols[k]}\0${keys[k]}`
      const list = afterIndex.get(id)
      if (!list) continue
      const w = 1 / freq.get(id)
      for (let t = 0; t < list.length; t += 1) {
        const j = list[t]
        if (seenStamp[j] !== stamp) {
          seenStamp[j] = stamp
          commonCount[j] = 1
          commonWeight[j] = w
        } else {
          commonCount[j] += 1
          commonWeight[j] += w
        }
      }
    }
    const uniqueFirstJ = bLen > 0 && bFirst.get(`${cols[0]}\0${keys[0]}`) === i ? (aFirst.get(`${cols[0]}\0${keys[0]}`) ?? -1) : -1
    const rowOff = (i + 1) * stride
    currScore[0] = 0
    currDist[0] = 0
    currPos[0] = 0

    for (let j = 0; j < q; j += 1) {
      let bestS = prevScore[j + 1]
      let bestD = prevDist[j + 1]
      let bestP = prevPos[j + 1]
      let pick = 0
      if (better(currScore[j], currDist[j], currPos[j], bestS, bestD, bestP)) {
        bestS = currScore[j]
        bestD = currDist[j]
        bestP = currPos[j]
        pick = 1
      }
      if (seenStamp[j] === stamp) {
        const aLen = afterRows[j].cols.length
        const plain = (2 * commonCount[j]) / (bLen + aLen)
        if (plain >= 0.3 || j === uniqueFirstJ) {
          const denom = bWeight[i] + aWeight[j]
          const sim = denom > 0 ? (2 * commonWeight[j]) / denom : 0
          const ms = prevScore[j] + sim
          const md = prevDist[j] + Math.abs(i - j)
          const mp = prevPos[j] + i + j
          if (better(ms, md, mp, bestS, bestD, bestP)) {
            bestS = ms
            bestD = md
            bestP = mp
            pick = 2
          }
        }
      }
      currScore[j + 1] = bestS
      currDist[j + 1] = bestD
      currPos[j + 1] = bestP
      choice[rowOff + j + 1] = pick
    }

    let tmp = prevScore; prevScore = currScore; currScore = tmp
    tmp = prevDist; prevDist = currDist; currDist = tmp
    tmp = prevPos; prevPos = currPos; currPos = tmp
  }

  const chosen = []
  let i = p
  let j = q
  while (i > 0 && j > 0) {
    const pick = choice[i * stride + j]
    if (pick === 2) {
      i -= 1
      j -= 1
      chosen.push([i, j, 'sameRow'])
    } else if (pick === 0) {
      i -= 1
    } else {
      j -= 1
    }
  }
  chosen.reverse()

  if (!allowPosition) return chosen

  const isSmallSlice = (rows, from, to) => {
    for (let k = from; k < to; k += 1) if (rows[k].cols.length > 2) return false
    return true
  }
  const out = []
  let bCur = 0
  let aCur = 0
  for (const pair of chosen) {
    const [bi, aj] = pair
    const dp = bi - bCur
    const dq = aj - aCur
    if (dp > 0 && dp === dq && isSmallSlice(beforeRows, bCur, bi) && isSmallSlice(afterRows, aCur, aj)) {
      for (let k = 0; k < dp; k += 1) out.push([bCur + k, aCur + k, 'samePosition'])
    }
    out.push(pair)
    bCur = bi + 1
    aCur = aj + 1
  }
  const dp = p - bCur
  const dq = q - aCur
  if (dp > 0 && dp === dq && isSmallSlice(beforeRows, bCur, p) && isSmallSlice(afterRows, aCur, q)) {
    for (let k = 0; k < dp; k += 1) out.push([bCur + k, aCur + k, 'samePosition'])
  }
  return out
}
