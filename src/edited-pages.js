import { readWords } from './text.js'

// Pairs pages by the words on them, for `comparePdfPages` with `matchEdited`. A pair is a proposal: it says which page
// a page became, never that the two are the same.

// Below this share of common words, two pages are not taken for two versions of one page.
const MIN_SIMILARITY = 0.6
// Steps of the search for pages with common words. Up to it, every pair with enough common words is found.
const MAX_STEPS = 20_000_000
// Above it, a page is only compared with this many pages, found by words that no more than this many pages hold.
const RARE = 8

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
// Whole numbers. An amount, a time and a section number such as 3.1 are not counted.
const NUMBER = /\d+(?:[.,:'’]\d+)*/g
const isWhole = (number) => /^\d{1,9}$/.test(number)
const HAS_WORD = /[\p{L}\p{N}]/u

/** One line: its text, a number for its frame, which is the text without its whole numbers, and those as printed. */
function readLine(text, frameIds) {
  const numbers = []
  const frame = text.replaceAll('\0', '\0z').replace(NUMBER, (number) => {
    if (!isWhole(number)) return number
    numbers.push(number)
    return '\0#'
  })
  if (!frameIds.has(frame)) frameIds.set(frame, frameIds.size)
  return { text, frame: frameIds.get(frame), numbers }
}

/**
 * One line in a text that is compared: what it says, or a mark for its frame, for a line whose numbers may differ. In what
 * a line says, `z` follows each `\0`, so nothing reads like a mark.
 */
const markLine = ({ text, frame }, isFrame) => (isFrame ? `\0${frame};` : text.replaceAll('\0', '\0z'))

const add = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by)

/**
 * For each of these values, whether enough pages hold it as often as its own page does. `places` says on which page each
 * value stands, in page order.
 */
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

/** What the pages of one version have in common: the lines that run through it, and those that count its pages. */
function readSide(pages, pageCount, frameIds) {
  const lines = pages.map(({ text }) => (text ?? '').split(LINE_BREAK).map((line) => line.trim().replace(/\s+/g, ' ')).filter(Boolean).map((line) => readLine(line, frameIds)))
  const withText = lines.filter((list) => list.length > 0).length

  // On how many pages each frame stands.
  const frames = new Map()
  for (const list of lines) for (const frame of new Set(list.map((line) => line.frame))) add(frames, frame)
  const repeated = new Set([...frames].filter(([, count]) => count >= 2 && count * 2 >= withText).map(([frame]) => frame))

  // A page number is as far from the place of its page on the other pages too, and a page count is equal on all of
  // them. The nth number of its kind on a page counts only if enough pages have n of them: a cell of a table can be
  // equal to the page number by chance. Each number of a frame is looked at alone, so memory stays small.
  const enough = (count) => count >= 3 && count * 2 >= withText
  const running = lines.map((list) => list.filter((line) => line.numbers.length > 0 && enough(frames.get(line.frame))))
  const byFrame = Map.groupBy(running.flatMap((list, i) => list.map((line) => ({ line, place: pages[i].index }))), ({ line }) => line.frame)
  const lastNumber = new Map()
  for (const [frame, entries] of byFrame) {
    const places = entries.map(({ place }) => place)
    const slots = entries[0].line.numbers.map((_, slot) => {
      const numbers = entries.map(({ line }) => Number(line.numbers[slot]))
      const isPage = runThrough(places, numbers.map((number, n) => number - places[n]), enough)
      numbers.forEach((number, n) => isPage[n] && lastNumber.set(frame, Math.max(number, lastNumber.get(frame) ?? 0)))
      return { isPage, isEqual: runThrough(places, numbers, enough) }
    })
    entries.forEach(({ line }, n) => {
      line.isPage = slots.map(({ isPage }) => isPage[n])
      line.isEqual = slots.map(({ isEqual }) => isEqual[n])
    })
  }
  // The lines that number the pages. Only such a line can also count them, and the count may leave out a cover.
  const numbering = running.map((list) => list.filter((line) => line.isPage.includes(true)))
  const isCount = (line, slot) => line.isEqual[slot] && [pageCount, lastNumber.get(line.frame)].includes(Number(line.numbers[slot]))
  return { pages, pageCount, lines, repeated, numbering, isCount }
}

/** Whether two numbers are written alike: 9 and 10, or 09 and 10, but not 09 and 9. */
const isWrittenAlike = (one, two) => one.length === two.length || ![one, two].some((number) => number.length > 1 && number[0] === '0')

/** Whether only printed page numbers differ. On sides with a page that is missing or unread, that can't be proven. */
function onlyNumbering(left, i, right, j) {
  // Only a line that numbers the pages of both versions may differ. Everything else must be the same text around it: a
  // heading can run through one version and just miss half of the pages of the other.
  const known = new Set(right.numbering[j].map(({ frame }) => frame))
  const frames = new Set(left.numbering[i].map(({ frame }) => frame).filter((frame) => known.has(frame)))
  const [one, two] = [left.lines[i], right.lines[j]].map((list) => list.filter(({ frame }) => frames.has(frame)))
  const around = (list) => list.map((line) => markLine(line, frames.has(line.frame))).join(' ')
  if (one.length !== two.length || around(left.lines[i]) !== around(right.lines[j])) return false
  const shift = right.pages[j].index - left.pages[i].index
  let changed = 0
  for (const [n, line] of one.entries()) {
    const other = two[n]
    if (line.frame !== other.frame) return false
    for (const [slot, number] of line.numbers.entries()) {
      if (other.numbers[slot] === number) continue
      const by = other.numbers[slot] - number
      const moved = by === shift && line.isPage[slot] && other.isPage[slot]
      const counted = by === right.pageCount - left.pageCount && left.isCount(line, slot) && right.isCount(other, slot)
      if (by === 0 || !(moved || counted) || !isWrittenAlike(number, other.numbers[slot])) return false
      changed += 1
    }
  }
  // With no change in the text, something else on the page changed.
  return changed > 0
}

/**
 * Whether two pages with the same words, but for the numbers in running lines, only got new page numbers. Unlike
 * `onlyNumbering` this proves nothing about those numbers, so it also helps with one or two pages.
 */
function followsPage(left, i, right, j, isRepeated) {
  const [one, two] = [left.lines[i], right.lines[j]].map((list) => list.filter(isRepeated).flatMap((line) => line.numbers))
  const steps = [right.pages[j].index - left.pages[i].index]
  // An incomplete side has no page count.
  if (left.pageCount !== null && right.pageCount !== null) steps.push(right.pageCount - left.pageCount)
  return one.length === two.length && one.every((number, n) => number === two[n] || (steps.includes(two[n] - number) && isWrittenAlike(number, two[n])))
}

/** How often each word stands in a text, as two lists in the order of their numbers. Large documents have millions. */
function pack(words, total) {
  const ids = Int32Array.from(words.keys()).sort()
  return { ids, counts: ids.map((id) => words.get(id)), total }
}

/**
 * Numbers for words, and counts of them. Signs are not words. With `inPairs`, each two words that follow each other
 * count as well: unrelated pages share many plain words, but seldom in the same order.
 */
function wordCounter() {
  const ids = new Map()
  const pairs = new Map()
  let next = 0
  const idOf = (word) => {
    let id = ids.get(word)
    if (id === undefined) {
      id = /[\p{L}\p{N}]/u.test(word) ? next++ : -1
      ids.set(word, id)
    }
    return id
  }
  return (lines, inPairs) => {
    const words = new Map()
    let total = 0
    let last = -1
    for (const line of lines) {
      line.words ??= readWords(line.text).values.map(idOf).filter((id) => id !== -1)
      for (const id of line.words) {
        add(words, id)
        total += 1
        if (inPairs && last !== -1) {
          const key = last * 2 ** 26 + id
          let pair = pairs.get(key)
          if (pair === undefined) pairs.set(key, pair = next++)
          add(words, pair)
          total += 1
        }
        last = id
      }
    }
    return pack(words, total)
  }
}

function similarity(left, right) {
  let common = 0
  for (let i = 0, j = 0; i < left.ids.length && j < right.ids.length;) {
    const by = left.ids[i] - right.ids[j]
    if (by === 0) common += Math.min(left.counts[i], right.counts[j])
    if (by <= 0) i += 1
    if (by >= 0) j += 1
  }
  return (2 * common) / (left.total + right.total)
}

/** For each word of `wanted` pages of one side, the pages of the other side that hold it. */
function indexWords(list, pages, others, wanted) {
  const index = new Map()
  for (const at of wanted) for (const word of others[at].ids) if (!index.has(word)) index.set(word, [])
  for (const at of pages) for (const word of list[at].ids) index.get(word)?.push(at)
  return index
}

/**
 * For each page in `from`, the pages of the other side that share enough words with it, as [page, similarity]. Null
 * if that takes too long. The plain words that most pages hold are followed last or not at all: pages with enough
 * words in common also share some of the rarest ones ("prefix filtering", Chaudhuri, Ganti and Kaushik, 2006).
 */
function similarPages(from, list, others, index, budget) {
  const found = new Map()
  for (const at of from) {
    const page = list[at]
    const spread = page.ids.map((word) => index.get(word).length)
    // With a share of s, at least s / (2 - s) of the words are common ones. All but `few` of them may be the plainest.
    const common = Math.ceil((MIN_SIMILARITY / (2 - MIN_SIMILARITY)) * page.total - 1e-9)
    const few = Math.max(1, Math.floor(common / 4))
    let left = page.total - common + few
    const votes = new Map()
    for (const n of [...page.ids.keys()].sort((x, y) => spread[x] - spread[y])) {
      if (left <= 0) break
      left -= page.counts[n]
      budget.steps -= 1 + spread[n]
      if (budget.steps < 0) return null
      for (const other of index.get(page.ids[n])) add(votes, other, page.counts[n])
    }
    const candidates = [...votes].filter(([, shared]) => shared >= few)
    budget.steps -= candidates.length * page.ids.length
    if (budget.steps < 0) return null
    found.set(at, candidates.map(([other]) => [other, similarity(page, others[other])]).filter(([, score]) => score >= MIN_SIMILARITY))
  }
  return found
}

/** The same with a fixed number of steps for each page: only the few pages that share the most rare words with it. */
function likelyPages(from, list, others, index) {
  return new Map(from.map((at) => {
    const votes = new Map()
    for (const word of list[at].ids) if (index.get(word).length <= RARE) for (const other of index.get(word)) add(votes, other)
    const likely = [...votes].sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, RARE)
    return [at, likely.map(([other]) => [other, similarity(list[at], others[other])]).filter(([, score]) => score >= MIN_SIMILARITY)]
  }))
}

// A page fits clearly worse than the best one if at least twice as many of its words differ.
const isAsGood = (score, best) => 1 - score <= 2 * (1 - best) + 1e-9
// A pair is only sure if every other page also has a tenth of its words less in common.
export const isRival = (score, chosen) => isAsGood(score, chosen) || score > chosen - 0.1

/** Pairs in page order with the highest sum of scores. `options` lists [i, j, score, ...] by rising i. */
function bestInOrder(options, size) {
  // Fenwick tree: the best list that ends before each after page. Whole numbers, so that sums are exact.
  const tree = Array(size + 1).fill(null)
  const best = (end) => {
    let found = null
    for (let n = end; n > 0; n -= n & -n) if (tree[n] && tree[n].sum > (found?.sum ?? 0)) found = tree[n]
    return found
  }
  for (let from = 0, to = 0; from < options.length; from = to) {
    while (to < options.length && options[to].i === options[from].i) to += 1
    // Read all of them before writing, so that one before page is used once.
    const nodes = options.slice(from, to).map((option) => {
      const previous = best(option.j)
      return { option, previous, sum: (previous?.sum ?? 0) + Math.round(option.score * 1e6) }
    })
    for (const node of nodes) for (let n = node.option.j + 1; n <= size; n += n & -n) if (!tree[n] || node.sum > tree[n].sum) tree[n] = node
  }
  const chosen = []
  for (let node = best(size); node; node = node.previous) chosen.push(node.option)
  return chosen.reverse()
}

/** Tracks non-crossing pairs so a candidate can be tested in O(log n). */
function crossingTracker(size) {
  const maxBefore = new Int32Array(size + 1).fill(-1)
  const minAfter = new Int32Array(size + 1).fill(0x7fffffff)
  const addPair = (i, j) => {
    for (let n = i + 1; n <= size; n += n & -n) if (j > maxBefore[n]) maxBefore[n] = j
    for (let n = size - i; n <= size; n += n & -n) if (j < minAfter[n]) minAfter[n] = j
  }
  const crosses = (i, j) => {
    for (let n = i; n > 0; n -= n & -n) if (maxBefore[n] > j) return true
    for (let n = size - i - 1; n > 0; n -= n & -n) if (minAfter[n] < j) return true
    return false
  }
  return { addPair, crosses }
}

const hasRival = (found, chosen, score) => found.some(([at, other]) => at !== chosen && isRival(other, score))

/**
 * Pair the pages that no content key matches. `matched` and `inOrder` hold what the keys matched, as positions;
 * `keysInOrder` finds equal keys in the same order. Returns the pairs by rising position, and which pages without a
 * pair look like another open page. A pair that is not in page order has `moved`.
 */
export function pairEditedPages({ before, after, beforeCount, afterCount, matched, inOrder, complete, keysInOrder, matchMovedEdited = false }) {
  const frameIds = new Map()
  const [left, right] = [readSide(before, beforeCount, frameIds), readSide(after, afterCount, frameIds)]
  const sides = [left, right]
  const taken = [new Set(matched.keys()), new Set(matched.values())]
  const isRepeated = (line) => left.repeated.has(line.frame) || right.repeated.has(line.frame)
  for (const side of sides) {
    const textOf = (keep) => side.lines.map((list, i) => list.filter((line) => keep(line, i)).map((line) => line.text).join(' '))
    const numbering = side.numbering.map((list) => new Set(list))
    // Three texts of a page: without the lines that number it, without all running lines, and without only the numbers
    // in those. Pages of which the first is equal differ in no more than their numbering.
    side.rest = textOf((line, i) => !numbering[i].has(line))
    side.body = textOf((line) => !isRepeated(line))
    side.frame = side.lines.map((list) => list.map((line) => markLine(line, isRepeated(line))).join(' '))
    // Nothing on such a page tells it from another one.
    side.isBare = side.body.map((text) => !HAS_WORD.test(text))
    // On how many pages each text stands.
    side.copies = Object.fromEntries(['rest', 'body', 'frame'].map((field) => [field, new Map()]))
    for (const [field, copies] of Object.entries(side.copies)) side.lines.forEach((list, i) => list.length > 0 && add(copies, side[field][i]))
  }
  const isUnique = (field, text) => sides.every((side) => side.copies[field].get(text) === 1)
  const count = wordCounter()
  const whole = sides.map((side) => {
    const known = []
    return (i) => (known[i] ??= count(side.lines[i], false))
  })
  const open = sides.map((side, s) => side.pages.flatMap((_, i) => (!taken[s].has(i) && side.lines[i].length > 0 && whole[s](i).total > 0 ? [i] : [])))
  const pairs = []
  // The pairs that later ones must keep order with.
  const anchors = []
  const keep = (i, j, { ambiguous = false, moved = false } = {}) => {
    const score = similarity(whole[0](i), whole[1](j))
    if (score === 0) return
    taken[0].add(i)
    taken[1].add(j)
    if (!moved) anchors.push([i, j])
    pairs.push({ i, j, moved, ambiguous: ambiguous || !complete, similarity: score, numberingOnly: complete && onlyNumbering(left, i, right, j) })
  }
  /** Open pages between two anchors, on both sides. */
  const gaps = () => {
    anchors.sort((x, y) => x[0] - y[0])
    const lists = sides.map((side, s) => {
      const parts = Array.from({ length: anchors.length + 1 }, () => [])
      let n = 0
      for (const i of open[s]) {
        while (n < anchors.length && anchors[n][s] < i) n += 1
        if (!taken[s].has(i)) parts[n].push(i)
      }
      return parts
    })
    return lists[0].map((list, n) => [list, lists[1][n]])
  }
  /** Pair the open pages in each gap that `isWanted` picks and that `keyOf` says are equal, in page order. No such pair is sure. */
  const pairCopies = (isWanted, keyOf) => {
    for (const gap of gaps()) {
      const [one, two] = gap.map((list, s) => list.filter((i) => isWanted(sides[s], i)))
      if (one.length === 0 || two.length === 0) continue
      for (const [x, y] of keysInOrder(one.map((i) => keyOf(left, i)), two.map((j) => keyOf(right, j)))) keep(one[x], two[y], { ambiguous: true })
    }
  }

  // Pages that stand on one page of each side only, and are equal: by their key, by all of their words but for page
  // numbers, by all but the lines that number pages, or by all but the running lines.
  const contents = [before, after].map((pages) => {
    const copies = new Map()
    for (const { content } of pages) add(copies, content)
    return copies
  })
  const isOnly = (i) => contents.every((copies) => copies.get(before[i].content) === 1) && !(left.lines[i].length > 0 && left.isBare[i])
  const equal = [...matched].filter(([i]) => isOnly(i)).map(([i, j]) => ({ i, j, score: 1, known: true }))
  const held = [new Set(), new Set()]
  for (const field of ['frame', 'rest', 'body']) {
    const places = new Map(open[1].map((j) => [right[field][j], j]))
    for (const i of open[0]) {
      const j = places.get(left[field][i])
      if (j === undefined || held[0].has(i) || held[1].has(j) || left.isBare[i] || !isUnique(field, left[field][i])) continue
      const isSame = field === 'frame' && followsPage(left, i, right, j, isRepeated)
      if (field === 'frame' && !isSame) continue
      held[0].add(i)
      held[1].add(j)
      equal.push({ i, j, score: 1, isSame })
    }
  }
  // Copies of one page wait. Which one became which is not known, so they must not keep other pages apart.
  for (const [s, side] of sides.entries()) {
    const isCopy = (i, field) => sides.every(({ copies }) => copies[field].has(side[field][i])) && !isUnique(field, side[field][i])
    for (const i of open[s]) if (!side.isBare[i] && (isCopy(i, 'rest') || isCopy(i, 'body'))) held[s].add(i)
  }

  // The others are compared by the share of their words. Lines that run through the document are no evidence.
  const words = sides.map((side) => {
    const known = []
    return (i) => (known[i] ??= count(side.lines[i].filter((line) => !isRepeated(line)), true))
  })
  let fits = [new Map(), new Map()]
  let lastRivals = [new Map(), new Map()]
  let lastSearched = true
  /** Pages with enough words in common that are in one gap, as options for `bestInOrder`. */
  const similarOptions = (isHeld) => {
    const free = open.map((list, s) => list.filter((i) => !taken[s].has(i) && !sides[s].isBare[i] && !isHeld[s].has(i)))
    if (free[0].length === 0 || free[1].length === 0) return []
    const all = sides.map((side) => side.pages.map((_, i) => i))
    const lists = all.map((list, s) => list.map((i) => words[s](i)))
    const search = (find, targets, budget) => {
      const indexes = lists.map((list, s) => indexWords(list, targets[s], lists[1 - s], free[1 - s]))
      return [0, 1].map((s) => find(free[s], lists[s], lists[1 - s], indexes[1 - s], budget))
    }
    // Pages that are taken can't be paired, but they can make a pair unsure.
    let rivals = search(similarPages, all, { steps: MAX_STEPS })
    const searched = !rivals.includes(null)
    if (!searched) rivals = search(likelyPages, free)
    lastRivals = rivals
    lastSearched = searched
    const isFree = free.map((list) => new Set(list))
    fits = rivals.map((side, s) => new Map([...side].map(([i, found]) => [i, found.filter(([j]) => isFree[1 - s].has(j))])))
    const best = fits.map((side) => new Map([...side].map(([i, found]) => [i, found.reduce((top, [, score]) => Math.max(top, score), 0)])))
    return gaps().flatMap(([one, two]) => {
      const inGap = new Set(two)
      return one.flatMap((i) => (fits[0].get(i) ?? []).filter(([j, score]) => inGap.has(j) && isAsGood(score, best[0].get(i)) && isAsGood(score, best[1].get(j))).map(([j, score]) => (
        { i, j, score, ambiguous: !searched || hasRival(rivals[0].get(i), j, score) || hasRival(rivals[1].get(j), i, score) })))
    })
  }
  const pairBest = (options) => {
    for (const option of bestInOrder(options.sort((x, y) => x.i - y.i), after.length)) {
      if (option.known) anchors.push([option.i, option.j])
      else keep(option.i, option.j, option)
    }
  }
  pairBest([...equal, ...similarOptions(held)])
  // A page with words that stand on no other page can't be mistaken for one, so it is paired wherever it went, like a
  // page with an equal key.
  for (const { i, j, isSame } of equal) if (isSame && !taken[0].has(i)) keep(i, j, { moved: true })
  if (open.some((list, s) => list.some((i) => held[s].has(i) && !taken[s].has(i)))) {
    for (const field of ['rest', 'body']) pairCopies((side, i) => !side.isBare[i], (side, i) => side[field][i])
    pairBest(similarOptions([new Set(), new Set()]))
  }
  // Second pass: pair remaining open, non-bare pages even when they crossed an anchor.
  if (matchMovedEdited && before.length > 0 && after.length > 0) {
    const candidates = []
    const seen = lastSearched ? null : new Set()
    const width = after.length
    const push = (i, j, score) => {
      if (taken[0].has(i) || taken[1].has(j) || left.isBare[i] || right.isBare[j] || score < MIN_SIMILARITY) return
      if (seen !== null) {
        const key = i * width + j
        if (seen.has(key)) return
        seen.add(key)
      }
      candidates.push({ i, j, score })
    }
    for (const [i, found] of fits[0]) for (const [j, score] of found) push(i, j, score)
    if (!lastSearched) for (const [j, found] of fits[1]) for (const [i, score] of found) push(i, j, score)
    if (candidates.length > 0) {
      candidates.sort((x, y) =>
        y.score - x.score ||
        Math.abs(before[x.i].index - after[x.j].index) - Math.abs(before[y.i].index - after[y.j].index) ||
        x.i - y.i ||
        x.j - y.j,
      )
      const tracker = crossingTracker(before.length)
      for (const [x, y] of anchors) tracker.addPair(x, y)
      for (const [x, y] of inOrder) tracker.addPair(x, y)
      const hasOtherCopy = (i, j) =>
        contents[0].get(before[i].content) > 1 ||
        contents[1].get(after[j].content) > 1 ||
        ['rest', 'body'].some((field) => {
          const a = left[field][i]
          const b = right[field][j]
          return (
            left.copies[field].get(a) > 1 ||
            right.copies[field].get(b) > 1 ||
            (a !== b && (right.copies[field].has(a) || left.copies[field].has(b)))
          )
        })
      // In non-increasing score order, the first open pair on both endpoints is each endpoint's best open fit.
      for (const { i, j, score } of candidates) {
        if (taken[0].has(i) || taken[1].has(j)) continue
        const moved = tracker.crosses(i, j)
        const ambiguous =
          !lastSearched ||
          !complete ||
          hasOtherCopy(i, j) ||
          hasRival(lastRivals[0].get(i) ?? [], j, score) ||
          hasRival(lastRivals[1].get(j) ?? [], i, score)
        keep(i, j, { ambiguous, moved })
        if (!moved && taken[0].has(i)) tracker.addPair(i, j)
      }
    }
  }
  // Last the pages with nothing but running lines, in the places that are left.
  for (const keyOf of [(side, i) => side.rest[i], () => '']) pairCopies((side, i) => side.isBare[i], keyOf)

  pairs.sort((x, y) => x.i - y.i)
  // A pair can also go past pages that a key matched. Then it is not in their order.
  let next = 0
  for (const pair of pairs) {
    while (next < inOrder.length && inOrder[next][0] < pair.i) next += 1
    if (inOrder[next - 1]?.[1] > pair.j || inOrder[next]?.[1] < pair.j) pair.moved = true
  }
  const sideOf = { before: 0, after: 1 }
  const bareLeft = open.map((list, s) => new Set(list.filter((i) => !taken[s].has(i) && sides[s].isBare[i]).map((i) => sides[s].rest[i])))
  return {
    pairs,
    hasWords: (side, at) => whole[sideOf[side]](at).total > 0,
    /** Whether a page of the other side has the same words. Which page this one is, is then not known. */
    hasCopy: (side, at) => {
      const [one, two] = side === 'before' ? sides : [right, left]
      return whole[sideOf[side]](at).total > 0 && (two.copies.rest.has(one.rest[at]) || (!one.isBare[at] && two.copies.body.has(one.body[at])))
    },
    /** Whether such a page, or a similar one, is not paired either. */
    fitsElsewhere: (side, at) => {
      const s = sideOf[side]
      if (sides[s].isBare[at]) return whole[s](at).total > 0 && bareLeft[1 - s].has(sides[s].rest[at])
      return (fits[s].get(at) ?? []).some(([other]) => !taken[1 - s].has(other))
    },
  }
}
