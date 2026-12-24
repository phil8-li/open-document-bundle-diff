import { isPlainObject } from './validation.js'

// Which words changed between two texts. It needs no language data besides the character properties of the engine.

const DEFAULT_MAX_EDITS = 2000
// Rounds and compared words of one search. This bounds time and memory whatever `maxEdits` allows.
const MAX_STEPS = 20_000_000

const [SPACE, MARK, SINGLE, DIGIT, LETTER, OTHER] = [0, 1, 2, 3, 4, 5]
const KINDS = [
  [/^[\s\u0085]$/u, SPACE],
  // Joiners and skin tones belong to the character before them, like an accent.
  [/^[\p{M}\p{Emoji_Modifier}\u200c\u200d]$/u, MARK],
  // Chinese and Japanese are written without spaces, so each character is a word of its own.
  [/^[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]$/u, SINGLE],
  [/^\p{Nd}$/u, DIGIT],
  [/^[\p{L}\p{N}]$/u, LETTER],
]
// Between two digits these are part of the number: 1,240.50 and 10:30.
const SEPARATORS = new Set(".,:'’٫٬．，：")

// Kinds met before, because asking for them is slow. No text uses many of the million code points.
const known = new Map()
const MAX_KNOWN = 20_000
function kindOf(char) {
  let kind = known.get(char)
  if (kind === undefined) {
    kind = KINDS.find(([pattern]) => pattern.test(char))?.[1] ?? OTHER
    if (known.size >= MAX_KNOWN) known.clear()
    known.set(char, kind)
  }
  return kind
}

/** The words of a text, with the code point offsets where each one starts and ends. */
export function readWords(text) {
  const [values, starts, ends] = [[], [], []]
  // `at` counts code points, `unit` counts UTF-16 units.
  let at = 0
  let unit = 0
  let begin = -1
  // What the open word takes next: `grows` for letters and digits, `joins` for any character.
  let grows = false
  let digit = false
  let joins = false
  const close = () => {
    if (begin === -1) return
    values.push(text.slice(begin, unit))
    ends.push(at)
    begin = -1
  }
  for (const char of text) {
    const kind = kindOf(char)
    const after = unit + char.length
    const inNumber = digit && SEPARATORS.has(char) && after < text.length && kindOf(String.fromCodePoint(text.codePointAt(after))) === DIGIT
    if (kind === SPACE) {
      close()
    } else if (begin === -1 || !(kind === MARK || inNumber || (kind === OTHER ? joins : grows && kind !== SINGLE))) {
      close()
      begin = unit
      starts.push(at)
      grows = kind === LETTER || kind === DIGIT || kind === MARK
    }
    digit = kind === DIGIT
    joins = char === '\u200d'
    at += 1
    unit = after
  }
  close()
  return { values, starts, ends }
}

/**
 * Longest common subsequence as runs `[a, b, length]` (Myers, "An O(ND) Difference Algorithm"), or null if it takes
 * more than `maxEdits` words or MAX_STEPS steps.
 */
function commonRuns(a, b, maxEdits) {
  const limit = Math.min(maxEdits, a.length + b.length, MAX_STEPS)
  if (Math.abs(a.length - b.length) > limit) return null
  // How far each diagonal got. Round d reaches the diagonals -d, -d + 2, ... d.
  let reach = new Int32Array(8)
  const rounds = []
  let steps = 0
  for (let d = 0; d <= limit; d += 1) {
    const previous = reach
    reach = new Int32Array(d + 1)
    for (let n = 0; n <= d; n += 1) {
      const k = 2 * n - d
      let x = d === 0 ? 0 : n === 0 || (n < d && previous[n - 1] < previous[n]) ? previous[n] : previous[n - 1] + 1
      const from = x
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1
      steps += 1 + x - from
      reach[n] = x
      if (x >= a.length && x - k >= b.length) return traceBack(rounds, a.length, b.length)
    }
    if (steps > MAX_STEPS) return null
    rounds.push(reach)
  }
  return null
}

function traceBack(rounds, endA, endB) {
  const runs = []
  let [x, y] = [endA, endB]
  for (let d = rounds.length; d > 0; d -= 1) {
    const previous = rounds[d - 1]
    const n = (x - y + d) / 2
    const down = n === 0 || (n < d && previous[n - 1] < previous[n])
    const from = down ? previous[n] : previous[n - 1]
    const start = down ? from : from + 1
    if (x > start) runs.push([start, start - (x - y), x - start])
    y = from - (x - y + (down ? 1 : -1))
    x = from
  }
  if (x > 0) runs.push([0, 0, x])
  return runs.reverse()
}

function parseOptions(options = {}) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  const { maxEdits = DEFAULT_MAX_EDITS, ...rest } = options
  if (Object.keys(rest).length > 0 || !Number.isSafeInteger(maxEdits) || maxEdits < 0) throw new Error('invalid options')
  return { maxEdits }
}

/** Words `from` to `to` as code point offsets. No words are the place after the word before. */
function rangeOf({ starts, ends }, from, to) {
  if (from < to) return { start: starts[from], end: ends[to - 1] }
  const place = from > 0 ? ends[from - 1] : 0
  return { start: place, end: place }
}

/** Compare two texts word by word. White space separates words and is not compared. */
export function compareText(before, after, options) {
  // Half of a surrogate pair is not a character.
  for (const text of [before, after]) if (typeof text !== 'string' || /\p{Surrogate}/u.test(text)) throw new Error('invalid text')
  const { maxEdits } = parseOptions(options)
  const [left, right] = [readWords(before), readWords(after)]
  const ids = new Map()
  const [a, b] = [left, right].map(({ values }) => Int32Array.from(values, (word) => {
    if (!ids.has(word)) ids.set(word, ids.size)
    return ids.get(word)
  }))

  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let [endA, endB] = [a.length, b.length]
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) [endA, endB] = [endA - 1, endB - 1]

  const runs = endA === head || endB === head ? [] : commonRuns(a.subarray(head, endA), b.subarray(head, endB), maxEdits)
  const hunks = []
  let [i, j] = [head, head]
  for (const [x, y, length] of [...(runs ?? []).map(([x, y, length]) => [head + x, head + y, length]), [endA, endB, 0]]) {
    if (i < x || j < y) hunks.push({ before: rangeOf(left, i, x), after: rangeOf(right, j, y) })
    i = x + length
    j = y + length
  }
  return { hunks, aligned: runs !== null }
}
