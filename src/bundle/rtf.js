import { sha256 } from '../adapters/common.js'
import { compareText, readWords } from '../text.js'

// Reads the text of an RTF file, and keeps the rest only to tell whether something besides the text changed.

const LABELS = new Map([[874, 'windows-874'], [932, 'shift_jis'], [936, 'gbk'], [949, 'euc-kr'], [950, 'big5'], [10000, 'macintosh'], [65001, 'utf-8'],
  ...[1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258].map((page) => [page, `windows-${page}`])])
const CHARSETS = new Map([[77, 10000], [128, 932], [129, 949], [134, 936], [136, 950], [161, 1253], [162, 1254], [163, 1258], [177, 1255],
  [178, 1256], [186, 1257], [204, 1251], [222, 874], [238, 1250]])
const CHARACTERS = new Map(Object.entries({
  par: '\n', line: '\n', sect: '\n', page: '\n', column: '\n', row: '\n', nestrow: '\n', tab: '\t', cell: '\t', nestcell: '\t',
  emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005',
}))
const SYMBOLS = new Map([['~', '\u00a0'], ['_', '-'], ['-', ''], ['\\', '\\'], ['{', '{'], ['}', '}'], ['\n', '\n'], ['\r', '\n']])
// Groups whose words are not text on the page. A group marked with \* is one too, unless listed below.
const DESTINATIONS = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'listtext', 'pntext', 'pntxta', 'pntxtb', 'nonshppict',
  'sp', 'fldinst', 'filetbl', 'xe', 'tc', 'upr'])
const STARRED_TEXT = new Set(['shpinst', 'shptxt', 'ud'])
const SIDE_TEXT = /^(?:header|footer)[lrf]?$|^footnote$/
// Written new by every save.
const VOLATILE_GROUP = new Set(['info', 'generator', 'rsidtbl', 'xmlnstbl', 'themedata', 'colorschememapping', 'datastore', 'latentstyles'])
const VOLATILE_WORD = /^(?:.*rsid.*|cocoa.*|view.*)$/

export const isRtf = (bytes) => bytes.length > 5 && bytes.toString('latin1', 0, 5) === '{\\rtf'

const PLAIN = /[^\\{}\r\n]+/y
const WORD = /\\([a-zA-Z]+)(-?\d{1,10})? ?/y

/**
 * `{ text, marks }`, or null if the file does not end where it should. `marks` are the settings between the words.
 * `unknownEncoding` is set if characters are stored in a code page that can't be decoded here.
 */
export function readRtf(bytes) {
  const source = bytes.toString('latin1')
  const main = { text: '', marks: [] }
  const sides = []
  const fonts = new Map()
  const groups = []
  let ansi = 1252
  let state = { out: main, page: null, fallback: 1, deleted: false, skipped: null, fontTable: false }
  let pending = ''
  let toSkip = 0
  let starred = false
  let font = null
  let unknownEncoding = false
  let closed = false

  const mark = (token) => state.out.marks.push({ at: state.out.text.length, token })
  function write(text) {
    if (state.skipped) state.skipped.content += text
    else if (state.deleted) mark(`deleted ${text}`)
    else state.out.text += text
  }
  function flush() {
    if (!pending) return
    const stored = pending
    pending = ''
    if (!/[\x80-\xff]/.test(stored)) return write(stored)
    const label = LABELS.get(state.page ?? ansi)
    if (!label && !state.skipped) unknownEncoding = true
    write(label && !state.skipped ? new TextDecoder(label).decode(Uint8Array.from(stored, (c) => c.charCodeAt(0))) : stored)
  }
  // What a reader without Unicode shows instead of the character before it.
  function isFallback() {
    if (toSkip === 0) return false
    toSkip -= 1
    return true
  }
  function skipGroup(name) {
    state.skipped = { name, content: '' }
    state.owner = true
  }

  let at = 0
  while (at < source.length && !closed) {
    const char = source[at]
    // \* belongs to the control word right after it. Only a line break in the file, which is no character, may stand between.
    const isStarred = starred
    if (char !== '\r' && char !== '\n') starred = false
    if (char === '{') {
      flush()
      toSkip = 0
      groups.push(state)
      state = { ...state, owner: false }
      at += 1
    } else if (char === '}') {
      flush()
      toSkip = 0
      const { owner, skipped } = state
      state = groups.pop()
      if (owner && skipped && !VOLATILE_GROUP.has(skipped.name)) mark(`${skipped.name} ${skipped.content.length > 100 ? sha256(skipped.content) : skipped.content}`)
      closed = groups.length === 0
      at += 1
    } else if (char === '\r' || char === '\n') {
      at += 1
    } else if (char !== '\\') {
      PLAIN.lastIndex = at
      let [text] = PLAIN.exec(source)
      at += text.length
      const dropped = Math.min(toSkip, text.length)
      toSkip -= dropped
      text = text.slice(dropped)
      pending += text
    } else if (source[at + 1] === "'") {
      const code = Number.parseInt(source.slice(at + 2, at + 4), 16)
      at += 4
      if (!isFallback() && code >= 0) pending += String.fromCharCode(code)
    } else {
      WORD.lastIndex = at
      const word = WORD.exec(source)
      if (!word) {
        const symbol = source[at + 1] ?? ''
        at += symbol === '\r' && source[at + 2] === '\n' ? 3 : 2
        if (symbol === '*') starred = true
        else if (!isFallback()) {
          flush()
          write(SYMBOLS.get(symbol) ?? '')
        }
        continue
      }
      flush()
      at = WORD.lastIndex
      const name = word[1]
      const number = word[2] === undefined ? null : Number(word[2])
      if (name === 'bin') {
        const end = at + Math.max(0, number ?? 0)
        if (state.skipped) state.skipped.content += source.slice(at, end)
        at = end
        continue
      }
      if (name === 'u' && number !== null) {
        if (!isFallback()) {
          write(String.fromCharCode(number & 0xffff))
          toSkip = state.fallback
        }
        continue
      }
      if (name === 'uc') {
        state.fallback = Math.max(0, number ?? 1)
        continue
      }
      if (state.fontTable) {
        if (name === 'f') font = number
        else if (name === 'fcharset' && CHARSETS.has(number)) fonts.set(font, CHARSETS.get(number))
        else if (name === 'cpg') fonts.set(font, number)
      }
      if (state.skipped) {
        // The Unicode version of a name or a text stands inside the group with the plain one.
        if (isStarred && name === 'ud' && state.skipped.name === 'upr') Object.assign(state, { skipped: null, owner: false })
        else state.skipped.content += word[0]
        continue
      }
      if (DESTINATIONS.has(name) || (isStarred && !STARRED_TEXT.has(name))) {
        skipGroup(name)
        state.fontTable = name === 'fonttbl'
        continue
      }
      if (SIDE_TEXT.test(name)) {
        // A header or a footnote is text of its own. It must not cut the sentence that it is written in.
        mark(name)
        state.out = { text: '', marks: [] }
        sides.push(state.out)
        continue
      }
      if (CHARACTERS.has(name)) {
        if (!isFallback()) write(CHARACTERS.get(name))
        continue
      }
      // Also a page that can't be decoded here, so that its characters are not read as those of another one.
      if (name === 'ansicpg') ansi = number ?? ansi
      else if (name === 'mac') ansi = 10000
      else if (name === 'pc') ansi = 437
      else if (name === 'pca') ansi = 850
      else if (name === 'f') state.page = fonts.get(number) ?? null
      else if (name === 'plain') Object.assign(state, { page: null, deleted: false })
      else if (name === 'deleted') state.deleted = number !== 0
      if (!VOLATILE_WORD.test(name)) mark(word[0].trim())
    }
  }
  if (!closed) return null

  let text = ''
  const marks = []
  for (const part of [main, ...sides]) {
    if (text && !text.endsWith('\n')) text += '\n'
    for (const { at: place, token } of part.marks) marks.push({ at: text.length + place, token })
    text += part.text
  }
  // A lone half of a surrogate pair is no character.
  return { text: text.toWellFormed(), marks, unknownEncoding }
}

// Say where each mark stands by the words around it, so that an edit before it does not move it.
function placedMarks({ text, marks }, ranges) {
  const { starts } = readWords(text)
  const placed = []
  let unit = 0
  let point = 0
  let word = 0
  let hunk = 0
  let shift = 0
  for (const { at, token } of marks) {
    while (unit < at) {
      unit += text.codePointAt(unit) > 0xffff ? 2 : 1
      point += 1
    }
    while (starts[word] < point) word += 1
    while (hunk < ranges.length && ranges[hunk].end < word) {
      shift += ranges[hunk].end - ranges[hunk].start
      hunk += 1
    }
    placed.push(ranges[hunk]?.start <= word ? `edit ${hunk} ${token}` : `${word - shift} ${hunk} ${token}`)
  }
  return placed
}

/** Whether two files differ in something besides their text. */
export function hasOtherRtfChanges(a, b) {
  const { hunks } = compareText(a.text, b.text)
  const [one, two] = [[a, 'before'], [b, 'after']].map(([file, side]) => {
    const { starts } = readWords(file.text)
    let word = 0
    const indexOf = (point) => {
      while (starts[word] < point) word += 1
      return word
    }
    return placedMarks(file, hunks.map((hunk) => ({ start: indexOf(hunk[side].start), end: indexOf(hunk[side].end) })))
  })
  return one.length !== two.length || one.some((mark, n) => mark !== two[n])
}
