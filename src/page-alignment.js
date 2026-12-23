import { isNonEmptyString, isPlainObject, isRecordObject } from './validation.js'

// A suggestion needs this share of a page's number weight on the other page, and a lead this large
// over the next best page. Tuned on fixtures/alignment/dev.json only.
const MIN_SHARE = 0.6
const MIN_LEAD = 0.25
// Fewer matching numbers than this can agree by chance.
const MIN_SHARED = 3
// Options listed for one ambiguous group.
const MAX_OPTIONS = 100

// --- reading a page ---------------------------------------------------------

function parseTables(tables) {
  if (tables === null) return null
  if (!Array.isArray(tables)) throw new Error('invalid page')
  return tables.map((table) => {
    const { rows, columns } = isRecordObject(table) ? table : {}
    if (![rows, columns].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('invalid page')
    return { rows, columns }
  })
}

function parseSide(set) {
  if (!isRecordObject(set)) throw new Error('invalid page set')
  const { document, version, complete, pages, language = null } = set
  if (!isNonEmptyString(document) || !isNonEmptyString(version) || typeof complete !== 'boolean' || !Array.isArray(pages)) {
    throw new Error('invalid page set')
  }
  if (language !== null && !isNonEmptyString(language)) throw new Error('invalid page set')
  const seen = new Set()
  const parsed = pages.map((page) => {
    if (!isRecordObject(page)) throw new Error('invalid page')
    const { index, content, text = null, headings = null, tables = null } = page
    if (!Number.isSafeInteger(index) || index < 0) throw new Error('invalid page')
    if (content !== null && !isNonEmptyString(content)) throw new Error('invalid page')
    if (text !== null && typeof text !== 'string') throw new Error('invalid page')
    if (headings !== null && (!Number.isSafeInteger(headings) || headings < 0)) throw new Error('invalid page')
    if (seen.has(index)) throw new Error('duplicate page index')
    seen.add(index)
    return { index, content, text, headings, tables: parseTables(tables) }
  }).sort((a, b) => a.index - b.index)
  if (complete && parsed.some((page, i) => page.index !== i)) throw new Error('invalid page set')

  const months = monthNumbers(language)
  const lines = parsed.map((page) => (page.text ?? '').normalize('NFKC').split('\n').map((line) => line.trim()).filter(Boolean))
  dropPageNumbers(lines)
  return {
    document, version, complete, language,
    pages: parsed.map((page, i) => ({
      ...page,
      readable: page.content !== null && page.text !== null,
      facts: countFacts(lines[i].join('\n'), months),
    })),
  }
}

// Month names of the stated language, so "March 5" and "3月5日" both hold a 3.
function monthNumbers(language) {
  const names = new Map()
  if (language === null) return names
  let format
  try {
    format = new Intl.DateTimeFormat(language, { month: 'long', day: 'numeric', timeZone: 'UTC' })
  } catch {
    throw new Error('invalid page set')
  }
  for (let month = 0; month < 12; month += 1) {
    const name = format.formatToParts(Date.UTC(2026, month, 5)).find((part) => part.type === 'month').value
    if (!/\d/.test(name)) names.set(name.toLowerCase(), `${month + 1}`)
  }
  return names
}

/** Remove a first or last line that only counts pages, because the count shifts when a page is added. */
function dropPageNumbers(pages) {
  for (const at of [0, -1]) {
    const groups = new Map()
    pages.forEach((lines, index) => {
      const line = lines.at(at)
      for (const [digits] of line?.matchAll(/\d+/g) ?? []) {
        const key = JSON.stringify([line.replace(/\d+/g, '#'), Number(digits) - index])
        groups.set(key, new Set(groups.get(key)).add(index))
      }
    })
    const running = [...groups.values()].filter((indexes) => indexes.size >= 3 && indexes.size * 2 >= pages.length)
    for (const index of new Set(running.flatMap((indexes) => [...indexes]))) {
      if (at === 0) pages[index].shift()
      else pages[index].pop()
    }
  }
}

/**
 * Count what two languages write alike. A number is kept as its digits, because "1,250.5" and
 * "1.250,5" differ only in their separators.
 */
function countFacts(text, months) {
  const facts = new Map()
  const add = (fact) => facts.set(fact, (facts.get(fact) ?? 0) + 1)
  const take = (pattern, read) => {
    text = text.replace(pattern, (...match) => {
      const fact = read(...match)
      if (fact === null) return match[0]
      add(fact)
      return ' '
    })
  }
  take(/(?<![\p{L}\d])[A-Za-z]{1,6}-?\d+(?:-\d+)*(?![\p{L}\d])/gu, (code) => code.toUpperCase())
  take(/(上午|下午|晚上)?(?<!\d)(\d{1,2}):(\d{2})(?!\d)(?:\s*([ap])\.?\s?m\b\.?)?/gi, (_, chinese, hour, minute, half) => {
    const late = /下午|晚上/.test(chinese ?? '') || /p/i.test(half ?? '')
    const early = chinese === '上午' || /a/i.test(half ?? '')
    const h = Number(hour) % (late || early ? 12 : 24) + (late ? 12 : 0)
    return `${h}:${minute}`
  })
  take(/(?<![\d.])(\d{1,12}(?:\.\d{1,6})?)\s{0,2}([万亿])/g, (_, number, unit) => `${Math.round(Number(number) * (unit === '万' ? 1e4 : 1e8))}`)
  if (months.size > 0) {
    take(/(?<!\p{L})(\p{L}{3,20})(?=\.?\s{1,3}\d)|(?<=\d(?:\.|\s{1,3}de)?\s{1,3})(\p{L}{3,20})(?!\p{L})/gu, (_, before, after) => months.get((before ?? after).toLowerCase()) ?? null)
  }
  take(/\d+(?:[.,]\d+)*/g, (number) => number.replace(/[.,]/g, ''))
  return facts
}

// --- comparing pages --------------------------------------------------------

/** A number found on few pages says more than one found on many. */
function weigher(left, right) {
  const [a, b] = [left, right].map(({ pages }) => {
    const spread = new Map()
    for (const page of pages) for (const fact of page.facts.keys()) spread.set(fact, (spread.get(fact) ?? 0) + 1)
    return spread
  })
  const pages = Math.max(left.pages.length, right.pages.length)
  return (fact) => Math.log((pages + 1) / Math.max(a.get(fact) ?? 1, b.get(fact) ?? 1))
}

function overlap(a, b, weight) {
  const shared = new Map()
  let total = 0
  for (const [fact, count] of a) {
    const both = Math.min(count, b.get(fact) ?? 0)
    if (both === 0) continue
    shared.set(fact, both)
    total += both * weight(fact)
  }
  return { shared, total }
}

function without(facts, taken) {
  const rest = new Map()
  for (const [fact, count] of facts) {
    const left = count - (taken.get(fact) ?? 0)
    if (left > 0) rest.set(fact, left)
  }
  return rest
}

const sum = (facts, weight) => [...facts].reduce((total, [fact, count]) => total + count * weight(fact), 0)

/** The best page for `page`, the runner-up score, and the pages that fit about as well. */
function rank(scores) {
  const order = scores.map((score, at) => ({ at, score })).filter((entry) => entry.score > 0).sort((x, y) => y.score - x.score || x.at - y.at)
  const best = order[0] ?? null
  return { best, close: best ? order.filter((entry) => entry.score > best.score - MIN_LEAD).map((entry) => entry.at) : [] }
}

function pairPages(a, b, weight) {
  const sizes = [a, b].map((pages) => pages.map((page) => sum(page.facts, weight)))
  const shared = a.map((page) => b.map((other) => overlap(page.facts, other.facts, weight)))
  const enough = (found) => found.shared.size >= MIN_SHARED
  const alike = a.map((_, i) => b.map((__, j) => (enough(shared[i][j]) ? (2 * shared[i][j].total) / (sizes[0][i] + sizes[1][j]) : 0)))
  const rows = alike.map((scores) => rank(scores))
  const columns = b.map((_, j) => rank(alike.map((scores) => scores[j])))

  const pairs = []
  const ambiguous = []
  rows.forEach(({ best, close }, i) => {
    if (!best || best.score < MIN_SHARE) return
    const back = columns[best.at]
    if (close.length > 1 || back.close.length > 1) ambiguous.push({ left: back.close, right: close })
    else if (back.best.at === i) pairs.push({ i, j: best.at, relation: 'single' })
  })

  // A page that needed several pages in the other language. Shared numbers that occur on no other page
  // tie it to each of them, once the numbers of an accepted pair are used up.
  const uncertain = { left: new Set(ambiguous.flatMap((g) => g.left)), right: new Set(ambiguous.flatMap((g) => g.right)) }
  const count = (pages) => {
    const spread = new Map()
    for (const page of pages) for (const fact of page.facts.keys()) spread.set(fact, (spread.get(fact) ?? 0) + 1)
    return spread
  }
  const [onLeft, onRight] = [count(a), count(b)]
  const only = (fact) => fact.length >= 3 && onLeft.get(fact) === 1 && onRight.get(fact) === 1
  const tied = []
  for (const [i, row] of shared.entries()) {
    for (const [j, found] of row.entries()) {
      if (uncertain.left.has(i) || uncertain.right.has(j) || pairs.some((pair) => pair.i === i && pair.j === j)) continue
      if ([...found.shared.keys()].filter(only).length >= MIN_SHARED) tied.push({ i, j, relation: 'split' })
    }
  }
  // The parts of one page follow each other. Anything else is two pages that quote the same numbers.
  const near = (x, y) => (x.i === y.i && Math.abs(x.j - y.j) === 1) || (x.j === y.j && Math.abs(x.i - y.i) === 1)
  const linked = [...pairs, ...tied]
  for (const pair of tied) if (linked.some((other) => near(pair, other))) pairs.push(pair)
  for (const pair of pairs) if (pairs.some((other) => near(pair, other))) pair.relation = 'split'

  // A page with too few numbers can still be placed by its neighbors, when they fit one page only.
  // Copies in one ambiguous group count as neighbors that fit, because any of them would do.
  const together = (i, j) => {
    if (i === -1 || j === -1) return i === j
    if (i === a.length || j === b.length) return i === a.length && j === b.length
    return pairs.some((pair) => pair.i === i && pair.j === j) || ambiguous.some((group) => group.left.includes(i) && group.right.includes(j))
  }
  const open = (page, at, key, used) => page.readable && !uncertain[key].has(at) && !used.has(at)
  const usedLeft = new Set(pairs.map((pair) => pair.i))
  const usedRight = new Set(pairs.map((pair) => pair.j))
  const placed = []
  for (const [i, page] of a.entries()) {
    if (!open(page, i, 'left', usedLeft)) continue
    for (const [j, other] of b.entries()) {
      if (!open(other, j, 'right', usedRight) || !together(i - 1, j - 1) || !together(i + 1, j + 1)) continue
      if (sameShape(page, other) && (alike[i][j] >= 0.5 || sameFacts(page, other))) placed.push({ i, j, relation: 'single', between: true })
    }
  }
  const once = (pair) => placed.every((other) => other === pair || (other.i !== pair.i && other.j !== pair.j))
  pairs.push(...placed.filter(once))
  return { pairs, ambiguous }
}

const sameShape = (a, b) => a.headings === b.headings && JSON.stringify(a.tables) === JSON.stringify(b.tables)
const sameFacts = (a, b) => a.facts.size === b.facts.size && [...a.facts].every(([fact, n]) => b.facts.get(fact) === n)

export function propose(left, right) {
  const l = parseSide(left)
  const r = parseSide(right)
  const weight = weigher(l, r)
  return { l, r, ...pairPages(l.pages, r.pages, weight) }
}
export { parseSide }
