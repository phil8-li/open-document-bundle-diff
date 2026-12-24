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

/** One line: its text, the text without its whole numbers, and those numbers. */
function readLine(text) {
  const numbers = []
  const frame = text.replaceAll('\0', ' ').replace(NUMBER, (number) => {
    if (!isWhole(number)) return number
    numbers.push(Number(number))
    return '\0'
  })
  return { text, frame, numbers }
}

const add = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by)

/** What the pages of one version have in common: the lines that run through it, and those that count its pages. */
function readSide(pages, pageCount) {
  const lines = pages.map(({ text }) => (text ?? '').split(LINE_BREAK).map((line) => line.trim().replace(/\s+/g, ' ')).filter(Boolean).map(readLine))
  const withText = lines.filter((list) => list.length > 0).length

  // On how many pages each frame stands.
  const frames = new Map()
  for (const list of lines) for (const frame of new Set(list.map((line) => line.frame))) add(frames, frame)
  const repeated = new Set([...frames].filter(([, count]) => count >= 2 && count * 2 >= withText).map(([frame]) => frame))

  // A page number is as far from the place of its page on the other pages too, and a page count is equal on all of
  // them. The nth number of its kind on a page counts only if enough pages have n of them: a cell of a table can be
  // equal to the page number by chance.
  const enough = (count) => count >= 3 && count * 2 >= withText
  const running = lines.map((list) => list.filter((line) => line.numbers.length > 0 && enough(frames.get(line.frame))))
  const kindsOf = (line, index) => line.numbers.flatMap((number, slot) => [`${slot} ${number - index} ${line.frame}`, `${slot} = ${number} ${line.frame}`])
  const kinds = new Map()
  const tallies = running.map((list, i) => {
    const tally = new Map()
    for (const line of list) for (const kind of kindsOf(line, pages[i].index)) add(tally, kind)
    for (const [kind, count] of tally) for (let n = 1; n <= count; n += 1) add(kinds, `${n} ${kind}`)
    return tally
  })
  const lastNumber = new Map()
  for (const [i, list] of running.entries()) {
    for (const line of list) {
      const runs = kindsOf(line, pages[i].index).map((kind) => enough(kinds.get(`${tallies[i].get(kind)} ${kind}`)))
      line.isPage = line.numbers.map((_, slot) => runs[2 * slot])
      line.isEqual = line.numbers.map((_, slot) => runs[2 * slot + 1])
      line.numbers.forEach((number, slot) => line.isPage[slot] && lastNumber.set(line.frame, Math.max(number, lastNumber.get(line.frame) ?? 0)))
    }
  }
  // The lines that number the pages. Only such a line can also count them, and the count may leave out a cover.
  const numbering = running.map((list) => list.filter((line) => line.isPage.includes(true)))
  const isCount = (line, slot) => line.isEqual[slot] && (line.numbers[slot] === pageCount || line.numbers[slot] === lastNumber.get(line.frame))
  return { pages, pageCount, lines, repeated, numbering, isCount }
}

/** Whether only printed page numbers differ. */
function onlyNumbering(left, i, right, j) {
  if (left.rest[i] !== right.rest[j] || left.numbering[i].length !== right.numbering[j].length) return false
  const byFrame = (side, at) => [...side.numbering[at]].sort((x, y) => (x.frame < y.frame ? -1 : x.frame > y.frame ? 1 : 0))
  const [one, two] = [byFrame(left, i), byFrame(right, j)]
  const shift = right.pages[j].index - left.pages[i].index
  let changed = 0
  for (const [n, line] of one.entries()) {
    const other = two[n]
    if (line.frame !== other.frame) return false
    for (const [slot, number] of line.numbers.entries()) {
      const by = other.numbers[slot] - number
      if (by === 0) continue
      const moved = by === shift && line.isPage[slot] && other.isPage[slot]
      const counted = left.pageCount !== null && right.pageCount !== null && by === right.pageCount - left.pageCount &&
        left.isCount(line, slot) && right.isCount(other, slot)
      if (!moved && !counted) return false
      changed += 1
    }
  }
  // With no change in the text, something else on the page changed.
  return changed > 0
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
const isRival = (score, chosen) => isAsGood(score, chosen) || score > chosen - 0.1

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

/**
 * Pair the pages that no content key matches. `matched` and `inOrder` hold what the keys matched, as positions;
 * `keysInOrder` finds equal keys in the same order. Returns the pairs by rising position, and which pages without a
 * pair look like another open page.
 */
export function pairEditedPages({ before, after, beforeCount, afterCount, matched, inOrder, complete, keysInOrder }) {
  const [left, right] = [readSide(before, beforeCount), readSide(after, afterCount)]
  const sides = [left, right]
  const taken = [new Set(matched.keys()), new Set(matched.values())]
  const textOf = (side, i, keep) => side.lines[i].filter(keep).map((line) => line.text).join(' ')
  const isRepeated = (line) => left.repeated.has(line.frame) || right.repeated.has(line.frame)
  for (const side of sides) {
    side.rest = side.lines.map((_, i) => {
      const numbering = new Set(side.numbering[i])
      return textOf(side, i, (line) => !numbering.has(line))
    })
    side.body = side.lines.map((_, i) => textOf(side, i, (line) => !isRepeated(line)))
  }
  const count = wordCounter()
  const whole = sides.map((side) => {
    const known = []
    return (i) => (known[i] ??= count(side.lines[i], false))
  })
  const open = sides.map((side, s) => side.pages.flatMap((_, i) => (!taken[s].has(i) && side.lines[i].length > 0 && whole[s](i).total > 0 ? [i] : [])))
  const pairs = []
  const anchors = [...inOrder]
  const keep = (i, j, ambiguous) => {
    taken[0].add(i)
    taken[1].add(j)
    anchors.push([i, j])
    pairs.push({ i, j, ambiguous: ambiguous || !complete, similarity: similarity(whole[0](i), whole[1](j)), numberingOnly: onlyNumbering(left, i, right, j) })
  }
  /** Open pages between two neighbors that are paired, on both sides. */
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

  // First pages that differ in their numbering only, then pages that differ in lines that run through the document.
  for (const field of ['rest', 'body']) {
    const copies = sides.map((side) => {
      const count = new Map()
      side.lines.forEach((list, i) => list.length > 0 && add(count, side[field][i]))
      return count
    })
    for (const [one, two] of gaps()) {
      if (one.length === 0 || two.length === 0) continue
      for (const [x, y] of keysInOrder(one.map((i) => left[field][i]), two.map((j) => right[field][j]))) {
        const key = left[field][one[x]]
        // Nothing tells pages apart that hold no more than that.
        keep(one[x], two[y], key === '' || copies.some((count) => count.get(key) > 1))
      }
    }
  }

  // Then the others, by the share of their words. Lines that run through the document are no evidence.
  const words = sides.map((side) => {
    const known = []
    return (i) => (known[i] ??= count(side.lines[i].filter((line) => !isRepeated(line)), true))
  })
  const free = open.map((list, s) => list.filter((i) => !taken[s].has(i) && words[s](i).total > 0))
  let fits = [new Map(), new Map()]
  if (free[0].length > 0 && free[1].length > 0) {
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
    const isFree = free.map((list) => new Set(list))
    fits = rivals.map((side, s) => new Map([...side].map(([i, found]) => [i, found.filter(([j]) => isFree[1 - s].has(j))])))
    const best = fits.map((side) => new Map([...side].map(([i, found]) => [i, found.reduce((top, [, score]) => Math.max(top, score), 0)])))
    const options = []
    for (const [one, two] of gaps()) {
      const inGap = new Set(two)
      for (const i of one) {
        for (const [j, score] of fits[0].get(i) ?? []) {
          if (inGap.has(j) && isAsGood(score, best[0].get(i)) && isAsGood(score, best[1].get(j))) options.push({ i, j, score })
        }
      }
    }
    const hasRival = (found, chosen, score) => found.some(([at, other]) => at !== chosen && isRival(other, score))
    for (const { i, j, score } of bestInOrder(options, after.length)) {
      keep(i, j, !searched || hasRival(rivals[0].get(i), j, score) || hasRival(rivals[1].get(j), i, score))
    }
  }
  const sideOf = { before: 0, after: 1 }
  return {
    pairs: pairs.sort((x, y) => x.i - y.i),
    hasWords: (side, at) => whole[sideOf[side]](at).total > 0,
    fitsElsewhere: (side, at) => (fits[sideOf[side]].get(at) ?? []).some(([other]) => !taken[1 - sideOf[side]].has(other)),
  }
}
