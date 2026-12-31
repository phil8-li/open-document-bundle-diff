import { compareText, readWords } from '../text.js'

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
const NUMBER = /\d+(?:[.,:'’]\d+)*/g
const ALNUM = /[\p{L}\p{N}]/u
const MAX_CANCEL_WORK = 2_000_000
const MAX_PHRASE_STEPS = 2_000_000
const MAX_PAIR_TRIES = 200_000

const isWhole = (number) => /^\d{1,9}$/.test(number)
const isWrittenAlike = (one, two) =>
  one.length === two.length || ![one, two].some((number) => number.length > 1 && number[0] === '0')

function runThrough(places, values, enough) {
  const known = new Map()
  const found = values.map((value, n) => {
    if (!known.has(value)) known.set(value, { pages: [], last: null })
    const entry = known.get(value)
    if (entry.last?.place !== places[n]) entry.last = { place: places[n], times: 0, pages: entry.pages }
    entry.last.times += 1
    entry.pages[entry.last.times] = (entry.pages[entry.last.times] ?? 0) + 1
    return entry.last
  })
  return found.map(({ times, pages }) => enough(pages[times]))
}

/** Index running page-numbering lines on a complete PDF page set, matching edited-pages.js. */
export function indexNumbering(pageSet) {
  if (!pageSet?.complete) return null
  const pages = pageSet.pages
  const pageCount = pages.length
  const linesByPage = new Map()
  const allLines = []
  let withText = 0
  const frameCounts = new Map()

  for (const page of pages) {
    const raw = (page.text ?? '').split(LINE_BREAK)
    const entries = []
    for (let rawIndex = 0; rawIndex < raw.length; rawIndex += 1) {
      const norm = raw[rawIndex].trim().replace(/\s+/g, ' ')
      if (!norm) continue
      const numbers = []
      const frame = norm.replaceAll('\0', '\0z').replace(NUMBER, (number) => {
        if (!isWhole(number)) return number
        numbers.push(number)
        return '\0#'
      })
      entries.push({ rawIndex, frame, numbers, isPage: null, isEqual: null })
    }
    if (entries.length > 0) withText += 1
    for (const frame of new Set(entries.map((entry) => entry.frame))) {
      frameCounts.set(frame, (frameCounts.get(frame) ?? 0) + 1)
    }
    linesByPage.set(page.index, { raw, entries })
    allLines.push({ index: page.index, entries })
  }

  const enough = (count) => count >= 3 && count * 2 >= withText
  const byFrame = new Map()
  for (const { index, entries } of allLines) {
    for (const line of entries) {
      if (line.numbers.length === 0 || !enough(frameCounts.get(line.frame))) continue
      let list = byFrame.get(line.frame)
      if (!list) byFrame.set(line.frame, list = [])
      list.push({ line, place: index })
    }
  }

  const lastNumber = new Map()
  for (const [frame, entries] of byFrame) {
    const places = entries.map(({ place }) => place)
    const slots = entries[0].line.numbers.map((_, slot) => {
      const numbers = entries.map(({ line }) => Number(line.numbers[slot]))
      const isPage = runThrough(places, numbers.map((number, n) => number - places[n]), enough)
      numbers.forEach((number, n) => {
        if (isPage[n]) lastNumber.set(frame, Math.max(number, lastNumber.get(frame) ?? 0))
      })
      return { isPage, isEqual: runThrough(places, numbers, enough) }
    })
    entries.forEach(({ line }, n) => {
      line.isPage = slots.map(({ isPage }) => isPage[n])
      line.isEqual = slots.map(({ isEqual }) => isEqual[n])
    })
  }

  const numberingFramesByPage = new Map()
  for (const { index, entries } of allLines) {
    const frames = new Set()
    for (const line of entries) if (line.isPage?.includes(true)) frames.add(line.frame)
    numberingFramesByPage.set(index, frames)
  }
  const isCount = (line, slot) => Boolean(line.isEqual?.[slot])
    && (Number(line.numbers[slot]) === pageCount || Number(line.numbers[slot]) === lastNumber.get(line.frame))
  return { pageCount, linesByPage, numberingFramesByPage, isCount }
}

/** Drop 1-to-1 matched numbering lines whose only changes match the page/count shift. */
export function stripNumberingPair(leftIndex, beforeIndex, rightIndex, afterIndex, beforeText, afterText) {
  if (!leftIndex || !rightIndex) return [beforeText, afterText]
  const leftPage = leftIndex.linesByPage.get(beforeIndex)
  const rightPage = rightIndex.linesByPage.get(afterIndex)
  const leftFrames = leftIndex.numberingFramesByPage.get(beforeIndex)
  const rightFrames = rightIndex.numberingFramesByPage.get(afterIndex)
  if (!leftPage || !rightPage || !leftFrames || !rightFrames) return [beforeText, afterText]

  const sharedFrames = new Set([...leftFrames].filter((frame) => rightFrames.has(frame)))
  if (sharedFrames.size === 0) return [beforeText, afterText]

  const pageShift = afterIndex - beforeIndex
  const countShift = rightIndex.pageCount - leftIndex.pageCount
  const matchesShift = (a, b) => {
    if (a.frame !== b.frame || a.numbers.length !== b.numbers.length) return false
    if (!a.isPage?.includes(true) || !b.isPage?.includes(true)) return false
    let changed = 0
    for (let slot = 0; slot < a.numbers.length; slot += 1) {
      const one = a.numbers[slot]
      const two = b.numbers[slot]
      if (one === two) continue
      const by = Number(two) - Number(one)
      const moved = by === pageShift && a.isPage[slot] && b.isPage[slot]
      const counted = by === countShift && leftIndex.isCount(a, slot) && rightIndex.isCount(b, slot)
      if (by === 0 || !(moved || counted) || !isWrittenAlike(one, two)) return false
      changed += 1
    }
    return changed > 0
  }

  const dropLeft = new Set()
  const dropRight = new Set()
  const rightByFrame = new Map()
  for (const line of rightPage.entries) {
    if (!sharedFrames.has(line.frame) || !line.isPage?.includes(true)) continue
    let list = rightByFrame.get(line.frame)
    if (!list) rightByFrame.set(line.frame, list = [])
    list.push(line)
  }
  for (const leftLine of leftPage.entries) {
    if (!sharedFrames.has(leftLine.frame) || !leftLine.isPage?.includes(true)) continue
    const candidates = rightByFrame.get(leftLine.frame)
    if (!candidates) continue
    const rightLine = candidates.find((candidate) => !dropRight.has(candidate.rawIndex) && matchesShift(leftLine, candidate))
    if (rightLine) {
      dropLeft.add(leftLine.rawIndex)
      dropRight.add(rightLine.rawIndex)
    }
  }
  if (dropLeft.size === 0) return [beforeText, afterText]
  return [
    leftPage.raw.filter((_, i) => !dropLeft.has(i)).join('\n'),
    rightPage.raw.filter((_, i) => !dropRight.has(i)).join('\n'),
  ]
}

const LIST_ITEM = /^[ \t]*(?:$|\n|[-+*•#|>]|\d+[.)]\s)/
const LINE_END = /[.!?。！？:;][”’"')\]}»」』】]*\s*$/u
const SENTENCE_END = /^[.!?。！？”’"')\]}»」』】]$/u
const codePoints = (text) => [...text].length
// Chinese and Japanese have no spaces, so a line can wrap between any two characters.
const CJK = '\\p{Script_Extensions=Han}\\p{Script_Extensions=Hiragana}\\p{Script_Extensions=Katakana}\\u3000-\\u303f\\uff00-\\uffef'
const CJK_CHAR = new RegExp(`[${CJK}]`, 'u')
const CJK_LINE_END = new RegExp(`[${CJK}][,)\\d”’"'.]*\\s*$`, 'u')
const CJK_LINE_START = new RegExp(`^\\s*(?:[${CJK}\\d]|[("'“‘][${CJK}])`, 'u')
const CJK_GAP = new RegExp(`(?<=[${CJK}],?) (?=[${CJK}])`, 'gu')
const displayWidth = (text) => [...text].reduce((sum, char) => sum + (CJK_CHAR.test(char) ? 2 : 1), 0)

// PDF text has a line break wherever the page wrapped. Next to a narrow column every line is short, so length alone
// can't tell a wrapped sentence from a heading. A break before a lowercase letter is proven to be a wrap. The longest
// proven line gives the width of the text, and any other line is wrapped only if the next word did not fit in it.
// Between Chinese or Japanese characters every open line is wrapped, except one that is too short, such as a heading.
function wrappedBreaks(text) {
  const lines = text.split('\n')
  let widest = 0
  if (CJK_CHAR.test(text)) for (const line of lines) widest = Math.max(widest, displayWidth(line))
  const joined = new Set()
  const breaks = []
  let width = 0
  let at = 0
  for (let n = 0; n + 1 < lines.length; n += 1) {
    const length = codePoints(lines[n])
    at += length
    const next = lines[n + 1]
    if (lines[n].trim() && next.trim() && !LINE_END.test(lines[n])) {
      const proven = /^\s*\p{Ll}/u.test(next)
      if (widest && !LIST_ITEM.test(next) && CJK_LINE_END.test(lines[n]) && CJK_LINE_START.test(next)
        && (/^\s*\d/.test(next) || displayWidth(lines[n]) * 2 >= widest)) joined.add(at)
      if (proven) width = Math.max(width, length)
      if (proven || !LIST_ITEM.test(next)) breaks.push({ at, length, proven, next })
    }
    at += 1
  }
  for (const { at: place, length, proven, next } of breaks) {
    if (proven || (length <= width && length + 1 + codePoints(/\S+/.exec(next)[0]) > width)) joined.add(place)
  }
  return joined
}

// Keep the same coordinate system as compareText. A wrapped line takes one space in the
// displayed sentence, so normalize CRLF before computing any code point offsets.
function split(text, lines) {
  const chars = [...text]
  const joins = lines === 'page' ? wrappedBreaks(text) : null
  const spans = []
  let start = 0
  let line = 1
  let firstLine = 1
  let lineStart = 0
  function finish(end) {
    while (end > start && /\s/u.test(chars[end - 1])) end--
    if (end > start) spans.push({ start, end, line: firstLine, marks: [] })
  }
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]
    let end = i + 1
    let boundary = false
    if (char === '\n') {
      boundary = lines === 'hard' || (i - lineStart < 40 && !joins?.has(i))
        || LIST_ITEM.test(chars.slice(i + 1, i + 80).join(''))
      lineStart = end
      line++
    } else if (/[.!?。！？]/u.test(char)) {
      while (end < chars.length && /[”’"')\]}»」』】]/u.test(chars[end])) end++
      boundary = end === chars.length || /\s/u.test(chars[end]) || /[。！？]/u.test(char)
    }
    if (boundary) {
      finish(end)
      start = end
      firstLine = line
      i = end - 1
    } else if (start === i && /\s/u.test(char)) {
      start++
      firstLine = line
    }
  }
  finish(chars.length)

  // Hunks arrive in order. A zero-width range is the end of the preceding word;
  // attach it to a sentence only for a word insertion, not an inserted sentence.
  let at = 0
  function touched({ start, end }) {
    while (at < spans.length && spans[at].end <= start) at++
    const result = []
    for (let i = at; i < spans.length && spans[i].start < end; i++) {
      const span = spans[i]
      span.marks.push({ start: Math.max(start, span.start), end: Math.min(end, span.end) })
      result.push(span)
    }
    return result
  }
  function adjacent(hasBefore, hasAfter) {
    const result = []
    if (hasBefore && at > 0) result.push(spans[at - 1])
    if (hasAfter && at < spans.length) result.push(spans[at])
    return result
  }
  return { chars, spans, touched, adjacent }
}

function lowerBound(sorted, value) {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function spansForRange(spans, start, end) {
  let lo = 0
  let hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (spans[mid].end <= start) lo = mid + 1
    else hi = mid
  }
  const result = []
  for (let i = lo; i < spans.length && spans[i].start < end; i += 1) result.push(spans[i])
  return result
}

function spanAtOffset(spans, offset) {
  let lo = 0
  let hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (spans[mid].end <= offset) lo = mid + 1
    else hi = mid
  }
  return lo < spans.length && spans[lo].start <= offset ? spans[lo] : null
}

const spanText = (chars, span) => chars.slice(span.start, span.end).join('')
const normalizedText = (chars, span) => spanText(chars, span).normalize('NFKC').replace(/\s+/g, ' ').trim().replace(CJK_GAP, '')

// A swap of short sentences such as "Yes" and "No" changes what a page says, so only longer ones may count as moved.
const longEnough = (chars, span) => {
  let words = 0
  for (const word of readWords(spanText(chars, span)).values) {
    if (ALNUM.test(word) && (words += 1) === 3) return true
  }
  return false
}

function normalizedCounts(chars, spans, textOf) {
  const counts = new Map()
  for (const span of spans) {
    const key = textOf(chars, span)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/** Whether the words `from` to `to` of one page stand together equally often on both pages. False if that takes too long. */
function countPhrases(a, b) {
  let places = null
  let steps = MAX_PHRASE_STEPS
  const index = (norm) => {
    const found = new Map()
    norm.forEach((word, k) => {
      if (!found.has(word)) found.set(word, [])
      found.get(word).push(k)
    })
    return found
  }
  return (norm, from, to) => {
    places ??= [index(a), index(b)]
    // Look the phrase up by its rarest word.
    let rare = from
    let fewest = Infinity
    for (let k = from; k < to; k += 1) {
      const times = (places[0].get(norm[k])?.length ?? 0) + (places[1].get(norm[k])?.length ?? 0)
      if (times < fewest) [rare, fewest] = [k, times]
    }
    // A whole sentence is not the end of a longer one.
    const opens = (page, k) => k <= 0 || SENTENCE_END.test(page[k - 1])
    const whole = opens(norm, from)
    const [one, two] = [a, b].map((page, side) => {
      let times = 0
      for (const at of places[side].get(norm[rare]) ?? []) {
        if ((steps -= 1) < 0) return NaN
        if (whole && !opens(page, at - rare + from)) continue
        let k = from
        while (k < to && page[at - rare + k] === norm[k]) k += 1
        steps -= k - from
        if (k === to) times += 1
      }
      return times
    })
    return one === two
  }
}

function cancelMovedBlocks(a, b, hunks, lines) {
  const leftWords = readWords(a)
  const rightWords = readWords(b)
  const aNorm = leftWords.values.map((word) => word.normalize('NFKC'))
  const bNorm = rightWords.values.map((word) => word.normalize('NFKC'))
  const aAlnum = aNorm.map((word) => ALNUM.test(word))
  const bAlnum = bNorm.map((word) => ALNUM.test(word))

  const dels = []
  const inss = []
  let delTotal = 0
  let insTotal = 0
  for (let h = 0; h < hunks.length; h += 1) {
    const { before, after } = hunks[h]
    if (before.start < before.end) {
      const lo = lowerBound(leftWords.starts, before.start)
      const hi = lowerBound(leftWords.starts, before.end)
      if (lo < hi) {
        dels.push({ lo, hi, hunk: h })
        delTotal += hi - lo
      }
    }
    if (after.start < after.end) {
      const lo = lowerBound(rightWords.starts, after.start)
      const hi = lowerBound(rightWords.starts, after.end)
      if (lo < hi) {
        inss.push({ lo, hi, hunk: h })
        insTotal += hi - lo
      }
    }
  }
  if (delTotal === 0 || insTotal === 0 || delTotal * insTotal > MAX_CANCEL_WORK) return null

  const cancelled = []
  const touchedHunks = new Set()
  let steps = MAX_CANCEL_WORK

  while (steps > 0) {
    let best = null
    for (let di = 0; di < dels.length; di += 1) {
      const d = dels[di]
      const m = d.hi - d.lo
      for (let ii = 0; ii < inss.length; ii += 1) {
        const ins = inss[ii]
        if (d.hunk === ins.hunk) continue
        const n = ins.hi - ins.lo
        steps -= m * n
        if (steps < 0) break
        for (let offset = -(n - 1); offset < m; offset += 1) {
          let i = offset > 0 ? offset : 0
          let j = offset < 0 ? -offset : 0
          let runLen = 0
          let runAlnum = 0
          while (i < m && j < n) {
            if (aNorm[d.lo + i] === bNorm[ins.lo + j]) {
              runLen += 1
              if (aAlnum[d.lo + i]) runAlnum += 1
              if (runAlnum >= 3) {
                const aLo = d.lo + i - runLen + 1
                const bLo = ins.lo + j - runLen + 1
                if (!best
                  || runAlnum > best.alnum
                  || (runAlnum === best.alnum && (runLen > best.len
                    || (runLen === best.len && (aLo < best.aLo || (aLo === best.aLo && bLo < best.bLo)))))) {
                  best = { di, ii, aLo, aHi: aLo + runLen, bLo, bHi: bLo + runLen, alnum: runAlnum, len: runLen }
                }
              }
            } else {
              runLen = 0
              runAlnum = 0
            }
            i += 1
            j += 1
          }
        }
      }
      if (steps < 0) break
    }
    if (steps < 0 || !best) break

    const d = dels[best.di]
    const ins = inss[best.ii]
    cancelled.push({ aLo: best.aLo, aHi: best.aHi, bLo: best.bLo, bHi: best.bHi, alnum: best.alnum })
    touchedHunks.add(d.hunk)
    touchedHunks.add(ins.hunk)

    const dParts = []
    if (d.lo < best.aLo) dParts.push({ lo: d.lo, hi: best.aLo, hunk: d.hunk })
    if (best.aHi < d.hi) dParts.push({ lo: best.aHi, hi: d.hi, hunk: d.hunk })
    dels.splice(best.di, 1, ...dParts)

    const iParts = []
    if (ins.lo < best.bLo) iParts.push({ lo: ins.lo, hi: best.bLo, hunk: ins.hunk })
    if (best.bHi < ins.hi) iParts.push({ lo: best.bHi, hi: ins.hi, hunk: ins.hunk })
    inss.splice(best.ii, 1, ...iParts)
  }

  const left = split(a, lines)
  const right = split(b, lines)
  // Many hunks can touch one long sentence, so read each sentence once.
  const perSpan = (read) => {
    const known = new Map()
    return (chars, span) => {
      if (!known.has(span)) known.set(span, read(chars, span))
      return known.get(span)
    }
  }
  const textOf = perSpan(normalizedText)
  let counts = null
  const equalCounts = (chars, span) => {
    counts ??= [normalizedCounts(left.chars, left.spans, textOf), normalizedCounts(right.chars, right.spans, textOf)]
    const key = textOf(chars, span)
    return (counts[0].get(key) ?? 0) === (counts[1].get(key) ?? 0)
  }
  const onlyMoved = perSpan((chars, span) => longEnough(chars, span) && equalCounts(chars, span))
  const wordCounts = perSpan((chars, span) => {
    const found = new Map()
    let total = 0
    for (const word of readWords(textOf(chars, span)).values) {
      if (!ALNUM.test(word)) continue
      found.set(word, (found.get(word) ?? 0) + 1)
      total += 1
    }
    return { found, total }
  })
  // Two alike sentences that change places, such as opening hours under two headings, are an edit where they stand.
  const compareAlike = (p, q) => {
    if (textOf(left.chars, p) === textOf(right.chars, q)) return false
    let [few, many] = [wordCounts(left.chars, p), wordCounts(right.chars, q)]
    if (few.total > many.total) [few, many] = [many, few]
    if (few.total * 2 <= many.total) return false
    let shared = 0
    for (const [word, n] of few.found) shared += Math.min(n, many.found.get(word) ?? 0)
    return shared * 2 > many.total
  }
  // Many hunks can also ask about the same two sentences.
  const knownAlike = new Map()
  const alike = (p, q) => {
    let row = knownAlike.get(p)
    if (!row) knownAlike.set(p, row = new Map())
    if (!row.has(q)) row.set(q, compareAlike(p, q))
    return row.get(q)
  }
  const pairs = []
  const pairedBefore = new Set()
  const pairedAfter = new Set()
  const alone = []

  // Untouched original hunks keep the standard sentence pairing, except for whole sentences that a hunk only grazes.
  for (let h = 0; h < hunks.length; h += 1) {
    if (touchedHunks.has(h)) continue
    const hunk = hunks[h]
    const from = left.touched(hunk.before)
    const to = right.touched(hunk.after)
    // Another sentence can stand between two that changed places, so their places in the hunk don't have to agree.
    const p = from.filter((span) => !onlyMoved(left.chars, span) || to.some((other) => onlyMoved(right.chars, other) && alike(span, other)))
    const q = to.filter((span) => !onlyMoved(right.chars, span) || from.some((other) => onlyMoved(left.chars, other) && alike(other, span)))
    // The neighbors matter only for words put into a sentence, not for a hunk whose sentences all just moved.
    if (!from.length && q.length) p.push(...left.adjacent(hunk.after.start > q[0].start, hunk.after.end < q.at(-1).end))
    if (!to.length && p.length) q.push(...right.adjacent(hunk.before.start > p[0].start, hunk.before.end < p.at(-1).end))
    for (let i = 0; i < Math.max(p.length, q.length); i += 1) {
      if (!q[i]) alone.push([p[i], 0])
      else if (!p[i]) alone.push([q[i], 1])
      else {
        const last = pairs.at(-1)
        if (!last || last[0] !== p[i] || last[1] !== q[i]) pairs.push([p[i], q[i]])
        pairedBefore.add(p[i])
        pairedAfter.add(q[i])
      }
    }
  }

  const collectSurviving = (segments, words, alnum, side, paired) => {
    const surviving = new Map()
    for (const seg of segments) {
      if (!touchedHunks.has(seg.hunk)) continue
      const start = words.starts[seg.lo]
      const end = words.ends[seg.hi - 1]
      let k = seg.lo
      for (const span of spansForRange(side.spans, start, end)) {
        // Only the words left inside this sentence count, not those of its neighbors in the same segment.
        while (k < seg.hi && words.ends[k] <= span.start) k += 1
        let hasAlnum = false
        for (let w = k; w < seg.hi && words.starts[w] < span.end && !hasAlnum; w += 1) hasAlnum = alnum[w]
        if (paired.has(span)) continue
        let info = surviving.get(span)
        if (!info) surviving.set(span, info = { hasAlnum: false, marks: [] })
        info.hasAlnum ||= hasAlnum
        info.marks.push({ start: Math.max(start, span.start), end: Math.min(end, span.end) })
      }
    }
    return surviving
  }

  const survivingBefore = collectSurviving(dels, leftWords, aAlnum, left, pairedBefore)
  const survivingAfter = collectSurviving(inss, rightWords, bAlnum, right, pairedAfter)

  const dropStrayPunct = (surviving, chars) => {
    const moved = new Map()
    for (const [span, info] of surviving) {
      if (info.hasAlnum && !longEnough(chars, span)) continue
      if (!equalCounts(chars, span)) continue
      surviving.delete(span)
      if (info.hasAlnum) moved.set(span, info)
    }
    return moved
  }
  const movedBefore = dropStrayPunct(survivingBefore, left.chars)
  const movedAfter = dropStrayPunct(survivingAfter, right.chars)

  // Pair sentences linked by cancelled runs (highest shared cancelled alnum first).
  const pairLinked = (befores, afters, accept) => {
    if (befores.size === 0 || afters.size === 0) return
    const links = new Map()
    for (const run of cancelled) {
      for (let k = 0; k < run.aHi - run.aLo; k += 1) {
        if (!aAlnum[run.aLo + k]) continue
        const p = spanAtOffset(left.spans, leftWords.starts[run.aLo + k])
        if (!p || !befores.has(p)) continue
        const q = spanAtOffset(right.spans, rightWords.starts[run.bLo + k])
        if (!q || !afters.has(q)) continue
        let row = links.get(p)
        if (!row) links.set(p, row = new Map())
        row.set(q, (row.get(q) ?? 0) + 1)
      }
    }
    const candidates = []
    for (const [p, row] of links) {
      for (const [q, weight] of row) candidates.push({ p, q, weight })
    }
    candidates.sort((x, y) => y.weight - x.weight || x.p.start - y.p.start || x.q.start - y.q.start)
    for (const { p, q } of candidates) {
      if (pairedBefore.has(p) || pairedAfter.has(q) || !accept(p, q)) continue
      pairedBefore.add(p)
      pairedAfter.add(q)
      befores.delete(p)
      afters.delete(q)
      pairs.push([p, q])
    }
  }
  pairLinked(movedBefore, movedAfter, alike)
  for (const [span, side] of alone) {
    if (!(side ? pairedAfter : pairedBefore).has(span)) (side ? survivingAfter : survivingBefore).set(span, { marks: span.marks })
  }

  // Inside a block that moved, two alike sentences can change places too. Then a sentence that both pages have once has
  // the one beside it before, and the other one after.
  const isListed = (side, span) => side === left
    ? pairedBefore.has(span) || survivingBefore.has(span) : pairedAfter.has(span) || survivingAfter.has(span)
  const placesOf = (side) => {
    const places = new Map()
    side.spans.forEach((span, k) => {
      const text = textOf(side.chars, span)
      if (!places.has(text)) places.set(text, [])
      places.get(text).push(k)
    })
    return places
  }
  const [placesBefore, placesAfter] = [placesOf(left), placesOf(right)]
  const pairInPlace = (p, q) => {
    if (!p || !q || isListed(left, p) || isListed(right, q)) return false
    pairedBefore.add(p)
    pairedAfter.add(q)
    pairs.push([p, q])
    return true
  }
  for (const [text, [k, ...more]] of placesBefore) {
    const [at, ...others] = placesAfter.get(text) ?? []
    if (at === undefined || more.length || others.length) continue
    for (const step of [1, -1]) {
      const [p, q] = [left.spans[k + step], right.spans[at + step]]
      if (!p || !q || !onlyMoved(left.chars, p) || !onlyMoved(right.chars, q) || !alike(p, q) || !pairInPlace(p, q)) continue
      const free = (side, places, like) => places.get(like)?.map((n) => side.spans[n]).find((span) => !isListed(side, span))
      pairInPlace(free(left, placesBefore, textOf(right.chars, q)), free(right, placesAfter, textOf(left.chars, p)))
    }
  }

  // A changed word can line up with the same word in a sentence that only moved. Dropping that sentence would then hide
  // the edit, so look at each sentence that is not reported and that the other page has more or less often. It may stay
  // out only if the reported sentences account for its words, and its words stand together as often on both pages.
  // Then only the order and the line breaks differ.
  const unexplained = new Map()
  const tally = (norm, words, by, spans) => {
    const add = (k) => unexplained.set(norm[k], (unexplained.get(norm[k]) ?? 0) + by)
    if (!spans) return norm.forEach((_, k) => add(k))
    for (const span of spans) for (let k = lowerBound(words.starts, span.start); words.starts[k] < span.end; k += 1) add(k)
  }
  tally(bNorm, rightWords, 1)
  tally(aNorm, leftWords, -1)
  const sameWords = ![...unexplained.values()].some(Boolean)
  tally(bNorm, rightWords, -1, new Set([...pairedAfter, ...survivingAfter.keys()]))
  tally(aNorm, leftWords, 1, new Set([...pairedBefore, ...survivingBefore.keys()]))

  const timesOnBoth = countPhrases(aNorm, bNorm)
  const reflowed = new Set()
  const recover = (side, words, norm, sign, paired, surviving) => {
    for (const span of side.spans) {
      if (paired.has(span) || surviving.has(span) || equalCounts(side.chars, span)) continue
      const from = lowerBound(words.starts, span.start)
      let to = from
      let explained = true
      for (; words.starts[to] < span.end; to += 1) if (unexplained.get(norm[to]) * sign > 0) explained = false
      surviving.set(span, { marks: [{ start: span.start, end: span.end }] })
      if ((explained || sameWords) && timesOnBoth(norm, from, to)) reflowed.add(span)
    }
  }
  recover(left, leftWords, aNorm, -1, pairedBefore, survivingBefore)
  recover(right, rightWords, bNorm, 1, pairedAfter, survivingAfter)

  pairLinked(survivingBefore, survivingAfter, (p, q) => !reflowed.has(p) || !reflowed.has(q))

  // The rest of the sentences that only wrap differently stay out.
  for (const span of reflowed) {
    survivingBefore.delete(span)
    survivingAfter.delete(span)
  }
  // An edited sentence that also moved has no words in common places, so look for its other version by its words.
  let tries = MAX_PAIR_TRIES
  for (const p of [...survivingBefore.keys()]) {
    for (const q of survivingAfter.keys()) {
      if ((tries -= 1) < 0) break
      if (!alike(p, q)) continue
      pairs.push([p, q])
      survivingBefore.delete(p)
      survivingAfter.delete(q)
      break
    }
  }
  for (const [p, info] of survivingBefore) {
    pairs.push([{ ...p, marks: info.marks }, undefined])
  }
  for (const [q, info] of survivingAfter) {
    pairs.push([undefined, { ...q, marks: info.marks }])
  }

  pairs.sort(([p1, q1], [p2, q2]) =>
    ((p1 ? p1.start : q1.start) - (p2 ? p2.start : q2.start))
    || ((p1 ? 0 : 1) - (p2 ? 0 : 1))
    || ((q1?.start ?? -1) - (q2?.start ?? -1)))

  const resolved = []
  const seen = new Set()
  for (const [p, q] of pairs) {
    const key = `${p ? p.start : -1}:${q ? q.start : -1}`
    if (seen.has(key)) continue
    seen.add(key)
    if (p && q) {
      const sub = compareText(left.chars.slice(p.start, p.end).join(''), right.chars.slice(q.start, q.end).join(''))
      if (sub.hunks.length === 0) continue
      resolved.push([
        { ...p, marks: sub.hunks.map((h) => ({ start: p.start + h.before.start, end: p.start + h.before.end })) },
        { ...q, marks: sub.hunks.map((h) => ({ start: q.start + h.after.start, end: q.start + h.after.end })) },
      ])
    } else {
      resolved.push([p, q])
    }
  }
  return { left, right, pairs: resolved }
}

function excerpt(chars, span) {
  if (!span) return { text: null, at: null, marks: [] }
  let { start, end, line, marks } = span
  if (end - start > 500) {
    start = Math.min(end - 498, Math.max(start, (marks[0]?.start ?? start) - 249))
    end = start + 498
  }
  // A line break reads as a space, except inside Chinese or Japanese text, where it stands for nothing.
  const isCjk = (k) => k >= start && k < end && CJK_CHAR.test(chars[k])
  const dropped = []
  let text = start > span.start ? '…' : ''
  const prefix = text.length
  for (let k = start; k < end; k += 1) {
    if (chars[k] !== '\n') text += chars[k]
    else if (isCjk(k + 1) && (isCjk(k - 1) || (chars[k - 1] === ',' && isCjk(k - 2)))) dropped.push(k)
    else text += ' '
  }
  if (end < span.end) text += '…'
  const placeOf = (at) => at - start + prefix - lowerBound(dropped, at)
  const visible = marks.filter((m) => m.start < end && m.end > start).map((m) => ({
    start: placeOf(Math.max(m.start, start)), end: placeOf(Math.min(m.end, end)),
  }))
  return { text, at: { line }, marks: visible }
}

/** Widen a word alignment to the sentences it touches, not the entire page or paragraph. */
export function changedSentences(before, after, { lines = 'soft', limit = 1000, cancelMoves = false } = {}) {
  const [a, b] = [before, after].map((text) => text.replace(/\r\n?/g, '\n'))
  const { hunks, aligned } = compareText(a, b)
  if (!hunks.length) return { aligned, textChanges: [], textChangesOmitted: 0 }

  let left
  let right
  let pairs
  const cancelled = cancelMoves && aligned && hunks.length > 1 ? cancelMovedBlocks(a, b, hunks, lines) : null
  if (cancelled) {
    ({ left, right, pairs } = cancelled)
  } else {
    left = split(a, lines)
    right = split(b, lines)
    pairs = []
    for (const hunk of hunks) {
      const p = left.touched(hunk.before)
      const q = right.touched(hunk.after)
      if (!p.length && q.length) {
        p.push(...left.adjacent(hunk.after.start > q[0].start, hunk.after.end < q.at(-1).end))
      }
      if (!q.length && p.length) {
        q.push(...right.adjacent(hunk.before.start > p[0].start, hunk.before.end < p.at(-1).end))
      }
      for (let i = 0; i < Math.max(p.length, q.length); i++) {
        const last = pairs.at(-1)
        if (!last || last[0] !== p[i] || last[1] !== q[i]) pairs.push([p[i], q[i]])
      }
    }
  }

  const textChanges = pairs.slice(0, Math.max(0, limit)).map(([p, q]) => {
    const x = excerpt(left.chars, p)
    const y = excerpt(right.chars, q)
    return { before: x.text, after: y.text, beforeAt: x.at, afterAt: y.at, marks: { before: x.marks, after: y.marks } }
  })
  return { aligned, textChanges, textChangesOmitted: pairs.length - textChanges.length }
}
